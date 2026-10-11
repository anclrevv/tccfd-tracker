import { describe, expect, it } from "vitest";
import {
  analyzeSnapshots,
  analyzeSnapshotSequence,
  buildImpactReport,
  pairId,
  replayIdentityStrategy,
  type ResearchObservation,
  type ResearchSnapshot,
} from "../src/research/identity";
import taoyuanEvidenceRaw from "./fixtures/research/taoyuan-identity-evidence.json?raw";
import chiayiEvidenceRaw from "./fixtures/research/chiayi-city-identity-evidence.json?raw";
import pingtungCollisionRaw from "./fixtures/sources/pingtung/same-minute-collision.html?raw";
import { parsePingtungHtml } from "../src/sources/adapters/pingtung";

interface SwitchEvidence {
  oldCaseId: string;
  newCaseId: string;
  acceptedAt: string;
  caseClass: string;
  oldType: string;
  newType: string;
  location: string;
  dispatchUnits: string[];
  oldStatus: string;
  newStatus: string;
  oldLast: string;
  newFirst: string;
  gapSeconds: number;
}

interface SourceEvidence { sourceId: string; provenance: string; rawSnapshotAvailable: boolean;
  sourceKeysAvailable: boolean; typeSwitches: SwitchEvidence[]; }

const tao = JSON.parse(taoyuanEvidenceRaw) as SourceEvidence & {
  locationAmbiguity: SwitchEvidence & { caseType: string; oldLocation: string; newLocation: string };
  distinctControl: { leftCaseId: string; rightCaseId: string; acceptedAt: string; caseClass: string;
    leftType: string; rightType: string; location: string; dispatchUnits: string[];
    leftFirst: string; leftLast: string; rightFirst: string; rightLast: string; overlapConfirmed: boolean };
};
const cyi = JSON.parse(chiayiEvidenceRaw) as SourceEvidence;

function observation(input: Partial<ResearchObservation> & Pick<ResearchObservation,
  "sourceId" | "observationId" | "snapshotId" | "officialAcceptedTime">): ResearchObservation {
  return {
    observationTime: "2026-10-11T00:00:00.000Z", caseClass: "火災", caseType: "其他",
    location: "測試道路", dispatchUnits: ["測試分隊"], officialStatus: "處理中",
    existingSourceKey: `synthetic:${input.observationId}`, caseRecordId: null, officialId: null,
    rowPosition: 0, transportResult: "SUCCESS", parseResult: "SUCCESS",
    schemaFingerprint: "schema-v1", ...input,
  };
}

function snapshot(id: string, rows: ResearchObservation[], overrides: Partial<ResearchSnapshot> = {}): ResearchSnapshot {
  return { sourceId: rows[0]?.sourceId ?? "taoyuan-fire", snapshotId: id,
    observedAt: rows[0]?.observationTime ?? "2026-10-11T00:00:00.000Z", complete: true,
    transportResult: "SUCCESS", parseResult: "SUCCESS", schemaFingerprint: "schema-v1", rows, ...overrides };
}

function evidencePair(sourceId: string, item: SwitchEvidence): { before: ResearchSnapshot; after: ResearchSnapshot;
  observations: ResearchObservation[] } {
  const before = observation({ sourceId, observationId: item.oldCaseId, caseRecordId: item.oldCaseId,
    snapshotId: `${item.oldCaseId}:last`, observationTime: item.oldLast,
    officialAcceptedTime: item.acceptedAt, caseClass: item.caseClass, caseType: item.oldType,
    location: item.location, dispatchUnits: item.dispatchUnits, officialStatus: item.oldStatus,
    existingSourceKey: null });
  const after = observation({ sourceId, observationId: item.newCaseId, caseRecordId: item.newCaseId,
    snapshotId: `${item.newCaseId}:first`, observationTime: item.newFirst,
    officialAcceptedTime: item.acceptedAt, caseClass: item.caseClass, caseType: item.newType,
    location: item.location, dispatchUnits: item.dispatchUnits, officialStatus: item.newStatus,
    existingSourceKey: null });
  return { before: snapshot(before.snapshotId, [before]), after: snapshot(after.snapshotId, [after]),
    observations: [before, after] };
}

describe("identity evidence analyzer", () => {
  it("keeps unchanged, status, dispatch and row-order updates as research candidates without auto-merging", () => {
    const before = observation({ sourceId: "taoyuan-fire", observationId: "a1", snapshotId: "s1",
      officialAcceptedTime: "2026-10-11T01:00:00Z" });
    const after = observation({ ...before, observationId: "a2", snapshotId: "s2", rowPosition: 4,
      dispatchUnits: ["測試分隊", "增援分隊"], officialStatus: "已完成" });
    const relationship = analyzeSnapshots(snapshot("s1", [before]), snapshot("s2", [after])).relationships[0]!;
    expect(relationship.classification).toBe("POSSIBLE_REVISION");
    expect(relationship.changedFields).toEqual(expect.arrayContaining(["dispatchUnits", "officialStatus", "rowPosition"]));
    expect(relationship.missingEvidence).toContain("official stable identifier unavailable");
  });

  it("uses an official stable id as decisive revision evidence", () => {
    const before = observation({ sourceId: "example", observationId: "a", snapshotId: "s1",
      officialAcceptedTime: "2026-10-11T01:00:00Z", officialId: "official-7" });
    const after = observation({ ...before, observationId: "b", snapshotId: "s2",
      caseType: "修正案別", location: "修正地點" });
    expect(analyzeSnapshots(snapshot("s1", [before]), snapshot("s2", [after]))
      .relationships[0]?.classification).toBe("CONFIRMED_REVISION");
  });

  it("evaluates all one-to-many, many-to-one and many-to-many candidates", () => {
    const base = { sourceId: "taoyuan-fire", officialAcceptedTime: "2026-10-11T01:00:00Z" };
    const a = observation({ ...base, observationId: "a", snapshotId: "s1", location: "甲路" });
    const b = observation({ ...base, observationId: "b", snapshotId: "s1", location: "乙路" });
    const c = observation({ ...base, observationId: "c", snapshotId: "s2", location: "丙路" });
    const d = observation({ ...base, observationId: "d", snapshotId: "s2", location: "丁路" });
    expect(analyzeSnapshots(snapshot("s1", [a]), snapshot("s2", [c, d])).relationships).toHaveLength(2);
    expect(analyzeSnapshots(snapshot("s1", [a, b]), snapshot("s2", [c])).relationships).toHaveLength(2);
    const many = analyzeSnapshots(snapshot("s1", [a, b]), snapshot("s2", [c, d]));
    expect(many.relationships).toHaveLength(4);
    expect(many.relationships.every((item) => item.classification === "AMBIGUOUS")).toBe(true);
  });

  it("does not confirm a revision for same-time TAO rows with different location and units", () => {
    const base = { sourceId: "taoyuan-fire", officialAcceptedTime: "2026-10-11T01:00:00Z",
      caseClass: "緊急救護", caseType: "車禍" };
    const before = observation({ ...base, observationId: "tao-left", snapshotId: "s1",
      location: "桃園市中壢區中園路", dispatchUnits: ["內壢分隊"] });
    const after = observation({ ...base, observationId: "tao-right", snapshotId: "s2",
      location: "桃園市中壢區洽溪路", dispatchUnits: ["青埔分隊"] });
    const relationship = analyzeSnapshots(snapshot("s1", [before]), snapshot("s2", [after])).relationships[0]!;
    expect(relationship.classification).toBe("POSSIBLE_REVISION");
    expect(relationship.classification).not.toBe("CONFIRMED_REVISION");
  });

  it("keeps the real PIF same-minute collision ambiguous across snapshots", () => {
    const rows = parsePingtungHtml(pingtungCollisionRaw).observations;
    const beforeRows = rows.map((row, index) => observation({ sourceId: "pingtung-fire",
      observationId: `pif-before-${index}`, snapshotId: "pif-before",
      officialAcceptedTime: row.acceptedAtRaw, caseClass: row.caseClassRaw,
      caseType: row.caseTypeRaw, location: row.locationRaw,
      dispatchUnits: row.dispatchUnitsRaw ? [row.dispatchUnitsRaw] : [],
      officialStatus: row.rawStatus, existingSourceKey: null, rowPosition: index }));
    const afterRows = beforeRows.map((row, index) => ({ ...row,
      observationId: `pif-after-${index}`, snapshotId: "pif-after" }));
    const relationships = analyzeSnapshots(snapshot("pif-before", beforeRows),
      snapshot("pif-after", afterRows)).relationships;
    expect(relationships).toHaveLength(4);
    expect(relationships.every((item) => item.classification === "AMBIGUOUS")).toBe(true);
  });

  it("rejects cross-source, failed and incomplete snapshots instead of treating them as empty", () => {
    const taoRow = observation({ sourceId: "taoyuan-fire", observationId: "a", snapshotId: "s1",
      officialAcceptedTime: "2026-10-11T01:00:00Z" });
    const cyiRow = observation({ sourceId: "chiayi-city-fire", observationId: "b", snapshotId: "s2",
      officialAcceptedTime: "2026-10-11T01:00:00Z" });
    expect(analyzeSnapshots(snapshot("s1", [taoRow]), snapshot("s2", [cyiRow])).blockers)
      .toContain("CROSS_SOURCE_COMPARISON_REJECTED");
    const failed = snapshot("s2", [], { sourceId: "taoyuan-fire", complete: false,
      transportResult: "FAILURE", parseResult: "FAILURE" });
    const result = analyzeSnapshots(snapshot("s1", [taoRow]), failed);
    expect(result.safeToCompare).toBe(false);
    expect(result.relationships).toEqual([]);
    expect(result.appearedObservationIds).toEqual([]);
  });

  it("tracks diagnostic disappearance and reappearance without creating lifecycle events", () => {
    const row = observation({ sourceId: "taoyuan-fire", observationId: "a", snapshotId: "s1",
      officialAcceptedTime: "2026-10-11T01:00:00Z", existingSourceKey: "synthetic:a" });
    const again = { ...row, observationId: "a3", snapshotId: "s3" };
    const sequence = analyzeSnapshotSequence([
      snapshot("s1", [row]), snapshot("s2", [], { sourceId: "taoyuan-fire" }), snapshot("s3", [again]),
    ]);
    expect(sequence.reappearances).toEqual([{ sourceId: "taoyuan-fire", existingSourceKey: "synthetic:a",
      disappearedAfterSnapshotId: "s1", reappearedSnapshotId: "s3" }]);
  });
});

describe("historical identity evidence replay", () => {
  it("preserves all 21 TAO key switches as possible—not confirmed—revision evidence", () => {
    expect(tao.provenance).toContain("not reconstructed");
    expect(tao.typeSwitches).toHaveLength(21);
    const pairs = tao.typeSwitches.map((item) => evidencePair(tao.sourceId, item));
    const analyses = pairs.map((item) => analyzeSnapshots(item.before, item.after));
    expect(analyses.flatMap((item) => item.relationships)
      .every((item) => item.classification === "POSSIBLE_REVISION")).toBe(true);
    expect(buildImpactReport(analyses)).toMatchObject({ observedKeySwitches: 21,
      potentialExtraCaseCreated: 21, confirmedExtraCaseCreated: 0,
      potentialContinuityBreakingNotListed: 21, confirmedContinuityBreakingNotListed: 0 });
  });

  it("keeps the TAO location mutation unresolved", () => {
    const item = tao.locationAmbiguity;
    const pair = evidencePair(tao.sourceId, { ...item, oldType: item.caseType, newType: item.caseType,
      location: item.oldLocation });
    pair.observations[1]!.location = item.newLocation;
    pair.after.rows[0]!.location = item.newLocation;
    const relationship = analyzeSnapshots(pair.before, pair.after).relationships[0]!;
    expect(relationship.classification).toBe("POSSIBLE_REVISION");
    expect(relationship.changedFields).toContain("location");
    expect(relationship.missingEvidence).toContain("official stable identifier unavailable");
  });

  it("proves dropping case type false-merges the known overlapping TAO incidents", () => {
    const control = tao.distinctControl;
    expect(control.overlapConfirmed).toBe(true);
    const left = observation({ sourceId: tao.sourceId, observationId: control.leftCaseId,
      caseRecordId: control.leftCaseId, snapshotId: "control-before", observationTime: control.leftFirst,
      officialAcceptedTime: control.acceptedAt, caseClass: control.caseClass, caseType: control.leftType,
      location: control.location, dispatchUnits: control.dispatchUnits, existingSourceKey: null });
    const right = observation({ ...left, observationId: control.rightCaseId, caseRecordId: control.rightCaseId,
      snapshotId: "control-after", observationTime: control.rightFirst, caseType: control.rightType });
    const id = pairId(left, right);
    const analysis = analyzeSnapshots(snapshot("control-before", [left]), snapshot("control-after", [right]),
      { confirmedDistinctPairs: new Set([id]) });
    expect(analysis.relationships[0]?.classification).toBe("CONFIRMED_DISTINCT_CASES");
    expect(replayIdentityStrategy([left, right], analysis.relationships, "DROP_CASE_TYPE"))
      .toMatchObject({ logicalCaseCount: 1, confirmedFalseMerges: 1 });
  });

  it("preserves the 3 CYI key switches as possible revisions and keeps source namespaces isolated", () => {
    expect(cyi.typeSwitches).toHaveLength(3);
    const pairs = cyi.typeSwitches.map((item) => evidencePair(cyi.sourceId, item));
    const analyses = pairs.map((item) => analyzeSnapshots(item.before, item.after));
    expect(buildImpactReport(analyses)).toMatchObject({ observedKeySwitches: 3,
      potentialExtraCaseCreated: 3, confirmedExtraCaseCreated: 0 });
    const taoPair = evidencePair(tao.sourceId, tao.typeSwitches[0]!);
    const cyiPair = evidencePair(cyi.sourceId, cyi.typeSwitches[0]!);
    expect(analyzeSnapshots(taoPair.before, cyiPair.after).relationships).toEqual([]);
  });

  it("compares current, confirmed-only and unsafe no-type strategies deterministically", () => {
    const pair = evidencePair(tao.sourceId, tao.typeSwitches[0]!);
    const relationships = analyzeSnapshots(pair.before, pair.after).relationships;
    expect(replayIdentityStrategy(pair.observations, relationships, "CURRENT"))
      .toMatchObject({ logicalCaseCount: 2, potentialFalseSplits: 1, confirmedFalseMerges: 0 });
    expect(replayIdentityStrategy(pair.observations, relationships, "CONFIRMED_REVISION_ONLY"))
      .toMatchObject({ logicalCaseCount: 2, potentialFalseSplits: 1 });
    expect(replayIdentityStrategy(pair.observations, relationships, "DROP_CASE_TYPE"))
      .toMatchObject({ logicalCaseCount: 1, potentialFalseMerges: 1 });
  });
});
