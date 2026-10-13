import { describe, expect, it } from "vitest";
import { generateCaseIdentity, syntheticIdentityMaterial } from "../src/crawler/identity";
import type { CaseObservation } from "../src/crawler/types";

// These are isolated negative controls for the legacy Taichung identity
// material. They are deliberately not official incident fixtures and must not
// be interpreted as evidence that the live TXG feed has emitted a collision.
const base: CaseObservation = {
  acceptedAt: "2026-10-14T03:20:45.000Z",
  caseClass: "緊急救護",
  caseType: "急病",
  district: "北屯區",
  locationRaw: "北屯區公開道路",
  locationNormalized: "北屯區公開道路",
  dispatchUnits: ["甲分隊"],
  rawStatus: "已派遣",
  normalizedStatus: "DISPATCHED",
  sourceCaseId: null,
};

describe("Taichung legacy synthetic identity negative controls", () => {
  it("cannot distinguish two distinct official rows when every identity field is equal", async () => {
    const otherOfficialRow = {
      ...base,
      dispatchUnits: ["乙分隊"],
      rawStatus: "已到達",
      normalizedStatus: "ARRIVED_SCENE" as const,
    };

    // This is the collision condition that must remain a research signal, not
    // an implicit claim that the two rows are one incident.
    expect(await generateCaseIdentity(base)).toEqual(await generateCaseIdentity(otherOfficialRow));
  });

  it("keeps same-time rows at different normalized locations separate", async () => {
    const differentLocation = { ...base, locationNormalized: "北屯區另一公開道路" };
    expect(await generateCaseIdentity(base)).not.toEqual(await generateCaseIdentity(differentLocation));
  });

  it("treats a case-type correction as a different legacy key instead of merging by similarity", async () => {
    const typeCorrection = { ...base, caseType: "車禍" };
    expect(await generateCaseIdentity(base)).not.toEqual(await generateCaseIdentity(typeCorrection));
  });

  it("documents the delimiter encoding hazard without asserting a live-source occurrence", async () => {
    const left = { ...base, caseClass: "救護|車禍", caseType: "急病" };
    const right = { ...base, caseClass: "救護", caseType: "車禍|急病" };

    expect(syntheticIdentityMaterial(left)).toBe(syntheticIdentityMaterial(right));
    expect(await generateCaseIdentity(left)).toEqual(await generateCaseIdentity(right));
  });
});
