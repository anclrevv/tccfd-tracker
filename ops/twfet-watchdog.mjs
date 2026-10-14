/*
 * Independent, read-only watchdog for a protected heartbeat endpoint.
 * The heartbeat adapter is injected by the caller; this file never contains
 * credentials, public monitoring data, or a mutating command.
 */
import fs from "node:fs/promises";
import path from "node:path";

export const WATCHDOG_STATUS = Object.freeze({
  HEALTHY: "HEALTHY",
  MONITORING_STALE: "MONITORING_STALE",
  NETWORK_UNAVAILABLE: "NETWORK_UNAVAILABLE",
  AUTH_FAILED: "AUTH_FAILED",
  WATCHDOG_ERROR: "WATCHDOG_ERROR",
});

const DEFAULT_STATE = Object.freeze({ status: "HEALTHY", firstSeenAt: null, lastSeenAt: null,
  lastNotificationAt: null, recoveryPending: false, attempt: 0 });

function iso(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError("invalid timestamp");
  return date.toISOString();
}

export function classifyHeartbeatError(error) {
  const code = String(error?.code ?? error?.name ?? "").toUpperCase();
  const status = Number(error?.status ?? error?.statusCode);
  if (code.includes("AUTH") || code === "UNAUTHORIZED" || status === 401 || status === 403) return WATCHDOG_STATUS.AUTH_FAILED;
  if (code.includes("TIMEOUT") || code.includes("TIMEDOUT") || code.includes("NETWORK") || code.includes("ECONN") || code.includes("ENET") || code === "FETCH_FAILED") return WATCHDOG_STATUS.NETWORK_UNAVAILABLE;
  return WATCHDOG_STATUS.WATCHDOG_ERROR;
}

export async function readWatchdogState(statePath) {
  if (!statePath) return { ...DEFAULT_STATE };
  try {
    const parsed = JSON.parse(await fs.readFile(statePath, "utf8"));
    return { ...DEFAULT_STATE, ...(parsed && typeof parsed === "object" ? parsed : {}) };
  } catch (error) {
    if (error?.code === "ENOENT") return { ...DEFAULT_STATE };
    throw error;
  }
}

export async function writeWatchdogState(statePath, state) {
  if (!statePath) return;
  const directory = path.dirname(statePath);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = `${statePath}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  await fs.rename(temporary, statePath);
}

function notificationAllowed(previous, nowMs, cooldownMs) {
  if (!previous.lastNotificationAt) return true;
  const last = Date.parse(previous.lastNotificationAt);
  return !Number.isFinite(last) || nowMs - last >= cooldownMs;
}

/**
 * Run one probe. `heartbeat.read()` must be a read-only adapter and return
 * `{ healthy: true }` or `{ healthy: false, stale: true }`.
 */
export async function runWatchdog({ heartbeat, statePath, now = new Date(), cooldownMs = 15 * 60_000, retryBaseMs = 30_000 } = {}) {
  if (!heartbeat || typeof heartbeat.read !== "function") throw new TypeError("heartbeat.read adapter is required");
  const observedAt = iso(now);
  const nowMs = Date.parse(observedAt);
  const previous = await readWatchdogState(statePath);
  let status = WATCHDOG_STATUS.HEALTHY;
  let detail = null;
  try {
    const result = await heartbeat.read();
    if (!result || result.healthy !== true) status = result?.stale === true ? WATCHDOG_STATUS.MONITORING_STALE : WATCHDOG_STATUS.WATCHDOG_ERROR;
    detail = result?.detail ?? null;
  } catch (error) {
    status = classifyHeartbeatError(error);
    detail = status === WATCHDOG_STATUS.AUTH_FAILED ? "authentication failed" : status;
  }
  const changed = status !== previous.status;
  const recovered = status === WATCHDOG_STATUS.HEALTHY && previous.status !== WATCHDOG_STATUS.HEALTHY;
  const actionable = status !== WATCHDOG_STATUS.HEALTHY;
  const retryDue = actionable && previous.nextRetryAt && nowMs >= Date.parse(previous.nextRetryAt);
  const notify = (changed || recovered || retryDue) && notificationAllowed(previous, nowMs, cooldownMs);
  const attempt = actionable ? previous.attempt + 1 : 0;
  const nextRetryAt = actionable ? new Date(nowMs + Math.min(30 * 60_000, retryBaseMs * 2 ** Math.max(0, attempt - 1))).toISOString() : null;
  const state = { status, firstSeenAt: changed || !previous.firstSeenAt ? observedAt : previous.firstSeenAt,
    lastSeenAt: observedAt, lastNotificationAt: notify ? observedAt : previous.lastNotificationAt,
    recoveryPending: recovered && !notify, attempt, nextRetryAt };
  await writeWatchdogState(statePath, state);
  return { status, healthy: status === WATCHDOG_STATUS.HEALTHY, changed, recovered, notify, detail, state, readOnly: true };
}

export const evaluateHeartbeat = runWatchdog;

if (import.meta.url === `file://${process.argv[1]}`) {
  console.error("twfet-watchdog is an adapter library; provide a read-only heartbeat adapter from a runner.");
  process.exitCode = 2;
}
