import { describe, expect, it, vi, afterEach } from "vitest";
import { generateCaseIdentity } from "../src/crawler/identity";
import { normalizeObservation } from "../src/crawler/normalize";
import type { CaseObservation } from "../src/crawler/types";
import { sourceDefinition } from "../src/sources/registry";
import { taoyuanAdapter, isVerifiedTaoyuanEmpty, parseTaoyuanHtml } from "../src/sources/adapters/taoyuan";
import { chiayiCityAdapter, parseChiayiCityHtml, parseChiayiCountyHtml } from "../src/sources/adapters/chiayi";
import taoNormal from "./fixtures/sources/taoyuan/normal.html?raw";
import taoUnknown from "./fixtures/sources/taoyuan/unknown-status.html?raw";
import taoEmpty from "./fixtures/sources/taoyuan/valid-empty.html?raw";
import taoInvalid from "./fixtures/sources/taoyuan/schema-mismatch.html?raw";
import taoSameTime from "./fixtures/sources/taoyuan/same-time-distinct-location.html?raw";
import taoTypeTransitionRaw from "./fixtures/sources/taoyuan/identity-case-type-transition.json?raw";
import cityEmpty from "./fixtures/sources/chiayi-city/valid-empty.html?raw";
import cityNormal from "./fixtures/sources/chiayi-city/normal.html?raw";
import cityInvalid from "./fixtures/sources/chiayi-city/schema-mismatch.html?raw";
import cityTypeTransitionRaw from "./fixtures/sources/chiayi-city/identity-case-type-transition.json?raw";
import countyNormal from "./fixtures/sources/chiayi-county/normal.html?raw";
import countyUnknown from "./fixtures/sources/chiayi-county/unknown-status.html?raw";
import countyInvalid from "./fixtures/sources/chiayi-county/schema-mismatch.html?raw";

afterEach(() => vi.unstubAllGlobals());

interface IdentityTransitionFixture {
  provenance: string;
  before: CaseObservation;
  after: CaseObservation;
}

function identityTransitionFixture(raw: string): IdentityTransitionFixture {
  const fixture = JSON.parse(raw) as IdentityTransitionFixture;
  expect(fixture.provenance).toContain("not raw upstream HTML");
  return fixture;
}

describe("Taoyuan verified table contract", () => {
  const source = sourceDefinition("taoyuan-fire");

  it("parses the six source fields and retains unrecognized status truth", () => {
    const raw = parseTaoyuanHtml(taoNormal).observations[0]!;
    expect(normalizeObservation(raw, source)).toMatchObject({
      acceptedAt: "2026-10-03T08:06:00.000Z", caseClass: "緊急救護", caseType: "車禍",
      district: "桃園區", dispatchUnits: ["甲分隊", "乙分隊"], rawStatus: "處理中", normalizedStatus: "UNKNOWN",
    });
    expect(normalizeObservation(parseTaoyuanHtml(taoUnknown).observations[0]!, source).normalizedStatus).toBe("UNKNOWN");
  });

  it("uses synthetic identity fields that ignore changing status and dispatch units", async () => {
    const raw = parseTaoyuanHtml(taoNormal).observations[0]!;
    const original = normalizeObservation(raw, source);
    const changed = normalizeObservation({ ...raw, rawStatus: "已完成", dispatchUnitsRaw: "乙分隊" }, source);
    expect(await generateCaseIdentity(original, source.id)).toEqual(await generateCaseIdentity(changed, source.id));
  });

  it("keeps simultaneous same-time/type incidents at distinct locations distinct", async () => {
    const rows = parseTaoyuanHtml(taoSameTime).observations.map((row) => normalizeObservation(row, source));
    expect(rows).toHaveLength(2);
    expect(rows[0]!.acceptedAt).toBe(rows[1]!.acceptedAt);
    expect(rows[0]!.caseClass).toBe(rows[1]!.caseClass);
    expect(rows[0]!.caseType).toBe(rows[1]!.caseType);
    expect(rows[0]!.locationNormalized).not.toBe(rows[1]!.locationNormalized);
    expect(await generateCaseIdentity(rows[0]!, source.id)).not.toEqual(
      await generateCaseIdentity(rows[1]!, source.id),
    );
  });

  it("documents that a natural official case-type correction splits the current synthetic identity", async () => {
    const { before, after } = identityTransitionFixture(taoTypeTransitionRaw);
    expect(after).toMatchObject({
      acceptedAt: before.acceptedAt,
      caseClass: before.caseClass,
      locationNormalized: before.locationNormalized,
      dispatchUnits: before.dispatchUnits,
    });
    expect(after.caseType).not.toBe(before.caseType);
    expect(await generateCaseIdentity(after, source.id)).not.toEqual(
      await generateCaseIdentity(before, source.id),
    );
  });

  it("fails closed for schema drift, pagination, and the unverified empty contract", async () => {
    expect(() => parseTaoyuanHtml(taoInvalid)).toThrow();
    expect(() => parseTaoyuanHtml(taoNormal.replace('title="第1頁" href="#">1',
      'title="第2頁" href="?page=2">2'))).toThrow("pagination exposes more");
    expect(parseTaoyuanHtml(taoEmpty)).toMatchObject({ observations: [], validEmpty: true });
    expect(isVerifiedTaoyuanEmpty(taoEmpty)).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(taoEmpty, { status: 200, headers: { "content-type": "text/html" } })));
    await expect(taoyuanAdapter.fetch(source)).rejects.toThrow("no verified official empty contract");
    expect(() => taoyuanAdapter.parse!(taoEmpty, source)).toThrow("no verified official empty contract");
  });
});

describe("Chiayi city and county five-column contracts", () => {
  it("accepts the officially observed 嘉義市 empty-marker response only for 嘉義市", () => {
    expect(parseChiayiCityHtml(cityEmpty)).toMatchObject({ observations: [], validEmpty: true });
    expect(() => parseChiayiCountyHtml(cityEmpty)).toThrow("no verified official empty contract");
    const markerDrift = cityEmpty.replace("無相關資訊", "系統維護中");
    expect(() => parseChiayiCityHtml(markerDrift)).toThrow("has 1 cells");
  });

  it("normalizes ROC timestamps and leaves unverified status vocabulary as UNKNOWN", () => {
    const city = normalizeObservation(parseChiayiCityHtml(cityNormal).observations[0]!, sourceDefinition("chiayi-city-fire"));
    const county = normalizeObservation(parseChiayiCountyHtml(countyNormal).observations[0]!, sourceDefinition("chiayi-county-fire"));
    const unknown = normalizeObservation(parseChiayiCountyHtml(countyUnknown).observations[0]!, sourceDefinition("chiayi-county-fire"));
    expect(city).toMatchObject({ acceptedAt: "2026-10-03T07:58:49.000Z", caseClass: "火災", caseType: "一般住宅", district: "東區", normalizedStatus: "UNKNOWN" });
    expect(county).toMatchObject({ acceptedAt: "2026-10-03T07:45:27.000Z", caseClass: "緊急救護", caseType: "車禍", district: "民雄鄉", normalizedStatus: "RETURNING" });
    expect(unknown).toMatchObject({ rawStatus: "任務完成", normalizedStatus: "UNKNOWN" });
  });

  it("keeps source namespace and mutable status out of synthetic identity", async () => {
    const raw = parseChiayiCountyHtml(countyNormal).observations[0]!;
    const county = sourceDefinition("chiayi-county-fire");
    const city = sourceDefinition("chiayi-city-fire");
    const original = normalizeObservation(raw, county);
    const changed = normalizeObservation({ ...raw, rawStatus: "任務完成", dispatchUnitsRaw: "其他分隊" }, county);
    expect(await generateCaseIdentity(original, county.id)).toEqual(await generateCaseIdentity(changed, county.id));
    expect(await generateCaseIdentity(original, county.id)).not.toEqual(await generateCaseIdentity(original, city.id));
  });

  it("documents the observed Chiayi City case-type correction as identity churn evidence", async () => {
    const source = sourceDefinition("chiayi-city-fire");
    const { before, after } = identityTransitionFixture(cityTypeTransitionRaw);
    expect(after).toMatchObject({
      acceptedAt: before.acceptedAt,
      caseClass: before.caseClass,
      locationNormalized: before.locationNormalized,
      dispatchUnits: before.dispatchUnits,
      rawStatus: before.rawStatus,
    });
    expect(after.caseType).not.toBe(before.caseType);
    expect(await generateCaseIdentity(after, source.id)).not.toEqual(
      await generateCaseIdentity(before, source.id),
    );
  });

  it("fails closed on schema drift and unverified 嘉義縣 pagination", () => {
    expect(() => parseChiayiCityHtml(cityInvalid)).toThrow();
    expect(() => parseChiayiCountyHtml(countyInvalid)).toThrow();
    expect(() => parseChiayiCountyHtml(countyNormal.replace("</table>", '<a href="?page=2">2</a></table>'))).toThrow();
  });

  it("allows 嘉義市 text/plain HTML fragments only through the explicit adapter opt-in", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(cityEmpty, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } })));
    const result = await chiayiCityAdapter.fetch(sourceDefinition("chiayi-city-fire"));
    expect(result).toMatchObject({ listingComplete: true, observations: [], headers: ["受理時間", "案類-細項", "案發地點", "派遣分隊", "案件狀態"] });
  });
});
