/**
 * Operational Telegram outbox.
 *
 * This is an adapter boundary: it receives a sender, never a bot token.  A
 * successful return from that sender is the only event that advances
 * last_delivered_at.  The processor is safe to run from overlapping D1 Cron
 * invocations because claims and completion updates are lease-owner guarded.
 */

import type { OperationalAlert } from "../monitoring/alert-policy";
import {
  alertIdempotencyKey,
  calculateRetryDelay,
  shapeAlertPayload,
  type OutboxMessage,
} from "./delivery";
import {
  OPERATIONAL_ALERT_OUTBOX_TABLE,
  OPERATIONAL_ALERT_STATE_TABLE,
  prepareAlertDeliveryStateUpsert,
  prepareMarkAlertDelivered,
  readOperationalAlertDeliveryState,
} from "./store";
import { assertTokenFreeSenderSuccess } from "./sender";

export interface OperationalAlertOutboxRow {
  id: number;
  idempotency_key: string;
  dedupe_key: string;
  kind: string;
  state: "ACTIVE" | "RECOVERED";
  severity: string;
  source_id: string | null;
  summary: string;
  observed_at: string;
  payload_json: string;
  status: "PENDING" | "PROCESSING" | "SENT" | "FAILED";
  attempts: number;
  next_attempt_at: string | null;
  lease_owner: string | null;
  lease_until: string | null;
  last_error: string | null;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EnqueueOperationalAlertsOptions {
  now?: string | Date;
  cooldownMs?: number;
  bootstrap?: boolean;
  /** Set false to persist observations while keeping external delivery off. */
  externalDeliveryEnabled?: boolean;
  retryBaseMs?: number;
  retryMaxMs?: number;
}

export interface EnqueueOperationalAlertsResult {
  queued: number;
  bootstrapped: number;
  suppressed: number;
  deduplicated: number;
  cooldown: number;
  outbox: readonly OutboxMessage[];
}

export interface TelegramAlertSender {
  /** Preferred adapter method. It receives no bot token or secret. */
  sendAlert?(message: OutboxMessage, destination: string): Promise<unknown>;
  /** Convenient adapter for the existing Telegram client shape. */
  sendMessage?(destination: string, html: string): Promise<unknown>;
}

export interface ProcessOperationalAlertOutboxOptions {
  sender: TelegramAlertSender | ((message: OutboxMessage, destination: string) => Promise<unknown>);
  destination: string;
  /** Feature-off mode is a safe no-op and never invokes the sender. */
  externalDeliveryEnabled?: boolean;
  now?: Date;
  batchSize?: number;
  maxAttempts?: number;
  leaseSeconds?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
}

export interface ProcessOperationalAlertOutboxResult {
  processed: number;
  sent: number;
  retried: number;
  failed: number;
  deferred: number;
  leaseLost: number;
}

const DEFAULT_COOLDOWN_MS = 15 * 60_000;
const DEFAULT_RETRY_BASE_MS = 30_000;
const DEFAULT_RETRY_MAX_MS = 30 * 60_000;
const DEFAULT_LEASE_SECONDS = 120;
const DEFAULT_MAX_ATTEMPTS = 5;
const MAX_BATCH_SIZE = 100;

function iso(value: string | Date | undefined, label: string): string {
  const date = value instanceof Date ? new Date(value.getTime()) : value === undefined ? new Date() : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError(`${label} must be a valid timestamp`);
  return date.toISOString();
}

function positive(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && (value ?? 0) > 0 ? Math.floor(value as number) : fallback;
}

function nonNegative(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && (value ?? 0) >= 0 ? value as number : fallback;
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Telegram delivery failed";
  return message.replace(/bot\d+:[A-Za-z0-9_-]+/gu, "bot[REDACTED]").slice(0, 500);
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** Render only the allow-listed payload fields into a Telegram-safe message. */
export function formatOperationalAlertMessage(message: Pick<OutboxMessage, "kind" | "state" | "severity" | "summary" | "sourceId" | "observedAt" | "payload">): string {
  const reasons = Array.isArray(message.payload.reasons)
    ? message.payload.reasons.filter((reason): reason is string => typeof reason === "string")
    : [];
  const source = message.sourceId ? ` [${escapeHtml(message.sourceId)}]` : "";
  const reasonText = reasons.length ? `<br><i>${escapeHtml(reasons.join(", "))}</i>` : "";
  return `<b>${escapeHtml(message.state)} · ${escapeHtml(message.severity)}</b>${source}<br>${escapeHtml(message.summary)}${reasonText}<br><code>${escapeHtml(message.kind)} · ${escapeHtml(message.observedAt)}</code>`;
}

function messageFromRow(row: OperationalAlertOutboxRow): OutboxMessage {
  let payload: Readonly<Record<string, unknown>>;
  try {
    const parsed: unknown = JSON.parse(row.payload_json);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("payload is not an object");
    payload = parsed as Readonly<Record<string, unknown>>;
  } catch {
    throw new Error("Stored operational alert payload is invalid");
  }
  return {
    idempotencyKey: row.idempotency_key,
    dedupeKey: row.dedupe_key,
    kind: row.kind,
    state: row.state,
    severity: row.severity,
    summary: row.summary,
    sourceId: row.source_id,
    observedAt: row.observed_at,
    payload,
    attempts: row.attempts,
    nextAttemptAt: row.next_attempt_at ?? row.created_at,
  };
}

async function hasExistingOutbox(
  db: D1Database,
  idempotencyKey: string,
  dedupeKey: string,
  state: "ACTIVE" | "RECOVERED",
): Promise<boolean> {
  const row = await db.prepare(`
    SELECT id FROM ${OPERATIONAL_ALERT_OUTBOX_TABLE}
    WHERE idempotency_key = ?
       OR (dedupe_key = ? AND state = ? AND status IN ('PENDING', 'PROCESSING'))
    LIMIT 1
  `).bind(idempotencyKey, dedupeKey, state).first<{ id: number }>();
  return row !== null;
}

function validateAlert(alert: OperationalAlert): void {
  if (!alert.dedupeKey || !alert.kind || !alert.summary || !alert.state || !alert.severity) {
    throw new TypeError("alert requires dedupeKey, kind, state, severity, and summary");
  }
  iso(alert.observedAt, "alert.observedAt");
}

/**
 * Persist observations and eligible outbox work atomically per alert. Existing
 * active rows are established as a baseline by default, so deploys do not page
 * for an outage that was already present before delivery was enabled.
 */
export async function enqueueOperationalAlerts(
  db: D1Database,
  alerts: readonly OperationalAlert[],
  options: EnqueueOperationalAlertsOptions = {},
): Promise<EnqueueOperationalAlertsResult> {
  const now = iso(options.now, "now");
  const nowMs = Date.parse(now);
  const cooldownMs = nonNegative(options.cooldownMs, DEFAULT_COOLDOWN_MS);
  // The low-level enqueue helper remains useful for building a durable queue
  // by default. The runtime passes false explicitly while the feature is off.
  const externalDeliveryEnabled = options.externalDeliveryEnabled !== false;
  const outbox: OutboxMessage[] = [];
  let queued = 0;
  let bootstrapped = 0;
  let suppressed = 0;
  let deduplicated = 0;
  let cooldown = 0;
  const seen = new Set<string>();
  const statements: D1PreparedStatement[] = [];

  for (const alert of alerts) {
    validateAlert(alert);
    if (seen.has(alert.dedupeKey)) throw new Error(`duplicate dedupeKey in alert batch: ${alert.dedupeKey}`);
    seen.add(alert.dedupeKey);
    const previous = await readOperationalAlertDeliveryState(db, alert.dedupeKey);
    const observedAt = iso(alert.observedAt, "alert.observedAt");
    const baseline = !previous && options.bootstrap !== false && alert.state === "ACTIVE";
    let shouldQueue = !alert.suppressed && !alert.deduplicated;
    const outOfOrder = Boolean(previous
      && Date.parse(observedAt) < Date.parse(previous.last_observed_at));
    if (outOfOrder) {
      shouldQueue = false;
      deduplicated += 1;
    }
    if (baseline) {
      shouldQueue = false;
      bootstrapped += 1;
    }
    if (previous?.state === "ACTIVE" && previous.baseline_established === 1 && alert.state === "ACTIVE") {
      shouldQueue = false;
      bootstrapped += 1;
    }
    if (!previous && alert.state === "RECOVERED") shouldQueue = false;
    if (previous?.state === "RECOVERED" && alert.state === "RECOVERED") shouldQueue = false;
    if (alert.state === "ACTIVE" && previous?.state === "ACTIVE" && previous.last_delivered_at) {
      const deliveredMs = Date.parse(previous.last_delivered_at);
      if (Number.isFinite(deliveredMs) && nowMs - deliveredMs < cooldownMs) {
        shouldQueue = false;
        cooldown += 1;
      }
    }
    if (alert.suppressed || alert.deduplicated) suppressed += 1;
    if (!externalDeliveryEnabled) shouldQueue = false;
    const duplicate = shouldQueue && await hasExistingOutbox(
      db, alertIdempotencyKey(alert), alert.dedupeKey, alert.state,
    );
    if (duplicate) {
      shouldQueue = false;
      deduplicated += 1;
    }

    const payload = shapeAlertPayload(alert as unknown as Parameters<typeof shapeAlertPayload>[0]);
    const message: OutboxMessage = {
      idempotencyKey: alertIdempotencyKey(alert), dedupeKey: alert.dedupeKey,
      kind: alert.kind, state: alert.state, severity: alert.severity,
      summary: alert.summary, sourceId: alert.sourceId ?? null, observedAt,
      payload, attempts: 0, nextAttemptAt: now,
    };
    statements.push(prepareAlertDeliveryStateUpsert(db, {
      dedupeKey: alert.dedupeKey, kind: alert.kind, sourceId: alert.sourceId ?? null,
      state: alert.state, severity: alert.severity, summary: alert.summary,
      observedAt, baselineEstablished: baseline,
    }, { recordedAt: now }));
    if (shouldQueue) {
      statements.push(db.prepare(`
        INSERT OR IGNORE INTO ${OPERATIONAL_ALERT_OUTBOX_TABLE} (
          idempotency_key, dedupe_key, kind, state, severity, source_id,
          summary, observed_at, payload_json, status, attempts,
          next_attempt_at, lease_owner, lease_until, last_error,
          delivered_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, ?, NULL, NULL, NULL, NULL, ?, ?)
      `).bind(
        message.idempotencyKey, message.dedupeKey, message.kind, message.state,
        message.severity, message.sourceId, message.summary, message.observedAt,
        JSON.stringify(message.payload), now, now, now,
      ));
      outbox.push(message);
      queued += 1;
    }
  }
  if (statements.length) await db.batch(statements);
  return { queued, bootstrapped, suppressed, deduplicated, cooldown, outbox };
}

export const enqueueOperationalAlert = enqueueOperationalAlerts;

async function claimRow(db: D1Database, row: OperationalAlertOutboxRow, now: string, owner: string, leaseUntil: string): Promise<OperationalAlertOutboxRow | null> {
  return db.prepare(`
    UPDATE ${OPERATIONAL_ALERT_OUTBOX_TABLE}
    SET status = 'PROCESSING', lease_owner = ?, lease_until = ?, updated_at = ?
    WHERE id = ? AND (
      (status = 'PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
      OR (status = 'PROCESSING' AND (lease_until IS NULL OR lease_until <= ?))
    )
    RETURNING *
  `).bind(owner, leaseUntil, now, row.id, now, now).first<OperationalAlertOutboxRow>();
}

async function beginAttempt(db: D1Database, rowId: number, owner: string): Promise<number | null> {
  const row = await db.prepare(`
    UPDATE ${OPERATIONAL_ALERT_OUTBOX_TABLE}
    SET attempts = attempts + 1, updated_at = ?
    WHERE id = ? AND status = 'PROCESSING' AND lease_owner = ?
    RETURNING attempts
  `).bind(new Date().toISOString(), rowId, owner).first<{ attempts: number }>();
  return row?.attempts ?? null;
}

async function invokeSender(
  sender: ProcessOperationalAlertOutboxOptions["sender"],
  message: OutboxMessage,
  destination: string,
): Promise<void> {
  let response: unknown;
  if (typeof sender === "function") {
    response = await sender(message, destination);
  } else if (sender.sendAlert) {
    response = await sender.sendAlert(message, destination);
  } else if (sender.sendMessage) {
    response = await sender.sendMessage(destination, formatOperationalAlertMessage(message));
  } else {
    throw new TypeError("Telegram sender must implement sendAlert or sendMessage");
  }
  // Telegram clients commonly resolve with `{ ok: false }` for an API-level
  // failure instead of rejecting. Treat that as a failed send so the outbox
  // cannot advance delivery timestamps without confirmed sender success.
  assertTokenFreeSenderSuccess(response);
}

async function recordFailure(
  db: D1Database,
  row: OperationalAlertOutboxRow,
  owner: string,
  attempts: number,
  error: unknown,
  now: Date,
  options: ProcessOperationalAlertOutboxOptions,
): Promise<"retried" | "failed" | null> {
  const maxAttempts = positive(options.maxAttempts, DEFAULT_MAX_ATTEMPTS);
  const terminal = attempts >= maxAttempts;
  const nextAttemptAt = terminal ? null : new Date(now.getTime() + calculateRetryDelay(
    attempts, positive(options.retryBaseMs, DEFAULT_RETRY_BASE_MS),
    Math.max(positive(options.retryBaseMs, DEFAULT_RETRY_BASE_MS), positive(options.retryMaxMs, DEFAULT_RETRY_MAX_MS)),
  )).toISOString();
  const result = await db.prepare(`
    UPDATE ${OPERATIONAL_ALERT_OUTBOX_TABLE}
    SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ?,
      lease_owner = NULL, lease_until = NULL, updated_at = ?
    WHERE id = ? AND status = 'PROCESSING' AND lease_owner = ?
  `).bind(terminal ? "FAILED" : "PENDING", attempts, nextAttemptAt, safeError(error), now.toISOString(), row.id, owner).run();
  return Number(result.meta.changes ?? 0) === 1 ? (terminal ? "failed" : "retried") : null;
}

/** Process due work. A normal sender return is the delivery confirmation. */
export async function processOperationalAlertOutbox(
  db: D1Database,
  options: ProcessOperationalAlertOutboxOptions,
): Promise<ProcessOperationalAlertOutboxResult> {
  if (options.externalDeliveryEnabled === false) {
    return { processed: 0, sent: 0, retried: 0, failed: 0, deferred: 0, leaseLost: 0 };
  }
  if (!options.destination) throw new TypeError("destination is required");
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const batchSize = Math.min(MAX_BATCH_SIZE, Math.max(1, Math.floor(options.batchSize ?? 25)));
  const leaseSeconds = positive(options.leaseSeconds, DEFAULT_LEASE_SECONDS);
  const rows = await db.prepare(`
    SELECT * FROM ${OPERATIONAL_ALERT_OUTBOX_TABLE}
    WHERE (status = 'PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
       OR (status = 'PROCESSING' AND (lease_until IS NULL OR lease_until <= ?))
    ORDER BY id ASC LIMIT ?
  `).bind(nowIso, nowIso, batchSize).all<OperationalAlertOutboxRow>();
  const result: ProcessOperationalAlertOutboxResult = { processed: 0, sent: 0, retried: 0, failed: 0, deferred: 0, leaseLost: 0 };
  for (const row of rows.results) {
    const owner = crypto.randomUUID();
    const leaseUntil = new Date(now.getTime() + leaseSeconds * 1_000).toISOString();
    const claimed = await claimRow(db, row, nowIso, owner, leaseUntil);
    if (!claimed) continue;
    result.processed += 1;
    let attempts: number | null = null;
    try {
      const message = messageFromRow(claimed);
      attempts = await beginAttempt(db, claimed.id, owner);
      if (attempts === null) {
        result.leaseLost += 1;
        continue;
      }
      await invokeSender(options.sender, message, options.destination);
      const deliveredAt = new Date().toISOString();
      // Retain the owner while marking SENT. The conditional state update can
      // therefore prove that this worker still owns the successful send.
      const completion = await db.batch([
        db.prepare(`
          UPDATE ${OPERATIONAL_ALERT_OUTBOX_TABLE}
          SET status = 'SENT', delivered_at = ?, next_attempt_at = NULL,
            last_error = NULL, updated_at = ?
          WHERE id = ? AND status = 'PROCESSING' AND lease_owner = ?
        `).bind(deliveredAt, deliveredAt, claimed.id, owner),
        prepareMarkAlertDelivered(db, claimed.dedupe_key, deliveredAt),
        db.prepare(`
          UPDATE ${OPERATIONAL_ALERT_OUTBOX_TABLE}
          SET lease_owner = NULL, lease_until = NULL, updated_at = ?
          WHERE id = ? AND status = 'SENT' AND lease_owner = ?
        `).bind(deliveredAt, claimed.id, owner),
      ]);
      if (Number(completion[0]?.meta.changes ?? 0) !== 1
        || Number(completion[1]?.meta.changes ?? 0) !== 1
        || Number(completion[2]?.meta.changes ?? 0) !== 1) {
        result.leaseLost += 1;
        continue;
      }
      result.sent += 1;
    } catch (error) {
      attempts ??= await beginAttempt(db, claimed.id, owner);
      if (attempts === null) {
        result.leaseLost += 1;
        continue;
      }
      const outcome = await recordFailure(db, claimed, owner, attempts, error, now, options);
      if (outcome === null) result.leaseLost += 1;
      else result[outcome] += 1;
    }
  }
  return result;
}

export const processTelegramAlertOutbox = processOperationalAlertOutbox;
export const retryDelayMs = calculateRetryDelay;

/** Narrow helper used by tests and adapters that need to inspect persisted work. */
export async function listOperationalAlertOutbox(
  db: D1Database,
  options: { status?: OperationalAlertOutboxRow["status"]; limit?: number } = {},
): Promise<OperationalAlertOutboxRow[]> {
  const limit = Math.min(MAX_BATCH_SIZE, Math.max(1, Math.floor(options.limit ?? 100)));
  const result = options.status
    ? await db.prepare(`SELECT * FROM ${OPERATIONAL_ALERT_OUTBOX_TABLE} WHERE status = ? ORDER BY id ASC LIMIT ?`).bind(options.status, limit).all<OperationalAlertOutboxRow>()
    : await db.prepare(`SELECT * FROM ${OPERATIONAL_ALERT_OUTBOX_TABLE} ORDER BY id ASC LIMIT ?`).bind(limit).all<OperationalAlertOutboxRow>();
  return result.results;
}

export { OPERATIONAL_ALERT_STATE_TABLE };
