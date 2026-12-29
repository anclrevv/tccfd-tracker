import type { AppConfig } from "../config";
import { activeTransport } from "../sources/scheduler";
import type { SourceDefinition } from "../sources/types";
import { publicCachePolicy } from "./cache-policy";
import { jsonResponse } from "./common";

type Freshness = "fresh" | "delayed" | "stale" | "unknown";
type OperationalStatus = "HEALTHY" | "DEGRADED" | "STALE" | "FAILING";

interface SourceSnapshotRow {
  source_id: string;
  latest_started_at: string | null;
  latest_finished_at: string | null;
  latest_outcome: "RUNNING" | "COMPLETED" | "FAILED" | "SKIPPED" | null;
  last_success_at: string | null;
  listing_complete: number | null;
  last_seen_at: string | null;
  certificate_expired: number | null;
  last_kind: "HEARTBEAT" | "FETCH_FAILURE" | null;
}

interface MonitoringRow { finished_at: string | null }
interface OutboxRow { pending: number; failed: number }

// Counts larger than this are operationally equivalent to a backlog. Capping
// the index reads keeps a public dashboard request independent of table size.
export const COMPACT_HEALTH_OUTBOX_COUNT_CAP = 1_000;

function configuredValues(count: number): string {
  return Array.from({ length: count }, () => "(?)").join(",");
}

async function readSourceSnapshots(db: D1Database, sourceIds: readonly string[]): Promise<readonly SourceSnapshotRow[]> {
  if (!sourceIds.length) return [];
  const values = configuredValues(sourceIds.length);
  const result = await db.prepare(`
    WITH configured(source_id) AS (VALUES ${values}),
    selected AS MATERIALIZED (
      SELECT source_id,
        (SELECT id FROM crawler_runs
          WHERE source_id = configured.source_id AND outcome != 'SKIPPED'
          ORDER BY id DESC LIMIT 1) AS latest_id,
        (SELECT id FROM crawler_runs
          WHERE source_id = configured.source_id AND success = 1
          ORDER BY id DESC LIMIT 1) AS success_id
      FROM configured
    )
    SELECT selected.source_id,
      contact.last_seen_at,
      contact.last_kind,
      contact.last_fetch_error='TLS_CERT_EXPIRED' AS certificate_expired,
      latest.started_at AS latest_started_at,
      latest.finished_at AS latest_finished_at,
      latest.outcome AS latest_outcome,
      COALESCE(success.finished_at, success.started_at) AS last_success_at,
      success.listing_complete
    FROM selected
    LEFT JOIN crawler_runs latest ON latest.id = selected.latest_id
    LEFT JOIN crawler_runs success ON success.id = selected.success_id
    LEFT JOIN collector_status contact ON contact.rowid = (
      SELECT rowid FROM collector_status WHERE source_id = selected.source_id
      ORDER BY last_seen_at DESC, rowid DESC LIMIT 1
    )
    ORDER BY selected.source_id
  `).bind(...sourceIds).all<SourceSnapshotRow>();
  return result.results ?? [];
}

async function readMonitoringTimestamp(db: D1Database): Promise<MonitoringRow | null> {
  return db.prepare(`
    SELECT finished_at FROM monitoring_runs
    WHERE status = 'COMPLETED'
    ORDER BY finished_at DESC LIMIT 1
  `).first<MonitoringRow>();
}

async function readOutboxSummary(db: D1Database): Promise<OutboxRow> {
  const limit = COMPACT_HEALTH_OUTBOX_COUNT_CAP + 1;
  return await db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM (
        SELECT 1 FROM notification_outbox
        WHERE status IN ('PENDING', 'PROCESSING') LIMIT ?
      )) AS pending,
      (SELECT COUNT(*) FROM (
        SELECT 1 FROM notification_outbox
        WHERE status = 'FAILED' LIMIT ?
      )) AS failed
  `).bind(limit, limit).first<OutboxRow>() ?? { pending: 0, failed: 0 };
}

function timestamp(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function compactSource(
  row: SourceSnapshotRow | undefined,
  source: SourceDefinition,
  config: AppConfig,
  thresholdMinutes: number,
  now: Date,
) {
  const successAt = row?.last_success_at ?? null;
  const successTime = timestamp(successAt);
  const age = successTime === null ? Number.POSITIVE_INFINITY : Math.max(0, now.getTime() - successTime);
  const freshness: Freshness = successTime === null
    ? "unknown"
    : age <= thresholdMinutes * 60_000
      ? "fresh"
      : age <= thresholdMinutes * 120_000 ? "delayed" : "stale";
  const latestStarted = timestamp(row?.latest_started_at ?? null);
  const runningAge = latestStarted === null ? Number.POSITIVE_INFINITY : Math.max(0, now.getTime() - latestStarted);
  const transport = activeTransport(config, source);
  // FETCH_FAILURE reports have no crawler_run. This timestamp is arrival
  // time, not an observation or a successful refresh of the listing.
  const lastSeen = transport === "COLLECTOR" ? row?.last_seen_at ?? null : null;
  const runAt = row?.latest_finished_at ?? row?.latest_started_at ?? null;
  const fetchFailed = row?.last_kind === "FETCH_FAILURE" && (timestamp(lastSeen) ?? 0) > (timestamp(runAt) ?? 0);
  const latestFailed = fetchFailed || row?.latest_outcome === "FAILED";
  const stalled = row?.latest_outcome === "RUNNING" && runningAge > config.crawlerLeaseSeconds * 1_000;
  const reasons: string[] = [];
  if (freshness === "stale" || freshness === "unknown") {
    reasons.push(transport === "COLLECTOR" ? "no_recent_successful_observation" : "no_recent_successful_crawl");
  } else if (freshness === "delayed") reasons.push("source_freshness_delayed");
  if (fetchFailed) {
    reasons.push("collector_fetch_failed");
    if (row?.certificate_expired === 1) reasons.push("source_certificate_expired");
  }
  else if (row?.latest_outcome === "FAILED") reasons.push("latest_crawl_failed");
  if (stalled) reasons.push("crawler_run_stalled");
  if (row?.listing_complete === 0) reasons.push("source_listing_truncated");

  let operationalStatus: OperationalStatus = "HEALTHY";
  if (latestFailed && (freshness === "stale" || freshness === "unknown")) operationalStatus = "FAILING";
  else if (freshness === "stale" || freshness === "unknown") operationalStatus = "STALE";
  else if (freshness === "delayed" || latestFailed || stalled || row?.listing_complete === 0) operationalStatus = "DEGRADED";

  return {
    source_id: source.id,
    municipality: source.municipality,
    status: operationalStatus === "HEALTHY" ? "healthy" as const : "degraded" as const,
    operational_status: operationalStatus,
    freshness,
    reasons,
    last_success_at: successAt,
    lastSuccessfulFetch: successAt,
    last_collector_seen_at: lastSeen,
    latest_attempt_at: fetchFailed ? lastSeen : runAt,
  };
}

/**
 * Public, bounded operational projection for high-frequency dashboard reads.
 *
 * It intentionally does not include recent quality windows, cases, events,
 * geocoding, collector identity, error text, or any shadow-source identifier.
 * Auxiliary monitoring/outbox failures are isolated from source freshness.
 */
export async function compactHealth(request: Request, db: D1Database, config: AppConfig, now = new Date()): Promise<Response> {
  // Ingest health contributes only to aggregate counts/reasons. Only the
  // public subset is serialized, so shadow source identities cannot leak.
  const ingestIds = config.ingestSources.map((source) => source.id);
  const [sourceRead, monitoringRead, outboxRead] = await Promise.allSettled([
    readSourceSnapshots(db, ingestIds),
    readMonitoringTimestamp(db),
    readOutboxSummary(db),
  ]);
  const rows = sourceRead.status === "fulfilled" ? sourceRead.value : [];
  const byId = new Map(rows.map((row) => [row.source_id, row]));
  const project = (source: SourceDefinition) => {
    const threshold = Math.max(config.healthMaxCrawlAgeMinutes, source.crawl.intervalMinutes * 3);
    return compactSource(byId.get(source.id), source, config, threshold, now);
  };
  const allSources = config.ingestSources.map(project);
  const sources = Object.fromEntries(config.publicSources.map((source) => [source.id, project(source)]));
  const sourceValues = Object.values(sources);
  const allUnavailable = sourceValues.length > 0 && sourceValues.every((source) => source.status !== "healthy");
  const monitoring = monitoringRead.status === "fulfilled" ? monitoringRead.value : null;
  const outbox = outboxRead.status === "fulfilled" ? outboxRead.value : null;
  const pending = outbox === null ? null : Math.min(outbox.pending, COMPACT_HEALTH_OUTBOX_COUNT_CAP);
  const failed = outbox === null ? null : Math.min(outbox.failed, COMPACT_HEALTH_OUTBOX_COUNT_CAP);
  const truncated = outbox !== null && (outbox.pending > COMPACT_HEALTH_OUTBOX_COUNT_CAP || outbox.failed > COMPACT_HEALTH_OUTBOX_COUNT_CAP);
  const summary = (items: typeof allSources, scopeReason: string) => {
    const reasons = [...new Set(items.flatMap((source) => source.reasons))];
    if (items.some((source) => source.status !== "healthy")) reasons.unshift(scopeReason);
    return {
      status: reasons.length ? "degraded" as const : "healthy" as const,
      reasons,
      healthy_sources: items.filter((source) => source.status === "healthy").length,
      enabled_sources: items.length,
    };
  };
  const publicStatus = summary(sourceValues, "one_or_more_public_sources_degraded");
  const ingestionStatus = summary(allSources, "one_or_more_ingest_sources_degraded");

  return jsonResponse({
    status: publicStatus.status,
    generated_at: now.toISOString(),
    public_status: publicStatus,
    ingestion_status: ingestionStatus,
    configured: {
      public_sources: config.publicSourceIds.length,
      ingest_sources: config.ingestSourceIds.length,
      collector_sources: config.collectorEnabled ? config.collectorSourceIds.length : 0,
    },
    monitoring: { last_completed_at: monitoring?.finished_at ?? null },
    outbox: { pending, failed, truncated },
    sources,
  }, allUnavailable ? 503 : 200, publicCachePolicy(request, "compact-health"));
}
