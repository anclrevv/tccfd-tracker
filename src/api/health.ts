import { HEALTH_PENDING_OUTBOX_WARN_THRESHOLD, type AppConfig } from "../config";
import { PARSER_VERSION } from "../crawler/parser";
import { API_ATTRIBUTION, jsonResponse } from "./common";

interface CrawlerRunRow {
  id: number;
  started_at: string;
  finished_at: string | null;
  success: number;
  row_count: number | null;
  ems_count: number | null;
  page_count: number | null;
  source_page_count: number | null;
  listing_complete: number | null;
  source_last_modified_at: string | null;
  parser_version: string | null;
  error_message: string | null;
  outcome: "RUNNING" | "COMPLETED" | "FAILED" | "SKIPPED";
  skipped_reason: string | null;
  error_type: string | null;
  duration_ms: number | null;
}

interface OutboxCounts { pending: number; failed: number }
interface GeocodeCounts {
  pending: number;
  processing: number;
  found: number;
  not_found: number;
  failed: number;
}

async function systemSnapshot(db: D1Database, sourceId: string): Promise<{
  latest: CrawlerRunRow | null;
  latestOperational: CrawlerRunRow | null;
  latestSuccessful: CrawlerRunRow | null;
  outbox: OutboxCounts;
  geocoding: GeocodeCounts;
}> {
  const [latest, latestOperational, latestSuccessful, outbox, geocoding] = await Promise.all([
    db.prepare(`
      SELECT id, started_at, finished_at, success, row_count, ems_count,
        page_count, source_page_count, listing_complete,
        source_last_modified_at, parser_version, error_message, outcome,
        skipped_reason, error_type, duration_ms
      FROM crawler_runs WHERE source_id = ? ORDER BY id DESC LIMIT 1
    `).bind(sourceId).first<CrawlerRunRow>(),
    db.prepare(`
      SELECT id, started_at, finished_at, success, row_count, ems_count,
        page_count, source_page_count, listing_complete,
        source_last_modified_at, parser_version, error_message, outcome,
        skipped_reason, error_type, duration_ms
      FROM crawler_runs WHERE source_id = ? AND outcome != 'SKIPPED' ORDER BY id DESC LIMIT 1
    `).bind(sourceId).first<CrawlerRunRow>(),
    db.prepare(`
      SELECT id, started_at, finished_at, success, row_count, ems_count,
        page_count, source_page_count, listing_complete,
        source_last_modified_at, parser_version, error_message, outcome,
        skipped_reason, error_type, duration_ms
      FROM crawler_runs WHERE source_id = ? AND success = 1 ORDER BY id DESC LIMIT 1
    `).bind(sourceId).first<CrawlerRunRow>(),
    db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN status IN ('PENDING', 'PROCESSING') THEN 1 ELSE 0 END), 0) AS pending,
        COALESCE(SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END), 0) AS failed
      FROM notification_outbox
    `).first<OutboxCounts>(),
    db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END), 0) AS pending,
        COALESCE(SUM(CASE WHEN status = 'PROCESSING' THEN 1 ELSE 0 END), 0) AS processing,
        COALESCE(SUM(CASE WHEN status = 'FOUND' THEN 1 ELSE 0 END), 0) AS found,
        COALESCE(SUM(CASE WHEN status = 'NOT_FOUND' THEN 1 ELSE 0 END), 0) AS not_found,
        COALESCE(SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END), 0) AS failed
      FROM geocode_cache
    `).first<GeocodeCounts>(),
  ]);
  return {
    latest,
    latestOperational,
    latestSuccessful,
    outbox: outbox ?? { pending: 0, failed: 0 },
    geocoding: geocoding ?? { pending: 0, processing: 0, found: 0, not_found: 0, failed: 0 },
  };
}

export async function health(db: D1Database, config: AppConfig, now = new Date()): Promise<Response> {
  const snapshot = await systemSnapshot(db, config.source.id);
  const successTime = snapshot.latestSuccessful?.finished_at ?? snapshot.latestSuccessful?.started_at;
  const successAgeMs = successTime ? now.getTime() - new Date(successTime).getTime() : Number.POSITIVE_INFINITY;
  const recent = successAgeMs <= config.healthMaxCrawlAgeMinutes * 60_000;
  const operationalStartedAt = snapshot.latestOperational?.started_at;
  const operationalAgeMs = operationalStartedAt
    ? Math.max(0, now.getTime() - new Date(operationalStartedAt).getTime())
    : Number.POSITIVE_INFINITY;
  const runningIsCurrent = operationalAgeMs <= config.crawlerLeaseSeconds * 1_000;
  const reasons: string[] = [];
  if (!recent) reasons.push("no_recent_successful_crawl");
  if (snapshot.latestOperational?.outcome === "FAILED") reasons.push("latest_crawl_failed");
  if (snapshot.latestOperational?.outcome === "RUNNING") {
    reasons.push(runningIsCurrent ? "crawl_in_progress" : "crawler_run_stalled");
  }
  if (snapshot.latestSuccessful?.listing_complete === 0) reasons.push("source_listing_truncated");
  if (snapshot.outbox.failed > 0) reasons.push("telegram_failed_outbox");
  if (snapshot.outbox.pending > HEALTH_PENDING_OUTBOX_WARN_THRESHOLD) reasons.push("telegram_pending_backlog");
  const status = reasons.length === 0 ? "healthy" : "degraded";
  const httpStatus = !recent || snapshot.latestOperational?.outcome === "FAILED" ? 503 : 200;
  return jsonResponse({
    status,
    reasons,
    source: {
      id: config.source.id,
      jurisdictionCode: config.source.jurisdictionCode,
      municipality: config.source.municipality,
      lastSuccessfulFetch: successTime ?? null,
      lastSourceUpdate: snapshot.latestSuccessful?.source_last_modified_at ?? null,
      casesSeen: snapshot.latestSuccessful?.row_count ?? 0,
      pagesFetched: snapshot.latestSuccessful?.page_count ?? 0,
      pagesReported: snapshot.latestSuccessful?.source_page_count ?? 0,
      listingComplete: snapshot.latestSuccessful?.listing_complete === 1,
    },
    telegram: { enabled: config.telegramEnabled, ...snapshot.outbox },
    geocoding: snapshot.geocoding,
    parser: { version: PARSER_VERSION, latestRunVersion: snapshot.latestOperational?.parser_version ?? null },
  }, httpStatus);
}

export async function systemStatus(db: D1Database, config: AppConfig): Promise<Response> {
  const snapshot = await systemSnapshot(db, config.source.id);
  return jsonResponse({ data: snapshot, meta: API_ATTRIBUTION });
}
