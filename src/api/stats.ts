import { API_ATTRIBUTION, errorResponse, jsonResponse } from "./common";
import { taipeiDate, taipeiDayRange, type TaipeiDayRange } from "./date";

interface CountRow { count: number }
interface GroupRow { label: string | null; count: number }
interface QualityRow {
  total: number;
  unknown_status: number;
  missing_district: number;
  archived: number;
}
interface ReliabilityRow {
  total_runs: number;
  completed_runs: number;
  failed_runs: number;
  skipped_runs: number;
  average_duration_ms: number | null;
  average_row_count: number | null;
  last_success_at: string | null;
}

const ANALYTICS_PERIODS = new Set([7, 30, 90]);

function grouped(rows: GroupRow[]): Record<string, number> {
  return Object.fromEntries(rows.map((row) => [row.label || "UNKNOWN", row.count]));
}

async function loadDailyStats(db: D1Database, range: TaipeiDayRange): Promise<Record<string, unknown>> {
  const results = await db.batch([
    db.prepare("SELECT COUNT(*) AS count FROM cases WHERE accepted_at >= ? AND accepted_at < ?").bind(range.start, range.end),
    db.prepare("SELECT COUNT(*) AS count FROM cases WHERE accepted_at >= ? AND accepted_at < ? AND normalized_status = 'RETURNED'").bind(range.start, range.end),
    db.prepare("SELECT COUNT(*) AS count FROM cases WHERE accepted_at >= ? AND accepted_at < ? AND listing_state = 'NOT_LISTED'").bind(range.start, range.end),
    db.prepare(`
      SELECT case_class AS label, COUNT(*) AS count FROM cases
      WHERE accepted_at >= ? AND accepted_at < ? GROUP BY case_class ORDER BY count DESC, label ASC
    `).bind(range.start, range.end),
    db.prepare(`
      SELECT case_type AS label, COUNT(*) AS count FROM cases
      WHERE accepted_at >= ? AND accepted_at < ? GROUP BY case_type ORDER BY count DESC, label ASC
    `).bind(range.start, range.end),
    db.prepare(`
      SELECT district AS label, COUNT(*) AS count FROM cases
      WHERE accepted_at >= ? AND accepted_at < ? GROUP BY district ORDER BY count DESC, label ASC
    `).bind(range.start, range.end),
    db.prepare(`
      SELECT normalized_status AS label, COUNT(*) AS count FROM cases
      WHERE accepted_at >= ? AND accepted_at < ? GROUP BY normalized_status ORDER BY count DESC, label ASC
    `).bind(range.start, range.end),
    db.prepare(`
      SELECT unit.value AS label, COUNT(*) AS count
      FROM cases AS c, json_each(c.dispatch_units_json) AS unit
      WHERE c.accepted_at >= ? AND c.accepted_at < ?
        AND typeof(unit.value) = 'text' AND trim(unit.value) <> ''
      GROUP BY unit.value ORDER BY count DESC, label ASC LIMIT 1
    `).bind(range.start, range.end),
  ]);
  const byDistrict = (results[5]?.results ?? []) as GroupRow[];
  const topUnit = (results[7]?.results[0] as GroupRow | undefined) ?? null;
  const topDistrict = byDistrict[0] ?? null;
  return {
    date: range.date,
    total: (results[0]?.results[0] as CountRow | undefined)?.count ?? 0,
    returned: (results[1]?.results[0] as CountRow | undefined)?.count ?? 0,
    archived: (results[2]?.results[0] as CountRow | undefined)?.count ?? 0,
    by_class: grouped((results[3]?.results ?? []) as GroupRow[]),
    by_type: grouped((results[4]?.results ?? []) as GroupRow[]),
    by_district: grouped(byDistrict),
    by_status: grouped((results[6]?.results ?? []) as GroupRow[]),
    top_dispatch_unit: topUnit ? { name: topUnit.label, count: topUnit.count } : null,
    top_district: topDistrict ? { name: topDistrict.label, count: topDistrict.count } : null,
    timezone: "Asia/Taipei",
  };
}

export async function statsSummary(db: D1Database, now = new Date()): Promise<Response> {
  const range = taipeiDayRange(taipeiDate(now));
  if (!range) throw new Error("Could not calculate Taipei day range");
  const [daily, dispatchResult, activeResult] = await Promise.all([
    loadDailyStats(db, range),
    db.prepare("SELECT COUNT(*) AS count FROM cases WHERE listing_state = 'ACTIVE' AND normalized_status <> 'RETURNED'").first<CountRow>(),
    db.prepare("SELECT COUNT(*) AS count FROM cases WHERE listing_state = 'ACTIVE'").first<CountRow>(),
  ]);
  return jsonResponse({
    data: {
      ...daily,
      today_total: daily.total,
      current_dispatch: dispatchResult?.count ?? 0,
      active: activeResult?.count ?? 0,
    },
    meta: API_ATTRIBUTION,
  }, 200, "public, max-age=30, stale-while-revalidate=60");
}

export async function statsDaily(request: Request, db: D1Database): Promise<Response> {
  const date = new URL(request.url).searchParams.get("date");
  if (!date) return errorResponse(400, "MISSING_DATE", "date is required");
  const range = taipeiDayRange(date);
  if (!range) return errorResponse(400, "INVALID_DATE", "date must be a valid YYYY-MM-DD date in Asia/Taipei");
  return jsonResponse({ data: await loadDailyStats(db, range), meta: API_ATTRIBUTION }, 200, "public, max-age=60, stale-while-revalidate=120");
}

function dateDaysBefore(date: string, days: number): string {
  const timestamp = Date.parse(`${date}T00:00:00.000Z`);
  return new Date(timestamp - days * 24 * 60 * 60 * 1_000).toISOString().slice(0, 10);
}

export async function statsAnalytics(request: Request, db: D1Database, now = new Date()): Promise<Response> {
  const requestedDays = new URL(request.url).searchParams.get("days") ?? "30";
  const days = Number.parseInt(requestedDays, 10);
  if (!ANALYTICS_PERIODS.has(days) || String(days) !== requestedDays) {
    return errorResponse(400, "INVALID_ANALYTICS_PERIOD", "days must be one of: 7, 30, 90");
  }

  const endDate = taipeiDate(now);
  const startDate = dateDaysBefore(endDate, days - 1);
  const startRange = taipeiDayRange(startDate);
  const endRange = taipeiDayRange(endDate);
  if (!startRange || !endRange) throw new Error("Could not calculate analytics range");
  const start = startRange.start;
  const end = endRange.end;

  const results = await db.batch([
    db.prepare(`
      SELECT strftime('%Y-%m-%d', datetime(accepted_at, '+8 hours')) AS label, COUNT(*) AS count
      FROM cases WHERE accepted_at >= ? AND accepted_at < ?
      GROUP BY label ORDER BY label ASC
    `).bind(start, end),
    db.prepare(`
      SELECT strftime('%H', datetime(accepted_at, '+8 hours')) AS label, COUNT(*) AS count
      FROM cases WHERE accepted_at >= ? AND accepted_at < ?
      GROUP BY label ORDER BY label ASC
    `).bind(start, end),
    db.prepare(`
      SELECT strftime('%w', datetime(accepted_at, '+8 hours')) AS label, COUNT(*) AS count
      FROM cases WHERE accepted_at >= ? AND accepted_at < ?
      GROUP BY label ORDER BY label ASC
    `).bind(start, end),
    db.prepare(`
      SELECT case_class AS label, COUNT(*) AS count FROM cases
      WHERE accepted_at >= ? AND accepted_at < ?
      GROUP BY case_class ORDER BY count DESC, label ASC
    `).bind(start, end),
    db.prepare(`
      SELECT case_type AS label, COUNT(*) AS count FROM cases
      WHERE accepted_at >= ? AND accepted_at < ?
      GROUP BY case_type ORDER BY count DESC, label ASC LIMIT 12
    `).bind(start, end),
    db.prepare(`
      SELECT district AS label, COUNT(*) AS count FROM cases
      WHERE accepted_at >= ? AND accepted_at < ?
      GROUP BY district ORDER BY count DESC, label ASC
    `).bind(start, end),
    db.prepare(`
      SELECT normalized_status AS label, COUNT(*) AS count FROM cases
      WHERE accepted_at >= ? AND accepted_at < ?
      GROUP BY normalized_status ORDER BY count DESC, label ASC
    `).bind(start, end),
    db.prepare(`
      SELECT unit.value AS label, COUNT(*) AS count
      FROM cases AS c, json_each(c.dispatch_units_json) AS unit
      WHERE c.accepted_at >= ? AND c.accepted_at < ?
        AND typeof(unit.value) = 'text' AND trim(unit.value) <> ''
      GROUP BY unit.value ORDER BY count DESC, label ASC LIMIT 12
    `).bind(start, end),
    db.prepare(`
      SELECT event_type AS label, COUNT(*) AS count FROM case_events
      WHERE observed_at >= ? AND observed_at < ?
      GROUP BY event_type ORDER BY count DESC, label ASC
    `).bind(start, end),
    db.prepare(`
      SELECT
        COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN normalized_status = 'UNKNOWN' THEN 1 ELSE 0 END), 0) AS unknown_status,
        COALESCE(SUM(CASE WHEN district IS NULL OR trim(district) = '' THEN 1 ELSE 0 END), 0) AS missing_district,
        COALESCE(SUM(CASE WHEN listing_state = 'NOT_LISTED' THEN 1 ELSE 0 END), 0) AS archived
      FROM cases WHERE accepted_at >= ? AND accepted_at < ?
    `).bind(start, end),
    db.prepare(`
      SELECT
        COUNT(*) AS total_runs,
        COALESCE(SUM(CASE WHEN outcome = 'COMPLETED' THEN 1 ELSE 0 END), 0) AS completed_runs,
        COALESCE(SUM(CASE WHEN outcome = 'FAILED' THEN 1 ELSE 0 END), 0) AS failed_runs,
        COALESCE(SUM(CASE WHEN outcome = 'SKIPPED' THEN 1 ELSE 0 END), 0) AS skipped_runs,
        AVG(CASE WHEN outcome = 'COMPLETED' THEN duration_ms END) AS average_duration_ms,
        AVG(CASE WHEN outcome = 'COMPLETED' THEN row_count END) AS average_row_count,
        MAX(CASE WHEN outcome = 'COMPLETED' THEN COALESCE(finished_at, started_at) END) AS last_success_at
      FROM crawler_runs WHERE started_at >= ? AND started_at < ?
    `).bind(start, end),
  ]);

  const daily = (results[0]?.results ?? []) as GroupRow[];
  const quality = ((results[9]?.results[0] as QualityRow | undefined) ?? {
    total: 0, unknown_status: 0, missing_district: 0, archived: 0,
  });
  const reliability = ((results[10]?.results[0] as ReliabilityRow | undefined) ?? {
    total_runs: 0, completed_runs: 0, failed_runs: 0, skipped_runs: 0,
    average_duration_ms: null, average_row_count: null, last_success_at: null,
  });

  return jsonResponse({
    data: {
      range: { days, start_date: startDate, end_date: endDate, timezone: "Asia/Taipei" },
      total: daily.reduce((sum, row) => sum + row.count, 0),
      daily: daily.map((row) => ({ date: row.label, count: row.count })),
      by_hour: grouped((results[1]?.results ?? []) as GroupRow[]),
      by_weekday: grouped((results[2]?.results ?? []) as GroupRow[]),
      by_class: grouped((results[3]?.results ?? []) as GroupRow[]),
      by_type: grouped((results[4]?.results ?? []) as GroupRow[]),
      by_district: grouped((results[5]?.results ?? []) as GroupRow[]),
      by_status: grouped((results[6]?.results ?? []) as GroupRow[]),
      by_unit: grouped((results[7]?.results ?? []) as GroupRow[]),
      events: grouped((results[8]?.results ?? []) as GroupRow[]),
      quality,
      reliability,
    },
    meta: API_ATTRIBUTION,
  }, 200, "public, max-age=120, stale-while-revalidate=300");
}
