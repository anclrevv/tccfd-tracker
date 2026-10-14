/**
 * Scheduled monitoring runtime.
 *
 * This is intentionally downstream of ingestion: it reads bounded crawler
 * metadata and writes only the isolated monitoring_* tables. A failure here
 * is caught by runScheduledMonitoringSafely and cannot alter source polling,
 * collector submission, reconciliation, cases, or notification delivery.
 */
import type { AppConfig } from "../config";
import { acquireCrawlerLease, releaseCrawlerLease } from "../crawler/lease";
import { evaluateOperationalAlertPolicy, type AlertPolicyState } from "./alert-policy";
import {
  listMonitoringAlertStates,
  persistOperationalAlerts,
  pruneMonitoringAlertState,
} from "./alert-state-store";
import { readMonitoringData, type MonitoringDataProjection } from "./data-adapter";
import {
  evaluateTaoyuanMultipageCanary,
  type TaoyuanCanaryReport,
  type TaoyuanCrawlerMetadata,
} from "./taoyuan-multipage-canary";
import { persistTaoyuanCanary, pruneTaoyuanCanaryEvidence } from "./taoyuan-canary-store";
import { evaluateSourceHealth, type SourceHealthResult } from "./source-health";
import { runOperationalAlertRuntime } from "../ops-alerts/runtime";
import { createOperationalTelegramSender } from "../ops-alerts/worker-sender";

const TAOYUAN_SOURCE_ID = "taoyuan-fire";
const TAOYUAN_RUN_LIMIT = 100;
const MONITORING_RUN_RETENTION_DAYS = 30;
// A separate named lease on the existing lease table prevents overlapping
// monitoring evaluations without interacting with any source-specific crawl.
export const MONITORING_LEASE_SOURCE_ID = "monitoring-runtime";
export const MONITORING_LEASE_SECONDS = 110;

interface RunRow {
  id: number;
  source_id: string;
  started_at: string;
  finished_at: string | null;
  success: number;
  outcome: string;
  error_type: string | null;
  error_message: string | null;
  parser_version: string | null;
  page_count: number | null;
  source_page_count: number | null;
  row_count: number | null;
  listing_complete: number | null;
}
export interface MonitoringExecution {
  status: "COMPLETED" | "FAILED" | "SKIPPED";
  startedAt: string;
  finishedAt: string;
  sourceCount: number;
  activeAlertCount: number;
  recoveredAlertCount: number;
  taoyuanCanary: TaoyuanCanaryReport | null;
  errorType?: string;
}
export interface OperationalAlertBindings {
  opsTelegramBotToken?: string;
}
function iso(now: Date): string {
  if (!Number.isFinite(now.getTime())) throw new Error("monitoring clock must be valid");
  return now.toISOString();
}
function safeError(error: unknown): { type: string; message: string } {
  const type = error instanceof Error ? error.name : "UnknownError";
  const raw = error instanceof Error ? error.message : "Monitoring execution failed";
  // Monitoring data must never be a path for credentials/body content into D1.
  return { type: type.slice(0, 80), message: raw.replace(/[\r\n]/gu, " ").slice(0, 240) };
}
function currentTaoyuanStatus(run: TaoyuanCrawlerMetadata | undefined):
  "CURRENT_MULTIPAGE_HEALTHY" | "CURRENT_SINGLE_PAGE_HEALTHY" | "CURRENT_FAIL_CLOSED" | "CURRENT_UNKNOWN" {
  if (!run) return "CURRENT_UNKNOWN";
  const completed = String(run.outcome ?? "").toUpperCase() === "COMPLETED" && (run.success === 1 || run.success === true);
  const pages = run.page_count;
  const sourcePages = run.source_page_count;
  const complete = run.listing_complete === 1 || run.listing_complete === true;
  if (!completed || !complete || !Number.isInteger(pages) || !Number.isInteger(sourcePages) || pages === null || pages === undefined || sourcePages === null || sourcePages === undefined || pages < 1 || sourcePages < 1 || pages > sourcePages) {
    return "CURRENT_FAIL_CLOSED";
  }
  if (pages >= 2 && sourcePages >= 2) return "CURRENT_MULTIPAGE_HEALTHY";
  return pages === 1 && sourcePages === 1 ? "CURRENT_SINGLE_PAGE_HEALTHY" : "CURRENT_UNKNOWN";
}

function latestTerminalTaoyuanRun(rows: readonly RunRow[]): RunRow | undefined {
  return rows.find((row) => {
    const outcome = String(row.outcome ?? "").toUpperCase();
    return outcome === "COMPLETED" || outcome === "FAILED";
  });
}

async function taoyuanRuns(db: D1Database): Promise<RunRow[]> {
  const result = await db.prepare(`
    SELECT id, source_id, started_at, finished_at, success, outcome,
      error_type, error_message, parser_version, page_count,
      source_page_count, row_count, listing_complete
    FROM crawler_runs
    WHERE source_id = ?
    ORDER BY id DESC
    LIMIT ?
  `).bind(TAOYUAN_SOURCE_ID, TAOYUAN_RUN_LIMIT).all<RunRow>();
  return result.results;
}

function asCanaryRuns(rows: readonly RunRow[]): TaoyuanCrawlerMetadata[] {
  return rows.map((row) => ({
    ...row,
    success: row.success === 1,
    listing_complete: row.listing_complete === null ? null : row.listing_complete === 1,
  }));
}

function alertState(rows: Awaited<ReturnType<typeof listMonitoringAlertStates>>): AlertPolicyState {
  return {
    active: rows.map((row) => ({
      key: row.dedupe_key,
      severity: row.severity as "INFO" | "WARNING" | "CRITICAL" | "RECOVERED",
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_observed_at,
      lastEmittedAt: row.last_notification_at,
    })),
  };
}

function healthResults(projection: MonitoringDataProjection, now: string): SourceHealthResult[] {
  return projection.sources.map((source) => evaluateSourceHealth({
    sourceId: source.sourceId,
    displayName: source.displayName,
    municipality: source.municipality,
    cadenceMinutes: source.cadence.effectiveCadenceMinutes,
    now,
    lastSuccessfulAt: source.latestSuccessfulObservationAt,
    latestAttemptAt: source.latestAttemptAt,
    latestOutcome: source.latestOutcome,
    consecutiveFailures: source.consecutiveFailures,
    recentFailures: source.failureCounts.total,
    parserFailures: source.failureCounts.parser,
    schemaFailures: source.failureCounts.schema,
    reconciliationFailures: source.failureCounts.reconciliation,
    failureKind: source.latestFailureKind,
    transport: source.transport,
    collector: source.transport === "COLLECTOR" ? {
      lastSeenAt: source.collector.lastSeenAt,
      fetchedAt: source.collector.latestFetchedAt,
      receivedAt: source.collector.latestReceivedAt,
      completedAt: source.collector.latestCompletedAt,
      ...(source.collector.lastKind ? { lastKind: source.collector.lastKind } : {}),
    } : null,
  }));
}

async function startRun(db: D1Database, startedAt: string): Promise<number> {
  const result = await db.prepare(`
    INSERT INTO monitoring_runs (started_at, status, created_at)
    VALUES (?, 'RUNNING', ?)
  `).bind(startedAt, startedAt).run();
  const id = Number(result.meta.last_row_id);
  if (!Number.isInteger(id) || id < 1) throw new Error("monitoring run insert failed");
  return id;
}

async function finishRun(
  db: D1Database,
  id: number,
  execution: MonitoringExecution,
  error?: { type: string; message: string },
): Promise<void> {
  await db.prepare(`
    UPDATE monitoring_runs
    SET finished_at=?, status=?, source_count=?, active_alert_count=?,
      recovered_alert_count=?, error_type=?, error_message=?
    WHERE id=? AND status='RUNNING'
  `).bind(
    execution.finishedAt, execution.status, execution.sourceCount,
    execution.activeAlertCount, execution.recoveredAlertCount,
    error?.type ?? null, error?.message ?? null, id,
  ).run();
}

async function pruneRuns(db: D1Database, now: Date): Promise<void> {
  const cutoff = new Date(now);
  cutoff.setUTCDate(cutoff.getUTCDate() - MONITORING_RUN_RETENTION_DAYS);
  await db.prepare("DELETE FROM monitoring_runs WHERE finished_at IS NOT NULL AND finished_at < ?")
    .bind(cutoff.toISOString()).run();
}

async function bootstrapOperationalDelivery(db: D1Database): Promise<boolean> {
  const existing = await db.prepare("SELECT singleton FROM ops_alert_delivery_bootstrap WHERE singleton = 1")
    .first<{ singleton: number }>();
  if (existing) return false;
  // The monitoring lease serializes normal Cron executions.  Insert only after
  // the baseline enqueue succeeds, so a transient D1 error cannot silently
  // suppress initial observations.
  return true;
}

async function markOperationalDeliveryBootstrapped(db: D1Database, now: string): Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO ops_alert_delivery_bootstrap (singleton, initialized_at) VALUES (1, ?)")
    .bind(now).run();
}

async function runOperationalDeliverySafely(
  db: D1Database,
  config: AppConfig,
  alerts: readonly import("./alert-policy").OperationalAlert[],
  now: string,
  bindings: OperationalAlertBindings,
): Promise<void> {
  if (!config.opsTelegramEnabled) return;
  const token = bindings.opsTelegramBotToken;
  if (!token || !config.opsTelegramChannelId) {
    console.error(JSON.stringify({ event: "ops_alert_delivery", outcome: "SKIPPED", reason: "missing_configuration" }));
    return;
  }
  try {
    const bootstrap = await bootstrapOperationalDelivery(db);
    const result = await runOperationalAlertRuntime(db, alerts, {
      enabled: true,
      bootstrap,
      sender: createOperationalTelegramSender(token),
      destination: config.opsTelegramChannelId,
    });
    if (bootstrap) await markOperationalDeliveryBootstrapped(db, now);
    console.log(JSON.stringify({
      event: "ops_alert_delivery", outcome: "COMPLETED", bootstrap,
      queued: result.enqueue.queued, sent: result.processing?.sent ?? 0,
      retried: result.processing?.retried ?? 0, failed: result.processing?.failed ?? 0,
    }));
  } catch (error) {
    // Operations delivery is downstream of monitoring, and must never turn a
    // notification failure into a crawler or monitoring failure.
    console.error(JSON.stringify({
      event: "ops_alert_delivery", outcome: "FAILED",
      error_type: error instanceof Error ? error.name : "UnknownError",
    }));
  }
}

/**
 * Execute one bounded monitoring evaluation. It has no official network I/O
 * and reads no case or case-event rows. Call the safe wrapper from Cron.
 */
export async function runScheduledMonitoring(
  db: D1Database,
  config: AppConfig,
  now = new Date(),
  bindings: OperationalAlertBindings = {},
): Promise<MonitoringExecution> {
  const startedAt = iso(now);
  const lease = await acquireCrawlerLease(
    db, now, MONITORING_LEASE_SECONDS, crypto.randomUUID(), MONITORING_LEASE_SOURCE_ID,
  );
  if (!lease) {
    return {
      status: "SKIPPED", startedAt, finishedAt: new Date().toISOString(),
      sourceCount: 0, activeAlertCount: 0, recoveredAlertCount: 0, taoyuanCanary: null,
    };
  }
  let runId: number | null = null;
  try {
    runId = await startRun(db, startedAt);
    const [projection, prior, taoRuns] = await Promise.all([
      readMonitoringData(db, config, { now }),
      listMonitoringAlertStates(db, { state: "ACTIVE", limit: 200 }),
      config.ingestSourceIds.includes(TAOYUAN_SOURCE_ID) ? taoyuanRuns(db) : Promise.resolve([]),
    ]);
    const sourceHealth = healthResults(projection, startedAt);
    let taoyuanCanary: TaoyuanCanaryReport | null = null;
    if (config.ingestSourceIds.includes(TAOYUAN_SOURCE_ID)) {
      const latest = latestTerminalTaoyuanRun(taoRuns);
      const canaryRuns = asCanaryRuns(taoRuns);
      const latestTerminalCanaryRun = canaryRuns.find((run) => {
        const outcome = String(run.outcome ?? "").toUpperCase();
        return outcome === "COMPLETED" || outcome === "FAILED";
      });
      taoyuanCanary = evaluateTaoyuanMultipageCanary({ runs: canaryRuns });
      await persistTaoyuanCanary(db, {
        report: taoyuanCanary,
        observed_at: startedAt,
        current: {
          status: currentTaoyuanStatus(latestTerminalCanaryRun),
          observed_at: latest?.finished_at ?? latest?.started_at ?? startedAt,
          run_id: latest?.id ?? null,
          parser_version: latest?.parser_version ?? null,
          page_count: latest?.page_count ?? null,
          source_page_count: latest?.source_page_count ?? null,
          total_rows: latest?.row_count ?? null,
          listing_complete: latest?.listing_complete === null || latest?.listing_complete === undefined
            ? null : latest.listing_complete === 1,
        },
      });
    }
    const policy = evaluateOperationalAlertPolicy({
      now: startedAt,
      sources: sourceHealth,
      previous: alertState(prior),
      taoyuanCanary,
    });
    await persistOperationalAlerts(db, policy.alerts, { recordedAt: startedAt });
    await runOperationalDeliverySafely(db, config, policy.alerts, startedAt, bindings);
    await Promise.all([
      pruneMonitoringAlertState(db, now),
      pruneRuns(db, now),
      pruneTaoyuanCanaryEvidence(db, now),
    ]);
    const execution: MonitoringExecution = {
      status: "COMPLETED",
      startedAt,
      finishedAt: new Date().toISOString(),
      sourceCount: projection.sources.length,
      activeAlertCount: policy.activeAlerts.length,
      recoveredAlertCount: policy.recoveredAlerts.length,
      taoyuanCanary,
    };
    await finishRun(db, runId, execution);
    return execution;
  } catch (error) {
    const details = safeError(error);
    const execution: MonitoringExecution = {
      status: "FAILED", startedAt, finishedAt: new Date().toISOString(),
      sourceCount: 0, activeAlertCount: 0, recoveredAlertCount: 0, taoyuanCanary: null,
      errorType: details.type,
    };
    if (runId !== null) {
      try { await finishRun(db, runId, execution, details); } catch { /* isolated best effort */ }
    }
    throw error;
  } finally {
    await releaseCrawlerLease(db, lease).catch(() => false);
  }
}
/** Never allow a monitor fault to reject or interrupt the scheduled crawler. */
export async function runScheduledMonitoringSafely(
  db: D1Database,
  config: AppConfig,
  now = new Date(),
  bindings: OperationalAlertBindings = {},
): Promise<MonitoringExecution> {
  try {
    const result = await runScheduledMonitoring(db, config, now, bindings);
    console.log(JSON.stringify({
      event: "operational_monitoring", outcome: result.status,
      source_count: result.sourceCount, active_alert_count: result.activeAlertCount,
      recovered_alert_count: result.recoveredAlertCount,
      taoyuan_multipage: result.taoyuanCanary?.status ?? "NOT_CONFIGURED",
    }));
    return result;
  } catch (error) {
    const details = safeError(error);
    console.error(JSON.stringify({
      event: "operational_monitoring", outcome: "FAILED",
      error_type: details.type, error: details.message,
    }));
    return {
      status: "FAILED", startedAt: iso(now), finishedAt: new Date().toISOString(),
      sourceCount: 0, activeAlertCount: 0, recoveredAlertCount: 0,
      taoyuanCanary: null, errorType: details.type,
    };
  }
}
