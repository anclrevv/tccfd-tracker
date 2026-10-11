export type TransportResult = "SUCCESS" | "FAILURE";
export type ParseResult = "SUCCESS" | "FAILURE" | "INCOMPLETE";

export interface ResearchObservation {
  sourceId: string;
  observationId: string;
  observationTime: string;
  officialAcceptedTime: string;
  caseClass: string;
  caseType: string | null;
  location: string;
  dispatchUnits: string[];
  officialStatus: string;
  existingSourceKey: string | null;
  caseRecordId: string | null;
  officialId: string | null;
  snapshotId: string;
  rowPosition: number;
  transportResult: TransportResult;
  parseResult: ParseResult;
  schemaFingerprint: string;
}

export interface ResearchSnapshot {
  sourceId: string;
  snapshotId: string;
  observedAt: string;
  complete: boolean;
  transportResult: TransportResult;
  parseResult: ParseResult;
  schemaFingerprint: string;
  rows: ResearchObservation[];
}

export type RelationshipClassification =
  | "CONFIRMED_REVISION"
  | "POSSIBLE_REVISION"
  | "CONFIRMED_DISTINCT_CASES"
  | "AMBIGUOUS"
  | "INSUFFICIENT_EVIDENCE";

export type ComparableField =
  | "officialAcceptedTime"
  | "caseClass"
  | "caseType"
  | "location"
  | "dispatchUnits"
  | "officialStatus"
  | "existingSourceKey"
  | "caseRecordId"
  | "officialId"
  | "rowPosition";

export interface CandidateRelationship {
  candidatePairId: string;
  sourceId: string;
  beforeObservationId: string;
  afterObservationId: string;
  unchangedFields: ComparableField[];
  changedFields: ComparableField[];
  competingCandidates: string[];
  supportingEvidence: string[];
  contradictingEvidence: string[];
  missingEvidence: string[];
  classification: RelationshipClassification;
  classificationReason: string;
  confidenceDescription: string;
}

export interface RelationshipEvidencePolicy {
  confirmedRevisionPairs?: ReadonlySet<string>;
  confirmedDistinctPairs?: ReadonlySet<string>;
}

export interface SnapshotAnalysis {
  sourceId: string;
  beforeSnapshotId: string;
  afterSnapshotId: string;
  safeToCompare: boolean;
  blockers: string[];
  relationships: CandidateRelationship[];
  appearedObservationIds: string[];
  disappearedObservationIds: string[];
  retainedSourceKeys: string[];
}

export interface ImpactReport {
  totalRelationships: number;
  suspectedRevisions: number;
  confirmedRevisions: number;
  ambiguousRelationships: number;
  confirmedDistinctCases: number;
  insufficientEvidence: number;
  observedKeySwitches: number;
  potentialExtraCaseCreated: number;
  confirmedExtraCaseCreated: number;
  potentialContinuityBreakingNotListed: number;
  confirmedContinuityBreakingNotListed: number;
  affectedObservationIds: string[];
}

export interface DiagnosticReappearance {
  sourceId: string;
  existingSourceKey: string;
  disappearedAfterSnapshotId: string;
  reappearedSnapshotId: string;
}

export interface SequenceAnalysis {
  analyses: SnapshotAnalysis[];
  reappearances: DiagnosticReappearance[];
}

export type ReplayStrategy = "CURRENT" | "CONFIRMED_REVISION_ONLY" | "DROP_CASE_TYPE";

export interface ReplayResult {
  strategy: ReplayStrategy;
  observationCount: number;
  logicalCaseCount: number;
  createdEvents: number;
  notListedTransitions: number;
  potentialFalseSplits: number;
  confirmedFalseSplits: number;
  potentialFalseMerges: number;
  confirmedFalseMerges: number;
  unresolvedRelationships: number;
}
