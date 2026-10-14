import { generateCaseIdentity, sha256 } from "../crawler/identity";
import type { CaseObservation } from "../crawler/types";
import {
  analyzeIdentityCollisionTelemetry,
  type IdentityCollisionTelemetryOptions,
  type IdentityCollisionTelemetryReport,
  type IdentityPageEvidence,
  type IdentityCollisionTelemetryInput,
  type SanitizedCandidateSummary,
} from "./identity-collision";
import {
  persistIdentityCollisionTelemetry,
  type IdentityTelemetryPersistenceOptions,
  type IdentityTelemetryPersistenceResult,
  type IdentityTelemetryPersistenceSink,
} from "./identity-persistence";
import { DEFAULT_SOURCE_ID } from "../sources/registry";

/**
 * The only ingestion data accepted by the runtime adapter.  `observations`
 * are normalized rows that already passed the source adapter; they are hashed
 * into opaque candidate summaries before the pure analyzer sees them.
 *
 * `candidates` is provided for callers that already own a sanitized summary
 * (for example a replay or a collector adapter).  Exactly one of
 * `observations` and `candidates` should be supplied.
 */
export interface PreDedupIdentityTelemetryInput {
  sourceId: string;
  snapshotId: string;
  observations?: readonly CaseObservation[];
  candidates?: readonly SanitizedCandidateSummary[];
  sourceNamespace?: string;
  pageEvidence?: IdentityPageEvidence | readonly (IdentityPageEvidence | undefined)[];
}

export interface PreDedupIdentityTelemetryOptions extends IdentityCollisionTelemetryOptions {
  /** The caller-owned rollout flag. Runtime telemetry is off when false. */
  enabled?: boolean;
  persistenceSink?: IdentityTelemetryPersistenceSink;
  persistence?: Pick<IdentityTelemetryPersistenceOptions, "now" | "maxErrorCodes">;
}

export type PreDedupIdentityTelemetryStatus =
  | "DISABLED"
  | "ANALYZED"
  | "PERSISTED"
  | "PARTIAL"
  | "FAILED";

export interface PreDedupIdentityTelemetryResult {
  status: PreDedupIdentityTelemetryStatus;
  /** False means only the diagnostic path failed; ingestion is unaffected. */
  safe: boolean;
  report: IdentityCollisionTelemetryReport;
  persistence: IdentityTelemetryPersistenceResult | null;
}

const MAX_FIELD_LENGTH = 256;
const MAX_DISPATCH_UNITS = 32;
const SAFE_SCOPE = /^[A-Za-z0-9._:-]{1,128}$/u;

function scope(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_SCOPE.test(value) ? value : undefined;
}

function bounded(value: unknown): string {
  return typeof value === "string" ? value.slice(0, MAX_FIELD_LENGTH) : "";
}

function identityNamespace(input: PreDedupIdentityTelemetryInput, sourceId: string): string {
  if (input.sourceNamespace !== undefined) return bounded(input.sourceNamespace);
  return sourceId === DEFAULT_SOURCE_ID ? "" : sourceId;
}

function pageAt(
  pageEvidence: PreDedupIdentityTelemetryInput["pageEvidence"],
  index: number,
): IdentityPageEvidence | undefined {
  if (pageEvidence !== undefined && typeof pageEvidence === "object" && "length" in pageEvidence) {
    return (pageEvidence as readonly (IdentityPageEvidence | undefined)[])[index];
  }
  return pageEvidence;
}

function contentMaterial(observation: CaseObservation): string {
  // Hash only a bounded allow-list.  In particular, neither raw HTML nor an
  // unbounded source string can become analyzer state or persistence input.
  return JSON.stringify({
    acceptedAt: bounded(observation.acceptedAt),
    caseClass: bounded(observation.caseClass),
    caseType: bounded(observation.caseType),
    district: bounded(observation.district),
    locationNormalized: bounded(observation.locationNormalized),
    dispatchUnits: observation.dispatchUnits.slice(0, MAX_DISPATCH_UNITS).map(bounded),
    rawStatus: bounded(observation.rawStatus),
    normalizedStatus: bounded(observation.normalizedStatus),
  });
}

function validObservation(value: unknown): value is CaseObservation {
  if (!value || typeof value !== "object") return false;
  const observation = value as Partial<CaseObservation>;
  const boundedFields = [observation.acceptedAt, observation.caseClass, observation.caseType,
    observation.district, observation.locationNormalized, observation.rawStatus,
    observation.normalizedStatus, observation.sourceCaseId];
  return typeof observation.acceptedAt === "string" &&
    typeof observation.caseClass === "string" &&
    (observation.caseType === null || typeof observation.caseType === "string") &&
    (observation.district === null || typeof observation.district === "string") &&
    typeof observation.locationNormalized === "string" &&
    Array.isArray(observation.dispatchUnits) &&
    observation.dispatchUnits.length <= MAX_DISPATCH_UNITS &&
    observation.dispatchUnits.every((unit) => typeof unit === "string") &&
    typeof observation.rawStatus === "string" &&
    typeof observation.normalizedStatus === "string" &&
    (observation.sourceCaseId === null || typeof observation.sourceCaseId === "string") &&
    boundedFields.every((field) => field === null || field === undefined || field.length <= MAX_FIELD_LENGTH);
}

function emptyCandidate(sourceId: string, snapshotId: string): SanitizedCandidateSummary {
  // Empty required values are intentionally rejected by the pure analyzer.
  // This preserves an aggregate `inputRejected` count without copying an
  // invalid value into telemetry output.
  return { sourceId, snapshotId, candidateId: "", sourceKey: "", contentFingerprint: "" };
}

/**
 * Build bounded, opaque candidates before reconciliation's source-key Map.
 * Hashing the source key preserves equality checks while keeping official ids
 * and source-specific identity material out of the diagnostic report.
 */
export async function buildPreDedupIdentityCandidates(
  input: PreDedupIdentityTelemetryInput,
  options: Pick<PreDedupIdentityTelemetryOptions, "maxCandidates"> = {},
): Promise<readonly SanitizedCandidateSummary[]> {
  if (input.candidates !== undefined) return input.candidates;
  const observations = input.observations ?? [];
  const maxCandidates = Number.isSafeInteger(options.maxCandidates) && options.maxCandidates !== undefined && options.maxCandidates > 0
    ? Math.min(options.maxCandidates, 10_000) : 1_000;
  const sourceId = bounded(input.sourceId);
  const snapshotId = bounded(input.snapshotId);
  const namespace = identityNamespace(input, sourceId);
  const candidates: SanitizedCandidateSummary[] = [];
  for (let index = 0; index < observations.length && index < maxCandidates; index += 1) {
    const observation = observations[index];
    if (!validObservation(observation)) {
      candidates.push(emptyCandidate(sourceId, snapshotId));
      continue;
    }
    try {
      const identity = await generateCaseIdentity(observation, namespace);
      const sourceKey = await sha256(identity.sourceKey);
      const contentFingerprint = await sha256(contentMaterial(observation));
      const sourceCaseId = observation.sourceCaseId?.trim();
      const page = pageAt(input.pageEvidence, index);
      candidates.push({
        sourceId,
        snapshotId,
        candidateId: identity.caseId,
        sourceKey,
        contentFingerprint,
        ...(sourceCaseId ? { identityFingerprint: await sha256(identity.sourceKey) } : {}),
        ...(page === undefined ? {} : { page }),
      });
    } catch {
      candidates.push(emptyCandidate(sourceId, snapshotId));
    }
  }
  return candidates;
}

function failedReport(sourceId: string | undefined, snapshotId: string | undefined): IdentityCollisionTelemetryReport {
  const report = analyzeIdentityCollisionTelemetry({
    ...(sourceId ? { sourceId } : {}),
    ...(snapshotId ? { snapshotId } : {}),
    candidates: [],
  });
  return { ...report, safe: false, status: "FAILED", errors: [...report.errors, "RUNTIME_FAILURE"] };
}

function resultStatus(
  report: IdentityCollisionTelemetryReport,
  persistence: IdentityTelemetryPersistenceResult | null,
): PreDedupIdentityTelemetryStatus {
  if (report.status === "FAILED") return "FAILED";
  if (report.status === "PARTIAL") return "PARTIAL";
  if (persistence?.status === "FAILED") return "PARTIAL";
  if (persistence?.status === "PERSISTED") return "PERSISTED";
  return "ANALYZED";
}

/**
 * Run optional identity diagnostics immediately before deduplication.  Every
 * analyzer and persistence failure is converted into a result; no exception
 * from this hook is allowed to change reconciliation behavior.
 */
export async function runPreDedupIdentityTelemetry(
  input: PreDedupIdentityTelemetryInput,
  options: PreDedupIdentityTelemetryOptions = {},
): Promise<PreDedupIdentityTelemetryResult> {
  const sourceId = scope(input?.sourceId);
  const snapshotId = scope(input?.snapshotId);
  if (options.enabled === false) {
    const report = analyzeIdentityCollisionTelemetry({
      ...(sourceId ? { sourceId } : {}),
      ...(snapshotId ? { snapshotId } : {}),
      candidates: [],
    }, { enabled: false });
    return { status: "DISABLED", safe: true, report, persistence: null };
  }

  try {
    const candidates = await buildPreDedupIdentityCandidates(input, options);
    const analysisInput: IdentityCollisionTelemetryInput = {
      ...(sourceId ? { sourceId } : {}),
      ...(snapshotId ? { snapshotId } : {}),
      candidates: candidates as SanitizedCandidateSummary[],
    };
    const report = analyzeIdentityCollisionTelemetry(analysisInput, options);
    let persistence: IdentityTelemetryPersistenceResult | null = null;
    if (options.persistenceSink) {
      persistence = await persistIdentityCollisionTelemetry(report, options.persistenceSink, {
        ...(options.persistence ?? {}),
        enabled: true,
      });
    }
    return {
      status: resultStatus(report, persistence),
      safe: report.safe && (persistence?.safe ?? true),
      report,
      persistence,
    };
  } catch {
    const report = failedReport(sourceId, snapshotId);
    return { status: "FAILED", safe: false, report, persistence: null };
  }
}

/** Short alias for callers wiring this into a source ingestion path. */
export const runIdentityCollisionTelemetry = runPreDedupIdentityTelemetry;

