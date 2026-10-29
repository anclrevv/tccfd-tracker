import { fetchHtmlPage } from "../../crawler/fetch";
import { normalizeObservation, normalizeWhitespace } from "../../crawler/normalize";
import { ParserStructureError } from "../../crawler/parser";
import type { RawCaseObservation } from "../../crawler/types";
import type { SourceAdapter, SourceDefinition, SourceFetchResult } from "../types";

export const NANTOU_PARSER_VERSION = "nantou-main-table@0.1.0";
const HEADERS = ["受理案件時間", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"] as const;
const CELL_LABELS = ["受理案件", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"] as const;
const EMPTY_MARKER = "目前無案件資料"; // Synthetic fixture; official empty rendering is not verified.

/** No official zero-case response has been observed yet. */
export function isVerifiedNantouEmpty(_html: string): boolean {
  return false;
}

function text(html: string): string {
  return normalizeWhitespace(html.replace(/<[^>]*>/gu, " ").replace(/&(#(?:x[0-9a-f]+|\d+)|amp|lt|gt|quot|nbsp|apos);/giu,
    (entity, value: string) => {
      if (!value.startsWith("#")) return ({ amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", apos: "'" } as Record<string, string>)[value.toLowerCase()] ?? entity;
      const hex = value[1]?.toLowerCase() === "x";
      const point = Number.parseInt(value.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isInteger(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "�";
    }));
}

export function parseNantouHtml(html: string): { observations: RawCaseObservation[]; headers: string[]; validEmpty: boolean } {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/gu, "");
  const tables = [...withoutComments.matchAll(/<table\b(?=[^>]*\bclass=["'][^"']*\bmain_table\b)[^>]*>[\s\S]*?<\/table>/giu)];
  if (tables.length !== 1) throw new ParserStructureError(`Nantou expected one .main_table; found ${tables.length}`);
  const table = tables[0]![0];
  const thead = /<thead\b[^>]*>([\s\S]*?)<\/thead>/iu.exec(table)?.[1];
  const tbody = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/iu.exec(table)?.[1];
  if (thead === undefined || tbody === undefined) throw new ParserStructureError("Nantou table head/body missing");
  const headers = [...thead.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/giu)].map((cell) => text(cell[1]!));
  if (headers.length !== HEADERS.length || headers.some((value, index) => value !== HEADERS[index])) {
    throw new ParserStructureError(`Unexpected Nantou headers: ${JSON.stringify(headers)}`);
  }
  const rows = [...tbody.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)];
  const validEmpty = rows.length === 1 && text(rows[0]![1]!) === EMPTY_MARKER;
  if (rows.length === 0 || (rows.length === 1 && !validEmpty && /colspan\s*=/iu.test(rows[0]![1]!))) {
    throw new ParserStructureError("Nantou zero rows without a recognized empty marker");
  }
  const observations = validEmpty ? [] : rows.map((row, index) => {
    const cells = [...row[1]!.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/giu)];
    if (cells.length !== HEADERS.length) throw new ParserStructureError(`Nantou row ${index + 1} has ${cells.length} cells`);
    const values = cells.map((cell, cellIndex) => {
      const label = /\bdata-th\s*=\s*["']([^"']+)["']/iu.exec(cell[1]!)?.[1];
      if (label !== CELL_LABELS[cellIndex]) throw new ParserStructureError(`Nantou row ${index + 1} label changed`);
      return text(cell[2]!);
    });
    const [acceptedAtMinute, caseClassRaw, caseTypeRaw, locationRaw, dispatchUnitsRaw, rawStatus] = values;
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u.test(acceptedAtMinute ?? "") || !caseClassRaw || !locationRaw) {
      throw new ParserStructureError(`Nantou row ${index + 1} lacks identity fields`);
    }
    // The official page exposes minutes, not seconds. :00 is a parser convention,
    // never an assertion about the actual acceptance second.
    return { acceptedAtRaw: `${acceptedAtMinute}:00`, caseClassRaw, caseTypeRaw: caseTypeRaw ?? "",
      locationRaw, dispatchUnitsRaw: dispatchUnitsRaw ?? "", rawStatus: rawStatus ?? "", sourceCaseId: null };
  });
  if (/<a\b[^>]*href=["'][^"']*(?:act=caselist[^"']*(?:page|p=)|(?:page|p=)[^"']*act=caselist)/iu.test(withoutComments)) {
    throw new ParserStructureError("Nantou pagination requires verification");
  }
  return { observations, headers, validEmpty };
}

async function fetchNantou(source: SourceDefinition): Promise<SourceFetchResult> {
  const { response, html, htmlBytes } = await fetchHtmlPage(source.sourceUrl, {
    sourceUrl: source.sourceUrl, crawlMaxPages: 1,
    crawlTimeoutMs: source.crawl.timeoutMs, crawlMaxHtmlBytes: source.crawl.maxResponseBytes,
  });
  const parsed = parseNantouHtml(html);
  // The fixture marker is deliberately synthetic. Until the official empty
  // contract is observed, a zero-row response must not advance reconciliation.
  if (parsed.validEmpty && !isVerifiedNantouEmpty(html)) {
    throw new ParserStructureError("Nantou zero-row listing has no verified official empty contract");
  }
  return { observations: parsed.observations, pageCount: 1, sourcePageCount: 1, listingComplete: true,
    httpStatus: response.status, sourceLastModifiedRaw: null,
    responseLastModified: response.headers.get("last-modified"), contentType: response.headers.get("content-type"),
    etag: response.headers.get("etag"), responseBytes: htmlBytes, headers: parsed.headers, paginationUrls: [] };
}

export const nantouAdapter: SourceAdapter = {
  id: "nantou-html", parserVersion: NANTOU_PARSER_VERSION, fetch: fetchNantou,
  parse: (body) => {
    const parsed = parseNantouHtml(body);
    if (parsed.validEmpty && !isVerifiedNantouEmpty(body)) {
      throw new ParserStructureError("Nantou zero-row listing has no verified official empty contract");
    }
    return { ...parsed, paginationUrls: [], pageCount: 1, sourceLastModifiedRaw: null };
  },
  normalize: normalizeObservation,
};
