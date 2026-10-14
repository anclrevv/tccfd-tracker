import { describe, expect, it } from "vitest";
import taipeiCollisionRaw from "./fixtures/research/taipei-c4-collision.json?raw";
import {
  analyzeIdentityCollisionTelemetry,
  type SanitizedCandidateSummary,
} from "../src/telemetry/identity-collision";

const candidate = (overrides: Partial<SanitizedCandidateSummary> = {}): SanitizedCandidateSummary => ({
  sourceId: "test-fire", snapshotId: "snapshot-1", candidateId: "row-a", sourceKey: "key-a",
  contentFingerprint: "content-a", ...overrides,
});

describe("identity collision telemetry", () => {
  it("preserves the sanitized Taipei C4 collision as an exact duplicate control", () => {
    const fixture = JSON.parse(taipeiCollisionRaw) as { rows: Array<{ evidenceRow: string; candidate: string }> };
    const report = analyzeIdentityCollisionTelemetry({ sourceId: "taipei-fire", snapshotId: "snapshot-1", candidates:
      fixture.rows.map((row) => candidate({ sourceId: "taipei-fire", candidateId: row.evidenceRow,
        sourceKey: row.candidate, contentFingerprint: "redacted-content" })) });

    expect(report.status).toBe("OK");
    expect(report.summary.duplicateSourceKeyGroups).toBe(1);
    expect(report.summary.exactDuplicatePairs).toBe(1);
    expect(report.summary.sameKeyDifferentContentPairs).toBe(0);
    expect(report.findings.map((finding) => finding.kind)).toContain("EXACT_DUPLICATE");
  });

  it("separates same-key different-content from an exact duplicate", () => {
    const report = analyzeIdentityCollisionTelemetry({ candidates: [
      candidate(), candidate({ candidateId: "row-b", contentFingerprint: "content-b" }),
    ] });

    expect(report.summary.sameKeyDifferentContentPairs).toBe(1);
    expect(report.summary.identityAmbiguityGroups).toBe(1);
    expect(report.summary.potentialFalseMergeGroups).toBe(1);
    expect(report.findings.map((finding) => finding.kind)).toEqual(expect.arrayContaining([
      "SAME_KEY_DIFFERENT_CONTENT", "IDENTITY_AMBIGUITY", "POTENTIAL_FALSE_MERGE",
    ]));
  });

  it("emits cross-page overlap only with valid page evidence", () => {
    const withoutEvidence = analyzeIdentityCollisionTelemetry({ candidates: [
      candidate(), candidate({ candidateId: "row-b" }),
    ] });
    expect(withoutEvidence.summary.crossPageOverlapPairs).toBe(0);

    const withEvidence = analyzeIdentityCollisionTelemetry({ candidates: [
      candidate({ page: { pageNumber: 1, pageCount: 2 } }),
      candidate({ candidateId: "row-b", page: { pageNumber: 2, pageCount: 2 } }),
    ] });
    expect(withEvidence.summary.crossPageOverlapPairs).toBe(1);
    expect(withEvidence.findings.map((finding) => finding.kind)).toContain("CROSS_PAGE_OVERLAP");
  });

  it("flags an explicit identity fingerprint split without using content similarity", () => {
    const report = analyzeIdentityCollisionTelemetry({ candidates: [
      candidate({ identityFingerprint: "immutable-a" }),
      candidate({ candidateId: "row-b", sourceKey: "key-b", contentFingerprint: "content-b", identityFingerprint: "immutable-a" }),
    ] });

    expect(report.summary.potentialFalseSplitPairs).toBe(1);
    expect(report.findings.map((finding) => finding.kind)).toContain("POTENTIAL_FALSE_SPLIT");
  });

  it("is caller-toggleable, bounded, and failure-isolated", () => {
    const disabled = analyzeIdentityCollisionTelemetry({ candidates: [candidate()] }, { enabled: false });
    expect(disabled.status).toBe("DISABLED");
    expect(disabled.summary.candidatesAnalyzed).toBe(0);

    const bounded = analyzeIdentityCollisionTelemetry({ candidates: [candidate(), candidate({ candidateId: "row-b" })] },
      { maxCandidates: 1 });
    expect(bounded.status).toBe("PARTIAL");
    expect(bounded.summary.inputTruncated).toBe(true);
    expect(bounded.summary.candidatesAnalyzed).toBe(1);

    const failed = analyzeIdentityCollisionTelemetry(undefined as never);
    expect(failed.safe).toBe(false);
    expect(failed.status).toBe("FAILED");
    expect(failed.errors).toContain("ANALYSIS_FAILURE");
  });
});
