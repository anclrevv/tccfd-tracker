import { describe, expect, it } from "vitest";
import { runPreDedupIdentityTelemetry } from "../src/telemetry/identity-runtime";
import type { CaseObservation } from "../src/crawler/types";

const observation = (overrides: Partial<CaseObservation> = {}): CaseObservation => ({
  acceptedAt: "2026-10-14T00:00:00.000Z",
  caseClass: "火災",
  caseType: "住宅火警",
  district: "中區",
  locationRaw: "redacted",
  locationNormalized: "中區某路",
  dispatchUnits: ["A01"],
  rawStatus: "處理中",
  normalizedStatus: "UNKNOWN",
  sourceCaseId: null,
  ...overrides,
});

describe("pre-dedup identity telemetry runtime", () => {
  it("is disabled without hashing or persistence when the rollout flag is off", async () => {
    let writes = 0;
    const result = await runPreDedupIdentityTelemetry({ sourceId: "test-fire", snapshotId: "snapshot-1", observations: [observation()] }, {
      enabled: false,
      persistenceSink: { write: () => { writes += 1; } },
    });
    expect(result).toMatchObject({ status: "DISABLED", safe: true });
    expect(result.report.summary.candidatesAnalyzed).toBe(0);
    expect(writes).toBe(0);
  });

  it("analyzes before dedup and persists aggregates without raw fields", async () => {
    const writes: Record<string, unknown>[] = [];
    const result = await runPreDedupIdentityTelemetry({
      sourceId: "test-fire", snapshotId: "snapshot-1",
      observations: [observation(), observation({ rawStatus: "已派遣", normalizedStatus: "DISPATCHED" })],
    }, {
      enabled: true,
      persistenceSink: { write: (record) => { writes.push(record as unknown as Record<string, unknown>); } },
      persistence: { now: () => new Date("2026-10-14T00:00:00.000Z") },
    });

    expect(result.status).toBe("PERSISTED");
    expect(result.safe).toBe(true);
    expect(result.report.summary.candidatesAnalyzed).toBe(2);
    expect(result.report.summary.duplicateSourceKeyGroups).toBe(1);
    expect(result.report.summary.sameKeyDifferentContentPairs).toBe(1);
    expect(writes).toHaveLength(1);
    expect(writes[0]).not.toHaveProperty("groups");
    expect(writes[0]).not.toHaveProperty("findings");
    expect(JSON.stringify(writes[0])).not.toContain("中區");
    expect(JSON.stringify(writes[0])).not.toContain("redacted");
  });

  it("bounds candidates and isolates analyzer and persistence failures", async () => {
    const bounded = await runPreDedupIdentityTelemetry({
      sourceId: "test-fire", snapshotId: "snapshot-1",
      observations: [observation(), observation(), observation()],
    }, { enabled: true, maxCandidates: 2 });
    expect(bounded.report.summary.candidatesSeen).toBe(2);
    expect(bounded.report.summary.candidatesAnalyzed).toBe(2);

    const failedPersistence = await runPreDedupIdentityTelemetry({
      sourceId: "test-fire", snapshotId: "snapshot-1", observations: [observation()],
    }, { enabled: true, persistenceSink: { write: () => { throw new Error("raw sink failure"); } } });
    expect(failedPersistence.status).toBe("PARTIAL");
    expect(failedPersistence.safe).toBe(false);
    expect(JSON.stringify(failedPersistence)).not.toContain("raw sink failure");

    const failedAnalyzer = await runPreDedupIdentityTelemetry(undefined as never, { enabled: true });
    expect(failedAnalyzer.status).toBe("FAILED");
    expect(failedAnalyzer.safe).toBe(false);
    expect(failedAnalyzer.report.errors).toContain("RUNTIME_FAILURE");
  });
});
