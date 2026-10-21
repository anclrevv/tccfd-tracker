/**
 * Browser-side guard for the independently collected New Taipei resource map.
 * These bounds mirror the server contract, but the client still verifies the
 * observation timestamp so an already-open map cannot retain expired markers.
 */
export const NWT_RESOURCE_FRESH_TTL_MS = 5 * 60_000;
export const NWT_RESOURCE_STALE_TTL_MS = 30 * 60_000;
export const NWT_RESOURCE_POLL_INTERVAL_MS = 5 * 60_000;

export type NwtResourceFreshness = "fresh" | "stale" | "expired";

export function nwtResourceFreshness(
  observedAt: unknown,
  declaredStale: unknown,
  now = Date.now(),
): NwtResourceFreshness {
  if (typeof observedAt !== "string") return "expired";
  const observedAtMs = Date.parse(observedAt);
  if (!Number.isFinite(observedAtMs)) return "expired";
  const ageMs = Math.max(0, now - observedAtMs);
  if (ageMs > NWT_RESOURCE_STALE_TTL_MS) return "expired";
  if (declaredStale === true || ageMs > NWT_RESOURCE_FRESH_TTL_MS) return "stale";
  return "fresh";
}

export function shouldPollNwtResources(lastAttemptAt: number, now = Date.now()): boolean {
  return !Number.isFinite(lastAttemptAt) || lastAttemptAt <= 0 || now - lastAttemptAt >= NWT_RESOURCE_POLL_INTERVAL_MS;
}

/** Count visible tasks, not hospital markers or formal incident cases. */
export function nwtResourceTaskCount(
  snapshot: { observed_at: string; stale: boolean; hospitals: readonly { tasks: readonly unknown[] }[] } | null,
  now = Date.now(),
): number | null {
  if (!snapshot || nwtResourceFreshness(snapshot.observed_at, snapshot.stale, now) === "expired" ||
      !Array.isArray(snapshot.hospitals)) return null;
  return snapshot.hospitals.reduce((count, hospital) =>
    count + (hospital && Array.isArray(hospital.tasks) ? hospital.tasks.length : 0), 0);
}

/** Schedule the next freshness boundary, not a periodic approximation of it. */
export function nwtFreshnessDelay(observedAt: string, declaredStale: boolean, now = Date.now()): number {
  const timestamp = Date.parse(observedAt);
  if (!Number.isFinite(timestamp)) return 0;
  const age = Math.max(0, now - timestamp);
  if (age > NWT_RESOURCE_STALE_TTL_MS) return 0;
  const boundary = declaredStale || age > NWT_RESOURCE_FRESH_TTL_MS
    ? NWT_RESOURCE_STALE_TTL_MS : NWT_RESOURCE_FRESH_TTL_MS;
  return Math.max(1, timestamp + boundary + 1 - now);
}

/** A small self-contained browser copy; the dashboard script is intentionally shipped without module imports. */
export const NWT_RESOURCE_PRESENTATION_JS = `
  const NWT_RESOURCE_FRESH_TTL_MS = ${NWT_RESOURCE_FRESH_TTL_MS};
  const NWT_RESOURCE_STALE_TTL_MS = ${NWT_RESOURCE_STALE_TTL_MS};
  const NWT_RESOURCE_POLL_INTERVAL_MS = ${NWT_RESOURCE_POLL_INTERVAL_MS};
  function nwtResourceFreshness(observedAt,declaredStale,now = Date.now()) {
    if (typeof observedAt !== "string") return "expired";
    const observedAtMs = Date.parse(observedAt);
    if (!Number.isFinite(observedAtMs)) return "expired";
    const ageMs = Math.max(0,now - observedAtMs);
    if (ageMs > NWT_RESOURCE_STALE_TTL_MS) return "expired";
    if (declaredStale === true || ageMs > NWT_RESOURCE_FRESH_TTL_MS) return "stale";
    return "fresh";
  }
  function shouldPollNwtResources(lastAttemptAt,now = Date.now()) {
    return !Number.isFinite(lastAttemptAt) || lastAttemptAt <= 0 || now - lastAttemptAt >= NWT_RESOURCE_POLL_INTERVAL_MS;
  }
  function nwtResourceTaskCount(snapshot,now = Date.now()) {
    if (!snapshot || nwtResourceFreshness(snapshot.observed_at,snapshot.stale,now) === "expired" ||
        !Array.isArray(snapshot.hospitals)) return null;
    return snapshot.hospitals.reduce((count,hospital) =>
      count + (hospital && Array.isArray(hospital.tasks) ? hospital.tasks.length : 0),0);
  }
  function nwtFreshnessDelay(observedAt,declaredStale,now = Date.now()) {
    const timestamp = Date.parse(observedAt);
    if (!Number.isFinite(timestamp)) return 0;
    const age = Math.max(0,now - timestamp);
    if (age > NWT_RESOURCE_STALE_TTL_MS) return 0;
    const boundary = declaredStale || age > NWT_RESOURCE_FRESH_TTL_MS ? NWT_RESOURCE_STALE_TTL_MS : NWT_RESOURCE_FRESH_TTL_MS;
    return Math.max(1,timestamp + boundary + 1 - now);
  }
`;
