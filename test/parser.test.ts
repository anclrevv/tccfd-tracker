import { describe, expect, it } from "vitest";
import normalHtml from "./fixtures/caselist-normal.html?raw";
import emptyHtml from "./fixtures/caselist-empty.html?raw";
import invalidHtml from "./fixtures/caselist-invalid.html?raw";
import unknownStatusHtml from "./fixtures/caselist-unknown-status.html?raw";
import whitespaceHtml from "./fixtures/caselist-whitespace.html?raw";
import paginationHtml from "./fixtures/caselist-pagination.html?raw";
import officialPaginationHtml from "./fixtures/caselist-pagination-official.html?raw";
import malformedHtml from "./fixtures/caselist-malformed.html?raw";
import { parseCaselistPage, ParserStructureError } from "../src/crawler/parser";
import { normalizeObservation } from "../src/crawler/normalize";

describe("parseCaselistPage", () => {
  it("parses the confirmed live list structure and preserves EMS/non-EMS rows", () => {
    const page = parseCaselistPage(normalHtml);
    expect(page.observations).toHaveLength(3);
    expect(page.observations[0]).toMatchObject({
      acceptedAtRaw: "2026/09/16 15:05:45",
      caseClassRaw: "緊急救護",
      caseTypeRaw: "急病",
      locationRaw: "豐原區中正路737巷55弄",
      dispatchUnitsRaw: "葫蘆墩高級救護隊",
      rawStatus: "已出動",
      sourceCaseId: null,
    });
    expect(page.observations[1]?.caseClassRaw).toBe("火災");
    expect(page.sourceLastModifiedRaw).toBe("2026-09-16 15:05:45");
  });

  it("accepts a structurally valid page with no cases", () => {
    expect(parseCaselistPage(emptyHtml).observations).toEqual([]);
  });

  it("throws instead of returning an empty list after a structural change", () => {
    expect(() => parseCaselistPage(invalidHtml)).toThrow(ParserStructureError);
  });

  it("throws when the caselist container is missing", () => {
    expect(() => parseCaselistPage("<html><body><p>maintenance</p></body></html>"))
      .toThrow(/caselist container/u);
  });

  it("throws when a required header is missing", () => {
    const changed = emptyHtml.replace("<span>執行狀況</span>", "<span>處理進度</span>");
    expect(() => parseCaselistPage(changed)).toThrow(/Unexpected caselist headers/u);
  });

  it("throws on a malformed case row instead of partially ingesting it", () => {
    expect(() => parseCaselistPage(malformedHtml)).toThrow(/has 5 fields/u);
  });

  it("keeps unknown and empty status rows without failing", () => {
    const page = parseCaselistPage(unknownStatusHtml);
    expect(page.observations.map((row) => normalizeObservation(row).normalizedStatus))
      .toEqual(["UNKNOWN", "UNKNOWN"]);
    expect(page.observations[1]?.rawStatus).toBe("");
  });

  it("decodes entities, special whitespace, and multiple unit separators", () => {
    const observation = normalizeObservation(parseCaselistPage(whitespaceHtml).observations[0]!);
    expect(observation.caseType).toBe("急病 & 其他");
    expect(observation.locationRaw).toBe("北屯區 崇德路 二段");
    expect(observation.dispatchUnits).toEqual(["四平分隊", "水湳分隊"]);
  });

  it("discovers finite pagination links and maximum page number", () => {
    const page = parseCaselistPage(paginationHtml);
    expect(page.pageCount).toBe(3);
    expect(page.paginationUrls).toHaveLength(3);
    expect(page.paginationUrls[1]).toContain("page=2");
  });

  it("discovers the official Parser comma-tail pagination format", () => {
    const page = parseCaselistPage(officialPaginationHtml);
    expect(page.pageCount).toBe(2);
    expect(page.paginationUrls).toHaveLength(2);
    expect(page.paginationUrls).toContain(
      "https://www.fire.taichung.gov.tw/caselist/index.asp?Parser=99,8,226,,,,,,,,2",
    );
  });

  it("surfaces unsafe comma-tail candidates so the fetch guard can fail closed", () => {
    const unsafe = officialPaginationHtml
      .replaceAll("/caselist/index.asp?Parser=99,8,226,,,,,,,,1", "/caselist/index.asp?Parser=1,2,3,,,,,,,,1")
      .replaceAll(
        "/caselist/index.asp?Parser=99,8,226,,,,,,,,2",
        "https://example.com/caselist/index.asp?Parser=99,8,226,,,,,,,,2",
      );
    const page = parseCaselistPage(unsafe);
    expect(page.pageCount).toBe(2);
    expect(page.paginationUrls).toHaveLength(2);
    expect(page.paginationUrls.some((url) => url.startsWith("https://example.com/"))).toBe(true);
  });

  it("parses the guarded list without building a DOM for unrelated page chrome", () => {
    const noisyHtml = normalHtml.replace(
      "<body>",
      `<body>${"<nav><a href='/unrelated'>unrelated</a></nav>".repeat(2_000)}`,
    );
    const page = parseCaselistPage(noisyHtml);
    expect(page.observations).toHaveLength(3);
    expect(page.headers).toEqual(["受理時間", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"]);
  });

  it("fails closed when the guarded caselist container is not closed", () => {
    const unclosed = normalHtml.replace("</ul>", "");
    expect(() => parseCaselistPage(unclosed)).toThrow(ParserStructureError);
  });
});
