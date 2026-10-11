import type {
  CandidateRelationship,
  ComparableField,
  ImpactReport,
  RelationshipClassification,
  RelationshipEvidencePolicy,
  SequenceAnalysis,
  ResearchObservation,
  ResearchSnapshot,
  SnapshotAnalysis,
} from "./model";

const COMPARABLE_FIELDS: readonly ComparableField[] = [
  "officialAcceptedTime", "caseClass", "caseType", "location", "dispatchUnits",
  "officialStatus", "existingSourceKey", "caseRecordId", "officialId", "rowPosition",
];

const canonicalUnits = (units: readonly string[]): string => JSON.stringify([...units].sort());

function fieldValue(row: ResearchObservation, field: ComparableField): string | number | null {
  if (field === "dispatchUnits") return canonicalUnits(row.dispatchUnits);
  return row[field];
}

export function pairId(before: Pick<ResearchObservation, "sourceId" | "observationId">,
  after: Pick<ResearchObservation, "sourceId" | "observationId">): string {
  return `${before.sourceId}:${before.observationId}=>${after.observationId}`;
}

function candidateAnchor(before: ResearchObservation, after: ResearchObservation): boolean {
  if (before.sourceId !== after.sourceId) return false;
  if (before.officialId && after.officialId) return before.officialId === after.officialId;
  if (before.existingSourceKey && after.existingSourceKey &&
    before.existingSourceKey === after.existingSourceKey) return true;
  return before.officialAcceptedTime === after.officialAcceptedTime &&
    before.caseClass === after.caseClass;
}

function classify(before: ResearchObservation, after: ResearchObservation, id: string,
  competitors: readonly string[], policy: RelationshipEvidencePolicy): {
    classification: RelationshipClassification;
    reason: string;
    confidence: string;
    supporting: string[];
    contradicting: string[];
    missing: string[];
  } {
  const supporting: string[] = [];
  const contradicting: string[] = [];
  const missing: string[] = [];
  const sameAccepted = before.officialAcceptedTime === after.officialAcceptedTime;
  const sameClass = before.caseClass === after.caseClass;
  const sameLocation = before.location === after.location;
  const sameType = before.caseType === after.caseType;
  const sameUnits = canonicalUnits(before.dispatchUnits) === canonicalUnits(after.dispatchUnits);
  const sameKey = Boolean(before.existingSourceKey && before.existingSourceKey === after.existingSourceKey);

  if (sameAccepted) supporting.push("official accepted time unchanged");
  if (sameClass) supporting.push("case class unchanged");
  if (sameLocation) supporting.push("location unchanged");
  if (sameUnits) supporting.push("dispatch units unchanged in observed pair");
  if (sameKey) supporting.push("existing source key unchanged");
  if (!sameType) supporting.push("case type changed between snapshots");
  if (!sameLocation) supporting.push("location changed between snapshots");
  if (competitors.length) contradicting.push("one or both rows have competing candidates");
  if (!before.officialId || !after.officialId) missing.push("official stable identifier unavailable");
  missing.push("raw upstream snapshot continuity is not independently proven");

  if (policy.confirmedDistinctPairs?.has(id)) return {
    classification: "CONFIRMED_DISTINCT_CASES", reason: "curated negative control proves simultaneous distinct cases",
    confidence: "HIGH: independent overlap evidence excludes a revision relationship",
    supporting, contradicting, missing,
  };
  if (before.officialId && after.officialId && before.officialId !== after.officialId) return {
    classification: "CONFIRMED_DISTINCT_CASES", reason: "different official stable identifiers",
    confidence: "HIGH: official identifiers distinguish the incidents",
    supporting, contradicting, missing: missing.filter((item) => !item.includes("official stable")),
  };
  if ((before.officialId && before.officialId === after.officialId) ||
    policy.confirmedRevisionPairs?.has(id)) return {
    classification: "CONFIRMED_REVISION", reason: before.officialId
      ? "same official stable identifier across snapshots" : "curated decisive revision evidence",
    confidence: "HIGH: independent identity evidence supports continuity",
    supporting, contradicting, missing: missing.filter((item) => !item.includes("official stable")),
  };
  if (competitors.length) return {
    classification: "AMBIGUOUS", reason: "many-to-many candidate set cannot exclude legal concurrent incidents",
    confidence: "LOW: similarity cannot select one candidate without false-merge risk",
    supporting, contradicting, missing,
  };
  if (sameAccepted && sameClass && (sameKey || sameLocation || sameType)) return {
    classification: "POSSIBLE_REVISION", reason: "one-to-one continuity is plausible but lacks decisive identity evidence",
    confidence: "MEDIUM: suitable for research evidence, never automatic case merging",
    supporting, contradicting, missing,
  };
  return {
    classification: "INSUFFICIENT_EVIDENCE", reason: "candidate shares too little immutable evidence",
    confidence: "LOW: keep observations separate",
    supporting, contradicting, missing,
  };
}

function validateSnapshot(snapshot: ResearchSnapshot): string[] {
  const blockers: string[] = [];
  if (snapshot.transportResult !== "SUCCESS") blockers.push("TRANSPORT_FAILURE");
  if (snapshot.parseResult !== "SUCCESS") blockers.push(snapshot.parseResult === "INCOMPLETE"
    ? "INCOMPLETE_SNAPSHOT" : "PARSE_FAILURE");
  if (!snapshot.complete) blockers.push("INCOMPLETE_SNAPSHOT");
  if (snapshot.rows.some((row) => row.sourceId !== snapshot.sourceId || row.snapshotId !== snapshot.snapshotId)) {
    blockers.push("SNAPSHOT_ROW_SCOPE_MISMATCH");
  }
  return [...new Set(blockers)];
}

export function analyzeSnapshots(before: ResearchSnapshot, after: ResearchSnapshot,
  policy: RelationshipEvidencePolicy = {}): SnapshotAnalysis {
  const blockers = [...validateSnapshot(before), ...validateSnapshot(after)];
  if (before.sourceId !== after.sourceId) blockers.push("CROSS_SOURCE_COMPARISON_REJECTED");
  if (blockers.length) return {
    sourceId: before.sourceId,
    beforeSnapshotId: before.snapshotId,
    afterSnapshotId: after.snapshotId,
    safeToCompare: false,
    blockers: [...new Set(blockers)],
    relationships: [], appearedObservationIds: [], disappearedObservationIds: [], retainedSourceKeys: [],
  };

  const edges = before.rows.flatMap((oldRow) => after.rows
    .filter((newRow) => candidateAnchor(oldRow, newRow))
    .map((newRow) => ({ oldRow, newRow, id: pairId(oldRow, newRow) })));
  const relationships = edges.map(({ oldRow, newRow, id }): CandidateRelationship => {
    const competingCandidates = edges.filter((edge) => edge.id !== id &&
      (edge.oldRow.observationId === oldRow.observationId || edge.newRow.observationId === newRow.observationId))
      .map((edge) => edge.id).sort();
    const unchangedFields = COMPARABLE_FIELDS.filter((field) => fieldValue(oldRow, field) === fieldValue(newRow, field));
    const changedFields = COMPARABLE_FIELDS.filter((field) => !unchangedFields.includes(field));
    const result = classify(oldRow, newRow, id, competingCandidates, policy);
    return {
      candidatePairId: id, sourceId: before.sourceId,
      beforeObservationId: oldRow.observationId, afterObservationId: newRow.observationId,
      unchangedFields, changedFields, competingCandidates,
      supportingEvidence: result.supporting, contradictingEvidence: result.contradicting,
      missingEvidence: result.missing, classification: result.classification,
      classificationReason: result.reason, confidenceDescription: result.confidence,
    };
  }).sort((a, b) => a.candidatePairId.localeCompare(b.candidatePairId));

  const matchedBefore = new Set(relationships.map((item) => item.beforeObservationId));
  const matchedAfter = new Set(relationships.map((item) => item.afterObservationId));
  const beforeKeys = new Set(before.rows.map((row) => row.existingSourceKey).filter((key): key is string => Boolean(key)));
  const afterKeys = new Set(after.rows.map((row) => row.existingSourceKey).filter((key): key is string => Boolean(key)));
  return {
    sourceId: before.sourceId, beforeSnapshotId: before.snapshotId, afterSnapshotId: after.snapshotId,
    safeToCompare: true, blockers: [], relationships,
    appearedObservationIds: after.rows.filter((row) => !matchedAfter.has(row.observationId)).map((row) => row.observationId),
    disappearedObservationIds: before.rows.filter((row) => !matchedBefore.has(row.observationId)).map((row) => row.observationId),
    retainedSourceKeys: [...beforeKeys].filter((key) => afterKeys.has(key)).sort(),
  };
}

export function buildImpactReport(analyses: readonly SnapshotAnalysis[]): ImpactReport {
  const relationships = analyses.flatMap((analysis) => analysis.relationships);
  const keySwitches = relationships.filter((item) => item.changedFields.includes("existingSourceKey") ||
    item.changedFields.includes("caseRecordId"));
  const possible = keySwitches.filter((item) => item.classification === "POSSIBLE_REVISION");
  const confirmed = keySwitches.filter((item) => item.classification === "CONFIRMED_REVISION");
  const affected = new Set(keySwitches.flatMap((item) => [item.beforeObservationId, item.afterObservationId]));
  return {
    totalRelationships: relationships.length,
    suspectedRevisions: relationships.filter((item) => item.classification === "POSSIBLE_REVISION").length,
    confirmedRevisions: relationships.filter((item) => item.classification === "CONFIRMED_REVISION").length,
    ambiguousRelationships: relationships.filter((item) => item.classification === "AMBIGUOUS").length,
    confirmedDistinctCases: relationships.filter((item) => item.classification === "CONFIRMED_DISTINCT_CASES").length,
    insufficientEvidence: relationships.filter((item) => item.classification === "INSUFFICIENT_EVIDENCE").length,
    observedKeySwitches: keySwitches.length,
    potentialExtraCaseCreated: possible.length,
    confirmedExtraCaseCreated: confirmed.length,
    potentialContinuityBreakingNotListed: possible.length,
    confirmedContinuityBreakingNotListed: confirmed.length,
    affectedObservationIds: [...affected].sort(),
  };
}

export function analyzeSnapshotSequence(snapshots: readonly ResearchSnapshot[],
  policy: RelationshipEvidencePolicy = {}): SequenceAnalysis {
  const analyses: SnapshotAnalysis[] = [];
  const reappearances: SequenceAnalysis["reappearances"] = [];
  const absentSince = new Map<string, string>();
  const previouslySeen = new Set<string>();
  for (let index = 0; index < snapshots.length; index++) {
    const snapshot = snapshots[index]!;
    const safe = validateSnapshot(snapshot).length === 0;
    if (!safe) continue;
    const keys = new Set(snapshot.rows.map((row) => row.existingSourceKey).filter((key): key is string => Boolean(key)));
    for (const key of keys) {
      const disappearedAfterSnapshotId = absentSince.get(key);
      if (disappearedAfterSnapshotId) {
        reappearances.push({ sourceId: snapshot.sourceId, existingSourceKey: key,
          disappearedAfterSnapshotId, reappearedSnapshotId: snapshot.snapshotId });
        absentSince.delete(key);
      }
      previouslySeen.add(key);
    }
    if (index > 0) {
      const previous = snapshots[index - 1]!;
      const analysis = analyzeSnapshots(previous, snapshot, policy);
      analyses.push(analysis);
      if (analysis.safeToCompare) {
        const previousKeys = new Set(previous.rows.map((row) => row.existingSourceKey)
          .filter((key): key is string => Boolean(key)));
        for (const key of previousKeys) if (!keys.has(key) && previouslySeen.has(key) && !absentSince.has(key)) {
          absentSince.set(key, previous.snapshotId);
        }
      }
    }
  }
  return { analyses, reappearances };
}
