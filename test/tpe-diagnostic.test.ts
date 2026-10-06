import { describe, expect, it } from "vitest";
import { candidate, collisionGroups, diagnoseSnapshot, DiagnosticContractError,
  parseTaipeiResponse, sameSecondPairs, type TaipeiRow } from "../tpe-diagnostic/core";

const row = (overrides: Partial<TaipeiRow> = {}): TaipeiRow => ({
  inTime: "2026-10-05 12:00:01", dpKdid: "A", csKindName: "緊急救護", csCodeName: "急病",
  caseStatus: "已派遣", csPlaceFuzzy: "中山區", fuzzyAble: "Y", fuzzyX: 300000, fuzzyY: 2770000,
  ...overrides,
});
const snapshot = (rows: TaipeiRow[], extra: Record<string, unknown> = {}) =>
  parseTaipeiResponse(JSON.stringify({ total: rows.length, rows, ...extra }));

describe("Taipei diagnostic quarantine", () => {
  it("preserves the public row schema and rejects invalid bodies", () => {
    const parsed = snapshot([row()]);
    expect(parsed).toMatchObject({ total: 1, complete: true, paginationClue: false });
    expect(parsed.rowKeys).toContain("csPlaceFuzzy");
    expect(snapshot([row({ csCodeName: "" })]).rows).toHaveLength(1);
    expect(() => parseTaipeiResponse("<html>challenge</html>")).toThrow(DiagnosticContractError);
    expect(() => parseTaipeiResponse(JSON.stringify({ error: "down" }))).toThrow("SCHEMA_DRIFT");
    expect(() => snapshot([{ ...row(), inTime: undefined } as unknown as TaipeiRow])).toThrow("SCHEMA_DRIFT");
  });

  it("detects completeness and pagination changes without treating them as empty", () => {
    const incomplete = parseTaipeiResponse(JSON.stringify({ total: 2, rows: [row()] }));
    expect(incomplete.complete).toBe(false);
    expect(diagnoseSnapshot(null, incomplete).map((signal) => signal.kind)).toContain("TPE_CONTRACT_CHANGED");
    const paged = snapshot([row()], { nextPage: 2 });
    expect(paged.paginationClue).toBe(true);
    expect(diagnoseSnapshot(null, paged).map((signal) => signal.kind)).toContain("TPE_CONTRACT_CHANGED");
    expect(snapshot([], { error: "upstream unavailable" }).paginationClue).toBe(true);
    expect(() => snapshot([row({ hidden: { nested: true } })])).toThrow("SCHEMA_DRIFT");
    expect(diagnoseSnapshot(null, snapshot([])).map((signal) => signal.kind)).toContain("TPE_VALID_EMPTY_CANDIDATE");
  });

  it("counts same-second collisions at all candidate levels", () => {
    const sameSecond = [row(), row({ dpKdid: "B" })];
    expect(sameSecondPairs(sameSecond)).toBe(1);
    expect(collisionGroups(sameSecond, 1).size).toBe(1);
    expect(collisionGroups(sameSecond, 2).size).toBe(0);
    const sameC4 = [row(), row({ caseStatus: "已出勤" })];
    expect(collisionGroups(sameC4, 4).size).toBe(1);
    expect(diagnoseSnapshot(null, snapshot(sameC4)).filter((signal) =>
      signal.kind === "DIAG_COLLISION" && signal.details.level === 4)).toHaveLength(1);
  });

  it("keeps candidate C4 stable across status, precise location and row reordering", () => {
    const first = row();
    const second = row({ inTime: "2026-10-05 12:00:02", csCodeName: "車禍" });
    const changed = { ...first, caseStatus: "已出勤", csPlace: "中山區某路", csX: 300001, csY: 2770001 };
    expect(candidate(first, 4)).toBe(candidate(changed, 4));
    const signals = diagnoseSnapshot(snapshot([first, second]), snapshot([second, changed]));
    expect(signals.map((signal) => signal.kind)).toContain("DIAG_STATUS_CHANGED");
    expect(signals.map((signal) => signal.kind)).toContain("DIAG_LOCATION_CHANGED");
    expect(signals.map((signal) => signal.kind)).not.toContain("DIAG_APPEARED");
  });

  it("flags fuzzy-location mutation as an ambiguous continuity candidate", () => {
    const before = row();
    const after = row({ csPlaceFuzzy: "中山區某路" });
    const signals = diagnoseSnapshot(snapshot([before]), snapshot([after]));
    expect(signals.map((signal) => signal.kind)).toContain("LOCATION_MUTATION_CANDIDATE");
    expect(signals.map((signal) => signal.kind)).toContain("DIAG_APPEARED");
    expect(signals.map((signal) => signal.kind)).toContain("DIAG_DISAPPEARED");
  });

  it("records reappearance only as diagnostic evidence", () => {
    const current = row();
    const key = candidate(current, 4);
    const signals = diagnoseSnapshot(snapshot([row({ inTime: "other" })]), snapshot([current]),
      new Map([[key, "2026-10-05T12:00:00Z"]]));
    expect(signals.map((signal) => signal.kind)).toContain("DIAG_REAPPEARED_CANDIDATE");
    expect(signals.find((signal) => signal.kind === "DIAG_REAPPEARED_CANDIDATE")?.details.last_absent_at)
      .toBe("2026-10-05T12:00:00Z");
  });

  it("detects schema fingerprint changes and a potential official ID", () => {
    const before = snapshot([row()]);
    const after = snapshot([row({ caseId: "candidate-1" })]);
    const kinds = diagnoseSnapshot(before, after).map((signal) => signal.kind);
    expect(kinds).toContain("TPE_SCHEMA_CHANGED");
    expect(kinds).toContain("TPE_OFFICIAL_ID_CANDIDATE");
  });
});
