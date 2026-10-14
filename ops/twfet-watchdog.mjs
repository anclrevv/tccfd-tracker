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
  lastNotificationAt: null, recoveryPending: false, attempt: 0, consecutiveFailures: 0,
  failureQualified: false, nextRetryAt: null });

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

/**
 * Build a read-only heartbeat adapter for a protected HTTP endpoint.  The
 * fetch implementation and headers are injected so a Pi runner can provide
 * its credential mechanism without putting credentials in this module.
 */
export function createHttpHeartbeatAdapter({ url, fetchImpl = globalThis.fetch, headers = {}, timeoutMs = 10_000 } = {}) {
  if (typeof url !== "string" || !url) throw new TypeError("heartbeat url is required");
  if (typeof fetchImpl !== "function") throw new TypeError("fetch implementation is required");
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError("timeoutMs must be positive");
  return {
    async read() {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(url, { method: "GET", headers, signal: controller.signal });
        const responseStatus = Number(response?.status ?? 0);
        // The heartbeat intentionally uses 503 for a truthful stale result.
        // Preserve that result instead of treating the HTTP status as a
        // transport failure.  Authentication failures remain errors so they
        // continue to classify as AUTH_FAILED below.
        if (responseStatus === 401 || responseStatus === 403) {
          const error = new Error("heartbeat request failed");
          error.code = "AUTH_FAILED";
          error.status = responseStatus;
          throw error;
        }
        const readPayload = async () => {
          const text = await response.text();
          if (text.length > 65_536) throw new Error("heartbeat response too large");
          return JSON.parse(text);
        };
        if (!response?.ok) {
          if (responseStatus === 503) {
            try {
              const payload = await readPayload();
              if (payload?.healthy === false && payload?.stale === true) return { healthy: false, stale: true };
            } catch (error) {
              if (error?.name === "AbortError") throw error;
              // Keep the existing non-OK classification for malformed or
              // oversized 503 responses.
            }
          }
          const error = new Error("heartbeat request failed");
          error.code = "FETCH_FAILED";
          error.status = responseStatus;
          throw error;
        }
        let payload;
        try {
          payload = await readPayload();
        } catch {
          const error = new Error("invalid heartbeat response");
          error.code = "WATCHDOG_ERROR";
          throw error;
        }
        return { healthy: payload?.healthy === true, stale: payload?.stale === true };
      } catch (error) {
        if (error?.name === "AbortError") {
          const timeoutError = new Error("heartbeat request timed out");
          timeoutError.code = "ETIMEDOUT";
          throw timeoutError;
        }
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

/**
 * Build a protected adapter using the Cloudflare Access assertion header.
 * `jwtProvider` is called for every probe so a caller can rotate short-lived
 * assertions; this module never reads or logs a token and never sends a cookie.
 */
export function createCloudflareAccessHeartbeatAdapter({ url, jwtProvider, fetchImpl = globalThis.fetch,
  headers = {}, timeoutMs = 10_000 } = {}) {
  if (typeof jwtProvider !== "function") throw new TypeError("jwtProvider is required");
  const base = createHttpHeartbeatAdapter({ url, fetchImpl, headers, timeoutMs });
  return {
    async read() {
      let token;
      try {
        token = await jwtProvider();
      } catch {
        const error = new Error("Access token unavailable");
        error.code = "AUTH_FAILED";
        throw error;
      }
      if (typeof token !== "string" || !token) {
        const error = new Error("Access token unavailable");
        error.code = "AUTH_FAILED";
        throw error;
      }
      const protectedHeaders = { ...headers, "CF-Access-JWT-Assertion": token };
      const protectedAdapter = createHttpHeartbeatAdapter({ url, fetchImpl, headers: protectedHeaders, timeoutMs });
      return protectedAdapter.read();
    },
  };
}

function notificationAllowed(previous, nowMs, cooldownMs) {
  if (!previous.lastNotificationAt) return true;
  const last = Date.parse(previous.lastNotificationAt);
  return !Number.isFinite(last) || nowMs - last >= cooldownMs;
}

function positiveInteger(value, fallback, label) {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < 1) throw new RangeError(`${label} must be a positive integer`);
  return resolved;
}

function nonNegativeNumber(value, fallback, label) {
  const resolved = value ?? fallback;
  if (!Number.isFinite(resolved) || resolved < 0) throw new RangeError(`${label} must be a non-negative number`);
  return resolved;
}

/**
 * Run one probe. `heartbeat.read()` must be a read-only adapter and return
 * `{ healthy: true }` or `{ healthy: false, stale: true }`.
 */
export async function runWatchdog({ heartbeat, statePath, now = new Date(), cooldownMs = 15 * 60_000,
  retryBaseMs = 30_000, failureThreshold = 2 } = {}) {
  if (!heartbeat || typeof heartbeat.read !== "function") throw new TypeError("heartbeat.read adapter is required");
  const threshold = positiveInteger(failureThreshold, 2, "failureThreshold");
  const cooldown = nonNegativeNumber(cooldownMs, 15 * 60_000, "cooldownMs");
  const retryBase = nonNegativeNumber(retryBaseMs, 30_000, "retryBaseMs");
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
  const actionable = status !== WATCHDOG_STATUS.HEALTHY;
  const consecutiveFailures = actionable ? (Number.isInteger(previous.consecutiveFailures)
    ? previous.consecutiveFailures : (Number.isInteger(previous.attempt) ? previous.attempt : 0)) + 1 : 0;
  const thresholdReached = actionable && consecutiveFailures >= threshold;
  const retryDue = actionable && Boolean(previous.nextRetryAt) && nowMs >= Date.parse(previous.nextRetryAt);
  // A first failure establishes state only.  It is deliberately not an alert;
  // the same condition must be observed `failureThreshold` times first.
  const activeNotification = actionable && (thresholdReached && !previous.failureQualified
    ? true : previous.failureQualified && (changed || retryDue));
  const recoveryCandidate = !actionable && (previous.failureQualified || previous.recoveryPending);
  const recoveryDue = recoveryCandidate && (!previous.lastNotificationAt || notificationAllowed(previous, nowMs, cooldown));
  const notify = (activeNotification || recoveryDue) && notificationAllowed(previous, nowMs, cooldown);
  const recovered = recoveryCandidate;
  const attempt = actionable ? consecutiveFailures : 0;
  const nextRetryAt = actionable
    ? new Date(nowMs + Math.min(30 * 60_000, retryBase * 2 ** Math.max(0, attempt - 1))).toISOString() : null;
  const failureQualified = actionable ? (previous.failureQualified || thresholdReached) : false;
  const state = { status, firstSeenAt: actionable ? (changed || !previous.firstSeenAt ? observedAt : previous.firstSeenAt) : null,
    lastSeenAt: observedAt, lastNotificationAt: notify ? observedAt : previous.lastNotificationAt,
    recoveryPending: recoveryCandidate && !notify,
    attempt, consecutiveFailures, failureQualified, nextRetryAt };
  await writeWatchdogState(statePath, state);
  return { status, healthy: status === WATCHDOG_STATUS.HEALTHY, changed, recovered, notify, detail, state, readOnly: true };
}

export const evaluateHeartbeat = runWatchdog;

/** One-shot standalone runner used by a Pi timer or a focused node test. */
export async function runWatchdogOnce({ url, statePath, headers = {}, fetchImpl, jwtProvider, ...options } = {}) {
  const heartbeat = typeof jwtProvider === "function"
    ? createCloudflareAccessHeartbeatAdapter({ url, headers, fetchImpl, jwtProvider, timeoutMs: options.timeoutMs })
    : createHttpHeartbeatAdapter({ url, headers, fetchImpl, timeoutMs: options.timeoutMs });
  return runWatchdog({ ...options, heartbeat, statePath });
}

export const runStandaloneWatchdog = runWatchdogOnce;

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.TWFET_HEARTBEAT_URL;
  const accessToken = process.env.TWFET_ACCESS_JWT;
  if (!url || !accessToken) {
    console.error("Set TWFET_HEARTBEAT_URL and a short-lived TWFET_ACCESS_JWT before invoking this protected read-only runner.");
    process.exitCode = 2;
  } else {
    const statePath = process.env.TWFET_WATCHDOG_STATE ?? path.join(process.cwd(), "twfet-watchdog-state.json");
    runWatchdogOnce({ url, statePath, jwtProvider: () => accessToken }).then((result) => {
      process.stdout.write(`${JSON.stringify({ status: result.status, notify: result.notify, healthy: result.healthy })}\n`);
      process.exitCode = result.healthy ? 0 : 1;
    }).catch(() => { process.exitCode = 1; });
  }
}
