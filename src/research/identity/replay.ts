import type { CandidateRelationship, ReplayResult, ReplayStrategy, ResearchObservation } from "./model";

class DisjointSet {
  private readonly parent = new Map<string, string>();
  find(value: string): string {
    const parent = this.parent.get(value) ?? value;
    if (parent === value) { this.parent.set(value, value); return value; }
    const root = this.find(parent); this.parent.set(value, root); return root;
  }
  union(a: string, b: string): void {
    const left = this.find(a); const right = this.find(b);
    if (left !== right) this.parent.set(right, left);
  }
}

const currentKey = (row: ResearchObservation): string => row.existingSourceKey ??
  (row.caseRecordId ? `case-record:${row.caseRecordId}` : `observation:${row.observationId}`);
const noTypeKey = (row: ResearchObservation): string => JSON.stringify([
  row.sourceId, row.officialAcceptedTime, row.caseClass, row.location,
]);

export function replayIdentityStrategy(observations: readonly ResearchObservation[],
  relationships: readonly CandidateRelationship[], strategy: ReplayStrategy): ReplayResult {
  const rows = new Map(observations.map((row) => [row.observationId, row]));
  const groups = new Map<string, string>();
  if (strategy === "CONFIRMED_REVISION_ONLY") {
    const set = new DisjointSet();
    for (const row of observations) set.find(row.observationId);
    for (const relationship of relationships) if (relationship.classification === "CONFIRMED_REVISION") {
      set.union(relationship.beforeObservationId, relationship.afterObservationId);
    }
    for (const row of observations) groups.set(row.observationId, set.find(row.observationId));
  } else {
    for (const row of observations) groups.set(row.observationId,
      strategy === "CURRENT" ? currentKey(row) : noTypeKey(row));
  }
  const logicalCaseCount = new Set(groups.values()).size;
  let potentialFalseSplits = 0;
  let confirmedFalseSplits = 0;
  let potentialFalseMerges = 0;
  let confirmedFalseMerges = 0;
  let unresolvedRelationships = 0;
  let notListedTransitions = 0;
  for (const relationship of relationships) {
    if (!rows.has(relationship.beforeObservationId) || !rows.has(relationship.afterObservationId)) continue;
    const merged = groups.get(relationship.beforeObservationId) === groups.get(relationship.afterObservationId);
    if (!merged && ["POSSIBLE_REVISION", "AMBIGUOUS", "INSUFFICIENT_EVIDENCE"].includes(relationship.classification)) {
      potentialFalseSplits++;
    }
    if (!merged && relationship.classification === "CONFIRMED_REVISION") confirmedFalseSplits++;
    if (merged && ["POSSIBLE_REVISION", "AMBIGUOUS", "INSUFFICIENT_EVIDENCE"].includes(relationship.classification)) {
      potentialFalseMerges++;
    }
    if (merged && relationship.classification === "CONFIRMED_DISTINCT_CASES") confirmedFalseMerges++;
    if (["AMBIGUOUS", "INSUFFICIENT_EVIDENCE"].includes(relationship.classification)) unresolvedRelationships++;
    if (!merged && relationship.changedFields.includes("existingSourceKey")) notListedTransitions++;
  }
  return {
    strategy, observationCount: observations.length, logicalCaseCount,
    createdEvents: logicalCaseCount, notListedTransitions,
    potentialFalseSplits, confirmedFalseSplits, potentialFalseMerges, confirmedFalseMerges,
    unresolvedRelationships,
  };
}
