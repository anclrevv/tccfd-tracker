/**
 * Delivery boundary for operational alerts.
 *
 * This module only shapes an outbox plan. It never opens a network connection
 * and external delivery is disabled unless a caller explicitly opts in (the
 * default remains false). The input is intentionally structural so it can be
 * fed from the existing monitoring policy without importing its persistence.
 */

export type DeliveryAlertState = "ACTIVE" | "RECOVERED";
export type DeliverySeverity = "INFO" | "WARNING" | "CRITICAL" | "RECOVERED" | string;

export interface DeliveryAlert {
  key?: string;
  dedupeKey: string;
  kind: string;
  state: DeliveryAlertState;
  severity: DeliverySeverity;
  sourceId?: string | null;
  summary: string;
  observedAt: string;
  reasons?: readonly string[];
  suppressed?: boolean;
  deduplicated?: boolean;
  [key: string]: unknown;
}

export interface AlertDeliveryStateEntry {
  key: string;
  state: DeliveryAlertState;
  firstSeenAt: string;
  lastSeenAt: string;
  lastDeliveredAt?: string | null;
  baselineEstablished?: boolean;
}

export interface AlertDeliveryState {
  entries?: readonly AlertDeliveryStateEntry[] | Record<string, AlertDeliveryStateEntry>;
}

export interface OutboxMessage {
  idempotencyKey: string;
  dedupeKey: string;
  kind: string;
  state: DeliveryAlertState;
  severity: DeliverySeverity;
  summary: string;
  sourceId: string | null;
  observedAt: string;
  payload: Readonly<Record<string, unknown>>;
  attempts: number;
  nextAttemptAt: string;
}

export interface DeliveryPlanOptions {
  now?: string | Date;
  cooldownMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  attempt?: number;
  externalDeliveryEnabled?: boolean;
  /** Existing active alerts are established as a baseline and not sent. */
  bootstrap?: boolean;
}

export interface DeliveryPlan {
  outbox: readonly OutboxMessage[];
  state: AlertDeliveryState;
  externalDeliveryEnabled: false;
  suppressedCount: number;
  bootstrappedCount: number;
  cooldownCount: number;
}

function iso(value: string | Date | undefined): string {
  const date = value === undefined ? new Date() : value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError("now must be a valid timestamp");
  return date.toISOString();
}

function entriesOf(state: AlertDeliveryState | null | undefined): Map<string, AlertDeliveryStateEntry> {
  const entries = state?.entries;
  if (!entries) return new Map();
  const list = Array.isArray(entries) ? entries : Object.values(entries);
  return new Map(list.filter((entry) => entry?.key).map((entry) => [entry.key, { ...entry }]));
}

/** Stable, opaque-free idempotency key. It contains no token or payload body. */
export function alertIdempotencyKey(alert: Pick<DeliveryAlert, "dedupeKey" | "state" | "observedAt">): string {
  return `ops-alert:${alert.dedupeKey}:${alert.state}:${iso(alert.observedAt)}`;
}

export function calculateRetryDelay(attempt = 0, baseMs = 30_000, maxMs = 30 * 60_000): number {
  const base = Math.max(1, baseMs);
  return Math.min(Math.max(base, maxMs), base * 2 ** Math.max(0, attempt));
}

/** Explicitly whitelisted payload; arbitrary input fields never cross delivery. */
export function shapeAlertPayload(alert: DeliveryAlert): Readonly<Record<string, unknown>> {
  return Object.freeze({
    kind: alert.kind,
    state: alert.state,
    severity: alert.severity,
    sourceId: alert.sourceId ?? null,
    summary: alert.summary,
    observedAt: iso(alert.observedAt),
    reasons: [...(alert.reasons ?? [])],
  });
}

/** Build a mocked-outbox plan. Network delivery is deliberately impossible here. */
export function planAlertDelivery(
  alerts: readonly DeliveryAlert[],
  previous: AlertDeliveryState | null = null,
  options: DeliveryPlanOptions = {},
): DeliveryPlan {
  const now = iso(options.now);
  const nowMs = Date.parse(now);
  const cooldownMs = Math.max(0, options.cooldownMs ?? 15 * 60_000);
  const retryBaseMs = Math.max(1, options.retryBaseMs ?? 30_000);
  const retryMaxMs = Math.max(retryBaseMs, options.retryMaxMs ?? 30 * 60_000);
  const state = entriesOf(previous);
  const outbox: OutboxMessage[] = [];
  let suppressedCount = 0;
  let bootstrappedCount = 0;
  let cooldownCount = 0;
  for (const alert of alerts) {
    if (!alert.dedupeKey || !alert.kind || !alert.summary) throw new TypeError("alert requires dedupeKey, kind, and summary");
    const previousEntry = state.get(alert.dedupeKey);
    const observedAt = iso(alert.observedAt);
    // Monitoring inputs can arrive late. Never let an older observation roll
    // a durable episode backwards or generate a recovery for a newer state.
    if (previousEntry && Date.parse(observedAt) < Date.parse(previousEntry.lastSeenAt)) continue;
    const firstSeenAt = previousEntry?.state === "ACTIVE" ? previousEntry.firstSeenAt : observedAt;
    const entry: AlertDeliveryStateEntry = {
      key: alert.dedupeKey, state: alert.state, firstSeenAt, lastSeenAt: observedAt,
      lastDeliveredAt: previousEntry?.lastDeliveredAt ?? null,
      baselineEstablished: alert.state === "RECOVERED"
        ? false
        : previousEntry?.state === "RECOVERED"
          ? false
          : previousEntry?.baselineEstablished ?? false,
    };
    state.set(alert.dedupeKey, entry);
    if (alert.suppressed || alert.deduplicated) { suppressedCount++; continue; }
    if (options.bootstrap !== false && !previousEntry && alert.state === "ACTIVE") {
      entry.baselineEstablished = true; bootstrappedCount++; continue;
    }
    if (alert.state === "ACTIVE" && previousEntry?.state === "ACTIVE" && previousEntry.baselineEstablished) {
      bootstrappedCount++;
      continue;
    }
    const lastDelivered = previousEntry?.lastDeliveredAt ? Date.parse(previousEntry.lastDeliveredAt) : NaN;
    if (alert.state === "ACTIVE" && previousEntry?.state === "ACTIVE"
      && Number.isFinite(lastDelivered) && nowMs - lastDelivered < cooldownMs) {
      cooldownCount++; continue;
    }
    const attempt = Math.max(0, options.attempt ?? 0);
    const delay = calculateRetryDelay(attempt, retryBaseMs, retryMaxMs);
    outbox.push({ idempotencyKey: alertIdempotencyKey(alert), dedupeKey: alert.dedupeKey,
      kind: alert.kind, state: alert.state, severity: alert.severity, summary: alert.summary,
      sourceId: alert.sourceId ?? null, observedAt: iso(alert.observedAt), payload: shapeAlertPayload(alert),
      attempts: attempt, nextAttemptAt: new Date(nowMs + delay).toISOString() });
    // Enqueueing is not delivery.  A sender must update lastDeliveredAt only
    // after Telegram has confirmed the request.  Keeping this value unchanged
    // also means a failed send cannot accidentally start a cooldown window.
  }
  return { outbox, state: { entries: Object.fromEntries(state) }, externalDeliveryEnabled: false,
    suppressedCount, bootstrappedCount, cooldownCount };
}

export const buildAlertDeliveryPlan = planAlertDelivery;
export const createMockedOutbox = planAlertDelivery;
