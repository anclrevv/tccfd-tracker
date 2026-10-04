import { fetchHtmlPage } from "../../crawler/fetch";
import { normalizeObservation, normalizeWhitespace } from "../../crawler/normalize";
import { ParserStructureError } from "../../crawler/parser";
import type { RawCaseObservation } from "../../crawler/types";
import type { SourceAdapter, SourceDefinition, SourceFetchResult } from "../types";

export const CHIAYI_CITY_PARSER_VERSION = "chiayi-city-cases@0.2.0";
export const CHIAYI_COUNTY_PARSER_VERSION = "chiayi-county-cases@0.1.0";
export const CHIAYI_HEADERS = ["受理時間", "案類-細項", "案發地點", "派遣分隊", "案件狀態"] as const;

function decodeEntities(value: string): string {
  return value.replace(/&(#(?:x[0-9a-f]+|\d+)|amp|lt|gt|quot|nbsp|apos);/giu, (entity, body: string) => {
    if (!body.startsWith("#")) return ({ amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", apos: "'" } as Record<string, string>)[body.toLowerCase()] ?? entity;
    const hex = body[1]?.toLowerCase() === "x";
    const point = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isInteger(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "�";
  });
}

function text(value: string): string {
  return normalizeWhitespace(decodeEntities(value.replace(/<[^>]*>/gu, " ")));
}

function gregorianTimestamp(value: string): string {
  const normalized = normalizeWhitespace(value);
  const gregorian = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2}:\d{2})$/u.exec(normalized);
  if (gregorian) return normalized;
  const roc = /^(\d{3})-(\d{2})-(\d{2}) (\d{2}:\d{2}:\d{2})$/u.exec(normalized);
  if (!roc) throw new ParserStructureError(`Invalid Chiayi acceptance time: ${normalized}`);
  const year = Number(roc[1]) + 1911;
  if (year < 2000 || year > 2200) throw new ParserStructureError(`Invalid Chiayi ROC year: ${normalized}`);
  return `${year}-${roc[2]}-${roc[3]} ${roc[4]}`;
}

function classAndType(value: string): { caseClassRaw: string; caseTypeRaw: string } {
  const normalized = normalizeWhitespace(value);
  const delimiter = /[-－]/u.exec(normalized);
  if (!delimiter || delimiter.index === undefined) return { caseClassRaw: normalized, caseTypeRaw: "" };
  return {
    caseClassRaw: normalizeWhitespace(normalized.slice(0, delimiter.index)),
    caseTypeRaw: normalizeWhitespace(normalized.slice(delimiter.index + delimiter[0].length)),
  };
}

function table(html: string): string {
  const tables = [...html.matchAll(/<table\b(?=[^>]*\bclass=["'][^"']*\bdisaster_form\b[^"']*["'])[^>]*>[\s\S]*?<\/table>/giu)];
  if (tables.length !== 1) throw new ParserStructureError(`Chiayi expected one .disaster_form table; found ${tables.length}`);
  return tables[0]![0];
}

function parseTable(html: string, allowVerifiedEmpty: boolean): { observations: RawCaseObservation[]; headers: string[]; validEmpty: boolean } {
  const sourceTable = table(html);
  const headerRow = /<tr\b[^>]*>([\s\S]*?<th\b[\s\S]*?)<\/tr>/iu.exec(sourceTable)?.[1];
  if (!headerRow) throw new ParserStructureError("Chiayi table header missing");
  const headers = [...headerRow.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/giu)].map((cell) => text(cell[1]!));
  if (headers.length !== CHIAYI_HEADERS.length || headers.some((header, index) => header !== CHIAYI_HEADERS[index])) {
    throw new ParserStructureError(`Unexpected Chiayi headers: ${JSON.stringify(headers)}`);
  }
  const rows = [...sourceTable.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)].slice(1);
  const officialEmptyRow = rows.length === 1
    && [...rows[0]![1]!.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/giu)].some((cell) => {
      const colspan = /\bcolspan\s*=\s*["']?5["']?/iu.test(cell[1] ?? "");
      return colspan && text(cell[2] ?? "") === "無相關資訊";
    });
  const validEmpty = allowVerifiedEmpty && (rows.length === 0 || officialEmptyRow);
  if ((!rows.length || officialEmptyRow) && !validEmpty) {
    throw new ParserStructureError("Chiayi zero-row listing has no verified official empty contract");
  }
  if (/<(?:a|button|nav)\b[^>]*(?:class=["'][^"']*(?:pagination|pager)|href=["'][^"']*(?:page|p=))/iu.test(sourceTable)) {
    throw new ParserStructureError("Chiayi pagination requires separate verification");
  }
  const observations = validEmpty ? [] : rows.map((row, index) => {
    const cells = [...row[1]!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/giu)].map((cell) => text(cell[1]!));
    if (cells.length !== CHIAYI_HEADERS.length) throw new ParserStructureError(`Chiayi row ${index + 1} has ${cells.length} cells`);
    const [acceptedAtRaw, classTypeRaw, locationRaw, dispatchUnitsRaw, rawStatus] = cells;
    const { caseClassRaw, caseTypeRaw } = classAndType(classTypeRaw ?? "");
    if (!caseClassRaw || !locationRaw) throw new ParserStructureError(`Chiayi row ${index + 1} lacks identity fields`);
    return { acceptedAtRaw: gregorianTimestamp(acceptedAtRaw ?? ""), caseClassRaw, caseTypeRaw, locationRaw,
      dispatchUnitsRaw: dispatchUnitsRaw ?? "", rawStatus: rawStatus ?? "", sourceCaseId: null };
  });
  return { observations, headers, validEmpty };
}

/** 嘉義市的公開 endpoint 已實測為 header-only 或 colspan empty-marker row 的合法空清單。 */
export function parseChiayiCityHtml(html: string): { observations: RawCaseObservation[]; headers: string[]; validEmpty: boolean } {
  return parseTable(html, true);
}

/** 嘉義縣的空清單 contract 尚未由官方 live response 驗證。 */
export function parseChiayiCountyHtml(html: string): { observations: RawCaseObservation[]; headers: string[]; validEmpty: boolean } {
  return parseTable(html, false);
}

async function fetchChiayiCity(source: SourceDefinition): Promise<SourceFetchResult> {
  const { response, html, htmlBytes } = await fetchHtmlPage(source.fetchUrl, {
    sourceUrl: source.sourceUrl, crawlMaxPages: 1, crawlTimeoutMs: source.crawl.timeoutMs,
    crawlMaxHtmlBytes: source.crawl.maxResponseBytes, allowedContentTypes: source.allowedContentTypes,
  });
  const parsed = parseChiayiCityHtml(html);
  return { observations: parsed.observations, pageCount: 1, sourcePageCount: 1, listingComplete: true, httpStatus: response.status,
    sourceLastModifiedRaw: null, responseLastModified: response.headers.get("last-modified"), contentType: response.headers.get("content-type"),
    etag: response.headers.get("etag"), responseBytes: htmlBytes, headers: parsed.headers, paginationUrls: [] };
}

async function fetchChiayiCounty(source: SourceDefinition): Promise<SourceFetchResult> {
  const { response, html, htmlBytes } = await fetchHtmlPage(source.sourceUrl, {
    sourceUrl: source.sourceUrl, crawlMaxPages: 1, crawlTimeoutMs: source.crawl.timeoutMs, crawlMaxHtmlBytes: source.crawl.maxResponseBytes,
    allowedContentTypes: source.allowedContentTypes,
  });
  const parsed = parseChiayiCountyHtml(html);
  return { observations: parsed.observations, pageCount: 1, sourcePageCount: 1, listingComplete: true, httpStatus: response.status,
    sourceLastModifiedRaw: null, responseLastModified: response.headers.get("last-modified"), contentType: response.headers.get("content-type"),
    etag: response.headers.get("etag"), responseBytes: htmlBytes, headers: parsed.headers, paginationUrls: [] };
}

export const chiayiCityAdapter: SourceAdapter = {
  id: "chiayi-city-html", parserVersion: CHIAYI_CITY_PARSER_VERSION, fetch: fetchChiayiCity,
  parse: (body) => ({ ...parseChiayiCityHtml(body), paginationUrls: [], pageCount: 1, sourceLastModifiedRaw: null }),
  normalize: normalizeObservation,
};

export const chiayiCountyAdapter: SourceAdapter = {
  id: "chiayi-county-html", parserVersion: CHIAYI_COUNTY_PARSER_VERSION, fetch: fetchChiayiCounty,
  parse: (body) => ({ ...parseChiayiCountyHtml(body), paginationUrls: [], pageCount: 1, sourceLastModifiedRaw: null }),
  normalize: normalizeObservation,
};
