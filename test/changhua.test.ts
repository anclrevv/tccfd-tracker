import { afterEach, describe, expect, it, vi } from "vitest";
import { changhuaAdapter, isVerifiedChanghuaEmpty, parseChanghuaHtml } from "../src/sources/adapters/changhua";
import { normalizeObservation } from "../src/crawler/normalize";
import { generateCaseIdentity } from "../src/crawler/identity";
import { sourceDefinition } from "../src/sources/registry";
import normal from "./fixtures/sources/changhua/normal.html?raw";
import empty from "./fixtures/sources/changhua/valid-empty.html?raw";
import invalid from "./fixtures/sources/changhua/schema-mismatch.html?raw";
import unknown from "./fixtures/sources/changhua/unknown-status.html?raw";

const source = sourceDefinition("changhua-fire");
afterEach(() => vi.unstubAllGlobals());
describe("Changhua adapter prototype", () => {
  it("parses guarded seven-column rows and normalizes statuses/units", () => {
    const parsed = parseChanghuaHtml(normal);
    expect(parsed.headers).toHaveLength(7);
    expect(parsed.observations).toHaveLength(1);
    const observation = normalizeObservation(parsed.observations[0]!, source);
    expect(observation).toMatchObject({ acceptedAt: "2026-10-01T11:16:26.000Z", district: "彰化市",
      dispatchUnits: ["彰化分隊", "水尾分隊"], rawStatus: "到達現場", normalizedStatus: "ARRIVED_SCENE" });
  });
  it("keeps synthetic identity stable across status and unit changes", async () => {
    const raw = parseChanghuaHtml(normal).observations[0]!;
    const a = normalizeObservation(raw, source);
    const b = normalizeObservation({ ...raw, rawStatus: "送往醫院", dispatchUnitsRaw: "水尾分隊" }, source);
    expect(await generateCaseIdentity(a, source.id)).toEqual(await generateCaseIdentity(b, source.id));
  });
  it("recognizes a synthetic explicit empty marker but rejects an unmarked empty page", () => {
    expect(parseChanghuaHtml(empty).validEmpty).toBe(true);
    expect(isVerifiedChanghuaEmpty(empty)).toBe(false);
    expect(() => parseChanghuaHtml(empty.replace("目前無案件資料", ""))).toThrow();
  });
  it("fails closed at runtime for the unverified synthetic empty contract", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(empty, {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    })));
    await expect(changhuaAdapter.fetch(source)).rejects.toThrow("no verified official empty contract");
  });
  it("fails closed on schema mismatch and malformed rows", () => {
    expect(() => parseChanghuaHtml(invalid)).toThrow();
    expect(() => parseChanghuaHtml(normal.replace("派遣分隊</span>", "單位</span>"))).toThrow();
    expect(() => parseChanghuaHtml(normal.replace("</body>",
      '<nav class="pagination"><a href="?Parser=99,3,29&page=2">2</a></nav></body>'))).toThrow();
  });
  it("preserves unknown statuses", () => {
    const raw = parseChanghuaHtml(unknown).observations[0]!;
    expect(normalizeObservation(raw, source)).toMatchObject({ rawStatus: "特殊勤務", normalizedStatus: "UNKNOWN" });
  });
});
