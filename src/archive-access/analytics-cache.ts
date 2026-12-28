import type { AppConfig } from "../config";
import { taipeiDate } from "../api/date";
import { parsePublicScope } from "../api/public-scope";
import { statsAnalytics } from "../api/stats";

const TTL_SECONDS = 60;

// Only after the archive session check. The aggregate contains no user-specific
// data, notes or credentials. This named cache is separate from public routes.
export async function archiveAnalytics(
  request: Request, db: D1Database, config: AppConfig, authMode: string, now = new Date(),
): Promise<Response> {
  const scope = parsePublicScope(request, config);
  if (scope instanceof Response) return scope;
  const url = new URL(request.url);
  const days = url.searchParams.get("days") ?? "30";
  const load = () => statsAnalytics(request, db, now, config);
  if (!["7", "30", "90"].includes(days)) return load();

  const key = new URL("/_internal/analytics-v1", url.origin);
  key.search = new URLSearchParams({
    env: config.environment, mode: authMode, date: taipeiDate(now), days,
    sources: config.publicSourceIds.join(","), source: scope.sourceId ?? "",
    jurisdiction: scope.jurisdiction ?? "",
  }).toString();
  let cache: Cache;
  try {
    cache = await caches.open("archive-analytics-v1");
    const hit = await cache.match(key.href);
    if (hit?.status === 200 && Number(hit.headers.get("X-Aggregate-Until")) > now.getTime()) {
      return new Response(hit.body, {headers:{"Content-Type":"application/json; charset=utf-8",
        "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff"}});
    }
  } catch { return load(); }

  const response = await load();
  if (response.status === 200 && !response.headers.has("Set-Cookie")) {
    try {
      await cache.put(key.href, new Response(response.clone().body, {headers:{
        "Content-Type":"application/json", "Cache-Control":"max-age=" + TTL_SECONDS,
        "X-Aggregate-Until": String(now.getTime() + TTL_SECONDS * 1000),
      }}));
    } catch { /* Cache availability must not control access to a valid report. */ }
  }
  return response;
}
