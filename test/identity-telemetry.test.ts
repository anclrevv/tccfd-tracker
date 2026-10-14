import { describe, expect, it } from "vitest";
import taipeiCollisionRaw from "./fixtures/research/taipei-c4-collision.json?raw";
import {
  analyzeIdentityCollisionTelemetry,
  type SanitizedCandidateSummary,
} from "../src/telemetry/identity-collision";
import {
  buildIdentityTelemetryPersistenceRecord,
  persistIdentityCollisionTelemetry,
} from "../src/telemetry/identity-persistence";

const candidate = (overrides: Partial<SanitizedCandidateSummary> = {}): SanitizedCandidateSummary => ({
  sourceId: "test-fire", snapshotId: "snapshot-1", candidateId: "row-a", sourceKey: "key-a",
  contentFingerprint: "content-a", ...overrides,
});

describe("identity collision telemetry", () => {
  it("keeps the sanitized Taipei C4 collision ambiguous despite a redacted content match", () => {
    const fixture = JSON.parse(taipeiCollisionRaw) as { rows: Array<{ evidenceRow: string; candidate: string }> };
    const report = analyzeIdentityCollisionTelemetry({ sourceId: "taipei-fire", snapshotId: "snapshot-1", candidates:
      fixture.rows.map((row) => candidate({ sourceId: "taipei-fire", candidateId: row.evidenceRow,
        sourceKey: row.candidate, contentFingerprint: "redacted-content", identityFingerprint: row.evidenceRow })) });

    expect(report.status).toBe("OK");
    expect(report.summary.duplicateSourceKeyGroups).toBe(1);
    expect(report.summary.exactDuplicatePairs).toBe(0);
    expect(report.summary.sameKeyDifferentContentPairs).toBe(1);
    expect(report.summary.potentialFalseMergeGroups).toBe(1);
    expect(report.findings.map((finding) => finding.kind)).not.toContain("EXACT_DUPLICATE");
    expect(report.findings.map((finding) => finding.kind)).toContain("POTENTIAL_FALSE_MERGE");
  });

  it("requires matching independent identity evidence for an exact duplicate", () => {
    const report = analyzeIdentityCollisionTelemetry({ sourceId: "test-fire", snapshotId: "snapshot-1", candidates: [
      candidate({ identityFingerprint: "immutable-a" }),
      candidate({ candidateId: "row-b", identityFingerprint: "immutable-a" }),
    ] });

    expect(report.summary.exactDuplicatePairs).toBe(1);
    expect(report.summary.sameKeyDifferentContentPairs).toBe(0);
    expect(report.findings.map((finding) => finding.kind)).toContain("EXACT_DUPLICATE");
  });

  it("separates same-key different-content from an exact duplicate", () => {
    const report = analyzeIdentityCollisionTelemetry({ sourceId: "test-fire", snapshotId: "snapshot-1", candidates: [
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

  it("projects only bounded aggregates through an injected persistence sink", async () => {
    const report = analyzeIdentityCollisionTelemetry({ sourceId: "test-fire", snapshotId: "snapshot-1", candidates: [
      candidate({ identityFingerprint: "immutable-a" }),
      candidate({ candidateId: "row-b", identityFingerprint: "immutable-a" }),
    ] });
    const writes: unknown[] = [];
    const result = await persistIdentityCollisionTelemetry(report, { write: (record) => { writes.push(record); } }, {
      now: () => new Date("2026-10-14T00:00:00.000Z"),
    });

    expect(result).toMatchObject({ status: "PERSISTED", persisted: true, safe: true });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ sourceId: "test-fire", snapshotId: "snapshot-1", exactDuplicatePairs: 1 });
    expect(writes[0]).not.toHaveProperty("groups");
    expect(writes[0]).not.toHaveProperty("findings");
  });

  it("does not persist an unscoped report or leak sink failures", async () => {
    const unscoped = analyzeIdentityCollisionTelemetry({ candidates: [candidate()] });
    const skipped = await persistIdentityCollisionTelemetry(unscoped, { write: () => { throw new Error("ignored"); } });
    expect(skipped.status).toBe("SKIPPED");
    expect(skipped.error).toBe("MISSING_SCOPE");

    const scoped = analyzeIdentityCollisionTelemetry({ sourceId: "test-fire", snapshotId: "snapshot-1", candidates: [candidate()] });
    const failed = await persistIdentityCollisionTelemetry(scoped, { write: () => { throw new Error("raw sink detail"); } });
    expect(failed).toMatchObject({ status: "FAILED", safe: false, error: "PERSISTENCE_FAILURE" });
    expect(JSON.stringify(failed)).not.toContain("raw sink detail");

    const record = buildIdentityTelemetryPersistenceRecord(scoped, { now: () => new Date("2026-10-14T00:00:00.000Z") });
    expect(record?.errorCodes).toEqual([]);
  });
});
