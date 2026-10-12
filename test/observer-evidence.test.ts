import { describe, expect, it } from "vitest";
import pingtungEvidenceRaw from "./fixtures/research/pingtung-observer-evidence.json?raw";
import taipeiEvidenceRaw from "./fixtures/research/taipei-observer-evidence.json?raw";
import taipeiCollisionRaw from "./fixtures/research/taipei-c4-collision.json?raw";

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

  it("preserves the sanitized real C4 collision as a deterministic non-unique control", () => {
    const collision = JSON.parse(taipeiCollisionRaw) as { provenance: string; candidateSha256: string;
      candidateCount: number; rows: Array<{ evidenceRow: string; candidate: string }> };
    expect(collision.provenance).toBe("SANITIZED_REAL_EVIDENCE");
    expect(collision.candidateCount).toBe(2);
    expect(new Set(collision.rows.map((row) => row.evidenceRow)).size).toBe(2);
    expect(new Set(collision.rows.map((row) => row.candidate)).size).toBe(1);
    expect(collision.candidateSha256).toMatch(/^[a-f0-9]{64}$/u);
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
