import { describe, expect, it, vi, afterEach } from "vitest";
import { generateCaseIdentity } from "../src/crawler/identity";
import { normalizeObservation } from "../src/crawler/normalize";
import type { CaseObservation } from "../src/crawler/types";
import { sourceDefinition } from "../src/sources/registry";
import { fetchTaoyuanSnapshot, taoyuanAdapter, isVerifiedTaoyuanEmpty, parseTaoyuanHtml,
  parseTaoyuanPageHtml, parseTaoyuanSnapshotBody, TAOYUAN_BUNDLE_FORMAT,
  TAOYUAN_BUNDLE_MEDIA_TYPE } from "../src/sources/adapters/taoyuan";
import { chiayiCityAdapter, parseChiayiCityHtml, parseChiayiCountyHtml } from "../src/sources/adapters/chiayi";
import { changhuaAdapter } from "../src/sources/adapters/changhua";
import { nantouAdapter } from "../src/sources/adapters/nantou";
import changhuaEmpty from "./fixtures/sources/changhua/valid-empty.html?raw";
import nantouEmpty from "./fixtures/sources/nantou/valid-empty.html?raw";
import taoNormal from "./fixtures/sources/taoyuan/normal.html?raw";
import taoUnknown from "./fixtures/sources/taoyuan/unknown-status.html?raw";
import taoEmpty from "./fixtures/sources/taoyuan/valid-empty.html?raw";
import taoInvalid from "./fixtures/sources/taoyuan/schema-mismatch.html?raw";
import taoSameTime from "./fixtures/sources/taoyuan/same-time-distinct-location.html?raw";
import taoTypeTransitionRaw from "./fixtures/sources/taoyuan/identity-case-type-transition.json?raw";
import taoPage1 from "./fixtures/sources/taoyuan/multipage-page1.html?raw";
import taoPage2 from "./fixtures/sources/taoyuan/multipage-page2.html?raw";
import taoPage3 from "./fixtures/sources/taoyuan/multipage-page3.html?raw";
import cityEmpty from "./fixtures/sources/chiayi-city/valid-empty.html?raw";
import cityNormal from "./fixtures/sources/chiayi-city/normal.html?raw";
import cityInvalid from "./fixtures/sources/chiayi-city/schema-mismatch.html?raw";
import cityTypeTransitionRaw from "./fixtures/sources/chiayi-city/identity-case-type-transition.json?raw";
import countyNormal from "./fixtures/sources/chiayi-county/normal.html?raw";
import countyUnknown from "./fixtures/sources/chiayi-county/unknown-status.html?raw";
import countyInvalid from "./fixtures/sources/chiayi-county/schema-mismatch.html?raw";

afterEach(() => vi.unstubAllGlobals());

describe("collector parser empty-list parity", () => {
  it("rejects unverified Changhua and Nantou empty fixtures", () => {
    expect(() => changhuaAdapter.parse!(changhuaEmpty, sourceDefinition("changhua-fire")))
      .toThrow("no verified official empty contract");
    expect(() => nantouAdapter.parse!(nantouEmpty, sourceDefinition("nantou-fire")))
      .toThrow("no verified official empty contract");
  });
});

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
  const bundle = (pages: string[]) => JSON.stringify({
    format: TAOYUAN_BUNDLE_FORMAT, source_id: "taoyuan-fire", listing_complete: true,
    source_last_modified_raw: "2026-10-12 19:20:00",
    pages: pages.map((html, index) => ({ page: index + 1,
      url: index === 0 ? source.fetchUrl : `${source.fetchUrl}&page=${index + 1}`, html })),
  });
  const htmlResponse = (body: string, status = 200) => new Response(body, { status,
    headers: { "content-type": "text/html; charset=utf-8" } });
  const finalPage2 = taoPage2
    .replace(/<li class="page-item"><a title="第3頁"[\s\S]*?<\/li>/u, "")
    .replace('<li class="page-item"><a title="下一頁" href="http://www.tyfd.gov.tw/cht/index.php?act=caselist&amp;page=3">»</a></li>',
      '<li class="page-item"><a title="下一頁" href="#">»</a></li>');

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
    expect(() => parseTaoyuanHtml(taoPage1)).toThrow("complete validated snapshot bundle");
    expect(parseTaoyuanHtml(taoEmpty)).toMatchObject({ observations: [], validEmpty: true });
    expect(isVerifiedTaoyuanEmpty(taoEmpty)).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(taoEmpty, { status: 200, headers: { "content-type": "text/html" } })));
    await expect(taoyuanAdapter.fetch(source)).rejects.toThrow("no verified official empty contract");
    expect(() => taoyuanAdapter.parse!(taoEmpty, source)).toThrow("no verified official empty contract");
  });

  it("validates and combines complete two-page and three-page bundles", () => {
    const page1 = parseTaoyuanPageHtml(taoPage1, 1, source.fetchUrl);
    expect(page1).toMatchObject({ pageNumber: 1,
      nextUrl: "https://www.tyfd.gov.tw/cht/index.php?act=caselist&page=2" });
    expect(parseTaoyuanSnapshotBody(bundle([taoPage1, finalPage2]), source)).toMatchObject({
      pageCount: 2, observations: [{ locationRaw: "桃園市桃園區甲路" }, { locationRaw: "桃園市中壢區乙路" }],
    });
    expect(parseTaoyuanSnapshotBody(bundle([taoPage1, taoPage2, taoPage3]), source)).toMatchObject({
      pageCount: 3, observations: [{ locationRaw: "桃園市桃園區甲路" },
        { locationRaw: "桃園市中壢區乙路" }, { locationRaw: "桃園市平鎮區丙路" }],
    });
  });

  it("fails closed for cross-page duplicates, missing pages, unknown links, loops, and ordering drift", () => {
    expect(() => parseTaoyuanSnapshotBody(bundle([taoPage1,
      finalPage2.replace("桃園市中壢區乙路", "桃園市桃園區甲路").replace("2026-10-12 18:55", "2026-10-12 19:17")
        .replace("乙分隊", "甲分隊")]), source))
      .toThrow("duplicate incident spans");
    expect(() => parseTaoyuanSnapshotBody(bundle([taoPage1, taoPage3]), source)).toThrow();
    expect(() => parseTaoyuanPageHtml(taoPage1.replace("act=caselist&amp;page=2", "act=caselist&amp;page=2&amp;filter=x"),
      1, source.fetchUrl)).toThrow("unknown parameters");
    expect(() => parseTaoyuanPageHtml(taoPage1.replace(/page=2/g, "page=1"), 1, source.fetchUrl))
      .toThrow(/label and URL disagree|ordering changed or loops/u);
    expect(() => parseTaoyuanPageHtml(taoPage2.replace('title="下一頁" href="http://www.tyfd.gov.tw/cht/index.php?act=caselist&amp;page=3"',
      'title="下一頁" href="http://www.tyfd.gov.tw/cht/index.php?act=caselist&amp;page=1"'), 2, source.fetchUrl))
      .toThrow("ordering changed or loops");
  });

  it("requires every page and a stable first page during a bounded collector fetch", async () => {
    const ok = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      return htmlResponse(url.includes("page=2") ? finalPage2 : taoPage1);
    });
    const fetched = await fetchTaoyuanSnapshot(source, ok as typeof fetch);
    expect(ok).toHaveBeenCalledTimes(3);
    expect(fetched).toMatchObject({ contentType: TAOYUAN_BUNDLE_MEDIA_TYPE,
      parsed: { pageCount: 2, observations: expect.any(Array) } });
    expect(parseTaoyuanSnapshotBody(fetched.body, source).observations).toHaveLength(2);

    const secondFails = vi.fn(async (input: string | URL | Request) =>
      String(input).includes("page=2") ? htmlResponse("upstream failure", 503) : htmlResponse(taoPage1));
    await expect(fetchTaoyuanSnapshot(source, secondFails as typeof fetch)).rejects.toThrow("HTTP 503");

    const thirdMissing = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("page=3")) return htmlResponse(taoPage2);
      return htmlResponse(url.includes("page=2") ? taoPage2 : taoPage1);
    });
    await expect(fetchTaoyuanSnapshot(source, thirdMissing as typeof fetch)).rejects.toThrow("active page 3");

    let firstCalls = 0;
    const changesDuringFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("page=2")) return htmlResponse(finalPage2);
      firstCalls += 1;
      return htmlResponse(firstCalls === 1 ? taoPage1 : taoPage1.replace("處理中", "已完成"));
    });
    await expect(fetchTaoyuanSnapshot(source, changesDuringFetch as typeof fetch)).rejects.toThrow("changed during pagination");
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
