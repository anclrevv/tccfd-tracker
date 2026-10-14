/**
 * Durable state for operational alert delivery.
 *
 * The monitoring policy owns the meaning of an alert.  This store only keeps
 * delivery metadata and is deliberately separate from the case notification
 * outbox.  All values come from prepared statements; callers inject the D1
 * database so this module has no runtime or environment coupling.
 */

import type { AlertDeliveryStateEntry } from "./delivery";

export const OPERATIONAL_ALERT_STATE_TABLE = "ops_alert_delivery_state";
export const OPERATIONAL_ALERT_OUTBOX_TABLE = "ops_alert_delivery_outbox";

export type DeliveryState = "ACTIVE" | "RECOVERED";

export interface OperationalAlertDeliveryStateRow {
  dedupe_key: string;
  kind: string;
  source_id: string | null;
  state: DeliveryState;
  severity: string;
  summary: string;
  first_seen_at: string;
  last_observed_at: string;
  last_delivered_at: string | null;
  baseline_established: number;
  occurrence_count: number;
  created_at: string;
  updated_at: string;
}

export interface DeliveryStateStoreOptions {
  recordedAt?: string | Date;
}

export interface DeliveryStateInput {
  dedupeKey: string;
  kind: string;
  sourceId: string | null;
  state: DeliveryState;
  severity: string;
  summary: string;
  observedAt: string;
  baselineEstablished?: boolean;
}

function iso(value: string | Date, label: string): string {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError(`${label} must be a valid timestamp`);
  return date.toISOString();
}

function validateInput(input: DeliveryStateInput): void {
  if (!input.dedupeKey || !input.kind || !input.state || !input.severity || !input.summary) {
    throw new TypeError("delivery state requires dedupeKey, kind, state, severity, and summary");
  }
  iso(input.observedAt, "observedAt");
}

/** Read one delivery state row, or null when this key has not been observed. */
export async function readOperationalAlertDeliveryState(
  db: D1Database,
  dedupeKey: string,
): Promise<OperationalAlertDeliveryStateRow | null> {
  return db.prepare(`
    SELECT dedupe_key, kind, source_id, state, severity, summary,
      first_seen_at, last_observed_at, last_delivered_at,
      baseline_established, occurrence_count, created_at, updated_at
    FROM ${OPERATIONAL_ALERT_STATE_TABLE}
    WHERE dedupe_key = ?
  `).bind(dedupeKey).first<OperationalAlertDeliveryStateRow>();
}

/** Alias kept short for outbox adapters and tests. */
export const readAlertDeliveryState = readOperationalAlertDeliveryState;

export async function listOperationalAlertDeliveryStates(
  db: D1Database,
  options: { state?: DeliveryState; limit?: number } = {},
): Promise<OperationalAlertDeliveryStateRow[]> {
  const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 100)));
  const query = options.state
    ? `SELECT dedupe_key, kind, source_id, state, severity, summary,
        first_seen_at, last_observed_at, last_delivered_at,
        baseline_established, occurrence_count, created_at, updated_at
       FROM ${OPERATIONAL_ALERT_STATE_TABLE} WHERE state = ?
       ORDER BY updated_at DESC LIMIT ?`
    : `SELECT dedupe_key, kind, source_id, state, severity, summary,
        first_seen_at, last_observed_at, last_delivered_at,
        baseline_established, occurrence_count, created_at, updated_at
       FROM ${OPERATIONAL_ALERT_STATE_TABLE}
       ORDER BY updated_at DESC LIMIT ?`;
  const result = options.state
    ? await db.prepare(query).bind(options.state, limit).all<OperationalAlertDeliveryStateRow>()
    : await db.prepare(query).bind(limit).all<OperationalAlertDeliveryStateRow>();
  return result.results;
}

export const listAlertDeliveryStates = listOperationalAlertDeliveryStates;

/**
 * Prepare an observation upsert.  In particular this never writes
 * last_delivered_at: enqueueing an alert is not a successful delivery.
 */
export function prepareAlertDeliveryStateUpsert(
  db: D1Database,
  input: DeliveryStateInput,
  options: DeliveryStateStoreOptions = {},
): D1PreparedStatement {
  validateInput(input);
  const observedAt = iso(input.observedAt, "observedAt");
  const recordedAt = iso(options.recordedAt ?? observedAt, "recordedAt");
  return db.prepare(`
    INSERT INTO ${OPERATIONAL_ALERT_STATE_TABLE} (
      dedupe_key, kind, source_id, state, severity, summary,
      first_seen_at, last_observed_at, last_delivered_at,
      baseline_established, occurrence_count, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?)
    ON CONFLICT(dedupe_key) DO UPDATE SET
      kind = CASE WHEN excluded.last_observed_at >= ${OPERATIONAL_ALERT_STATE_TABLE}.last_observed_at THEN excluded.kind ELSE ${OPERATIONAL_ALERT_STATE_TABLE}.kind END,
      source_id = CASE WHEN excluded.last_observed_at >= ${OPERATIONAL_ALERT_STATE_TABLE}.last_observed_at THEN excluded.source_id ELSE ${OPERATIONAL_ALERT_STATE_TABLE}.source_id END,
      state = CASE WHEN excluded.last_observed_at >= ${OPERATIONAL_ALERT_STATE_TABLE}.last_observed_at THEN excluded.state ELSE ${OPERATIONAL_ALERT_STATE_TABLE}.state END,
      severity = CASE WHEN excluded.last_observed_at >= ${OPERATIONAL_ALERT_STATE_TABLE}.last_observed_at THEN excluded.severity ELSE ${OPERATIONAL_ALERT_STATE_TABLE}.severity END,
      summary = CASE WHEN excluded.last_observed_at >= ${OPERATIONAL_ALERT_STATE_TABLE}.last_observed_at THEN excluded.summary ELSE ${OPERATIONAL_ALERT_STATE_TABLE}.summary END,
      first_seen_at = CASE
        WHEN excluded.last_observed_at >= ${OPERATIONAL_ALERT_STATE_TABLE}.last_observed_at
          AND excluded.state = 'ACTIVE' AND ${OPERATIONAL_ALERT_STATE_TABLE}.state = 'RECOVERED'
          THEN excluded.first_seen_at
        ELSE ${OPERATIONAL_ALERT_STATE_TABLE}.first_seen_at
      END,
      last_observed_at = CASE WHEN excluded.last_observed_at > ${OPERATIONAL_ALERT_STATE_TABLE}.last_observed_at THEN excluded.last_observed_at ELSE ${OPERATIONAL_ALERT_STATE_TABLE}.last_observed_at END,
      -- A bootstrap marker belongs to the current active episode.  Preserve it
      -- across repeated active observations, but clear it on recovery (and on
      -- the first active observation after recovery) so a reappearing alert is
      -- eligible for delivery instead of being treated as the old baseline.
      baseline_established = CASE
        WHEN excluded.last_observed_at < ${OPERATIONAL_ALERT_STATE_TABLE}.last_observed_at
          THEN ${OPERATIONAL_ALERT_STATE_TABLE}.baseline_established
        WHEN excluded.state = 'RECOVERED' THEN 0
        WHEN ${OPERATIONAL_ALERT_STATE_TABLE}.state = 'RECOVERED' THEN 0
        WHEN excluded.baseline_established = 1 THEN 1
        ELSE ${OPERATIONAL_ALERT_STATE_TABLE}.baseline_established
      END,
      occurrence_count = CASE WHEN excluded.last_observed_at > ${OPERATIONAL_ALERT_STATE_TABLE}.last_observed_at THEN ${OPERATIONAL_ALERT_STATE_TABLE}.occurrence_count + 1 ELSE ${OPERATIONAL_ALERT_STATE_TABLE}.occurrence_count END,
      updated_at = CASE WHEN excluded.updated_at > ${OPERATIONAL_ALERT_STATE_TABLE}.updated_at THEN excluded.updated_at ELSE ${OPERATIONAL_ALERT_STATE_TABLE}.updated_at END
  `).bind(
    input.dedupeKey, input.kind, input.sourceId, input.state, input.severity,
    input.summary, observedAt, observedAt, input.baselineEstablished ? 1 : 0,
    recordedAt, recordedAt,
  );
}

/** Prepare the only state mutation that represents confirmed delivery. */
export function prepareMarkAlertDelivered(
  db: D1Database,
  dedupeKey: string,
  deliveredAt: string | Date,
): D1PreparedStatement {
  const delivered = iso(deliveredAt, "deliveredAt");
  return db.prepare(`
    UPDATE ${OPERATIONAL_ALERT_STATE_TABLE}
    SET last_delivered_at = CASE
      WHEN last_delivered_at IS NULL OR last_delivered_at < ? THEN ?
      ELSE last_delivered_at
    END,
    updated_at = CASE WHEN updated_at < ? THEN ? ELSE updated_at END
    WHERE dedupe_key = ?
  `).bind(delivered, delivered, delivered, delivered, dedupeKey);
}

export async function markAlertDelivered(
  db: D1Database,
  dedupeKey: string,
  deliveredAt: string | Date,
): Promise<void> {
  await prepareMarkAlertDelivered(db, dedupeKey, deliveredAt).run();
}

/** Convert a persisted row to the structural state accepted by delivery.ts. */
export function toDeliveryStateEntry(row: OperationalAlertDeliveryStateRow): AlertDeliveryStateEntry {
  return {
    key: row.dedupe_key,
    state: row.state,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_observed_at,
    lastDeliveredAt: row.last_delivered_at,
    baselineEstablished: row.baseline_established === 1,
  };
}

export function toDeliveryState(rows: readonly OperationalAlertDeliveryStateRow[]): {
  entries: Record<string, AlertDeliveryStateEntry>;
} {
  return { entries: Object.fromEntries(rows.map((row) => [row.dedupe_key, toDeliveryStateEntry(row)])) };
}
