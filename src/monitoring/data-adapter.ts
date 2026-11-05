import { activeTransport, scheduledSources } from "../sources/scheduler";
import type { AppConfig } from "../config";
import type { SourceDefinition } from "../sources/types";

/**
 * Read-only monitoring projection options. The adapter deliberately accepts a
 * collector cadence override because the collector timer is operated outside
 * the Worker and is not represented in the Worker cron configuration.
 */
export interface MonitoringDataAdapterOptions {
  now?: Date;
  historyWindowMinutes?: number;
  schedulerHorizonMinutes?: number;
  sourceIds?: readonly string[];
  collectorCadenceMinutes?: number | Readonly<Record<string, number>>;
  /** Hard per-source cap for crawler metadata used by a live evaluation. */
  maxRunsPerSource?: number;
  /** Hard per-source cap for collector observations used by a live evaluation. */
  maxCollectorObservationsPerSource?: number;
}

export interface EffectiveCadence {
  transport: "DIRECT" | "COLLECTOR";
  configuredCadenceMinutes: number;
  effectiveCadenceMinutes: number;
  schedulerRotationFactor: number;
  schedulerMaxSourcesPerInvocation: number | null;
  collectorCadenceMinutes: number | null;
  observedCollectorCadenceMinutes: number | null;
  evidence: "SCHEDULER_SIMULATION" | "COLLECTOR_OVERRIDE" | "COLLECTOR_OBSERVED" | "REGISTRY_FALLBACK";
}

export interface MonitoringSourceProjection {
  sourceId: string;
  municipality: string;
  displayName: string;
  lifecycle: "PUBLIC" | "SHADOW";
  transport: "DIRECT" | "COLLECTOR";
  cadence: EffectiveCadence;
  latestAttemptAt: string | null;
  latestOutcome: "SUCCESS" | "FAILED" | "RUNNING" | "SKIPPED" | null;
  latestFailureKind: string | null;
  latestSuccessfulObservationAt: string | null;
  latestFailedObservationAt: string | null;
  consecutiveFailures: number;
  failureCounts: {
    parser: number;
    schema: number;
    reconciliation: number;
    total: number;
  };
  collector: {
    configured: boolean;
    collectorId: string | null;
    lastSeenAt: string | null;
    lastKind: "HEARTBEAT" | "FETCH_FAILURE" | null;
    lastFetchError: string | null;
    latestFetchedAt: string | null;
    latestReceivedAt: string | null;
    latestCompletedAt: string | null;
    latestStatus: "PROCESSING" | "COMPLETED" | "FAILED" | null;
    completedObservations: number;
    failedObservations: number;
    averageIngestionDelayMs: number | null;
  };
  metadata: {
    sourceLastModifiedAt: string | null;
    latestRowCount: number | null;
    latestPageCount: number | null;
    latestSourcePageCount: number | null;
    latestListingComplete: boolean | null;
    parserVersion: string | null;
  };
}

export interface MonitoringDataProjection {
  generatedAt: string;
  historyWindowMinutes: number;
  sources: readonly MonitoringSourceProjection[];
}

type DbRow = Record<string, unknown>;

const DEFAULT_HISTORY_WINDOW_MINUTES = 24 * 60;
// Six hours includes many complete source-rotation cycles while keeping the
// scheduler simulation bounded when this runs after every cron invocation.
const DEFAULT_SCHEDULER_HORIZON_MINUTES = 6 * 60;
const MAX_HISTORY_WINDOW_MINUTES = 30 * 24 * 60;
const MAX_SCHEDULER_HORIZON_MINUTES = 7 * 24 * 60;
// Live monitoring needs the newest evidence, not an unbounded historical
// replay. At a five-minute collector cadence this still spans 15 hours.
const DEFAULT_MAX_RUNS_PER_SOURCE = 180;
const DEFAULT_MAX_COLLECTOR_OBSERVATIONS_PER_SOURCE = 180;
const MAX_ROWS_PER_SOURCE = 1_000;
// Production D1 rejects the 15-source UNION as too many compound SELECT terms.
// Keep each statement below its observed limit without issuing one query per source.
const MAX_SOURCES_PER_QUERY = 4;

function validateMinutes(value: number, label: string, maximum: number): number {
  if (!Number.isFinite(value) || value <= 0 || value > maximum) throw new Error(`${label} must be between 0 and ${maximum} minutes`);
  return value;
}

function boundedRowsPerSource(value: number | undefined, fallback: number, label: string): number {
  const resolved = value ?? fallback;
  if (!Number.isFinite(resolved) || !Number.isInteger(resolved) || resolved < 1 || resolved > MAX_ROWS_PER_SOURCE) {
    throw new Error(`${label} must be an integer between 1 and ${MAX_ROWS_PER_SOURCE}`);
  }
  return resolved;
}

function integer(value: unknown): number {
  return typeof value === "number" ? Math.trunc(value) : Number(value ?? 0);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function bool(value: unknown): boolean | null {
  if (value === null || value === undefined) return null;
  return Number(value) === 1;
}

function inClause(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

function collectorOverride(sourceId: string, configured: MonitoringDataAdapterOptions["collectorCadenceMinutes"]): number | null {
  if (configured === undefined) return null;
  const value = typeof configured === "number" ? configured : configured[sourceId];
  return value === undefined ? null : validateMinutes(value, `collectorCadenceMinutes for ${sourceId}`, 24 * 60);
}

function dateMinute(date: Date): Date {
  return new Date(Math.floor(date.getTime() / 60_000) * 60_000);
}

function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 0
    ? (ordered[middle - 1]! + ordered[middle]!) / 2
    : ordered[middle]!;
}

function observedCollectorCadence(sourceId: string, rows: readonly DbRow[]): number | null {
  const times = rows
    .filter((row) => String(row.source_id) === sourceId && String(row.status) === "COMPLETED")
    .map((row) => Date.parse(String(row.fetched_at)))
    .filter(Number.isFinite)
    .sort((left, right) => left - right);
  const gaps: number[] = [];
  for (let index = 1; index < times.length; index += 1) {
    const gap = (times[index]! - times[index - 1]!) / 60_000;
    if (gap > 0 && gap <= 24 * 60) gaps.push(gap);
  }
  return median(gaps);
}

function directEffectiveCadence(config: AppConfig, source: SourceDefinition, anchor: Date, horizonMinutes: number): EffectiveCadence {
  const occurrences: number[] = [];
  const start = dateMinute(anchor);
  for (let minute = 0; minute <= horizonMinutes; minute += 1) {
    const scheduledAt = new Date(start.getTime() + minute * 60_000);
    if (scheduledSources(config, scheduledAt).some((candidate) => candidate.id === source.id)) occurrences.push(minute);
  }
  const gaps: number[] = [];
  for (let index = 1; index < occurrences.length; index += 1) gaps.push(occurrences[index]! - occurrences[index - 1]!);
  const effective = gaps.length ? Math.max(...gaps) : source.crawl.intervalMinutes;
  return {
    transport: "DIRECT",
    configuredCadenceMinutes: source.crawl.intervalMinutes,
    effectiveCadenceMinutes: Math.max(source.crawl.intervalMinutes, effective),
    schedulerRotationFactor: Math.max(1, Math.ceil(effective / source.crawl.intervalMinutes)),
    schedulerMaxSourcesPerInvocation: config.maxSourcesPerInvocation,
    collectorCadenceMinutes: null,
    observedCollectorCadenceMinutes: null,
    evidence: "SCHEDULER_SIMULATION",
  };
}

function collectorEffectiveCadence(
  source: SourceDefinition,
  sourceRows: readonly DbRow[],
  options: MonitoringDataAdapterOptions,
): EffectiveCadence {
  const override = collectorOverride(source.id, options.collectorCadenceMinutes);
  const observed = observedCollectorCadence(source.id, sourceRows);
  const configured = override ?? observed ?? source.crawl.intervalMinutes;
  return {
    transport: "COLLECTOR",
    configuredCadenceMinutes: source.crawl.intervalMinutes,
    effectiveCadenceMinutes: configured,
    schedulerRotationFactor: 1,
    schedulerMaxSourcesPerInvocation: null,
    collectorCadenceMinutes: override ?? source.crawl.intervalMinutes,
    observedCollectorCadenceMinutes: observed,
    evidence: override ? "COLLECTOR_OVERRIDE" : observed ? "COLLECTOR_OBSERVED" : "REGISTRY_FALLBACK",
  };
}

function sourceCadence(config: AppConfig, source: SourceDefinition, collectorRows: readonly DbRow[], options: MonitoringDataAdapterOptions, now: Date, horizonMinutes: number): EffectiveCadence {
  return activeTransport(config, source) === "COLLECTOR"
    ? collectorEffectiveCadence(source, collectorRows, options)
    : directEffectiveCadence(config, source, now, horizonMinutes);
}

function aggregateRuns(rows: readonly DbRow[], sourceId: string, historySince: string) {
  const sourceRows = rows
    .filter((row) => String(row.source_id) === sourceId && String(row.started_at) >= historySince)
    .sort((left, right) => integer(right.id) - integer(left.id));
  const latest = sourceRows[0];
  const outcomeOf = (row: DbRow): "SUCCESS" | "FAILED" | "RUNNING" | "SKIPPED" | null => {
    const outcome = String(row.outcome ?? "").toUpperCase();
    if (outcome === "COMPLETED") return "SUCCESS";
    if (outcome === "FAILED") return "FAILED";
    if (outcome === "RUNNING") return "RUNNING";
    if (outcome === "SKIPPED") return "SKIPPED";
    // All persisted rows after the reliability migration carry an outcome.
    // Retain this narrow legacy fallback without treating RUNNING as failure.
    return integer(row.success) === 1 ? "SUCCESS" : null;
  };
  const successful = sourceRows.find((row) => outcomeOf(row) === "SUCCESS");
  const failed = sourceRows.find((row) => outcomeOf(row) === "FAILED");
  let consecutiveFailures = 0;
  for (const row of sourceRows) {
    const outcome = outcomeOf(row);
    if (outcome === "SKIPPED" || outcome === "RUNNING") continue;
    if (outcome === "FAILED") consecutiveFailures += 1;
    else break;
  }
  const failureCounts = { parser: 0, schema: 0, reconciliation: 0, total: 0 };
  for (const row of sourceRows) {
    if (outcomeOf(row) !== "FAILED") continue;
    failureCounts.total += 1;
    const kind = `${String(row.error_type ?? "")} ${String(row.error_message ?? "")}`.toLowerCase();
    if (/(parser|parse|normaliz)/u.test(kind)) failureCounts.parser += 1;
    else if (/(schema|structure|content[-_]type)/u.test(kind)) failureCounts.schema += 1;
    else if (/(reconcil|database|constraint|identity)/u.test(kind)) failureCounts.reconciliation += 1;
  }
  return {
    latestAttemptAt: text(latest?.finished_at) ?? text(latest?.started_at),
    latestOutcome: latest ? outcomeOf(latest) : null,
    latestFailureKind: failed ? text(failed.error_type) : null,
    latestSuccessfulObservationAt: text(successful?.finished_at) ?? text(successful?.started_at),
    latestFailedObservationAt: text(failed?.finished_at) ?? text(failed?.started_at),
    consecutiveFailures,
    failureCounts,
    metadata: {
      sourceLastModifiedAt: text(successful?.source_last_modified_at),
      latestRowCount: successful?.row_count === null || successful?.row_count === undefined ? null : integer(successful.row_count),
      latestPageCount: successful?.page_count === null || successful?.page_count === undefined ? null : integer(successful.page_count),
      latestSourcePageCount: successful?.source_page_count === null || successful?.source_page_count === undefined ? null : integer(successful.source_page_count),
      latestListingComplete: bool(successful?.listing_complete),
      parserVersion: text(successful?.parser_version),
    },
  };
}

function collectorProjection(sourceId: string, observationRows: readonly DbRow[], statusRows: readonly DbRow[]) {
  const rows = observationRows
    .filter((row) => String(row.source_id) === sourceId)
    .sort((left, right) => Date.parse(String(right.fetched_at)) - Date.parse(String(left.fetched_at)));
  const latest = rows[0];
  const completed = rows.filter((row) => String(row.status) === "COMPLETED");
  const failed = rows.filter((row) => String(row.status) === "FAILED");
  const delays = completed
    .map((row) => {
      const start = Date.parse(String(row.fetched_at));
      const end = Date.parse(String(row.completed_at ?? row.received_at));
      return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : null;
    })
    .filter((value): value is number => value !== null);
  const status = statusRows
    .filter((row) => String(row.source_id) === sourceId)
    .sort((left, right) => Date.parse(String(right.last_seen_at)) - Date.parse(String(left.last_seen_at)))[0];
  const lastKind: "HEARTBEAT" | "FETCH_FAILURE" | null = status?.last_kind === "HEARTBEAT" || status?.last_kind === "FETCH_FAILURE" ? status.last_kind : null;
  const latestStatus: "PROCESSING" | "COMPLETED" | "FAILED" | null = latest?.status === "PROCESSING" || latest?.status === "COMPLETED" || latest?.status === "FAILED" ? latest.status : null;
  return {
    configured: Boolean(status || rows.length),
    collectorId: text(status?.collector_id),
    lastSeenAt: text(status?.last_seen_at),
    lastKind,
    lastFetchError: text(status?.last_fetch_error),
    latestFetchedAt: text(latest?.fetched_at),
    latestReceivedAt: text(latest?.received_at),
    latestCompletedAt: text(latest?.completed_at),
    latestStatus,
    completedObservations: completed.length,
    failedObservations: failed.length,
    averageIngestionDelayMs: delays.length ? delays.reduce((sum, value) => sum + value, 0) / delays.length : null,
  };
}

/**
 * Read the bounded source health projection in three set-based queries. Each
 * source's newest runs are limited before UNION ALL. The crawler ID index
 * bounds reads even for a stopped source; the projection applies the history
 * cutoff after fetching those rows.
 * This never writes D1 or reads case/event tables.
 */
export async function readMonitoringData(
  db: D1Database,
  config: AppConfig,
  options: MonitoringDataAdapterOptions = {},
): Promise<MonitoringDataProjection> {
  const now = options.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new Error("now must be a valid Date");
  const historyWindowMinutes = Math.floor(validateMinutes(options.historyWindowMinutes ?? DEFAULT_HISTORY_WINDOW_MINUTES, "historyWindowMinutes", MAX_HISTORY_WINDOW_MINUTES));
  const schedulerHorizonMinutes = Math.floor(validateMinutes(options.schedulerHorizonMinutes ?? DEFAULT_SCHEDULER_HORIZON_MINUTES, "schedulerHorizonMinutes", MAX_SCHEDULER_HORIZON_MINUTES));
  const configuredSources = config.ingestSources;
  const ids = (options.sourceIds ? configuredSources.filter((source) => options.sourceIds!.includes(source.id)) : configuredSources);
  if (!ids.length) return { generatedAt: now.toISOString(), historyWindowMinutes, sources: [] };
  const list = inClause(ids.length);
  const since = new Date(now.getTime() - historyWindowMinutes * 60_000).toISOString();
  const maxRunsPerSource = boundedRowsPerSource(options.maxRunsPerSource, DEFAULT_MAX_RUNS_PER_SOURCE, "maxRunsPerSource");
  const maxCollectorObservationsPerSource = boundedRowsPerSource(
    options.maxCollectorObservationsPerSource,
    DEFAULT_MAX_COLLECTOR_OBSERVATIONS_PER_SOURCE,
    "maxCollectorObservationsPerSource",
  );
  const runColumns = `id,source_id,started_at,finished_at,success,outcome,error_type,error_message,
    row_count,page_count,source_page_count,listing_complete,source_last_modified_at,parser_version`;
  const observationColumns = "source_id,status,fetched_at,received_at,completed_at,error_type";
  const runBranch = `SELECT ${runColumns} FROM (
    SELECT ${runColumns} FROM crawler_runs INDEXED BY idx_crawler_runs_source_id_desc
    WHERE source_id = ? ORDER BY id DESC LIMIT ?)`;
  const observationBranch = `SELECT ${observationColumns} FROM (
    SELECT ${observationColumns} FROM collector_observations
    WHERE source_id = ? AND fetched_at >= ?
    ORDER BY fetched_at DESC, observation_key DESC LIMIT ?)`;
  const sourceGroups: SourceDefinition[][] = [];
  for (let index = 0; index < ids.length; index += MAX_SOURCES_PER_QUERY) {
    sourceGroups.push(ids.slice(index, index + MAX_SOURCES_PER_QUERY));
  }
  const [runResults, observationResults, statusResult] = await Promise.all([
    Promise.all(sourceGroups.map((group) => db.prepare(group.map(() => runBranch).join(" UNION ALL "))
      .bind(...group.flatMap((source) => [source.id, maxRunsPerSource])).all<DbRow>())),
    Promise.all(sourceGroups.map((group) => db.prepare(group.map(() => observationBranch).join(" UNION ALL "))
      .bind(...group.flatMap((source) => [source.id, since, maxCollectorObservationsPerSource])).all<DbRow>())),
    db.prepare(`SELECT collector_id,source_id,last_seen_at,last_kind,last_fetch_error
      FROM collector_status WHERE source_id IN (${list}) ORDER BY source_id,last_seen_at DESC`).bind(...ids.map((source) => source.id)).all<DbRow>(),
  ]);
  const runs = runResults.flatMap((result) => result.results ?? []);
  const observations = observationResults.flatMap((result) => result.results ?? []);
  const statuses = statusResult.results ?? [];
  return {
    generatedAt: now.toISOString(),
    historyWindowMinutes,
    sources: ids.map((source) => {
      const transport = activeTransport(config, source);
      const aggregate = aggregateRuns(runs, source.id, since);
      return {
        sourceId: source.id,
        municipality: source.municipality,
        displayName: source.displayName,
        lifecycle: config.publicSourceIds.includes(source.id) ? "PUBLIC" : "SHADOW",
        transport,
        cadence: sourceCadence(config, source, observations, options, now, schedulerHorizonMinutes),
        ...aggregate,
        collector: collectorProjection(source.id, observations, statuses),
      };
    }),
  };
}

export const readMonitoringProjection = readMonitoringData;
