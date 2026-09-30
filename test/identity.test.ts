import { describe, expect, it } from "vitest";
import type { CaseObservation } from "../src/crawler/types";
import { generateCaseIdentity } from "../src/crawler/identity";

const base: CaseObservation = {
  acceptedAt: "2026-09-16T07:05:45.000Z",
  caseClass: "緊急救護",
  caseType: "急病",
  district: "豐原區",
  locationRaw: "豐原區中正路737巷55弄",
  locationNormalized: "豐原區中正路737巷55弄",
  dispatchUnits: ["葫蘆墩高級救護隊"],
  rawStatus: "已出動",
  normalizedStatus: "DISPATCHED",
  sourceCaseId: null,
};

describe("case identity", () => {
  it("returns the same key for the same case", async () => {
    expect(await generateCaseIdentity(base)).toEqual(await generateCaseIdentity({ ...base }));
  });

  it("does not include status or dispatch units", async () => {
    const changed = { ...base, rawStatus: "已到達", normalizedStatus: "ARRIVED_SCENE" as const, dispatchUnits: ["豐原分隊"] };
    expect((await generateCaseIdentity(changed)).sourceKey).toBe((await generateCaseIdentity(base)).sourceKey);
  });

  it("differentiates cases when an identity field differs", async () => {
    const other = { ...base, acceptedAt: "2026-09-16T07:05:46.000Z" };
    expect((await generateCaseIdentity(other)).sourceKey).not.toBe((await generateCaseIdentity(base)).sourceKey);
  });

  it("prefers a stable official source id when present", async () => {
    const officialA = await generateCaseIdentity({ ...base, sourceCaseId: "TCCFD-123" });
    const officialB = await generateCaseIdentity({ ...base, sourceCaseId: "TCCFD-123", locationNormalized: "修正地址" });
    expect(officialA.strategy).toBe("official");
    expect(officialA.sourceKey).toBe("official:TCCFD-123");
    expect(officialA).toEqual(officialB);
  });

  it("namespaces future municipal sources without changing the legacy Taichung key", async () => {
    const legacy = await generateCaseIdentity(base);
    const otherSource = await generateCaseIdentity(base, "kaohsiung-fire");
    expect(otherSource.sourceKey).not.toBe(legacy.sourceKey);
    expect((await generateCaseIdentity({ ...base, sourceCaseId: "123" }, "kaohsiung-fire")).sourceKey)
      .toBe("official:kaohsiung-fire:123");
  });
});
