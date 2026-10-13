/**
 * Source health is deliberately a pure projection of an ingestion sample.
 *
 * The monitor keeps two kinds of signal separate:
 * - CURRENT_OPERATIONAL_FAILURE means that the source cannot presently be
 *   trusted to deliver a current observation.
 * - HISTORICAL_QUALITY_WARNING means that a source has recovered (or is still
 *   fresh), but its recent history needs attention.
 *
 * No global freshness window is used. Every sample must carry (or point to) a
 * source cadence and all time thresholds are derived from that cadence unless
 * a source-specific policy overrides them.
 */

export type HealthTimestamp = string | number | Date;
export type SourceHealthStatus = "HEALTHY" | "CURRENT_OPERATIONAL_FAILURE" | "HISTORICAL_QUALITY_WARNING";
export type OperationalReason =
  | "NO_SUCCESSFUL_OBSERVATION"
  | "STALE_SOURCE"
  | "SOURCE_FRESHNESS_DELAYED"
  | "COLLECTOR_OFFLINE"
  | "COLLECTOR_INGESTION_DELAY"
  | "COLLECTOR_FETCH_FAILED"
  | "LATEST_ATTEMPT_FAILED"
  | "CONSECUTIVE_FAILURES";
export type HistoricalWarning =
  | "PARSER_FAILURE"
  | "SCHEMA_FAILURE"
  | "RECONCILIATION_FAILURE"
  | "CONSECUTIVE_FAILURES"
  | "COLLECTOR_INGESTION_DELAY"
  | "ROW_COUNT_ANOMALY"
  | "UNKNOWN_FAILURE";
export type SourceRunOutcome = "SUCCESS" | "FAILED" | "RUNNING" | "SKIPPED";

export interface SourceCadencePolicy {
  /** Expected source polling interval. This is required, and is source-specific. */
  cadenceMinutes: number;
  /** Number of missed cadence windows before a source is delayed (default 3). */
  delayedAfterCadences?: number;
  /** Number of missed cadence windows before a source is stale (default 6). */
  staleAfterCadences?: number;
  /** Maximum collector hand-off delay before it is reported (default 2 cadences). */
  collectorIngestionDelayCadences?: number;
  /** Explicit source-specific override, in minutes. */
  collectorIngestionDelayMinutes?: number;
  /** Number of failures needed to raise a current incident (default 3). */
  consecutiveFailureThreshold?: number;
}

export interface MonitoredSource {
  id?: string;
  sourceId?: string;
  displayName?: string;
  municipality?: string;
  cadenceMinutes?: number;
  crawl?: { intervalMinutes: number };
  healthPolicy?: Partial<Omit<SourceCadencePolicy, "cadenceMinutes">> & { cadenceMinutes?: number };
}

export interface CollectorHealthSample {
  /** Last time the collector emitted a heartbeat or fetch status. */
  lastSeenAt?: HealthTimestamp | null;
  /** Source fetch time, before the collector uploads/parses the body. */
  fetchedAt?: HealthTimestamp | null;
  /** Time the observation reached the service. */
  receivedAt?: HealthTimestamp | null;
  /** Time parsing/reconciliation completed. */
  completedAt?: HealthTimestamp | null;
  /** Directly supplied timing when a persisted observation already computed it. */
  ingestionDelayMinutes?: number | null;
  ingestionDelayMs?: number | null;
  /** Snake-case aliases for rows projected directly from D1. */
  last_seen_at?: HealthTimestamp | null;
  fetched_at?: HealthTimestamp | null;
  received_at?: HealthTimestamp | null;
  completed_at?: HealthTimestamp | null;
  ingestion_delay_ms?: number | null;
  lastKind?: "HEARTBEAT" | "FETCH_FAILURE" | "OBSERVATION";
  last_kind?: "HEARTBEAT" | "FETCH_FAILURE" | "OBSERVATION";
}

export interface SourceHealthSample {
  source?: MonitoredSource;
  sourceId?: string;
  displayName?: string;
  municipality?: string;
  cadenceMinutes?: number;
  policy?: Partial<SourceCadencePolicy>;
  now?: HealthTimestamp;
  /** Last successful crawl, or last completed collector observation. */
  lastSuccessfulAt?: HealthTimestamp | null;
  /** Alias accepted for callers that use the API health field name. */
  lastSuccessAt?: HealthTimestamp | null;
  lastSuccessfulFetchAt?: HealthTimestamp | null;
  latestAttemptAt?: HealthTimestamp | null;
  latestOutcome?: SourceRunOutcome | null;
  consecutiveFailures?: number;
  /** Total recent failures. These are historical quality evidence. */
  recentFailures?: number;
  parserFailures?: number;
  schemaFailures?: number;
  reconciliationFailures?: number;
  /** A failure label from the latest or a recent run. */
  failureKind?: string | null;
  errorType?: string | null;
  rowCountAnomaly?: boolean;
  collector?: CollectorHealthSample | null;
  transport?: "DIRECT" | "COLLECTOR";
}

export interface SourceHealthThresholds {
  cadenceMinutes: number;
  delayedAfterMinutes: number;
  staleAfterMinutes: number;
  collectorIngestionDelayMinutes: number;
  consecutiveFailureThreshold: number;
}

export interface FreshnessAssessment {
  state: "FRESH" | "DELAYED" | "STALE" | "UNKNOWN";
  ageMinutes: number | null;
  observedAt: string | null;
  thresholds: SourceHealthThresholds;
}

export interface SourceHealthResult {
  sourceId: string;
  displayName: string;
  municipality: string | null;
  status: SourceHealthStatus;
  /** Current availability signal; quality warnings never get folded into it. */
  operational: {
    status: "HEALTHY" | "FAILURE";
    reasons: readonly OperationalReason[];
  };
  /** Historical signal retained even when the source has recovered. */
  historical: {
    status: "HEALTHY" | "WARNING";
    warnings: readonly HistoricalWarning[];
  };
  freshness: FreshnessAssessment;
  collector: {
    present: boolean;
    ingestionDelayMinutes: number | null;
    ingestionDelayExceeded: boolean;
    lastSeenAt: string | null;
  };
  consecutiveFailures: number;
  failureCounts: {
    parser: number;
    schema: number;
    reconciliation: number;
    total: number;
  };
  summary: string;
}

const DEFAULT_POLICY = {
  delayedAfterCadences: 3,
  staleAfterCadences: 6,
  collectorIngestionDelayCadences: 2,
  consecutiveFailureThreshold: 3,
} as const;

function finitePositive(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive finite number`);
  }
  return value;
}

function finiteNonNegative(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a finite number greater than or equal to zero`);
  }
  return value;
}

function timestamp(value: HealthTimestamp | null | undefined, label: string): { date: Date; iso: string } | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(`${label} must be a valid timestamp`);
  return { date, iso: date.toISOString() };
}

function count(value: number | undefined, label: string): number {
  if (value === undefined) return 0;
  return Math.max(0, Math.floor(finiteNonNegative(value, label)));
}

function classifyFailure(value: string | null | undefined): "PARSER" | "SCHEMA" | "RECONCILIATION" | "UNKNOWN" {
  const normalized = String(value ?? "").toLowerCase();
  if (/(parser|parse|normaliz)/u.test(normalized)) return "PARSER";
  if (/(schema|structure|content_type|content-type)/u.test(normalized)) return "SCHEMA";
  if (/(reconcil|database|constraint|identity)/u.test(normalized)) return "RECONCILIATION";
  return "UNKNOWN";
}

function sourceDetails(sample: SourceHealthSample): { sourceId: string; displayName: string; municipality: string | null; policy: Partial<SourceCadencePolicy> } {
  const source = sample.source;
  const sourceId = sample.sourceId ?? source?.sourceId ?? source?.id;
  if (!sourceId) throw new Error("sourceId is required");
  const sourcePolicy = source?.healthPolicy ?? {};
  const policy = { ...sourcePolicy, ...sample.policy };
  const cadence = policy.cadenceMinutes ?? sample.cadenceMinutes ?? source?.cadenceMinutes ?? source?.crawl?.intervalMinutes;
  if (cadence !== undefined) policy.cadenceMinutes = cadence;
  return {
    sourceId,
    displayName: sample.displayName ?? source?.displayName ?? source?.municipality ?? sourceId,
    municipality: sample.municipality ?? source?.municipality ?? null,
    policy,
  };
}

export function sourceHealthThresholds(sample: SourceHealthSample): SourceHealthThresholds {
  const details = sourceDetails(sample);
  const cadenceMinutes = finitePositive(details.policy.cadenceMinutes, `cadenceMinutes for ${details.sourceId}`);
  const delayedAfterCadences = finitePositive(details.policy.delayedAfterCadences ?? DEFAULT_POLICY.delayedAfterCadences, "delayedAfterCadences");
  const staleAfterCadences = finitePositive(details.policy.staleAfterCadences ?? DEFAULT_POLICY.staleAfterCadences, "staleAfterCadences");
  if (staleAfterCadences <= delayedAfterCadences) throw new Error("staleAfterCadences must be greater than delayedAfterCadences");
  const collectorIngestionDelayMinutes = details.policy.collectorIngestionDelayMinutes === undefined
    ? cadenceMinutes * finitePositive(details.policy.collectorIngestionDelayCadences ?? DEFAULT_POLICY.collectorIngestionDelayCadences, "collectorIngestionDelayCadences")
    : finitePositive(details.policy.collectorIngestionDelayMinutes, "collectorIngestionDelayMinutes");
  const consecutiveFailureThreshold = Math.max(1, Math.floor(finitePositive(details.policy.consecutiveFailureThreshold ?? DEFAULT_POLICY.consecutiveFailureThreshold, "consecutiveFailureThreshold")));
  return {
    cadenceMinutes,
    delayedAfterMinutes: cadenceMinutes * delayedAfterCadences,
    staleAfterMinutes: cadenceMinutes * staleAfterCadences,
    collectorIngestionDelayMinutes,
    consecutiveFailureThreshold,
  };
}

function unique<T>(values: readonly T[]): readonly T[] {
  return [...new Set(values)];
}

/**
 * Evaluate one source. The function is pure and safe to call from an API,
 * dashboard projection, scheduled check, or test without a database handle.
 */
export function evaluateSourceHealth(sample: SourceHealthSample): SourceHealthResult {
  const details = sourceDetails(sample);
  const thresholds = sourceHealthThresholds(sample);
  const now = timestamp(sample.now ?? new Date(), "now")!;
  const lastSuccess = timestamp(sample.lastSuccessfulAt ?? sample.lastSuccessfulFetchAt ?? sample.lastSuccessAt, "lastSuccessfulAt");
  // Validate a supplied attempt timestamp even though freshness is based on
  // the last successful observation. This catches malformed source samples at
  // the boundary rather than silently producing a plausible health row.
  timestamp(sample.latestAttemptAt, "latestAttemptAt");
  const ageMinutes = lastSuccess ? Math.max(0, (now.date.getTime() - lastSuccess.date.getTime()) / 60_000) : null;
  const freshnessState: FreshnessAssessment["state"] = lastSuccess === null
    ? "UNKNOWN"
    : ageMinutes! <= thresholds.delayedAfterMinutes
      ? "FRESH"
      : ageMinutes! <= thresholds.staleAfterMinutes ? "DELAYED" : "STALE";
  const freshness: FreshnessAssessment = {
    state: freshnessState,
    ageMinutes,
    observedAt: lastSuccess?.iso ?? null,
    thresholds,
  };

  const collectorSample = sample.collector ?? null;
  const collectorFetched = timestamp(collectorSample?.fetchedAt ?? collectorSample?.fetched_at, "collector.fetchedAt");
  const collectorReceived = timestamp(collectorSample?.receivedAt ?? collectorSample?.received_at, "collector.receivedAt");
  const collectorCompleted = timestamp(collectorSample?.completedAt ?? collectorSample?.completed_at, "collector.completedAt");
  const collectorLastSeen = timestamp(collectorSample?.lastSeenAt ?? collectorSample?.last_seen_at, "collector.lastSeenAt");
  const ingestionEnd = collectorCompleted ?? collectorReceived;
  const suppliedIngestionDelayMinutes = collectorSample?.ingestionDelayMinutes ??
    (collectorSample?.ingestionDelayMs === undefined || collectorSample.ingestionDelayMs === null ? null : collectorSample.ingestionDelayMs / 60_000) ??
    (collectorSample?.ingestion_delay_ms === undefined || collectorSample.ingestion_delay_ms === null ? null : collectorSample.ingestion_delay_ms / 60_000);
  if (suppliedIngestionDelayMinutes !== null) finiteNonNegative(suppliedIngestionDelayMinutes, "collector.ingestionDelayMinutes");
  const ingestionDelayMinutes = suppliedIngestionDelayMinutes ?? (collectorFetched && ingestionEnd
    ? Math.max(0, (ingestionEnd.date.getTime() - collectorFetched.date.getTime()) / 60_000)
    : null);
  const ingestionDelayExceeded = ingestionDelayMinutes !== null && ingestionDelayMinutes > thresholds.collectorIngestionDelayMinutes;
  const transport = sample.transport ?? (collectorSample ? "COLLECTOR" : "DIRECT");
  const collectorOffline = transport === "COLLECTOR" && collectorLastSeen !== null &&
    Math.max(0, (now.date.getTime() - collectorLastSeen.date.getTime()) / 60_000) > thresholds.staleAfterMinutes;
  const collectorMissing = transport === "COLLECTOR" && collectorLastSeen === null;

  const consecutiveFailures = count(sample.consecutiveFailures, "consecutiveFailures");
  const parserFailures = count(sample.parserFailures, "parserFailures");
  const schemaFailures = count(sample.schemaFailures, "schemaFailures");
  const reconciliationFailures = count(sample.reconciliationFailures, "reconciliationFailures");
  const latestFailureClass = classifyFailure(sample.failureKind ?? sample.errorType);
  const inferredParserFailures = parserFailures + (latestFailureClass === "PARSER" && parserFailures === 0 ? 1 : 0);
  const inferredSchemaFailures = schemaFailures + (latestFailureClass === "SCHEMA" && schemaFailures === 0 ? 1 : 0);
  const inferredReconciliationFailures = reconciliationFailures + (latestFailureClass === "RECONCILIATION" && reconciliationFailures === 0 ? 1 : 0);
  const totalFailures = Math.max(
    count(sample.recentFailures, "recentFailures"),
    consecutiveFailures,
    inferredParserFailures + inferredSchemaFailures + inferredReconciliationFailures,
    sample.latestOutcome === "FAILED" ? 1 : 0,
    (collectorSample?.lastKind ?? collectorSample?.last_kind) === "FETCH_FAILURE" ? 1 : 0,
  );

  const operationalReasons: OperationalReason[] = [];
  if (freshnessState === "UNKNOWN" || freshnessState === "STALE") operationalReasons.push(lastSuccess ? "STALE_SOURCE" : "NO_SUCCESSFUL_OBSERVATION");
  if (collectorOffline || collectorMissing) operationalReasons.push("COLLECTOR_OFFLINE");
  if (freshnessState === "DELAYED") operationalReasons.push("SOURCE_FRESHNESS_DELAYED");
  if (ingestionDelayExceeded) operationalReasons.push("COLLECTOR_INGESTION_DELAY");
  // A single failed attempt while the last successful observation is still
  // fresh is evidence for the quality window, not an outage. Escalate the
  // latest/collector failure into the operational plane only after the
  // source-specific consecutive-failure threshold is met.
  if (consecutiveFailures >= thresholds.consecutiveFailureThreshold) {
    if ((collectorSample?.lastKind ?? collectorSample?.last_kind) === "FETCH_FAILURE") operationalReasons.push("COLLECTOR_FETCH_FAILED");
    if (sample.latestOutcome === "FAILED") operationalReasons.push("LATEST_ATTEMPT_FAILED");
    operationalReasons.push("CONSECUTIVE_FAILURES");
  }

  const historicalWarnings: HistoricalWarning[] = [];
  if (inferredParserFailures > 0) historicalWarnings.push("PARSER_FAILURE");
  if (inferredSchemaFailures > 0) historicalWarnings.push("SCHEMA_FAILURE");
  if (inferredReconciliationFailures > 0) historicalWarnings.push("RECONCILIATION_FAILURE");
  if (consecutiveFailures >= thresholds.consecutiveFailureThreshold) historicalWarnings.push("CONSECUTIVE_FAILURES");
  if (ingestionDelayExceeded) historicalWarnings.push("COLLECTOR_INGESTION_DELAY");
  if (sample.rowCountAnomaly) historicalWarnings.push("ROW_COUNT_ANOMALY");
  if (totalFailures > 0 && historicalWarnings.length === 0) historicalWarnings.push("UNKNOWN_FAILURE");

  const operational = operationalReasons.length ? "FAILURE" : "HEALTHY";
  const historical = historicalWarnings.length ? "WARNING" : "HEALTHY";
  const status: SourceHealthStatus = operational === "FAILURE"
    ? "CURRENT_OPERATIONAL_FAILURE"
    : historical === "WARNING" ? "HISTORICAL_QUALITY_WARNING" : "HEALTHY";
  const summary = summarizeSourceHealth({
    sourceId: details.sourceId,
    displayName: details.displayName,
    status,
    operationalReasons,
    historicalWarnings,
    freshnessState,
    collector: transport === "COLLECTOR",
  });
  return {
    sourceId: details.sourceId,
    displayName: details.displayName,
    municipality: details.municipality,
    status,
    operational: { status: operational, reasons: unique(operationalReasons) },
    historical: { status: historical, warnings: unique(historicalWarnings) },
    freshness,
    collector: {
      present: transport === "COLLECTOR",
      ingestionDelayMinutes,
      ingestionDelayExceeded,
      lastSeenAt: collectorLastSeen?.iso ?? null,
    },
    consecutiveFailures,
    failureCounts: { parser: inferredParserFailures, schema: inferredSchemaFailures, reconciliation: inferredReconciliationFailures, total: totalFailures },
    summary,
  };
}

/** Evaluate a batch while preserving caller order for source-specific rows. */
export function evaluateSourcesHealth(samples: readonly SourceHealthSample[]): readonly SourceHealthResult[] {
  return samples.map((sample) => evaluateSourceHealth(sample));
}

export interface SourceHealthSummaryInput {
  sourceId: string;
  displayName: string;
  status: SourceHealthStatus;
  operationalReasons: readonly OperationalReason[];
  historicalWarnings: readonly HistoricalWarning[];
  freshnessState: FreshnessAssessment["state"];
  collector: boolean;
}

/** Stable, source-specific summary suitable for logs and a dashboard row. */
export function summarizeSourceHealth(input: SourceHealthSummaryInput): string {
  const name = input.displayName || input.sourceId;
  if (input.status === "CURRENT_OPERATIONAL_FAILURE") {
    const reasons = input.operationalReasons.length ? input.operationalReasons.join(", ") : "unavailable";
    return `${name} (${input.sourceId}) current operational failure: ${reasons}.`;
  }
  if (input.status === "HISTORICAL_QUALITY_WARNING") {
    const warnings = input.historicalWarnings.length ? input.historicalWarnings.join(", ") : "quality review";
    return `${name} (${input.sourceId}) is currently ${input.freshnessState.toLowerCase()} with historical quality warning: ${warnings}.`;
  }
  return `${name} (${input.sourceId}) is healthy${input.collector ? " via collector" : ""}.`;
}

/** Alias for callers that prefer the monitor verb. */
export const monitorSourceHealth = evaluateSourceHealth;
export const monitorSourcesHealth = evaluateSourcesHealth;
