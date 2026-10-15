import type { ResearchSnapshot, SequenceAnalysis } from "./model";

/**
 * A summary of identity evidence.  This is deliberately a research type: it
 * does not describe a production eligibility gate or mutate any source state.
 */
export interface IdentityStabilitySummary {
  sourceId: string;
  snapshotCount: number;
  successfulCompleteSnapshotCount: number;
  comparablePollPairs: number;
  blockedPollPairs: number;
  candidateRelationships: number;
  possibleRevisionRelationships: number;
  confirmedRevisionRelationships: number;
  ambiguousRelationships: number;
  insufficientEvidenceRelationships: number;
  confirmedDistinctCaseRelationships: number;
  caseTypeMutationRelationships: number;
  locationMutationRelationships: number;
  sameTimeSameLocationCollisionCandidates: number;
  multiCaseNegativeControls: number;
  observedKeySwitches: number;
  crossPollReappearances: number;
}

export type SurfaceDisposition = "BLOCKED" | "CONDITIONAL_MAP_ONLY_RESEARCH";

export interface SurfaceDecision {
  surface: "FORMAL_CASE" | "LIVE_OBSERVATION_MAP_ONLY";
  disposition: SurfaceDisposition;
  allowed: boolean;
  rationale: string;
  requiredControls: string[];
}

export interface SurfaceComparison {
  sourceId: string;
  summary: IdentityStabilitySummary;
  formalCase: SurfaceDecision;
  liveObservationMapOnly: SurfaceDecision;
}

/**
 * Reduce adjacent-poll analysis to auditable counts.  A relationship is
 * counted once per candidate edge, preserving evidence of one-to-many and
 * many-to-many ambiguity instead of forcing a best match.
 */
export function summarizeIdentityStability(
  snapshots: readonly ResearchSnapshot[],
  sequence: SequenceAnalysis,
  multiCaseNegativeControls = 0,
): IdentityStabilitySummary {
  const relationships = sequence.analyses.flatMap((analysis) => analysis.relationships);
  const successfulCompleteSnapshotCount = snapshots.filter((snapshot) =>
    snapshot.complete && snapshot.transportResult === "SUCCESS" && snapshot.parseResult === "SUCCESS",
  ).length;
  const ambiguous = relationships.filter((item) => item.classification === "AMBIGUOUS");
  return {
    sourceId: snapshots[0]?.sourceId ?? "unknown",
    snapshotCount: snapshots.length,
    successfulCompleteSnapshotCount,
    comparablePollPairs: sequence.analyses.filter((analysis) => analysis.safeToCompare).length,
    blockedPollPairs: sequence.analyses.filter((analysis) => !analysis.safeToCompare).length,
    candidateRelationships: relationships.length,
    possibleRevisionRelationships: relationships.filter((item) => item.classification === "POSSIBLE_REVISION").length,
    confirmedRevisionRelationships: relationships.filter((item) => item.classification === "CONFIRMED_REVISION").length,
    ambiguousRelationships: ambiguous.length,
    insufficientEvidenceRelationships: relationships.filter((item) => item.classification === "INSUFFICIENT_EVIDENCE").length,
    confirmedDistinctCaseRelationships: relationships.filter((item) => item.classification === "CONFIRMED_DISTINCT_CASES").length,
    caseTypeMutationRelationships: relationships.filter((item) => item.changedFields.includes("caseType")).length,
    locationMutationRelationships: relationships.filter((item) => item.changedFields.includes("location")).length,
    sameTimeSameLocationCollisionCandidates: ambiguous.filter((item) =>
      item.unchangedFields.includes("officialAcceptedTime") &&
      item.unchangedFields.includes("caseClass") &&
      item.unchangedFields.includes("location"),
    ).length,
    multiCaseNegativeControls: multiCaseNegativeControls,
    observedKeySwitches: relationships.filter((item) => item.changedFields.includes("existingSourceKey")).length,
    crossPollReappearances: sequence.reappearances.length,
  };
}

/**
 * Compare two deliberately different product surfaces.  Formal cases carry
 * persistence, reconciliation and event-history consequences, so any
 * unresolved mutation or collision evidence blocks them.  A map-only live
 * observation may be considered only as a bounded research surface: it has a
 * snapshot-scoped id, TTL, no case/event identity, and no missing-row
 * reconciliation.  This function is a recommendation, not an enablement
 * switch; the existing LIVE_OBSERVATION contract remains unchanged.
 */
export function compareIdentitySurfaces(summary: IdentityStabilitySummary): SurfaceComparison {
  const unresolved = summary.possibleRevisionRelationships +
    summary.ambiguousRelationships + summary.insufficientEvidenceRelationships;
  const formalCase: SurfaceDecision = {
    surface: "FORMAL_CASE",
    disposition: "BLOCKED",
    allowed: false,
    rationale: unresolved > 0 || summary.confirmedRevisionRelationships === 0
      ? "Synthetic identity has unresolved continuity or collision evidence; do not persist formal cases or derive lifecycle events."
      : "No independent proof of uniqueness is available for a synthetic identity; formal-case promotion remains blocked.",
    requiredControls: [
      "verified source-scoped official incident identifier",
      "adjacent complete-poll replay with curated revision and distinct-case controls",
      "reversible isolated staging and rollback review",
    ],
  };
  const liveObservationMapOnly: SurfaceDecision = {
    surface: "LIVE_OBSERVATION_MAP_ONLY",
    disposition: "CONDITIONAL_MAP_ONLY_RESEARCH",
    allowed: false,
    rationale: "At most, evidence supports an expiring map-only research projection; it must never be treated as a formal case or a continuity claim.",
    requiredControls: [
      "source-scoped snapshot observation_id only (never a case id)",
      "short expires_at/TTL and stale suppression after expiry",
      "map/feed display only; exclude reconciliation, history, events, analytics and case detail",
      "fail closed on transport, parse or completeness failure",
    ],
  };
  return { sourceId: summary.sourceId, summary, formalCase, liveObservationMapOnly };
}
