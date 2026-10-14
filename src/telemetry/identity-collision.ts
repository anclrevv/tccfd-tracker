/**
 * Bounded, pre-dedup identity collision analysis.
 *
 * The input is deliberately a summary contract. Callers must provide opaque
 * fingerprints and candidate ids; raw HTML, addresses, payloads, and secrets
 * do not belong in this module or in its output.
 */

export interface IdentityPageEvidence {
  /** One-based page number observed for this candidate. */
  pageNumber: number;
  /** Number of pages claimed by the same successful crawl. */
  pageCount: number;
}

export interface SanitizedCandidateSummary {
  sourceId: string;
  snapshotId: string;
  /** An opaque, bounded row/candidate id (not an upstream payload). */
  candidateId: string;
  /** An opaque source-key value suitable for aggregate diagnostics. */
  sourceKey: string;
  /** Fingerprint of the sanitized observed content. */
  contentFingerprint: string;
  /**
   * Optional fingerprint of immutable identity evidence. This must only be
   * supplied when the caller has an independent, sanitized identity signal.
   */
  identityFingerprint?: string | null;
  /** Omit when the crawler has no trustworthy row-to-page evidence. */
  page?: IdentityPageEvidence;
}

export interface IdentityCollisionTelemetryInput {
  /** Optional scope used to reject accidental cross-source mixing. */
  sourceId?: string;
  /** Optional scope used to reject accidental cross-snapshot mixing. */
  snapshotId?: string;
  candidates: readonly SanitizedCandidateSummary[];
}

export interface IdentityCollisionTelemetryOptions {
  /** Caller-controlled feature toggle. Defaults to enabled for pure analysis. */
  enabled?: boolean;
  /** Maximum candidates inspected in input order. */
  maxCandidates?: number;
  /** Maximum findings emitted (counts remain aggregate and bounded). */
  maxFindings?: number;
  /** Maximum candidate ids retained in any duplicate group. */
  maxGroupMembers?: number;
}

export type IdentityCollisionFindingKind =
  | "DUPLICATE_SOURCE_KEY"
  | "EXACT_DUPLICATE"
  | "SAME_KEY_DIFFERENT_CONTENT"
  | "CROSS_PAGE_OVERLAP"
  | "IDENTITY_AMBIGUITY"
  | "POTENTIAL_FALSE_MERGE"
  | "POTENTIAL_FALSE_SPLIT";

export interface IdentityCollisionFinding {
  kind: IdentityCollisionFindingKind;
  sourceId: string;
  snapshotId: string;
  sourceKey?: string;
  candidateIds: string[];
  relatedSourceKeys?: string[];
  pages?: number[];
  /** Aggregate pair count for the finding. */
  pairCount: number;
}

export interface IdentityCollisionGroup {
  sourceId: string;
  snapshotId: string;
  sourceKey: string;
  candidateIds: string[];
  contentFingerprints: string[];
  identityFingerprints: string[];
  duplicateCount: number;
  exactDuplicatePairs: number;
  sameKeyDifferentContentPairs: number;
  crossPageOverlapPairs: number;
  /** True only when more than one content or identity signal is present. */
  ambiguous: boolean;
}

export interface IdentityCollisionTelemetrySummary {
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
}

export interface IdentityCollisionTelemetryReport {
  enabled: boolean;
  /** False only for an isolated analyzer failure; no exception escapes. */
  safe: boolean;
  status: "DISABLED" | "OK" | "PARTIAL" | "FAILED";
  sourceId: string | null;
  snapshotId: string | null;
  summary: IdentityCollisionTelemetrySummary;
  groups: IdentityCollisionGroup[];
  findings: IdentityCollisionFinding[];
  /** Stable diagnostic codes only; never raw exception text. */
  errors: string[];
}

const DEFAULT_MAX_CANDIDATES = 1_000;
const DEFAULT_MAX_FINDINGS = 200;
const DEFAULT_MAX_GROUP_MEMBERS = 32;
const MAX_STRING_LENGTH = 256;

interface CandidateRecord extends SanitizedCandidateSummary {
  pageEvidence: IdentityPageEvidence | null;
  identityFingerprint: string | null;
}

interface CollisionGroupRecord {
  sourceId: string;
  snapshotId: string;
  sourceKey: string;
  candidates: CandidateRecord[];
}

function boundedOption(value: number | undefined, fallback: number): number {
  if (!Number.isSafeInteger(value) || value === undefined || value < 1) return fallback;
  return Math.min(value, 10_000);
}

function isBoundedString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_STRING_LENGTH;
}

function validPageEvidence(value: unknown): value is IdentityPageEvidence {
  if (!value || typeof value !== "object") return false;
  const page = value as Partial<IdentityPageEvidence>;
  const pageNumber = page.pageNumber;
  const pageCount = page.pageCount;
  return typeof pageNumber === "number" && typeof pageCount === "number" &&
    Number.isSafeInteger(pageNumber) && Number.isSafeInteger(pageCount) &&
    pageNumber >= 1 && pageCount >= pageNumber;
}

function pairCount(size: number): number {
  return size < 2 ? 0 : (size * (size - 1)) / 2;
}

/**
 * Content equality is intentionally not enough to call two rows an exact
 * duplicate.  Redacted fixtures and lossy source fields can produce the same
 * content fingerprint for distinct rows (the Taipei C4 control is one such
 * case).  An exact pair therefore needs an independent identity fingerprint
 * on both rows, and those fingerprints must agree.
 */
function countExactDuplicatePairs(candidates: readonly CandidateRecord[]): number {
  const byContent = new Map<string, CandidateRecord[]>();
  for (const candidate of candidates) {
    const bucket = byContent.get(candidate.contentFingerprint) ?? [];
    bucket.push(candidate);
    byContent.set(candidate.contentFingerprint, bucket);
  }

  let pairs = 0;
  for (const bucket of byContent.values()) {
    const byIdentity = new Map<string, number>();
    for (const candidate of bucket) {
      if (candidate.identityFingerprint === null) continue;
      byIdentity.set(candidate.identityFingerprint, (byIdentity.get(candidate.identityFingerprint) ?? 0) + 1);
    }
    for (const count of byIdentity.values()) pairs += pairCount(count);
  }
  return pairs;
}

function emptySummary(): IdentityCollisionTelemetrySummary {
  return {
    candidatesSeen: 0, candidatesAnalyzed: 0, inputRejected: 0, inputTruncated: false,
    duplicateSourceKeyGroups: 0, duplicateSourceKeyCandidates: 0, exactDuplicatePairs: 0,
    sameKeyDifferentContentPairs: 0, crossPageOverlapPairs: 0, identityAmbiguityGroups: 0,
    potentialFalseMergeGroups: 0, potentialFalseSplitPairs: 0,
  };
}

function emptyReport(
  enabled: boolean,
  sourceId: string | null = null,
  snapshotId: string | null = null,
  status: IdentityCollisionTelemetryReport["status"] = enabled ? "OK" : "DISABLED",
  safe = true,
  errors: readonly string[] = [],
): IdentityCollisionTelemetryReport {
  return { enabled, safe, status, sourceId, snapshotId, summary: emptySummary(), groups: [], findings: [], errors: [...errors] };
}

function candidatePairIds(candidates: readonly CandidateRecord[], limit: number): string[] {
  return candidates.slice(0, limit).map((candidate) => candidate.candidateId);
}

function addFinding(
  findings: IdentityCollisionFinding[],
  finding: IdentityCollisionFinding,
  maxFindings: number,
): void {
  if (findings.length < maxFindings) findings.push(finding);
}

function pageOverlapPairs(candidates: readonly CandidateRecord[]): { count: number; pages: number[] } {
  const withEvidence = candidates.filter((candidate) => candidate.pageEvidence !== null);
  const pageCounts = new Map<number, number>();
  for (const candidate of withEvidence) {
    const page = candidate.pageEvidence!.pageNumber;
    pageCounts.set(page, (pageCounts.get(page) ?? 0) + 1);
  }
  const total = pairCount(withEvidence.length);
  const samePage = [...pageCounts.values()].reduce((sum, count) => sum + pairCount(count), 0);
  return { count: total - samePage, pages: [...pageCounts.keys()].sort((a, b) => a - b) };
}

function analyze(
  input: IdentityCollisionTelemetryInput,
  options: Required<Pick<IdentityCollisionTelemetryOptions, "maxCandidates" | "maxFindings" | "maxGroupMembers">>,
): IdentityCollisionTelemetryReport {
  const sourceId = isBoundedString(input.sourceId) ? input.sourceId : null;
  const snapshotId = isBoundedString(input.snapshotId) ? input.snapshotId : null;
  const summary = emptySummary();
  const errors: string[] = [];
  const findings: IdentityCollisionFinding[] = [];
  const groupsByScope = new Map<string, CollisionGroupRecord>();
  const identityToKeys = new Map<string, Map<string, CandidateRecord[]>>();

  if (!Array.isArray(input.candidates)) {
    return emptyReport(true, sourceId, snapshotId, "FAILED", false, ["INVALID_CANDIDATE_LIST"]);
  }
  summary.candidatesSeen = input.candidates.length;
  summary.inputTruncated = input.candidates.length > options.maxCandidates;

  const candidates = input.candidates.slice(0, options.maxCandidates);
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object" ||
      !isBoundedString(candidate.sourceId) || !isBoundedString(candidate.snapshotId) ||
      !isBoundedString(candidate.candidateId) || !isBoundedString(candidate.sourceKey) ||
      !isBoundedString(candidate.contentFingerprint)) {
      summary.inputRejected++;
      continue;
    }
    if ((sourceId !== null && candidate.sourceId !== sourceId) ||
      (snapshotId !== null && candidate.snapshotId !== snapshotId)) {
      summary.inputRejected++;
      if (!errors.includes("SCOPE_MISMATCH")) errors.push("SCOPE_MISMATCH");
      continue;
    }
    const pageEvidence = candidate.page === undefined ? null :
      (validPageEvidence(candidate.page) ? { pageNumber: candidate.page.pageNumber, pageCount: candidate.page.pageCount } : null);
    if (candidate.page !== undefined && pageEvidence === null && !errors.includes("INVALID_PAGE_EVIDENCE")) {
      errors.push("INVALID_PAGE_EVIDENCE");
    }
    const identityFingerprint = candidate.identityFingerprint === undefined || candidate.identityFingerprint === null
      ? null : (isBoundedString(candidate.identityFingerprint) ? candidate.identityFingerprint : null);
    if (candidate.identityFingerprint !== undefined && candidate.identityFingerprint !== null && identityFingerprint === null &&
      !errors.includes("INVALID_IDENTITY_FINGERPRINT")) errors.push("INVALID_IDENTITY_FINGERPRINT");
    const normalized: CandidateRecord = { ...candidate, pageEvidence, identityFingerprint };
    const scopeKey = `${candidate.sourceId}\u001f${candidate.snapshotId}\u001f${candidate.sourceKey}`;
    let group = groupsByScope.get(scopeKey);
    if (!group) {
      group = { sourceId: candidate.sourceId, snapshotId: candidate.snapshotId, sourceKey: candidate.sourceKey, candidates: [] };
      groupsByScope.set(scopeKey, group);
    }
    group.candidates.push(normalized);
    if (identityFingerprint !== null) {
      let keyMap = identityToKeys.get(`${candidate.sourceId}\u001f${candidate.snapshotId}\u001f${identityFingerprint}`);
      if (!keyMap) {
        keyMap = new Map<string, CandidateRecord[]>();
        identityToKeys.set(`${candidate.sourceId}\u001f${candidate.snapshotId}\u001f${identityFingerprint}`, keyMap);
      }
      const keyCandidates = keyMap.get(candidate.sourceKey) ?? [];
      keyCandidates.push(normalized);
      keyMap.set(candidate.sourceKey, keyCandidates);
    }
  }

  summary.candidatesAnalyzed = candidates.length - summary.inputRejected;
  const groups: IdentityCollisionGroup[] = [];
  for (const group of groupsByScope.values()) {
    if (group.candidates.length < 2) continue;
    const contentCounts = new Map<string, number>();
    const identityValues = new Set<string>();
    for (const candidate of group.candidates) {
      contentCounts.set(candidate.contentFingerprint, (contentCounts.get(candidate.contentFingerprint) ?? 0) + 1);
      if (candidate.identityFingerprint !== null) identityValues.add(candidate.identityFingerprint);
    }
    // A matching content fingerprint is only one (possibly redacted) signal.
    // Do not promote it to EXACT_DUPLICATE without independent identity
    // evidence; the remaining pair count stays conservative ambiguity.
    const exactDuplicatePairs = countExactDuplicatePairs(group.candidates);
    const duplicateCount = pairCount(group.candidates.length);
    const sameKeyDifferentContentPairs = duplicateCount - exactDuplicatePairs;
    const pageOverlap = pageOverlapPairs(group.candidates);
    const ambiguous = sameKeyDifferentContentPairs > 0 || identityValues.size > 1;
    const collisionGroup: IdentityCollisionGroup = {
      sourceId: group.sourceId, snapshotId: group.snapshotId, sourceKey: group.sourceKey,
      candidateIds: candidatePairIds(group.candidates, options.maxGroupMembers),
      contentFingerprints: [...contentCounts.keys()].sort().slice(0, options.maxGroupMembers),
      identityFingerprints: [...identityValues].sort().slice(0, options.maxGroupMembers),
      duplicateCount, exactDuplicatePairs, sameKeyDifferentContentPairs,
      crossPageOverlapPairs: pageOverlap.count, ambiguous,
    };
    groups.push(collisionGroup);
    summary.duplicateSourceKeyGroups++;
    summary.duplicateSourceKeyCandidates += group.candidates.length;
    summary.exactDuplicatePairs += exactDuplicatePairs;
    summary.sameKeyDifferentContentPairs += sameKeyDifferentContentPairs;
    summary.crossPageOverlapPairs += pageOverlap.count;
    if (ambiguous) summary.identityAmbiguityGroups++;
    addFinding(findings, { kind: "DUPLICATE_SOURCE_KEY", sourceId: group.sourceId, snapshotId: group.snapshotId, sourceKey: group.sourceKey,
      candidateIds: collisionGroup.candidateIds, pairCount: duplicateCount }, options.maxFindings);
    if (exactDuplicatePairs > 0) addFinding(findings, { kind: "EXACT_DUPLICATE", sourceId: group.sourceId, snapshotId: group.snapshotId,
      sourceKey: group.sourceKey, candidateIds: collisionGroup.candidateIds, pairCount: exactDuplicatePairs }, options.maxFindings);
    if (sameKeyDifferentContentPairs > 0) {
      summary.potentialFalseMergeGroups++;
      addFinding(findings, { kind: "SAME_KEY_DIFFERENT_CONTENT", sourceId: group.sourceId, snapshotId: group.snapshotId, sourceKey: group.sourceKey,
        candidateIds: collisionGroup.candidateIds, pairCount: sameKeyDifferentContentPairs }, options.maxFindings);
      addFinding(findings, { kind: "IDENTITY_AMBIGUITY", sourceId: group.sourceId, snapshotId: group.snapshotId, sourceKey: group.sourceKey,
        candidateIds: collisionGroup.candidateIds, pairCount: sameKeyDifferentContentPairs }, options.maxFindings);
      addFinding(findings, { kind: "POTENTIAL_FALSE_MERGE", sourceId: group.sourceId, snapshotId: group.snapshotId, sourceKey: group.sourceKey,
        candidateIds: collisionGroup.candidateIds, pairCount: sameKeyDifferentContentPairs }, options.maxFindings);
    } else if (identityValues.size > 1) {
      summary.identityAmbiguityGroups++;
      addFinding(findings, { kind: "IDENTITY_AMBIGUITY", sourceId: group.sourceId, snapshotId: group.snapshotId, sourceKey: group.sourceKey,
        candidateIds: collisionGroup.candidateIds, pairCount: duplicateCount }, options.maxFindings);
    }
    if (pageOverlap.count > 0) addFinding(findings, { kind: "CROSS_PAGE_OVERLAP", sourceId: group.sourceId, snapshotId: group.snapshotId,
      sourceKey: group.sourceKey, candidateIds: collisionGroup.candidateIds, pages: pageOverlap.pages,
      pairCount: pageOverlap.count }, options.maxFindings);
  }

  for (const [scopeIdentity, keyMap] of identityToKeys) {
    if (keyMap.size < 2) continue;
    const parts = scopeIdentity.split("\u001f");
    const sourceIdForFinding = parts[0] ?? "unknown-source";
    const snapshotIdForFinding = parts[1] ?? "unknown-snapshot";
    const sourceKeys = [...keyMap.keys()].sort();
    const total = pairCount(sourceKeys.length);
    summary.potentialFalseSplitPairs += total;
    addFinding(findings, { kind: "POTENTIAL_FALSE_SPLIT", sourceId: sourceIdForFinding, snapshotId: snapshotIdForFinding,
      candidateIds: candidatePairIds(sourceKeys.flatMap((key) => keyMap.get(key) ?? []), options.maxGroupMembers),
      relatedSourceKeys: sourceKeys.slice(0, options.maxGroupMembers), pairCount: total }, options.maxFindings);
  }

  if (summary.inputTruncated) errors.push("INPUT_TRUNCATED");
  const status: IdentityCollisionTelemetryReport["status"] = errors.length > 0 ? "PARTIAL" : "OK";
  return { enabled: true, safe: true, status, sourceId, snapshotId, summary,
    groups: groups.slice(0, options.maxFindings), findings, errors };
}

/**
 * Analyze one sanitized snapshot without throwing into ingestion/reconciliation.
 * Callers can set `enabled: false` while retaining a stable no-op result.
 */
export function analyzeIdentityCollisionTelemetry(
  input: IdentityCollisionTelemetryInput,
  options: IdentityCollisionTelemetryOptions = {},
): IdentityCollisionTelemetryReport {
  const enabled = options.enabled !== false;
  const sourceId = input && typeof input === "object" && isBoundedString(input.sourceId) ? input.sourceId : null;
  const snapshotId = input && typeof input === "object" && isBoundedString(input.snapshotId) ? input.snapshotId : null;
  if (!enabled) return emptyReport(false, sourceId, snapshotId);
  const bounds = {
    maxCandidates: boundedOption(options.maxCandidates, DEFAULT_MAX_CANDIDATES),
    maxFindings: boundedOption(options.maxFindings, DEFAULT_MAX_FINDINGS),
    maxGroupMembers: boundedOption(options.maxGroupMembers, DEFAULT_MAX_GROUP_MEMBERS),
  };
  try {
    return analyze(input, bounds);
  } catch {
    return emptyReport(true, sourceId, snapshotId, "FAILED", false, ["ANALYSIS_FAILURE"]);
  }
}
