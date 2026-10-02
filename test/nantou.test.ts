import { describe, expect, it } from "vitest";
import { isVerifiedNantouEmpty, parseNantouHtml } from "../src/sources/adapters/nantou";
import { normalizeObservation } from "../src/crawler/normalize";
import { generateCaseIdentity } from "../src/crawler/identity";
import { sourceDefinition } from "../src/sources/registry";
import normal from "./fixtures/sources/nantou/normal.html?raw";
import empty from "./fixtures/sources/nantou/valid-empty.html?raw";
import invalid from "./fixtures/sources/nantou/schema-mismatch.html?raw";
import unknown from "./fixtures/sources/nantou/unknown-status.html?raw";

const source = sourceDefinition("nantou-fire");
describe("Nantou six-column adapter prototype", () => {
  it("parses real-structure rows, preserves all case classes and minute precision", () => {
    const parsed = parseNantouHtml(normal);
    expect(parsed.observations).toHaveLength(2);
    expect(normalizeObservation(parsed.observations[0]!, source)).toMatchObject({
      acceptedAt: "2026-10-02T00:15:00.000Z", district: "埔里鎮", caseClass: "緊急救護",
      dispatchUnits: ["埔里分隊", "水里分隊"], normalizedStatus: "DISPATCHED",
    });
    expect(parsed.observations[1]?.caseClassRaw).toBe("其他");
  });
  it("keeps synthetic identity unchanged when status, units, or row order change", async () => {
    const raw = parseNantouHtml(normal).observations[0]!;
    const a = normalizeObservation(raw, source);
    const b = normalizeObservation({ ...raw, rawStatus: "已到達", dispatchUnitsRaw: "埔里分隊" }, source);
    expect(await generateCaseIdentity(a, source.id)).toEqual(await generateCaseIdentity(b, source.id));
  });
  it("preserves unknown raw status", () => {
    const raw = parseNantouHtml(unknown).observations[0]!;
    expect(normalizeObservation(raw, source)).toMatchObject({ rawStatus: "轉送處理", normalizedStatus: "UNKNOWN" });
  });
  it("fails closed on schema mismatch, malformed rows, and unmarked empty", () => {
    expect(() => parseNantouHtml(invalid)).toThrow();
    expect(() => parseNantouHtml(normal.replace('data-th="派遣分隊"', 'data-th="單位"'))).toThrow();
    expect(() => parseNantouHtml(empty.replace("目前無案件資料", ""))).toThrow();
    expect(() => parseNantouHtml(normal.replace("<tbody>", '<tbody><a href="?act=caselist&page=2">2</a>'))).toThrow();
  });
  it("accepts only the explicitly marked synthetic empty fixture", () => {
    expect(parseNantouHtml(empty)).toMatchObject({ observations: [], validEmpty: true });
    expect(isVerifiedNantouEmpty(empty)).toBe(false);
  });
});
