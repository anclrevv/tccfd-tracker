import { HEALTH_PENDING_OUTBOX_WARN_THRESHOLD, type AppConfig } from "../config";
import { sourceAdapter } from "../sources/adapters";
import type { SourceDefinition } from "../sources/registry";
import { activeTransport } from "../sources/scheduler";
import { API_ATTRIBUTION, jsonResponse } from "./common";

interface CrawlerRunRow {
  id: number; started_at: string; finished_at: string | null; success: number;
  row_count: number | null; ems_count: number | null; page_count: number | null;
  source_page_count: number | null; listing_complete: number | null;
  source_last_modified_at: string | null; parser_version: string | null;
  adapter_id: string | null; error_message: string | null;
  outcome: "RUNNING" | "COMPLETED" | "FAILED" | "SKIPPED";
  skipped_reason: string | null; error_type: string | null; duration_ms: number | null;
}
interface OutboxCounts { pending: number; failed: number }
interface GeocodeCounts { pending: number; processing: number; found: number; not_found: number; failed: number }
interface CollectorStatusRow { collector_id: string; last_seen_at: string; last_kind: "HEARTBEAT" | "FETCH_FAILURE" }
interface SourceSnapshot { latest: CrawlerRunRow | null; latestOperational: CrawlerRunRow | null; latestSuccessful: CrawlerRunRow | null; collector: CollectorStatusRow | null }

const RUN_COLUMNS = `id, started_at, finished_at, success, row_count, ems_count,
  page_count, source_page_count, listing_complete, source_last_modified_at,
  parser_version, adapter_id, error_message, outcome, skipped_reason, error_type, duration_ms`;

async function sourceSnapshot(db: D1Database, source: SourceDefinition, config: AppConfig): Promise<SourceSnapshot> {
  const [latest, latestOperational, latestSuccessful, collector] = await Promise.all([
    db.prepare(`SELECT ${RUN_COLUMNS} FROM crawler_runs WHERE source_id = ? ORDER BY id DESC LIMIT 1`).bind(source.id).first<CrawlerRunRow>(),
    db.prepare(`SELECT ${RUN_COLUMNS} FROM crawler_runs WHERE source_id = ? AND outcome != 'SKIPPED' ORDER BY id DESC LIMIT 1`).bind(source.id).first<CrawlerRunRow>(),
    db.prepare(`SELECT ${RUN_COLUMNS} FROM crawler_runs WHERE source_id = ? AND success = 1 ORDER BY id DESC LIMIT 1`).bind(source.id).first<CrawlerRunRow>(),
    activeTransport(config, source) === "COLLECTOR"
      ? db.prepare(`SELECT collector_id, last_seen_at, last_kind FROM collector_status WHERE source_id = ? ORDER BY last_seen_at DESC LIMIT 1`)
        .bind(source.id).first<CollectorStatusRow>()
      : Promise.resolve(null),
  ]);
  return { latest, latestOperational, latestSuccessful, collector };
}

async function globalCounts(db: D1Database): Promise<{ outbox: OutboxCounts; geocoding: GeocodeCounts }> {
  const [outbox, geocoding] = await Promise.all([
    db.prepare(`SELECT COALESCE(SUM(CASE WHEN status IN ('PENDING','PROCESSING') THEN 1 ELSE 0 END),0) pending,
      COALESCE(SUM(CASE WHEN status='FAILED' THEN 1 ELSE 0 END),0) failed FROM notification_outbox`).first<OutboxCounts>(),
    db.prepare(`SELECT COALESCE(SUM(CASE WHEN status='PENDING' THEN 1 ELSE 0 END),0) pending,
      COALESCE(SUM(CASE WHEN status='PROCESSING' THEN 1 ELSE 0 END),0) processing,
      COALESCE(SUM(CASE WHEN status='FOUND' THEN 1 ELSE 0 END),0) found,
      COALESCE(SUM(CASE WHEN status='NOT_FOUND' THEN 1 ELSE 0 END),0) not_found,
      COALESCE(SUM(CASE WHEN status='FAILED' THEN 1 ELSE 0 END),0) failed FROM geocode_cache`).first<GeocodeCounts>(),
  ]);
  return {
    outbox: outbox ?? { pending: 0, failed: 0 },
    geocoding: geocoding ?? { pending: 0, processing: 0, found: 0, not_found: 0, failed: 0 },
  };
}

function sourceHealth(source: SourceDefinition, snapshot: SourceSnapshot, config: AppConfig, now: Date) {
  const transport = activeTransport(config, source);
  const successTime = snapshot.latestSuccessful?.finished_at ?? snapshot.latestSuccessful?.started_at ?? null;
  const freshnessMinutes = Math.max(config.healthMaxCrawlAgeMinutes, source.crawl.intervalMinutes * 3);
  const age = successTime ? now.getTime() - Date.parse(successTime) : Number.POSITIVE_INFINITY;
  const recent = age <= freshnessMinutes * 60_000;
  const runningAge = snapshot.latestOperational
    ? Math.max(0, now.getTime() - Date.parse(snapshot.latestOperational.started_at))
    : Number.POSITIVE_INFINITY;
  const reasons: string[] = [];
  if (!recent) reasons.push(transport === "COLLECTOR" ? "no_recent_successful_observation" : "no_recent_successful_crawl");
  if (transport === "COLLECTOR" && (!snapshot.collector || now.getTime() - Date.parse(snapshot.collector.last_seen_at) > freshnessMinutes * 60_000)) {
    reasons.push("collector_offline");
  }
  if (transport === "COLLECTOR" && snapshot.collector?.last_kind === "FETCH_FAILURE") reasons.push("collector_fetch_failed");
  if (snapshot.latestOperational?.outcome === "FAILED") reasons.push("latest_crawl_failed");
  if (snapshot.latestOperational?.outcome === "RUNNING") {
    reasons.push(runningAge <= config.crawlerLeaseSeconds * 1_000 ? "crawl_in_progress" : "crawler_run_stalled");
  }
  if (snapshot.latestSuccessful?.listing_complete === 0) reasons.push("source_listing_truncated");
  return {
    status: reasons.length === 0 ? "healthy" : "degraded",
    reasons,
    cadence_minutes: source.crawl.intervalMinutes,
    transport,
    collector_eligible: source.collectorEligible,
    active_transport: transport,
    collector_enabled: transport === "COLLECTOR",
    state: transport === "COLLECTOR" ? "ACTIVE" : "DIRECT_ACTIVE",
    lastCollectorSeenAt: snapshot.collector?.last_seen_at ?? null,
    freshness_threshold_minutes: freshnessMinutes,
    lastSuccessfulFetch: successTime,
    lastSourceUpdate: snapshot.latestSuccessful?.source_last_modified_at ?? null,
    casesSeen: snapshot.latestSuccessful?.row_count ?? 0,
    pagesFetched: snapshot.latestSuccessful?.page_count ?? 0,
    pagesReported: snapshot.latestSuccessful?.source_page_count ?? 0,
    listingComplete: snapshot.latestSuccessful?.listing_complete === 1,
    adapter: { id: source.adapterId, version: sourceAdapter(source).parserVersion },
    latestRun: snapshot.latestOperational,
  };
}
type SourceHealth = ReturnType<typeof sourceHealth>;

export async function health(db: D1Database, config: AppConfig, now = new Date()): Promise<Response> {
  const [snapshots, counts] = await Promise.all([
    Promise.all(config.sources.map(async (source) => [source, await sourceSnapshot(db, source, config)] as const)),
    globalCounts(db),
  ]);
  const ingestionSources = Object.fromEntries(snapshots.map(([source, snapshot]) => [source.id, sourceHealth(source, snapshot, config, now)]));
  const publicHealth = config.publicSources
    .map((source) => ingestionSources[source.id])
    .filter((source): source is SourceHealth => Boolean(source));
  const sources = Object.fromEntries(config.publicSources.map((source, index) => [source.id, publicHealth[index]!])) as Record<string, SourceHealth>;
  const publicStatuses = publicHealth;
  const ingestionStatuses = Object.values(ingestionSources) as SourceHealth[];
  const publicReasons: string[] = [];
  const ingestionReasons: string[] = [];
  if (publicStatuses.some((source) => source.status !== "healthy")) publicReasons.push("one_or_more_public_sources_degraded");
  if (ingestionStatuses.some((source) => source.status !== "healthy")) ingestionReasons.push("one_or_more_ingest_sources_degraded");
  for (const source of publicStatuses) for (const reason of source.reasons) if (!publicReasons.includes(reason)) publicReasons.push(reason);
  for (const source of ingestionStatuses) for (const reason of source.reasons) if (!ingestionReasons.includes(reason)) ingestionReasons.push(reason);
  if (counts.outbox.failed > 0) publicReasons.push("telegram_failed_outbox");
  if (counts.outbox.pending > HEALTH_PENDING_OUTBOX_WARN_THRESHOLD) publicReasons.push("telegram_pending_backlog");
  const publicStatus = publicReasons.length === 0 ? "healthy" : "degraded";
  const ingestionStatus = ingestionReasons.length === 0 ? "healthy" : "degraded";
  const singleSource = config.publicSources.length === 1 ? sources[config.publicSources[0]!.id] : null;
  const compactIngestion = Object.fromEntries(Object.entries(ingestionSources).map(([id, source]) => [id, {
    status: source.status, reasons: source.reasons, transport: source.transport,
    active_transport: source.active_transport, collector_enabled: source.collector_enabled, state: source.state,
    lastSuccessfulFetch: source.lastSuccessfulFetch, lastCollectorSeenAt: source.lastCollectorSeenAt,
  }]));
  return jsonResponse({
    // `status` remains the public serving contract. Shadow degradation is
    // reported separately and must not make a healthy public source appear down.
    status: publicStatus, reasons: publicReasons, scope: "nationwide_public_sources",
    public_status: { status: publicStatus, reasons: publicReasons, healthy_sources: publicStatuses.filter((source) => source.status === "healthy").length, enabled_sources: config.publicSources.length },
    ingestion_status: { status: ingestionStatus, reasons: ingestionReasons, healthy_sources: ingestionStatuses.filter((source) => source.status === "healthy").length, enabled_sources: config.sources.length },
    healthy_sources: publicStatuses.filter((source) => source.status === "healthy").length,
    enabled_sources: config.publicSources.length, sources, ingestion_sources: compactIngestion,
    ...(singleSource ? { source: singleSource } : {}),
    telegram: { enabled: config.telegramEnabled, ...counts.outbox }, geocoding: counts.geocoding,
  }, publicStatuses.length > 0 && publicStatuses.every((source) => source.status !== "healthy") ? 503 : 200);
}

export async function systemStatus(db: D1Database, config: AppConfig): Promise<Response> {
  const [snapshots, counts] = await Promise.all([
    Promise.all(config.publicSources.map(async (source) => [source.id, await sourceSnapshot(db, source, config)] as const)),
    globalCounts(db),
  ]);
  return jsonResponse({ data: { sources: Object.fromEntries(snapshots), ...counts }, meta: API_ATTRIBUTION });
}
