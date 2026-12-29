import { HEALTH_PENDING_OUTBOX_WARN_THRESHOLD, type AppConfig } from "../config";
import { sourceAdapter } from "../sources/adapters";
import type { SourceDefinition } from "../sources/registry";
import { activeTransport } from "../sources/scheduler";
import { API_ATTRIBUTION, jsonResponse } from "./common";

type LegacyHealthStatus = "healthy" | "degraded";
interface GeocodeCounts { pending: number; processing: number; found: number; not_found: number; failed: number }
interface Run {
  id: number; started_at: string; finished_at: string | null; success: number; row_count: number | null;
  ems_count: number | null; page_count: number | null; source_page_count: number | null; listing_complete: number | null;
  source_last_modified_at: string | null; parser_version: string | null; adapter_id: string | null; error_message: string | null;
  outcome: "RUNNING" | "COMPLETED" | "FAILED" | "SKIPPED"; skipped_reason: string | null; error_type: string | null; duration_ms: number | null;
}
interface Snapshot { latest: Run | null; latestOperational: Run | null; latestSuccessful: Run | null; collector: { collector_id: string; last_seen_at: string; last_kind: "HEARTBEAT" | "FETCH_FAILURE"; certificate_expired: number } | null }
interface CollectorRow extends NonNullable<Snapshot["collector"]> { source_id: string }
interface Quality {
  window_hours: number; observations: number; successful_observations: number; failed_observations: number; success_rate: number | null;
  consecutive_failures: number; last_failure_at: string | null; parser_failures: number; schema_failures: number; reconciliation_failures: number;
  rows: { latest: number | null; median: number | null; min: number | null; max: number | null };
  events: Record<string, number>;
  cases: { total: number; active: number; distinct_source_keys: number; duplicate_source_keys: number; unknown_statuses: number; unknown_ratio: number | null };
  geocoding: { failed: number; pending: number; processing: number };
  collector: { observations: number; completed: number; failed: number; non_empty: number; valid_empty: number; first_observation_at: string | null; last_observation_at: string | null; max_rows: number; ingestion_latency_ms: number | null } | null;
  warnings: string[];
}

const RUN_COLUMNS = "id,started_at,finished_at,success,row_count,ems_count,page_count,source_page_count,listing_complete,source_last_modified_at,parser_version,adapter_id,error_message,outcome,skipped_reason,error_type,duration_ms";
const WINDOW_HOURS = 24;
const RECENT_RUNS = 24;
const n = (value: number | null | undefined): number => Number(value ?? 0);
const inClause = (count: number): string => Array.from({ length: count }, () => "?").join(",");
const percent = (numerator: number, denominator: number): number | null => denominator ? Math.round(numerator / denominator * 10_000) / 10_000 : null;
function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle]! : Math.round(((ordered[middle - 1] ?? 0) + ordered[middle]!) * 5) / 10;
}

async function snapshots(db: D1Database, sources: readonly SourceDefinition[], config: AppConfig): Promise<Map<string, Snapshot>> {
  const result = new Map(sources.map((source) => [source.id, { latest: null, latestOperational: null, latestSuccessful: null, collector: null } as Snapshot]));
  if (!sources.length) return result;
  const ids = sources.map((source) => source.id);
  const configured = "WITH configured(source_id) AS (VALUES " + ids.map(() => "(?)").join(",") + ") ";
  const columns = RUN_COLUMNS.split(",").map((column) => "r." + column).join(",");
  const collectorIds = sources.filter((source) => activeTransport(config, source) === "COLLECTOR").map((source) => source.id);
  const [runs, collectors] = await Promise.all([
    // Each scalar lookup uses the source/id or source/success/id index and
    // returns at most one run. The three kinds share one D1 round trip.
    db.prepare(configured + "SELECT picked.source_id,picked.kind," + columns + " FROM (" +
      "SELECT source_id,'latest' kind,(SELECT id FROM crawler_runs WHERE source_id=configured.source_id ORDER BY id DESC LIMIT 1) run_id FROM configured UNION ALL " +
      "SELECT source_id,'operational' kind,(SELECT id FROM crawler_runs WHERE source_id=configured.source_id AND outcome!='SKIPPED' ORDER BY id DESC LIMIT 1) run_id FROM configured UNION ALL " +
      "SELECT source_id,'successful' kind,(SELECT id FROM crawler_runs WHERE source_id=configured.source_id AND success=1 ORDER BY id DESC LIMIT 1) run_id FROM configured" +
      ") picked LEFT JOIN crawler_runs r ON r.id=picked.run_id").bind(...ids).all<Run & { source_id: string; kind: string }>(),
    collectorIds.length
      ? db.prepare("WITH configured(source_id) AS (VALUES " + collectorIds.map(() => "(?)").join(",") + ") SELECT configured.source_id,cs.collector_id,cs.last_seen_at,cs.last_kind,cs.last_fetch_error='TLS_CERT_EXPIRED' AS certificate_expired FROM configured LEFT JOIN collector_status cs ON cs.rowid=(SELECT rowid FROM collector_status WHERE source_id=configured.source_id ORDER BY last_seen_at DESC LIMIT 1)").bind(...collectorIds).all<CollectorRow>()
      : Promise.resolve(null),
  ]);
  for (const row of runs.results ?? []) {
    const snapshot = result.get(row.source_id);
    if (!snapshot) continue;
    const { source_id: _sourceId, kind: _kind, ...runColumns } = row;
    const run = row.id === null ? null : runColumns;
    if (row.kind === "latest") snapshot.latest = run;
    if (row.kind === "operational") snapshot.latestOperational = run;
    if (row.kind === "successful") snapshot.latestSuccessful = run;
  }
  for (const row of collectors?.results ?? []) {
    const snapshot = result.get(row.source_id);
    if (snapshot && row.collector_id !== null) {
      const { source_id: _sourceId, ...collector } = row;
      snapshot.collector = collector;
    }
  }
  return result;
}

async function qualities(db: D1Database, sources: readonly SourceDefinition[], now: Date): Promise<Map<string, Quality>> {
  const ids = sources.map((source) => source.id);
  const result = new Map<string, Quality>();
  if (!ids.length) return result;
  const list = inClause(ids.length);
  const since = new Date(now.getTime() - WINDOW_HOURS * 3_600_000).toISOString();
  const [runs, history, events, cases, geocodes, observations] = await Promise.all([
    db.prepare("SELECT source_id,COUNT(*) observations,COALESCE(SUM(success),0) successful_observations,COALESCE(SUM(CASE WHEN outcome='FAILED' THEN 1 ELSE 0 END),0) failed_observations," +
      "COALESCE(SUM(CASE WHEN outcome='FAILED' AND lower(COALESCE(error_type,'')) LIKE '%parser%' THEN 1 ELSE 0 END),0) parser_failures," +
      "COALESCE(SUM(CASE WHEN outcome='FAILED' AND (lower(COALESCE(error_type,'')) LIKE '%schema%' OR lower(COALESCE(error_type,'')) LIKE '%structure%') THEN 1 ELSE 0 END),0) schema_failures," +
      "COALESCE(SUM(CASE WHEN outcome='FAILED' AND lower(COALESCE(error_type,'')) NOT LIKE '%parser%' AND lower(COALESCE(error_type,'')) NOT LIKE '%schema%' AND lower(COALESCE(error_type,'')) NOT LIKE '%structure%' THEN 1 ELSE 0 END),0) reconciliation_failures," +
      "MAX(CASE WHEN outcome='FAILED' THEN COALESCE(finished_at,started_at) END) last_failure_at FROM crawler_runs WHERE source_id IN (" + list + ") AND started_at>=? GROUP BY source_id").bind(...ids, since).all<Record<string, number | string | null>>(),
    db.prepare("WITH ranked AS (SELECT source_id,success,outcome,row_count,ROW_NUMBER() OVER (PARTITION BY source_id ORDER BY id DESC) ordinal FROM crawler_runs WHERE source_id IN (" + list + ") AND outcome!='SKIPPED' AND started_at>=?) SELECT source_id,success,outcome,row_count FROM ranked WHERE ordinal<=? ORDER BY source_id,ordinal").bind(...ids, since, RECENT_RUNS).all<Record<string, number | string | null>>(),
    db.prepare("SELECT c.source_id,e.event_type,COUNT(*) count FROM case_events e INDEXED BY idx_case_events_observed_at_event_type JOIN cases c ON c.id=e.case_id WHERE c.source_id IN (" + list + ") AND e.observed_at>=? GROUP BY c.source_id,e.event_type").bind(...ids, since).all<Record<string, number | string | null>>(),
    db.prepare("SELECT source_id,COUNT(*) total,COALESCE(SUM(CASE WHEN listing_state='ACTIVE' THEN 1 ELSE 0 END),0) active,COALESCE(SUM(CASE WHEN normalized_status='UNKNOWN' THEN 1 ELSE 0 END),0) unknowns FROM cases WHERE source_id IN (" + list + ") GROUP BY source_id").bind(...ids).all<Record<string, number | string | null>>(),
    db.prepare("SELECT source_id,COALESCE(SUM(CASE WHEN status='FAILED' THEN 1 ELSE 0 END),0) failed,COALESCE(SUM(CASE WHEN status='PENDING' THEN 1 ELSE 0 END),0) pending,COALESCE(SUM(CASE WHEN status='PROCESSING' THEN 1 ELSE 0 END),0) processing FROM geocode_cache WHERE source_id IN (" + list + ") GROUP BY source_id").bind(...ids).all<Record<string, number | string | null>>(),
    db.prepare("WITH configured(source_id) AS (VALUES " + ids.map(() => "(?)").join(",") + "), windowed AS (SELECT source_id,COUNT(*) observations,COALESCE(SUM(CASE WHEN status='COMPLETED' THEN 1 ELSE 0 END),0) completed,COALESCE(SUM(CASE WHEN status='FAILED' THEN 1 ELSE 0 END),0) failed,COALESCE(SUM(CASE WHEN status='COMPLETED' AND row_count>0 THEN 1 ELSE 0 END),0) non_empty,COALESCE(SUM(CASE WHEN status='COMPLETED' AND row_count=0 THEN 1 ELSE 0 END),0) valid_empty,MAX(fetched_at) last_observation_at,COALESCE(MAX(CASE WHEN status='COMPLETED' THEN row_count END),0) max_rows,AVG(CASE WHEN completed_at IS NOT NULL THEN (julianday(completed_at)-julianday(fetched_at))*86400000 END) ingestion_latency_ms FROM collector_observations WHERE source_id IN (" + list + ") AND fetched_at>=? GROUP BY source_id) SELECT configured.source_id,windowed.observations,windowed.completed,windowed.failed,windowed.non_empty,windowed.valid_empty,windowed.last_observation_at,windowed.max_rows,windowed.ingestion_latency_ms,(SELECT fetched_at FROM collector_observations WHERE source_id=configured.source_id AND status='COMPLETED' ORDER BY fetched_at ASC LIMIT 1) first_successful_observation_at FROM configured LEFT JOIN windowed ON windowed.source_id=configured.source_id").bind(...ids, ...ids, since).all<Record<string, number | string | null>>(),
  ]);
  const bySource = <T extends Record<string, number | string | null>>(rows: readonly T[]): Map<string, T> => new Map(rows.map((row) => [String(row.source_id), row]));
  const runBySource = bySource(runs.results ?? []);
  const casesBySource = bySource(cases.results ?? []);
  const geocodesBySource = bySource(geocodes.results ?? []);
  const observationsBySource = bySource(observations.results ?? []);
  const historyBySource = new Map<string, Array<Record<string, number | string | null>>>();
  for (const row of history.results ?? []) historyBySource.set(String(row.source_id), [...(historyBySource.get(String(row.source_id)) ?? []), row]);
  const eventsBySource = new Map<string, Record<string, number>>();
  for (const row of events.results ?? []) {
    const sourceId = String(row.source_id);
    const item = eventsBySource.get(sourceId) ?? {};
    item[String(row.event_type)] = n(row.count as number | null);
    eventsBySource.set(sourceId, item);
  }
  for (const source of sources) {
    const run = runBySource.get(source.id);
    const sourceHistory = historyBySource.get(source.id) ?? [];
    const rowHistory = sourceHistory.filter((row) => n(row.success as number | null) === 1 && row.row_count !== null).map((row) => n(row.row_count as number | null));
    const latestRows = rowHistory[0] ?? null;
    const rowMedian = median(rowHistory);
    let consecutiveFailures = 0;
    for (const row of sourceHistory) {
      if (String(row.outcome) === "FAILED" || n(row.success as number | null) === 0) consecutiveFailures += 1;
      else break;
    }
    const eventCounts = eventsBySource.get(source.id) ?? {};
    const caseCounts = casesBySource.get(source.id);
    const total = n(caseCounts?.total as number | null);
    // source_key is NOT NULL and globally UNIQUE, so every source row is distinct.
    const distinct = total;
    const unknowns = n(caseCounts?.unknowns as number | null);
    const unknownRatio = percent(unknowns, total);
    const geocode = geocodesBySource.get(source.id);
    const observation = observationsBySource.get(source.id);
    const warnings: string[] = [];
    if (consecutiveFailures >= 3) warnings.push("consecutive_failures");
    if (n(run?.parser_failures as number | null) > 0) warnings.push("parser_failures_recent");
    if (n(run?.schema_failures as number | null) > 0) warnings.push("schema_failures_recent");
    if (rowMedian !== null && latestRows !== null && rowMedian >= 4 && latestRows <= rowMedian * .25) warnings.push("row_count_collapse");
    if (rowMedian !== null && latestRows !== null && latestRows >= rowMedian * 4 && latestRows - rowMedian >= 10) warnings.push("row_count_spike");
    if (total > distinct) warnings.push("duplicate_source_keys");
    if (n(eventCounts.IDENTITY_AMBIGUITY) > 0) warnings.push("identity_ambiguity_recent");
    if (n(eventCounts.CASE_NOT_LISTED) >= 10 && (percent(n(eventCounts.CASE_NOT_LISTED), Math.max(total, 1)) ?? 0) >= .4) warnings.push("not_listed_storm_suspected");
    if (n(eventCounts.CASE_CREATED) >= 10 && (percent(n(eventCounts.CASE_CREATED), Math.max(total, 1)) ?? 0) >= .5) warnings.push("case_created_storm_suspected");
    if (n(eventCounts.CASE_REAPPEARED) >= 5) warnings.push("reappearance_churn_suspected");
    if (total >= 5 && (unknownRatio ?? 0) >= .5) warnings.push("unknown_status_spike");
    if (n(geocode?.failed as number | null) >= 5) warnings.push("geocode_failure_spike");
    result.set(source.id, {
      window_hours: WINDOW_HOURS, observations: n(run?.observations as number | null), successful_observations: n(run?.successful_observations as number | null), failed_observations: n(run?.failed_observations as number | null),
      success_rate: percent(n(run?.successful_observations as number | null), n(run?.observations as number | null)), consecutive_failures: consecutiveFailures, last_failure_at: typeof run?.last_failure_at === "string" ? run.last_failure_at : null,
      parser_failures: n(run?.parser_failures as number | null), schema_failures: n(run?.schema_failures as number | null), reconciliation_failures: n(run?.reconciliation_failures as number | null),
      rows: { latest: latestRows, median: rowMedian, min: rowHistory.length ? Math.min(...rowHistory) : null, max: rowHistory.length ? Math.max(...rowHistory) : null },
      events: eventCounts,
      cases: { total, active: n(caseCounts?.active as number | null), distinct_source_keys: distinct, duplicate_source_keys: Math.max(0, total - distinct), unknown_statuses: unknowns, unknown_ratio: unknownRatio },
      geocoding: { failed: n(geocode?.failed as number | null), pending: n(geocode?.pending as number | null), processing: n(geocode?.processing as number | null) },
      collector: observation && (n(observation.observations as number | null) > 0 || typeof observation.first_successful_observation_at === "string") ? { observations: n(observation.observations as number | null), completed: n(observation.completed as number | null), failed: n(observation.failed as number | null), non_empty: n(observation.non_empty as number | null), valid_empty: n(observation.valid_empty as number | null), first_observation_at: typeof observation.first_successful_observation_at === "string" ? observation.first_successful_observation_at : null, last_observation_at: typeof observation.last_observation_at === "string" ? observation.last_observation_at : null, max_rows: n(observation.max_rows as number | null), ingestion_latency_ms: observation.ingestion_latency_ms === null ? null : n(observation.ingestion_latency_ms as number | null) } : null,
      warnings,
    });
  }
  return result;
}

async function counts(db: D1Database) {
  const [outbox, geocoding, collector] = await Promise.all([
    db.prepare("SELECT COALESCE(SUM(CASE WHEN status IN ('PENDING','PROCESSING') THEN 1 ELSE 0 END),0) pending,COALESCE(SUM(CASE WHEN status='FAILED' THEN 1 ELSE 0 END),0) failed FROM notification_outbox").first<{ pending: number; failed: number }>(),
    db.prepare("SELECT COALESCE(SUM(CASE WHEN status='PENDING' THEN 1 ELSE 0 END),0) pending,COALESCE(SUM(CASE WHEN status='PROCESSING' THEN 1 ELSE 0 END),0) processing,COALESCE(SUM(CASE WHEN status='FOUND' THEN 1 ELSE 0 END),0) found,COALESCE(SUM(CASE WHEN status='NOT_FOUND' THEN 1 ELSE 0 END),0) not_found,COALESCE(SUM(CASE WHEN status='FAILED' THEN 1 ELSE 0 END),0) failed FROM geocode_cache").first<GeocodeCounts>(),
    db.prepare("SELECT COALESCE(SUM(signature_failure_count),0) signature_failures,COALESCE(SUM(replay_rejected_count),0) replay_rejections,COALESCE(SUM(timestamp_rejected_count),0) timestamp_rejections,COALESCE(SUM(source_unauthorized_count),0) source_unauthorized,COALESCE(SUM(body_hash_failure_count),0) body_hash_failures,COALESCE(SUM(invalid_observation_count),0) invalid_observations FROM collector_rejection_metrics").first<Record<string, number>>(),
  ]);
  return { outbox: outbox ?? { pending: 0, failed: 0 }, geocoding: geocoding ?? { pending: 0, processing: 0, found: 0, not_found: 0, failed: 0 }, collector: collector ?? {} };
}

function readiness(source: SourceDefinition, quality: Quality, lifecycle: "PUBLIC" | "SHADOW") {
  if (lifecycle === "PUBLIC") return null;
  const collector = quality.collector;
  const days = collector?.first_observation_at && collector.last_observation_at ? Math.floor((Date.parse(collector.last_observation_at) - Date.parse(collector.first_observation_at)) / 86_400_000) : 0;
  const evidence = { total_observations: collector?.observations ?? quality.observations, successful_observations: collector?.completed ?? quality.successful_observations, failed_observations: collector?.failed ?? quality.failed_observations, non_empty_observations: collector?.non_empty ?? 0, valid_empty_observations: collector?.valid_empty ?? 0, distinct_cases: quality.cases.distinct_source_keys, simultaneous_max_cases: collector?.max_rows ?? quality.rows.max ?? 0, status_changes: n(quality.events.STATUS_CHANGED), unit_changes: n(quality.events.UNITS_CHANGED), not_listed: n(quality.events.CASE_NOT_LISTED), reappearances: n(quality.events.CASE_REAPPEARED), identity_ambiguity: n(quality.events.IDENTITY_AMBIGUITY), observation_days: Math.max(0, days), first_observation_at: collector?.first_observation_at ?? null, last_observation_at: collector?.last_observation_at ?? null };
  const reasons: string[] = [];
  if (source.id === "chiayi-city-fire") {
    if (evidence.distinct_cases < 3) reasons.push("insufficient_distinct_case_evidence");
    if (evidence.simultaneous_max_cases < 2) reasons.push("insufficient_simultaneous_case_evidence");
    if (evidence.status_changes + evidence.unit_changes + evidence.reappearances < 2) reasons.push("insufficient_identity_lifecycle_evidence");
    return { status: reasons.length ? "SHADOW_IMMATURE" : "PUBLIC_CANDIDATE", reasons, evidence };
  }
  if (source.id === "taoyuan-fire") {
    if (evidence.valid_empty_observations < 1) reasons.push("valid_empty_contract_not_observed");
    if (evidence.observation_days < 2) reasons.push("long_term_identity_evidence_accumulating");
    if (evidence.identity_ambiguity > 0) reasons.push("recent_identity_ambiguity_requires_review");
    return { status: reasons.length ? "SHADOW_OBSERVING" : "PUBLIC_CANDIDATE", reasons, evidence };
  }
  return { status: quality.warnings.length ? "PUBLIC_BLOCKED" : "SHADOW_OBSERVING", reasons: quality.warnings.length ? quality.warnings : ["source_specific_readiness_policy_not_configured"], evidence };
}

function sourceHealth(source: SourceDefinition, data: Snapshot, quality: Quality, config: AppConfig, now: Date) {
  const transport = activeTransport(config, source);
  const successAt = data.latestSuccessful?.finished_at ?? data.latestSuccessful?.started_at ?? null;
  const threshold = Math.max(config.healthMaxCrawlAgeMinutes, source.crawl.intervalMinutes * 3);
  const age = successAt ? Math.max(0, now.getTime() - Date.parse(successAt)) : Number.POSITIVE_INFINITY;
  const freshness = !successAt ? "unknown" : age <= threshold * 60_000 ? "fresh" : age <= threshold * 120_000 ? "delayed" : "stale";
  const runningAge = data.latestOperational ? Math.max(0, now.getTime() - Date.parse(data.latestOperational.started_at)) : Number.POSITIVE_INFINITY;
  const reasons: string[] = [];
  if (freshness === "stale" || freshness === "unknown") reasons.push(transport === "COLLECTOR" ? "no_recent_successful_observation" : "no_recent_successful_crawl");
  else if (freshness === "delayed") reasons.push("source_freshness_delayed");
  if (transport === "COLLECTOR" && (!data.collector || now.getTime() - Date.parse(data.collector.last_seen_at) > threshold * 60_000)) reasons.push("collector_offline");
  if (transport === "COLLECTOR" && data.collector?.last_kind === "FETCH_FAILURE" &&
      (!successAt || Date.parse(data.collector.last_seen_at) > Date.parse(successAt))) {
    reasons.push("collector_fetch_failed");
    if (data.collector.certificate_expired === 1) reasons.push("source_certificate_expired");
  }
  if (data.latestOperational?.outcome === "FAILED") reasons.push("latest_crawl_failed");
  if (data.latestOperational?.outcome === "RUNNING") reasons.push(runningAge <= config.crawlerLeaseSeconds * 1_000 ? "crawl_in_progress" : "crawler_run_stalled");
  if (data.latestSuccessful?.listing_complete === 0) reasons.push("source_listing_truncated");
  for (const warning of quality.warnings) if (!reasons.includes(warning)) reasons.push(warning);
  let operational: "HEALTHY" | "DEGRADED" | "STALE" | "FAILING" = "HEALTHY";
  if (quality.consecutive_failures >= 3 || (data.latestOperational?.outcome === "FAILED" && freshness !== "fresh")) operational = "FAILING";
  else if (freshness === "stale" || freshness === "unknown") operational = "STALE";
  // Historical quality signals remain visible as source warnings. They become
  // an operational incident only when the current source is late, unavailable,
  // or its latest run is failing; otherwise a recovered source must not turn
  // the public serving health red for a full reporting window.
  else if (reasons.some((reason) => [
    "source_freshness_delayed", "collector_offline", "collector_fetch_failed",
    "latest_crawl_failed", "crawler_run_stalled", "source_listing_truncated",
  ].includes(reason))) operational = "DEGRADED";
  const lifecycle = config.publicSourceIds.includes(source.id) ? "PUBLIC" : "SHADOW";
  return {
    status: operational === "HEALTHY" ? "healthy" as const : "degraded" as const,
    source_id: source.id, municipality: source.municipality, display_name: source.displayName,
    operational_status: operational, lifecycle, freshness: freshness as "fresh" | "delayed" | "stale" | "unknown",
    reasons, warnings: quality.warnings, cadence_minutes: source.crawl.intervalMinutes, transport, collector_eligible: source.collectorEligible,
    active_transport: transport, collector_enabled: transport === "COLLECTOR", state: transport === "COLLECTOR" ? "ACTIVE" : "DIRECT_ACTIVE",
    lastCollectorSeenAt: data.collector?.last_seen_at ?? null, lastCollectorKind: data.collector?.last_kind ?? null,
    freshness_threshold_minutes: threshold, lastSuccessfulFetch: successAt, lastSourceUpdate: data.latestSuccessful?.source_last_modified_at ?? null,
    casesSeen: data.latestSuccessful?.row_count ?? 0, pagesFetched: data.latestSuccessful?.page_count ?? 0, pagesReported: data.latestSuccessful?.source_page_count ?? 0,
    listingComplete: data.latestSuccessful?.listing_complete === 1, adapter: { id: source.adapterId, version: sourceAdapter(source).parserVersion },
    latestRun: data.latestOperational, quality, readiness: readiness(source, quality, lifecycle),
  };
}

export async function health(db: D1Database, config: AppConfig, now = new Date()): Promise<Response> {
  const [snapshotBySource, qualityBySource, global] = await Promise.all([
    snapshots(db, config.sources, config),
    qualities(db, config.sources, now),
    counts(db),
  ]);
  const all = Object.fromEntries(config.sources.map((source) => [source.id, sourceHealth(source, snapshotBySource.get(source.id)!, qualityBySource.get(source.id)!, config, now)]));
  const publicSources = config.publicSources.map((source) => all[source.id]!);
  const sourceMap = Object.fromEntries(config.publicSources.map((source) => [source.id, all[source.id]!]));
  const degradedPublic = publicSources.some((source) => source.status !== "healthy");
  const allSources = Object.values(all);
  const degradedIngestion = allSources.some((source) => source.status !== "healthy");
  const publicReasons = [...new Set(publicSources.flatMap((source) => source.reasons))];
  const ingestionReasons = [...new Set(allSources.flatMap((source) => source.reasons))];
  if (degradedPublic) publicReasons.unshift("one_or_more_public_sources_degraded");
  if (degradedIngestion) ingestionReasons.unshift("one_or_more_ingest_sources_degraded");
  if (global.outbox.failed > 0) publicReasons.push("telegram_failed_outbox");
  if (global.outbox.pending > HEALTH_PENDING_OUTBOX_WARN_THRESHOLD) publicReasons.push("telegram_pending_backlog");
  const publicStatus: LegacyHealthStatus = publicReasons.length ? "degraded" : "healthy";
  const ingestionStatus: LegacyHealthStatus = ingestionReasons.length ? "degraded" : "healthy";
  const compactIngestion = Object.fromEntries(Object.entries(all).map(([id, source]) => [id, {
    source_id: source.source_id, municipality: source.municipality, display_name: source.display_name,
    status: source.status, operational_status: source.operational_status, lifecycle: source.lifecycle, freshness: source.freshness,
    reasons: source.reasons, warnings: source.warnings, transport: source.transport, active_transport: source.active_transport,
    collector_enabled: source.collector_enabled, state: source.state, lastSuccessfulFetch: source.lastSuccessfulFetch, lastCollectorSeenAt: source.lastCollectorSeenAt,
    casesSeen: source.casesSeen, quality: source.quality, readiness: source.readiness,
  }]));
  const single = config.publicSources.length === 1 ? sourceMap[config.publicSources[0]!.id] : null;
  return jsonResponse({
    status: publicStatus, reasons: publicReasons, scope: "nationwide_public_sources",
    public_status: { status: publicStatus, reasons: publicReasons, healthy_sources: publicSources.filter((source) => source.status === "healthy").length, enabled_sources: config.publicSources.length },
    ingestion_status: { status: ingestionStatus, reasons: ingestionReasons, healthy_sources: allSources.filter((source) => source.status === "healthy").length, enabled_sources: config.sources.length },
    healthy_sources: publicSources.filter((source) => source.status === "healthy").length, enabled_sources: config.publicSources.length,
    sources: sourceMap, ingestion_sources: compactIngestion, ...(single ? { source: single } : {}),
    collector: { enabled: config.collectorEnabled, active_sources: config.collectorSourceIds.length, security_rejections: global.collector },
    telegram: { enabled: config.telegramEnabled, ...global.outbox }, geocoding: global.geocoding,
  }, publicSources.length > 0 && publicSources.every((source) => source.status !== "healthy") ? 503 : 200);
}

export async function systemStatus(db: D1Database, config: AppConfig): Promise<Response> {
  const [snapshotBySource, global] = await Promise.all([
    snapshots(db, config.publicSources, config),
    counts(db),
  ]);
  return jsonResponse({ data: { sources: Object.fromEntries(snapshotBySource), ...global }, meta: API_ATTRIBUTION });
}
