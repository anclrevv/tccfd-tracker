export type PublicCacheProfile =
  | "cases"
  | "case-detail"
  | "metadata"
  | "compact-health"
  | "stats-summary"
  | "stats-daily"
  | "stats-analytics"
  | "resource-snapshot";

const NO_STORE = "no-store";

const PUBLIC_CACHE_CONTROL: Readonly<Record<PublicCacheProfile, string>> = Object.freeze({
  cases: "public, max-age=10, stale-while-revalidate=20",
  "case-detail": "public, max-age=10",
  metadata: "public, max-age=3600",
  "compact-health": "public, max-age=10, stale-while-revalidate=20",
  "stats-summary": "public, max-age=30, stale-while-revalidate=60",
  "stats-daily": "public, max-age=60, stale-while-revalidate=120",
  "stats-analytics": "public, max-age=120, stale-while-revalidate=300",
  "resource-snapshot": "public, max-age=60",
});

const CREDENTIAL_HEADERS = ["authorization", "cookie", "cf-access-jwt-assertion", "x-api-key"] as const;

/**
 * Public caching is deliberately opt-in. Credential-bearing requests and
 * responses backed by mutable/expired snapshots must never enter a shared
 * cache. Query strings (including filters and cursors) remain part of the
 * cache key; callers must pass cacheable=false if a response can span live
 * snapshot versions.
 */
export function publicCachePolicy(
  request: Request,
  profile: PublicCacheProfile,
  cacheable = true,
): string {
  if (!cacheable || (request.method !== "GET" && request.method !== "HEAD")) return NO_STORE;
  if (CREDENTIAL_HEADERS.some((header) => request.headers.has(header))) return NO_STORE;
  return PUBLIC_CACHE_CONTROL[profile];
}

export const noStoreCachePolicy = NO_STORE;
