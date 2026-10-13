/**
 * Durable, monitoring-only state for the pure operational alert policy.
 *
 * The policy remains the only place that decides whether an alert exists or
 * is eligible for internal hand-off. This store only records that result.
 * Every write uses prepared statements and D1 batch atomicity. The event
 * uniqueness key makes retries and overlapping evaluations idempotent.
 *
 * No external notification is sent here. In particular, this store does not
 * read or modify the案件 notification outbox or TELEGRAM_ENABLED.
 */

import type { OperationalAlert } from "./alert-policy";

export type MonitoringAlertState = "ACTIVE" | "RECOVERED";

export interface MonitoringAlertStateRow {
  dedupe_key: string;
  kind: string;
  source_id: string | null;
  state: MonitoringAlertState;
  severity: string;
  summary: string;
  outage: number;
  quality_warning: number;
  first_seen_at: string;
  last_observed_at: string;
  last_notification_eligible: number;
  last_notification_at: string | null;
  occurrence_count: number;
  recovery_at: string | null;
  reasons_json: string;
  created_at: string;
  updated_at: string;
}

export interface MonitoringAlertEventRow {
  id: number;
  dedupe_key: string;
  state: MonitoringAlertState;
  severity: string;
  source_id: string | null;
  observed_at: string;
  recorded_at: string;
  notification_eligible: number;
  summary: string;
  reasons_json: string;
}

export interface PersistAlertOptions {
  /** A stable evaluation timestamp supplied by the policy output is preferred. */
  recordedAt?: string | Date;
  /** Retain recovered state/events for this many days after pruning. */
  retentionDays?: number;
}

export interface PersistedAlertResult {
  state: MonitoringAlertStateRow;
  eventInserted: boolean;
  notificationEligible: boolean;
}

export interface PruneResult {
  eventsDeleted: number;
  statesDeleted: number;
}

const DEFAULT_RETENTION_DAYS = 30;
const MAX_RETENTION_DAYS = 365;
const MAX_LIST_LIMIT = 200;

function iso(value: string | Date, label: string): string {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(`${label} must be a valid timestamp`);
  return date.toISOString();
}

function retentionDays(value: number | undefined): number {
  const days = value ?? DEFAULT_RETENTION_DAYS;
  if (!Number.isFinite(days) || days <= 0 || days > MAX_RETENTION_DAYS) {
    throw new Error(`retentionDays must be greater than 0 and at most ${MAX_RETENTION_DAYS}`);
  }
  return Math.floor(days);
}

function asJsonReasons(reasons: readonly string[]): string {
  return JSON.stringify([...reasons]);
}

function validateAlert(alert: OperationalAlert): void {
  if (!alert.dedupeKey || !alert.kind || !alert.state || !alert.severity) {
    throw new Error("alert requires dedupeKey, kind, state, and severity");
  }
  // Force validation before entering a D1 batch so one malformed alert cannot
  // partially enqueue a batch prepared by a caller.
  iso(alert.observedAt, "alert.observedAt");
}

function toBoolean(value: number): boolean {
  return value === 1;
}

/**
 * Persist one policy result atomically. D1 batch statements execute as one
 * transaction, while UNIQUE(dedupe_key,state,observed_at) makes a retried
 * evaluation a no-op for event history and occurrence counting.
 */
export async function persistOperationalAlert(
  db: D1Database,
  alert: OperationalAlert,
  options: PersistAlertOptions = {},
): Promise<PersistedAlertResult> {
  const results = await persistOperationalAlerts(db, [alert], options);
  const result = results[0];
  if (!result) throw new Error("monitoring alert state result was not returned");
  return result;
}

function preparedAlertStatements(
  db: D1Database,
  alert: OperationalAlert,
  options: PersistAlertOptions,
) {
  validateAlert(alert);
  const observedAt = iso(alert.observedAt, "alert.observedAt");
  const recordedAt = iso(options.recordedAt ?? observedAt, "recordedAt");
  const notificationEligible = !alert.suppressed && !alert.deduplicated;
  const reasonsJson = asJsonReasons(alert.reasons);
  // Persist the durable state on every evaluation, but retain event history
  // only when the policy says this transition is eligible. This prevents a
  // one-minute Cron from creating an internal alert-event storm during its
  // cooldown while still counting the current condition in state.
  const eventInsert = notificationEligible
    ? db.prepare(`
      INSERT OR IGNORE INTO monitoring_alert_events (
        dedupe_key, state, severity, source_id, observed_at, recorded_at,
        notification_eligible, summary, reasons_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      alert.dedupeKey, alert.state, alert.severity, alert.sourceId,
      observedAt, recordedAt, 1, alert.summary, reasonsJson,
    )
    : db.prepare("SELECT 0 WHERE 0");
  const stateUpsert = db.prepare(`
    INSERT INTO monitoring_alert_state (
      dedupe_key, kind, source_id, state, severity, summary, outage,
      quality_warning, first_seen_at, last_observed_at,
      last_notification_eligible, last_notification_at, occurrence_count,
      recovery_at, reasons_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(dedupe_key) DO UPDATE SET
      -- An older overlapping cron must not turn a newer ACTIVE state back
      -- into RECOVERED (or replace its severity/summary). The event insert is
      -- separately idempotent, while this guard makes the state monotonic by
      -- observed time.
      kind = CASE WHEN excluded.last_observed_at >= monitoring_alert_state.last_observed_at THEN excluded.kind ELSE monitoring_alert_state.kind END,
      source_id = CASE WHEN excluded.last_observed_at >= monitoring_alert_state.last_observed_at THEN excluded.source_id ELSE monitoring_alert_state.source_id END,
      state = CASE WHEN excluded.last_observed_at >= monitoring_alert_state.last_observed_at THEN excluded.state ELSE monitoring_alert_state.state END,
      severity = CASE WHEN excluded.last_observed_at >= monitoring_alert_state.last_observed_at THEN excluded.severity ELSE monitoring_alert_state.severity END,
      summary = CASE WHEN excluded.last_observed_at >= monitoring_alert_state.last_observed_at THEN excluded.summary ELSE monitoring_alert_state.summary END,
      outage = CASE WHEN excluded.last_observed_at >= monitoring_alert_state.last_observed_at THEN excluded.outage ELSE monitoring_alert_state.outage END,
      quality_warning = CASE WHEN excluded.last_observed_at >= monitoring_alert_state.last_observed_at THEN excluded.quality_warning ELSE monitoring_alert_state.quality_warning END,
      first_seen_at = CASE
        WHEN excluded.last_observed_at >= monitoring_alert_state.last_observed_at
          AND excluded.state = 'ACTIVE' AND monitoring_alert_state.state = 'RECOVERED'
          THEN excluded.first_seen_at
        ELSE monitoring_alert_state.first_seen_at
      END,
      last_observed_at = CASE
        WHEN excluded.last_observed_at > monitoring_alert_state.last_observed_at
          THEN excluded.last_observed_at
        ELSE monitoring_alert_state.last_observed_at
      END,
      last_notification_eligible = CASE WHEN excluded.last_observed_at >= monitoring_alert_state.last_observed_at THEN excluded.last_notification_eligible ELSE monitoring_alert_state.last_notification_eligible END,
      last_notification_at = CASE
        WHEN excluded.last_observed_at >= monitoring_alert_state.last_observed_at AND excluded.last_notification_eligible = 1 THEN excluded.last_notification_at
        ELSE monitoring_alert_state.last_notification_at
      END,
      occurrence_count = CASE
        WHEN excluded.last_observed_at > monitoring_alert_state.last_observed_at
          THEN monitoring_alert_state.occurrence_count + 1
        ELSE monitoring_alert_state.occurrence_count
      END,
      recovery_at = CASE
        WHEN excluded.last_observed_at < monitoring_alert_state.last_observed_at THEN monitoring_alert_state.recovery_at
        WHEN excluded.state = 'RECOVERED' THEN excluded.recovery_at
        WHEN monitoring_alert_state.state = 'RECOVERED' THEN NULL
        ELSE monitoring_alert_state.recovery_at
      END,
      reasons_json = CASE WHEN excluded.last_observed_at >= monitoring_alert_state.last_observed_at THEN excluded.reasons_json ELSE monitoring_alert_state.reasons_json END,
      updated_at = CASE WHEN excluded.updated_at > monitoring_alert_state.updated_at THEN excluded.updated_at ELSE monitoring_alert_state.updated_at END
  `).bind(
    alert.dedupeKey, alert.kind, alert.sourceId, alert.state, alert.severity,
    alert.summary, alert.outage ? 1 : 0, alert.qualityWarning ? 1 : 0,
    observedAt, observedAt, notificationEligible ? 1 : 0,
    notificationEligible ? observedAt : null, alert.state === "RECOVERED" ? 0 : 1,
    alert.state === "RECOVERED" ? observedAt : null, reasonsJson, recordedAt, recordedAt,
  );
  return { eventInsert, stateUpsert, notificationEligible };
}

async function readPersistedState(db: D1Database, alert: OperationalAlert): Promise<MonitoringAlertStateRow> {
  const state = await db.prepare(`
    SELECT dedupe_key, kind, source_id, state, severity, summary, outage,
      quality_warning, first_seen_at, last_observed_at,
      last_notification_eligible, last_notification_at, occurrence_count,
      recovery_at, reasons_json, created_at, updated_at
    FROM monitoring_alert_state WHERE dedupe_key = ?
  `).bind(alert.dedupeKey).first<MonitoringAlertStateRow>();
  if (!state) throw new Error("monitoring alert state was not persisted");
  return state;
}

/** Persist a policy batch atomically; no alert is written if input validation fails. */
export async function persistOperationalAlerts(
  db: D1Database,
  alerts: readonly OperationalAlert[],
  options: PersistAlertOptions = {},
): Promise<readonly PersistedAlertResult[]> {
  for (const alert of alerts) validateAlert(alert);
  if (alerts.length === 0) return [];
  const keys = new Set<string>();
  for (const alert of alerts) {
    if (keys.has(alert.dedupeKey)) throw new Error(`duplicate dedupeKey in alert batch: ${alert.dedupeKey}`);
    keys.add(alert.dedupeKey);
  }
  const prepared = alerts.map((alert) => preparedAlertStatements(db, alert, options));
  // Keep each key's event and state write adjacent in one D1 transaction. This
  // prevents overlapping cron invocations from interleaving a retry marker
  // with its state transition.
  const batchResults = await db.batch(prepared.flatMap(({ eventInsert, stateUpsert }) => [eventInsert, stateUpsert]));
  return Promise.all(alerts.map(async (alert, index) => {
    const state = await readPersistedState(db, alert);
    return {
      state,
      eventInserted: Number(batchResults[index * 2]?.meta?.changes ?? 0) > 0,
      notificationEligible: toBoolean(state.last_notification_eligible),
    };
  }));
}

export async function listMonitoringAlertStates(
  db: D1Database,
  options: { state?: MonitoringAlertState; limit?: number } = {},
): Promise<MonitoringAlertStateRow[]> {
  const limit = Math.min(MAX_LIST_LIMIT, Math.max(1, Math.floor(options.limit ?? 50)));
  if (options.state) {
    const result = await db.prepare(`
      SELECT * FROM monitoring_alert_state WHERE state = ? ORDER BY updated_at DESC LIMIT ?
    `).bind(options.state, limit).all<MonitoringAlertStateRow>();
    return result.results;
  }
  const result = await db.prepare(`
    SELECT * FROM monitoring_alert_state ORDER BY updated_at DESC LIMIT ?
  `).bind(limit).all<MonitoringAlertStateRow>();
  return result.results;
}

export async function listMonitoringAlertEvents(
  db: D1Database,
  dedupeKey: string,
  limit = 50,
): Promise<MonitoringAlertEventRow[]> {
  const boundedLimit = Math.min(MAX_LIST_LIMIT, Math.max(1, Math.floor(limit)));
  const result = await db.prepare(`
    SELECT * FROM monitoring_alert_events
    WHERE dedupe_key = ? ORDER BY observed_at DESC, id DESC LIMIT ?
  `).bind(dedupeKey, boundedLimit).all<MonitoringAlertEventRow>();
  return result.results;
}

/** Remove old history and only recovered state past the same bounded horizon. */
export async function pruneMonitoringAlertState(
  db: D1Database,
  now: string | Date = new Date(),
  requestedRetentionDays?: number,
): Promise<PruneResult> {
  const cutoff = new Date(iso(now, "now"));
  cutoff.setUTCDate(cutoff.getUTCDate() - retentionDays(requestedRetentionDays));
  const cutoffIso = cutoff.toISOString();
  const [events, states] = await db.batch([
    db.prepare("DELETE FROM monitoring_alert_events WHERE recorded_at < ?").bind(cutoffIso),
    db.prepare("DELETE FROM monitoring_alert_state WHERE state = 'RECOVERED' AND recovery_at < ?").bind(cutoffIso),
  ]);
  return {
    eventsDeleted: Number(events?.meta?.changes ?? 0),
    statesDeleted: Number(states?.meta?.changes ?? 0),
  };
}
