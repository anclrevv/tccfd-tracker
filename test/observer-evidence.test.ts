import { describe, expect, it } from "vitest";
import pingtungEvidenceRaw from "./fixtures/research/pingtung-observer-evidence.json?raw";
import taipeiEvidenceRaw from "./fixtures/research/taipei-observer-evidence.json?raw";

type Evidence = {
  observations: number;
  successful: number;
  failures: Record<string, number>;
  collisionGroups: Record<string, number>;
  officialIdCandidates?: string[];
  hiddenIdCandidates?: string[];
  secondPrecisionCandidates?: number;
  decisiveCollision?: { candidateCount: number; rowCount: number; candidateSha256: string };
  verdict: string;
};

describe("recovered Pi observer evidence", () => {
  it("rejects Taipei C4 after a real duplicate candidate group", () => {
    const evidence = JSON.parse(taipeiEvidenceRaw) as Evidence;

    expect(evidence.successful).toBeGreaterThan(7_000);
    expect(evidence.collisionGroups.C4).toBe(1);
    expect(evidence.decisiveCollision).toMatchObject({ candidateCount: 2, rowCount: 2 });
    expect(evidence.decisiveCollision?.candidateSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(evidence.officialIdCandidates).toEqual([]);
    expect(evidence.verdict).toBe("TPE_COMPOSITE_REJECTED");
  });

  it("keeps Pingtung blocked even when this window has no C4 collision", () => {
    const evidence = JSON.parse(pingtungEvidenceRaw) as Evidence;

    expect(evidence.successful).toBeGreaterThan(6_000);
    expect(evidence.collisionGroups.C4).toBe(0);
    expect(evidence.hiddenIdCandidates).toEqual([]);
    expect(evidence.secondPrecisionCandidates).toBe(0);
    expect(evidence.failures.SCHEMA_DRIFT_ROW_3).toBe(60);
    expect(evidence.verdict).toBe("PIF_IDENTITY_STILL_BLOCKED");
  });
});
