import type { AppConfig } from "../config";
import { getCase, listCaseEvents, listCases } from "./cases";
import { errorResponse } from "./common";
import { health, systemStatus } from "./health";
import { statsAnalytics, statsDaily, statsSummary } from "./stats";
import { apiMetadata } from "./meta";
import { routeNwtResources } from "../resources/new-taipei";
import { getLiveHistoryVersion, listLiveHistory } from "./live-history";
import { compactHealth } from "./compact-health";

export async function routeApi(request: Request, db: D1Database, config: AppConfig): Promise<Response> {
  const nwtResources = await routeNwtResources(request, config.nwtResourceMapEnabled, fetch, db);
  if (nwtResources) return nwtResources;
  if (request.method !== "GET") return errorResponse(405, "METHOD_NOT_ALLOWED", "Only GET is supported");
  const path = new URL(request.url).pathname;
  if (path === "/health") return health(db, config);
  if (path === "/api/v1/health/compact") return compactHealth(request, db, config);
  if (path === "/api/v1/meta" || path === "/api/v1/sources") return apiMetadata(config);
  if (path === "/api/v1/cases") return listCases(request, db, config);
  if (path === "/api/v1/cases/live-history") return listLiveHistory(request, db, config);
  const liveHistoryMatch = /^\/api\/v1\/cases\/live-history\/([^/]+)$/u.exec(path);
  if (liveHistoryMatch?.[1]) return getLiveHistoryVersion(request, db, config, liveHistoryMatch[1]);
  if (path === "/api/v1/stats/summary") return statsSummary(request, db, undefined, config);
  if (path === "/api/v1/stats/daily") return statsDaily(request, db, config);
  if (path === "/api/v1/stats/analytics") return statsAnalytics(request, db, new Date(), config);
  if (path === "/api/v1/system/status") return systemStatus(db, config);

  const eventsMatch = /^\/api\/v1\/cases\/([^/]+)\/events$/u.exec(path);
  if (eventsMatch?.[1]) return listCaseEvents(decodeURIComponent(eventsMatch[1]), db, config);
  const caseMatch = /^\/api\/v1\/cases\/([^/]+)$/u.exec(path);
  if (caseMatch?.[1]) return getCase(decodeURIComponent(caseMatch[1]), db, config);
  return errorResponse(404, "NOT_FOUND", "Endpoint not found");
}
