import type { AppConfig } from "../config";
import { sourceByJurisdiction, sourceDefinition } from "../sources/registry";
import { publicCachePolicy } from "./cache-policy";
import { API_ATTRIBUTION, errorResponse, jsonResponse } from "./common";
import { taipeiDate, taipeiDayRange, type TaipeiDayRange } from "./date";
import { parsePublicScope } from "./public-scope";

interface DailyAggregateRow { total: number; returned: number; archived: number }
interface ActiveAggregateRow { active: number; current_dispatch: number }
interface GroupRow { label: string | null; count: number; jurisdiction_code?: string | null }
interface SourceReliabilityRow {
  source_id: string;
  total_runs: number;
  completed_runs: number;
  failed_runs: number;
  parser_failures: number;
  last_run_at: string;
  completed_row_sum: number;
  completed_row_count: number;
}
interface Scope { sourceId: string | null; jurisdiction: string | null; nationwide: boolean }
const ANALYTICS_PERIODS = new Set([7, 30, 90]);

function parseScope(request: Request, config: Pick<AppConfig, "publicSourceIds">): Scope | Response {
  return parsePublicScope(request, config);
}

function scopeSql(scope: Scope, config: Pick<AppConfig, "publicSourceIds">, alias = ""): { sql: string; bindings: string[] } {
  const prefix = alias ? `${alias}.` : "";
  const trackedSources = config.publicSourceIds.filter((id) => sourceDefinition(id).identityMode === "TRACKED");
  const conditions: string[] = [trackedSources.length ? `${prefix}source_id IN (${trackedSources.map(() => "?").join(",")})` : "0 = 1"];
  const bindings: string[] = [...trackedSources];
  if (scope.sourceId) { conditions.push(`${prefix}source_id = ?`); bindings.push(scope.sourceId); }
  if (scope.jurisdiction) { conditions.push(`${prefix}jurisdiction_code = ?`); bindings.push(scope.jurisdiction); }
  return { sql: conditions.length ? ` AND ${conditions.join(" AND ")}` : "", bindings };
}

function crawlerScopeSql(scope: Scope, config: Pick<AppConfig, "publicSourceIds">): { sql: string; bindings: string[] } {
  const sourceId = scope.sourceId ?? (scope.jurisdiction ? sourceByJurisdiction(scope.jurisdiction)?.id ?? null : null);
  if (sourceId) return sourceDefinition(sourceId).identityMode === "TRACKED"
    ? { sql: " AND source_id = ?", bindings: [sourceId] }
    : { sql: " AND 0 = 1", bindings: [] };
  const trackedSourceIds = config.publicSourceIds.filter((id) => sourceDefinition(id).identityMode === "TRACKED");
  if (!trackedSourceIds.length) return { sql: " AND 0 = 1", bindings: [] };
  return { sql: ` AND source_id IN (${trackedSourceIds.map(() => "?").join(",")})`, bindings: trackedSourceIds };
}

function scopedLabel(row: GroupRow, scope: Scope): string {
  const label = row.label || "UNKNOWN";
  if (!scope.nationwide || !row.jurisdiction_code) return label;
  return `${sourceByJurisdiction(row.jurisdiction_code)?.municipality ?? row.jurisdiction_code} · ${label}`;
}
function grouped(rows: GroupRow[], scope: Scope, qualify = false): Record<string, number> {
  return Object.fromEntries(rows.map((row) => [qualify ? scopedLabel(row, scope) : row.label || "UNKNOWN", row.count]));
}

async function loadDailyStats(db: D1Database, range: TaipeiDayRange, scope: Scope, config: Pick<AppConfig, "publicSourceIds">): Promise<Record<string, unknown>> {
  const filter = scopeSql(scope, config);
  const bind = (...values: string[]) => [...values, ...filter.bindings];
  const base = `accepted_at >= ? AND accepted_at < ?${filter.sql}`;
  const results = await db.batch([
    db.prepare(`SELECT COUNT(*) total,
      COALESCE(SUM(normalized_status='RETURNED'),0) returned,
      COALESCE(SUM(listing_state='NOT_LISTED'),0) archived
      FROM cases WHERE ${base}`).bind(...bind(range.start, range.end)),
    db.prepare(`SELECT case_class label, COUNT(*) count FROM cases WHERE ${base} GROUP BY case_class ORDER BY count DESC`).bind(...bind(range.start, range.end)),
    db.prepare(`SELECT case_type label, COUNT(*) count FROM cases WHERE ${base} GROUP BY case_type ORDER BY count DESC`).bind(...bind(range.start, range.end)),
    db.prepare(`SELECT jurisdiction_code, district label, COUNT(*) count FROM cases WHERE ${base} GROUP BY jurisdiction_code,district ORDER BY count DESC`).bind(...bind(range.start, range.end)),
    db.prepare(`SELECT normalized_status label, COUNT(*) count FROM cases WHERE ${base} GROUP BY normalized_status ORDER BY count DESC`).bind(...bind(range.start, range.end)),
    db.prepare(`SELECT c.jurisdiction_code, unit.value label, COUNT(*) count FROM cases c,json_each(c.dispatch_units_json) unit
      WHERE c.accepted_at>=? AND c.accepted_at<?${scopeSql(scope, config, "c").sql} AND typeof(unit.value)='text' AND trim(unit.value)<>''
      GROUP BY c.jurisdiction_code,unit.value ORDER BY count DESC LIMIT 1`)
      .bind(range.start, range.end, ...scopeSql(scope, config, "c").bindings),
    db.prepare(`SELECT jurisdiction_code label, COUNT(*) count FROM cases WHERE ${base} GROUP BY jurisdiction_code ORDER BY count DESC`).bind(...bind(range.start, range.end)),
  ]);
  const aggregates = (results[0]?.results[0] as DailyAggregateRow | undefined) ?? { total: 0, returned: 0, archived: 0 };
  const districts = (results[3]?.results ?? []) as GroupRow[];
  const topUnit = (results[5]?.results[0] as GroupRow | undefined) ?? null;
  const topDistrict = districts[0] ?? null;
  return {
    date: range.date,
    total: aggregates.total ?? 0,
    returned: aggregates.returned ?? 0,
    archived: aggregates.archived ?? 0,
    by_class: grouped((results[1]?.results ?? []) as GroupRow[], scope),
    by_type: grouped((results[2]?.results ?? []) as GroupRow[], scope),
    by_district: grouped(districts, scope, true),
    by_status: grouped((results[4]?.results ?? []) as GroupRow[], scope),
    by_jurisdiction: grouped((results[6]?.results ?? []) as GroupRow[], scope),
    top_dispatch_unit: topUnit ? { name: scopedLabel(topUnit, scope), count: topUnit.count } : null,
    top_district: topDistrict ? { name: scopedLabel(topDistrict, scope), count: topDistrict.count } : null,
    timezone: "Asia/Taipei",
  };
}

export function statsSummary(request: Request, db: D1Database, now?: Date): Promise<Response>;
export function statsSummary(request: Request, db: D1Database, now: Date | undefined, config: Pick<AppConfig, "publicSourceIds">): Promise<Response>;
export function statsSummary(db: D1Database, now?: Date): Promise<Response>;
export async function statsSummary(
  requestOrDb: Request | D1Database,
  dbOrNow?: D1Database | Date,
  nowArgument = new Date(),
  config?: Pick<AppConfig, "publicSourceIds">,
): Promise<Response> {
  const legacy = "prepare" in requestOrDb;
  const request = legacy ? new Request("https://local.test/api/v1/stats/summary") : requestOrDb;
  const db = (legacy ? requestOrDb : dbOrNow) as D1Database;
  const now = legacy && dbOrNow instanceof Date ? dbOrNow : nowArgument;
  const effectiveConfig = config ?? { publicSourceIds: ["taichung-fire"] as const };
  const scope = parseScope(request, effectiveConfig); if (scope instanceof Response) return scope;
  const range = taipeiDayRange(taipeiDate(now)); if (!range) throw new Error("Could not calculate Taipei day range");
  const filter = scopeSql(scope, effectiveConfig);
  const [daily, active] = await Promise.all([
    loadDailyStats(db, range, scope, effectiveConfig),
    db.prepare(`SELECT COUNT(*) active,
      COALESCE(SUM(normalized_status<>'RETURNED'),0) current_dispatch
      FROM cases WHERE listing_state='ACTIVE'${filter.sql}`).bind(...filter.bindings).first<ActiveAggregateRow>(),
  ]);
  return jsonResponse({ data: { ...daily, today_total: daily.total, current_dispatch: active?.current_dispatch ?? 0, active: active?.active ?? 0 }, meta: { ...API_ATTRIBUTION, scope } }, 200, publicCachePolicy(request, "stats-summary"));
}

export async function statsDaily(request: Request, db: D1Database, config: Pick<AppConfig, "publicSourceIds"> = { publicSourceIds: ["taichung-fire"] }): Promise<Response> {
  const scope = parseScope(request, config); if (scope instanceof Response) return scope;
  const date = new URL(request.url).searchParams.get("date");
  if (!date) return errorResponse(400, "MISSING_DATE", "date is required");
  const range = taipeiDayRange(date);
  if (!range) return errorResponse(400, "INVALID_DATE", "date must be a valid YYYY-MM-DD date in Asia/Taipei");
  return jsonResponse({ data: await loadDailyStats(db, range, scope, config), meta: { ...API_ATTRIBUTION, scope } }, 200, publicCachePolicy(request, "stats-daily"));
}

function dateDaysBefore(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

export async function statsAnalytics(request: Request, db: D1Database, now = new Date(), config: Pick<AppConfig, "publicSourceIds"> = { publicSourceIds: ["taichung-fire"] }): Promise<Response> {
  const scope = parseScope(request, config); if (scope instanceof Response) return scope;
  const requestedDays = new URL(request.url).searchParams.get("days") ?? "30";
  const days = Number.parseInt(requestedDays, 10);
  if (!ANALYTICS_PERIODS.has(days) || String(days) !== requestedDays) return errorResponse(400, "INVALID_ANALYTICS_PERIOD", "days must be one of: 7, 30, 90");
  const endDate = taipeiDate(now); const startDate = dateDaysBefore(endDate, days - 1);
  const startRange = taipeiDayRange(startDate); const endRange = taipeiDayRange(endDate);
  if (!startRange || !endRange) throw new Error("Could not calculate analytics range");
  const start = startRange.start; const end = endRange.end; const filter = scopeSql(scope, config);
  const crawlerFilter = crawlerScopeSql(scope, config);
  const base = `accepted_at>=? AND accepted_at<?${filter.sql}`;
  const bind = () => [start, end, ...filter.bindings];
  const caseGroups = [
    `strftime('%Y-%m-%d',datetime(accepted_at,'+8 hours'))`, `strftime('%H',datetime(accepted_at,'+8 hours'))`,
    `strftime('%w',datetime(accepted_at,'+8 hours'))`, "case_class", "case_type", "normalized_status", "jurisdiction_code",
  ];
  const statements = caseGroups.map((expression) => db.prepare(`SELECT ${expression} label,COUNT(*) count FROM cases WHERE ${base} GROUP BY label ORDER BY count DESC`).bind(...bind()));
  statements.push(
    db.prepare(`SELECT jurisdiction_code,district label,COUNT(*) count FROM cases WHERE ${base} GROUP BY jurisdiction_code,district ORDER BY count DESC`).bind(...bind()),
    db.prepare(`SELECT c.jurisdiction_code,unit.value label,COUNT(*) count FROM cases c,json_each(c.dispatch_units_json) unit WHERE c.accepted_at>=? AND c.accepted_at<?${scopeSql(scope,config,"c").sql} AND typeof(unit.value)='text' AND trim(unit.value)<>'' GROUP BY c.jurisdiction_code,unit.value ORDER BY count DESC LIMIT 20`).bind(start,end,...scopeSql(scope,config,"c").bindings),
    db.prepare(`SELECT event_type label,COUNT(*) count FROM case_events e JOIN cases c ON c.id=e.case_id WHERE e.observed_at>=? AND e.observed_at<?${scopeSql(scope,config,"c").sql} GROUP BY event_type ORDER BY count DESC`).bind(start,end,...scopeSql(scope,config,"c").bindings),
    db.prepare(`SELECT COUNT(*) total,COALESCE(SUM(normalized_status='UNKNOWN'),0) unknown_status,COALESCE(SUM(district IS NULL OR trim(district)=''),0) missing_district,COALESCE(SUM(listing_state='NOT_LISTED'),0) archived FROM cases WHERE ${base}`).bind(...bind()),
    db.prepare(`SELECT source_id,jurisdiction_code,COUNT(*) total,COALESCE(SUM(normalized_status='UNKNOWN'),0) unknown_status FROM cases WHERE ${base} GROUP BY source_id,jurisdiction_code ORDER BY source_id`).bind(...bind()),
    db.prepare(`SELECT source_id, COUNT(*) total_runs,
      COALESCE(SUM(outcome='COMPLETED'),0) completed_runs,
      COALESCE(SUM(outcome='FAILED'),0) failed_runs,
      COALESCE(SUM(error_type='ParserStructureError'),0) parser_failures,
      MAX(started_at) last_run_at,
      COALESCE(SUM(CASE WHEN outcome='COMPLETED' THEN row_count END),0) completed_row_sum,
      COUNT(CASE WHEN outcome='COMPLETED' THEN row_count END) completed_row_count
      FROM crawler_runs WHERE started_at>=? AND started_at<? AND outcome!='SKIPPED'${crawlerFilter.sql}
      GROUP BY source_id ORDER BY source_id`)
      .bind(start, end, ...crawlerFilter.bindings),
  );
  const results = await db.batch(statements);
  const daily = (results[0]?.results ?? []) as GroupRow[];
  const sourceRows = (results[12]?.results ?? []) as SourceReliabilityRow[];
  const totals = sourceRows.reduce((all, row) => ({
    total_runs: all.total_runs + row.total_runs,
    completed_runs: all.completed_runs + row.completed_runs,
    failed_runs: all.failed_runs + row.failed_runs,
    completed_row_sum: all.completed_row_sum + row.completed_row_sum,
    completed_row_count: all.completed_row_count + row.completed_row_count,
  }), { total_runs: 0, completed_runs: 0, failed_runs: 0, completed_row_sum: 0, completed_row_count: 0 });
  const reliability = {
    total_runs: totals.total_runs,
    completed_runs: totals.completed_runs,
    failed_runs: totals.failed_runs,
    average_row_count: totals.completed_row_count ? totals.completed_row_sum / totals.completed_row_count : null,
  };
  const sourceReliability = sourceRows.map(({ source_id, total_runs, completed_runs, failed_runs, parser_failures, last_run_at }) =>
    ({ source_id, total_runs, completed_runs, failed_runs, parser_failures, last_run_at }));
  return jsonResponse({ data: {
    range: { days, start_date: startDate, end_date: endDate, timezone: "Asia/Taipei" },
    total: daily.reduce((sum,row)=>sum+row.count,0), daily: daily.map((row)=>({date:row.label,count:row.count})),
    by_hour: grouped((results[1]?.results ?? []) as GroupRow[], scope),
    by_weekday: grouped((results[2]?.results ?? []) as GroupRow[], scope),
    by_class: grouped((results[3]?.results ?? []) as GroupRow[], scope),
    by_type: grouped((results[4]?.results ?? []) as GroupRow[], scope),
    by_status: grouped((results[5]?.results ?? []) as GroupRow[], scope),
    by_jurisdiction: grouped((results[6]?.results ?? []) as GroupRow[], scope),
    by_district: grouped((results[7]?.results ?? []) as GroupRow[], scope, true),
    by_unit: grouped((results[8]?.results ?? []) as GroupRow[], scope, true),
    events: grouped((results[9]?.results ?? []) as GroupRow[], scope),
    quality: results[10]?.results[0] ?? {}, source_quality: results[11]?.results ?? [],
    reliability, source_reliability: sourceReliability,
  }, meta: { ...API_ATTRIBUTION, scope } }, 200, publicCachePolicy(request, "stats-analytics"));
}
