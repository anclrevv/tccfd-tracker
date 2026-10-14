import type {
  IdentityCollisionFindingKind,
  IdentityCollisionTelemetryReport,
} from "./identity-collision";

/**
 * Aggregate-only row intended for a future additive telemetry table.  The
 * projection intentionally excludes groups, candidate ids, source keys and
 * fingerprints so a persistence bug cannot turn this diagnostic path into a
 * raw-data store.
 */
export interface IdentityTelemetryPersistenceRecord {
  sourceId: string;
  snapshotId: string;
  recordedAt: string;
  status: IdentityCollisionTelemetryReport["status"];
  candidatesSeen: number;
  candidatesAnalyzed: number;
  inputRejected: number;
  inputTruncated: boolean;
  duplicateSourceKeyGroups: number;
  duplicateSourceKeyCandidates: number;
  exactDuplicatePairs: number;
  sameKeyDifferentContentPairs: number;
  crossPageOverlapPairs: number;
  identityAmbiguityGroups: number;
  potentialFalseMergeGroups: number;
  potentialFalseSplitPairs: number;
  findingCounts: Readonly<Record<IdentityCollisionFindingKind, number>>;
  errorCodes: readonly string[];
}

/** Inject this boundary from a Worker/D1 adapter or an in-memory test sink. */
export interface IdentityTelemetryPersistenceSink {
  write(record: IdentityTelemetryPersistenceRecord): void | Promise<void>;
}

export interface IdentityTelemetryPersistenceOptions {
  enabled?: boolean;
  /** A deterministic clock is useful for tests; it is never persisted from input. */
  now?: () => Date;
  maxErrorCodes?: number;
}

export interface IdentityTelemetryPersistenceResult {
  enabled: boolean;
  persisted: boolean;
  safe: boolean;
  status: "DISABLED" | "SKIPPED" | "PERSISTED" | "FAILED";
  error?: "MISSING_SCOPE" | "INVALID_REPORT" | "PERSISTENCE_FAILURE";
}

const FINDING_KINDS: readonly IdentityCollisionFindingKind[] = [
  "DUPLICATE_SOURCE_KEY", "EXACT_DUPLICATE", "SAME_KEY_DIFFERENT_CONTENT",
  "CROSS_PAGE_OVERLAP", "IDENTITY_AMBIGUITY", "POTENTIAL_FALSE_MERGE",
  "POTENTIAL_FALSE_SPLIT",
];
const DEFAULT_MAX_ERROR_CODES = 16;
const MAX_ERROR_CODE_LENGTH = 64;
const SAFE_SCOPE = /^[A-Za-z0-9._:-]{1,128}$/u;

function boundedOption(value: number | undefined, fallback: number): number {
  if (!Number.isSafeInteger(value) || value === undefined || value < 1) return fallback;
  return Math.min(value, 64);
}

function isSafeScope(value: unknown): value is string {
  return typeof value === "string" && SAFE_SCOPE.test(value);
}

function isSafeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isSafeErrorCode(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ERROR_CODE_LENGTH &&
    /^[A-Z0-9_:-]+$/u.test(value);
}

function emptyFindingCounts(): Record<IdentityCollisionFindingKind, number> {
  return Object.fromEntries(FINDING_KINDS.map((kind) => [kind, 0])) as Record<IdentityCollisionFindingKind, number>;
}

function validReport(report: IdentityCollisionTelemetryReport): boolean {
  if (!report || typeof report !== "object" || !isSafeScope(report.sourceId) || !isSafeScope(report.snapshotId)) return false;
  const summary = report.summary;
  return !!summary && typeof summary === "object" &&
    isSafeCount(summary.candidatesSeen) && isSafeCount(summary.candidatesAnalyzed) &&
    isSafeCount(summary.inputRejected) && isSafeCount(summary.duplicateSourceKeyGroups) &&
    isSafeCount(summary.duplicateSourceKeyCandidates) && isSafeCount(summary.exactDuplicatePairs) &&
    isSafeCount(summary.sameKeyDifferentContentPairs) && isSafeCount(summary.crossPageOverlapPairs) &&
    isSafeCount(summary.identityAmbiguityGroups) && isSafeCount(summary.potentialFalseMergeGroups) &&
    isSafeCount(summary.potentialFalseSplitPairs) && Array.isArray(report.findings) && Array.isArray(report.errors);
}

function recordedAt(now: () => Date): string | null {
  try {
    const value = now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return null;
    return value.toISOString();
  } catch {
    return null;
  }
}

/**
 * Project a report into an aggregate-only persistence record.  Returns null
 * for malformed or out-of-scope reports; callers should treat that as a
 * skipped diagnostic write, never as an ingestion failure.
 */
export function buildIdentityTelemetryPersistenceRecord(
  report: IdentityCollisionTelemetryReport,
  options: Pick<IdentityTelemetryPersistenceOptions, "now" | "maxErrorCodes"> = {},
): IdentityTelemetryPersistenceRecord | null {
  if (!validReport(report)) return null;
  const at = recordedAt(options.now ?? (() => new Date()));
  if (at === null) return null;

  const findingCounts = emptyFindingCounts();
  for (const finding of report.findings) {
    if (!finding || typeof finding !== "object") continue;
    const kind = finding.kind;
    if (FINDING_KINDS.includes(kind)) findingCounts[kind]++;
  }
  const maxErrorCodes = boundedOption(options.maxErrorCodes, DEFAULT_MAX_ERROR_CODES);
  const errorCodes = report.errors.filter(isSafeErrorCode).slice(0, maxErrorCodes);
  const summary = report.summary;
  return {
    sourceId: report.sourceId!, snapshotId: report.snapshotId!, recordedAt: at,
    status: report.status,
    candidatesSeen: summary.candidatesSeen,
    candidatesAnalyzed: summary.candidatesAnalyzed,
    inputRejected: summary.inputRejected,
    inputTruncated: summary.inputTruncated === true,
    duplicateSourceKeyGroups: summary.duplicateSourceKeyGroups,
    duplicateSourceKeyCandidates: summary.duplicateSourceKeyCandidates,
    exactDuplicatePairs: summary.exactDuplicatePairs,
    sameKeyDifferentContentPairs: summary.sameKeyDifferentContentPairs,
    crossPageOverlapPairs: summary.crossPageOverlapPairs,
    identityAmbiguityGroups: summary.identityAmbiguityGroups,
    potentialFalseMergeGroups: summary.potentialFalseMergeGroups,
    potentialFalseSplitPairs: summary.potentialFalseSplitPairs,
    findingCounts, errorCodes,
  };
}

/** Persist one bounded report through an injected sink without throwing. */
export async function persistIdentityCollisionTelemetry(
  report: IdentityCollisionTelemetryReport,
  sink: IdentityTelemetryPersistenceSink,
  options: IdentityTelemetryPersistenceOptions = {},
): Promise<IdentityTelemetryPersistenceResult> {
  const enabled = options.enabled !== false;
  if (!enabled) return { enabled: false, persisted: false, safe: true, status: "DISABLED" };
  const record = buildIdentityTelemetryPersistenceRecord(report, options);
  if (record === null) {
    const scoped = !!report && isSafeScope(report.sourceId) && isSafeScope(report.snapshotId);
    return { enabled: true, persisted: false, safe: true, status: "SKIPPED", error: scoped ? "INVALID_REPORT" : "MISSING_SCOPE" };
  }
  try {
    await sink.write(record);
    return { enabled: true, persisted: true, safe: true, status: "PERSISTED" };
  } catch {
    return { enabled: true, persisted: false, safe: false, status: "FAILED", error: "PERSISTENCE_FAILURE" };
  }
}

/** Minimal D1 surface needed by the optional adapter; easy to mock in tests. */
export interface IdentityTelemetryD1Statement {
  bind(...values: unknown[]): IdentityTelemetryD1Statement;
  run(): Promise<unknown>;
}

export interface IdentityTelemetryD1Database {
  prepare(query: string): IdentityTelemetryD1Statement;
}

/**
 * Adapter for the additive table owned by the orchestrator's migration.  The
 * table contract is aggregate-only; no caller-controlled table name or raw
 * diagnostic value is interpolated into SQL.
 */
export function createD1IdentityTelemetrySink(db: IdentityTelemetryD1Database): IdentityTelemetryPersistenceSink {
  return {
    write: async (record) => {
      await db.prepare(`
        INSERT INTO identity_collision_telemetry (
          source_id, snapshot_id, recorded_at, status,
          candidates_seen, candidates_analyzed, input_rejected, input_truncated,
          duplicate_source_key_groups, duplicate_source_key_candidates,
          exact_duplicate_pairs, same_key_different_content_pairs,
          cross_page_overlap_pairs, identity_ambiguity_groups,
          potential_false_merge_groups, potential_false_split_pairs,
          finding_counts_json, error_codes_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        record.sourceId, record.snapshotId, record.recordedAt, record.status,
        record.candidatesSeen, record.candidatesAnalyzed, record.inputRejected,
        record.inputTruncated ? 1 : 0, record.duplicateSourceKeyGroups,
        record.duplicateSourceKeyCandidates, record.exactDuplicatePairs,
        record.sameKeyDifferentContentPairs, record.crossPageOverlapPairs,
        record.identityAmbiguityGroups, record.potentialFalseMergeGroups,
        record.potentialFalseSplitPairs, JSON.stringify(record.findingCounts),
        JSON.stringify(record.errorCodes), record.recordedAt,
      ).run();
    },
  };
}
