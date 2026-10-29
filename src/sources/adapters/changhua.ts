import { fetchHtmlPage } from "../../crawler/fetch";
import { normalizeObservation, normalizeWhitespace } from "../../crawler/normalize";
import { ParserStructureError } from "../../crawler/parser";
import type { RawCaseObservation } from "../../crawler/types";
import type { SourceAdapter, SourceDefinition, SourceFetchResult } from "../types";

export const CHANGHUA_PARSER_VERSION = "changhua-list@0.1.0";
export const CHANGHUA_HEADERS = ["序號", "受理時間", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"] as const;
const EMPTY_MARKERS = ["目前無案件資料", "目前無案件", "查無資料"];

/** No official zero-case response has been observed yet. */
export function isVerifiedChanghuaEmpty(_html: string): boolean {
  return false;
}

function decodeEntities(value: string): string {
  return value.replace(/&(#(?:x[0-9a-f]+|\d+)|amp|lt|gt|quot|nbsp|apos);/giu, (entity, body: string) => {
    if (body.startsWith("#")) {
      const hex = body[1]?.toLowerCase() === "x";
      const point = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isInteger(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "�";
    }
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", apos: "'" } as Record<string, string>)[body.toLowerCase()] ?? entity;
  });
}

function cellText(value: string): string {
  return normalizeWhitespace(decodeEntities(value
    .replace(/<span\b[^>]*class=["'][^"']*sr-only[^"']*["'][^>]*>[\s\S]*?<\/span>/giu, "")
    .replace(/<img\b[^>]*>/giu, "")
    .replace(/<[^>]*>/gu, " ")));
}

export function parseChanghuaHtml(html: string): { observations: RawCaseObservation[]; headers: string[]; validEmpty: boolean } {
  const lists = [...html.matchAll(/<ul\b(?=[^>]*\bclass=["'][^"']*\blist\b[^"']*\brwd-table\b)[^>]*>[\s\S]*?<\/ul>/giu)];
  if (lists.length !== 1) throw new ParserStructureError(`Changhua expected one case list; found ${lists.length}`);
  const list = lists[0]![0];
  const headersRow = [...list.matchAll(/<li\b[^>]*class=["'][^"']*\blist_head\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/giu)];
  if (headersRow.length !== 1) throw new ParserStructureError("Changhua case header missing or duplicated");
  const headers = [...headersRow[0]![1]!.matchAll(/<span\b[^>]*>([\s\S]*?)<\/span>/giu)].map((match) => cellText(match[1]!));
  if (headers.length !== CHANGHUA_HEADERS.length || headers.some((value, index) => value !== CHANGHUA_HEADERS[index])) {
    throw new ParserStructureError(`Unexpected Changhua headers: ${JSON.stringify(headers)}`);
  }
  const rows = [...list.matchAll(/<li\b[^>]*class=["'][^"']*\blist_date\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/giu)];
  const observations = rows.map((row, index) => {
    const rowWithoutA11yLabels = row[1]!.replace(/<span\b[^>]*class=["'][^"']*sr-only[^"']*["'][^>]*>[\s\S]*?<\/span>/giu, "");
    const cells = [...rowWithoutA11yLabels.matchAll(/<span\b[^>]*role=["']gridcell["'][^>]*>([\s\S]*?)<\/span>/giu)]
      .map((match) => cellText(match[1]!));
    if (cells.length !== 7) throw new ParserStructureError(`Changhua row ${index + 1} has ${cells.length} cells`);
    const [, acceptedAtRaw, caseClassRaw, caseTypeRaw, locationRaw, dispatchUnitsRaw, rawStatus] = cells;
    if (!acceptedAtRaw || !caseClassRaw || !locationRaw) {
      throw new ParserStructureError(`Changhua row ${index + 1} lacks identity fields`);
    }
    return { acceptedAtRaw, caseClassRaw, caseTypeRaw: caseTypeRaw ?? "", locationRaw,
      dispatchUnitsRaw: dispatchUnitsRaw ?? "", rawStatus: rawStatus ?? "", sourceCaseId: null };
  });
  const validEmpty = observations.length === 0 && EMPTY_MARKERS.some((marker) => cellText(list).includes(marker));
  if (observations.length === 0 && !validEmpty) throw new ParserStructureError("Changhua zero rows without a verified empty marker");
  // The live page showed no case-list pagination. Fail closed if it appears.
  if (/<(?:a|button|nav)\b[^>]*(?:class=["'][^"']*(?:pagination|page_next|next_page)|href=["'][^"']*(?:RealInfo\/index\.aspx)?\?[^"']*(?:Parser=99(?:%2C|,)3(?:%2C|,)29[^"']*(?:page|p=)|(?:page|p=)[^"']*Parser=99(?:%2C|,)3(?:%2C|,)29))/iu.test(html)) {
    throw new ParserStructureError("Changhua pagination requires separate verification");
  }
  return { observations, headers, validEmpty };
}

async function fetchChanghua(source: SourceDefinition): Promise<SourceFetchResult> {
  const { response, html, htmlBytes } = await fetchHtmlPage(source.sourceUrl, {
    sourceUrl: source.sourceUrl, crawlMaxPages: 1,
    crawlTimeoutMs: source.crawl.timeoutMs, crawlMaxHtmlBytes: source.crawl.maxResponseBytes,
  });
  const parsed = parseChanghuaHtml(html);
  // The fixture markers are deliberately synthetic. Until the official empty
  // contract is observed, a zero-row response must not advance reconciliation.
  if (parsed.validEmpty && !isVerifiedChanghuaEmpty(html)) {
    throw new ParserStructureError("Changhua zero-row listing has no verified official empty contract");
  }
  return {
    observations: parsed.observations, pageCount: 1, sourcePageCount: 1, listingComplete: true,
    httpStatus: response.status, sourceLastModifiedRaw: null,
    responseLastModified: response.headers.get("last-modified"), contentType: response.headers.get("content-type"),
    etag: response.headers.get("etag"), responseBytes: htmlBytes, headers: parsed.headers, paginationUrls: [],
  };
}

export const changhuaAdapter: SourceAdapter = {
  id: "changhua-list", parserVersion: CHANGHUA_PARSER_VERSION, fetch: fetchChanghua,
  parse: (body) => {
    const parsed = parseChanghuaHtml(body);
    if (parsed.validEmpty && !isVerifiedChanghuaEmpty(body)) {
      throw new ParserStructureError("Changhua zero-row listing has no verified official empty contract");
    }
    return { ...parsed, paginationUrls: [], pageCount: 1, sourceLastModifiedRaw: null };
  },
  normalize: normalizeObservation,
};
