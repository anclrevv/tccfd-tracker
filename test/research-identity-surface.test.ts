import { describe, expect, it } from "vitest";
import {
  analyzeSnapshotSequence,
  compareIdentitySurfaces,
  summarizeIdentityStability,
  type ResearchObservation,
  type ResearchSnapshot,
} from "../src/research/identity";

function row(input: Partial<ResearchObservation> & Pick<ResearchObservation, "observationId" | "snapshotId">): ResearchObservation {
  const { observationId, snapshotId, ...overrides } = input;
  return {
    sourceId: "taoyuan-fire",
    observationId,
    snapshotId,
    observationTime: "2026-10-15T00:00:00.000Z",
    officialAcceptedTime: "2026-10-15T00:00:00Z",
    caseClass: "火災",
    caseType: "其他",
    location: "桃園市桃園區測試路",
    dispatchUnits: ["測試分隊"],
    officialStatus: "處理中",
    existingSourceKey: "synthetic:old",
    caseRecordId: null,
    officialId: null,
    rowPosition: 0,
    transportResult: "SUCCESS",
    parseResult: "SUCCESS",
    schemaFingerprint: "fixture-v1",
    ...overrides,
  };
}

function snapshot(id: string, rows: ResearchObservation[], overrides: Partial<ResearchSnapshot> = {}): ResearchSnapshot {
  return {
    sourceId: "taoyuan-fire",
    snapshotId: id,
    observedAt: "2026-10-15T00:00:00.000Z",
    complete: true,
    transportResult: "SUCCESS",
    parseResult: "SUCCESS",
    schemaFingerprint: "fixture-v1",
    rows,
    ...overrides,
  };
}

describe("offline TAO/CYI identity surface comparison", () => {
  it("counts type/location mutation and key reappearance across adjacent complete polls", () => {
    const before = row({ observationId: "before", snapshotId: "poll-1" });
    const after = row({ observationId: "after", snapshotId: "poll-2", caseType: "誤(謊)報", existingSourceKey: "synthetic:new" });
    const sequence = analyzeSnapshotSequence([
      snapshot("poll-1", [before]),
      snapshot("poll-2", [after]),
      snapshot("poll-3", []),
      snapshot("poll-4", [{ ...before, observationId: "before-again", snapshotId: "poll-4" }]),
    ]);
    const summary = summarizeIdentityStability([
      snapshot("poll-1", [before]), snapshot("poll-2", [after]), snapshot("poll-3", []),
      snapshot("poll-4", [{ ...before, observationId: "before-again", snapshotId: "poll-4" }]),
    ], sequence);
    expect(summary).toMatchObject({
      sourceId: "taoyuan-fire",
      snapshotCount: 4,
      successfulCompleteSnapshotCount: 4,
      comparablePollPairs: 3,
      blockedPollPairs: 0,
      possibleRevisionRelationships: 1,
      caseTypeMutationRelationships: 1,
      locationMutationRelationships: 0,
      observedKeySwitches: 1,
      crossPollReappearances: 1,
    });
  });

  it("retains same-time/same-location many-to-many collision evidence", () => {
    const leftBefore = row({ observationId: "left-before", snapshotId: "poll-1" });
    const rightBefore = row({ observationId: "right-before", snapshotId: "poll-1" });
    const leftAfter = row({ observationId: "left-after", snapshotId: "poll-2", existingSourceKey: "synthetic:new-a" });
    const rightAfter = row({ observationId: "right-after", snapshotId: "poll-2", existingSourceKey: "synthetic:new-b" });
    const snapshots = [snapshot("poll-1", [leftBefore, rightBefore]), snapshot("poll-2", [leftAfter, rightAfter])];
    const sequence = analyzeSnapshotSequence(snapshots);
    const summary = summarizeIdentityStability(snapshots, sequence, 1);
    expect(summary).toMatchObject({
      candidateRelationships: 4,
      ambiguousRelationships: 4,
      sameTimeSameLocationCollisionCandidates: 4,
      multiCaseNegativeControls: 1,
    });
  });

  it("rejects formal-case promotion while describing map-only as bounded research", () => {
    const before = row({ observationId: "before", snapshotId: "poll-1" });
    const after = row({ observationId: "after", snapshotId: "poll-2", caseType: "誤(謊)報", existingSourceKey: "synthetic:new" });
    const snapshots = [snapshot("poll-1", [before]), snapshot("poll-2", [after])];
    const summary = summarizeIdentityStability(snapshots, analyzeSnapshotSequence(snapshots));
    const comparison = compareIdentitySurfaces(summary);
    expect(comparison.formalCase).toMatchObject({ disposition: "BLOCKED", allowed: false });
    expect(comparison.liveObservationMapOnly).toMatchObject({
      disposition: "CONDITIONAL_MAP_ONLY_RESEARCH",
      allowed: false,
    });
    expect(comparison.liveObservationMapOnly.requiredControls).toEqual(expect.arrayContaining([
      "source-scoped snapshot observation_id only (never a case id)",
      "short expires_at/TTL and stale suppression after expiry",
      "map/feed display only; exclude reconciliation, history, events, analytics and case detail",
    ]));
  });
});
