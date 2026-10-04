import { fetchHtmlPage } from "../../crawler/fetch";
import { normalizeObservation, normalizeWhitespace } from "../../crawler/normalize";
import { ParserStructureError } from "../../crawler/parser";
import type { RawCaseObservation } from "../../crawler/types";
import type { SourceAdapter, SourceDefinition, SourceFetchResult } from "../types";

export const PINGTUNG_PARSER_VERSION = "pingtung-news119@0.1.0";
const HEADERS = ["案類", "發生地點", "派遣分隊", "執行狀況", "受理時間"];

function text(value: string): string {
  return normalizeWhitespace(value.replace(/<[^>]*>/gu, " ").replace(/&#(x[0-9a-f]+|\d+);/giu, (_, number: string) => {
    const hex = number[0]?.toLowerCase() === "x";
    const point = Number.parseInt(hex ? number.slice(1) : number, hex ? 16 : 10);
    return Number.isInteger(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "�";
  }).replace(/&(?:nbsp|amp|lt|gt);/giu, (entity) => ({
    "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">",
  } as Record<string, string>)[entity.toLowerCase()] ?? entity));
}

export function parsePingtungHtml(html: string): { observations: RawCaseObservation[]; headers: string[] } {
  const tables = [...html.matchAll(/<table\b(?=[^>]*\bclass=["'][^"']*\bnews-table\b)[^>]*>[\s\S]*?<\/table>/giu)];
  if (tables.length !== 1) throw new ParserStructureError(`Pingtung expected one news-table; found ${tables.length}`);
  const table = tables[0]![0];
  const thead = /<thead\b[^>]*>([\s\S]*?)<\/thead>/iu.exec(table)?.[1];
  const tbody = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/iu.exec(table)?.[1];
  if (!thead || tbody === undefined) throw new ParserStructureError("Pingtung table head/body missing");
  const headers = [...thead.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/giu)].map((cell) => text(cell[1]!));
  if (headers.length !== HEADERS.length || headers.some((header, index) => header !== HEADERS[index])) {
    throw new ParserStructureError(`Unexpected Pingtung headers: ${JSON.stringify(headers)}`);
  }
  const rows = [...tbody.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)];
  if (!rows.length) throw new ParserStructureError("Pingtung empty listing marker has not been verified");
  const observations = rows.map((row, index) => {
    const cells = [...row[1]!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/giu)].map((cell) => text(cell[1]!));
    if (cells.length !== 5) throw new ParserStructureError(`Pingtung row ${index + 1} has ${cells.length} cells`);
    const [caseClassRaw, locationRaw, dispatchUnitsRaw, rawStatus, acceptedAtMinute] = cells;
    if (!caseClassRaw || !locationRaw || !/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/u.test(acceptedAtMinute ?? "")) {
      throw new ParserStructureError(`Pingtung row ${index + 1} lacks identity fields`);
    }
    return { acceptedAtRaw: `${acceptedAtMinute}:00`, caseClassRaw, caseTypeRaw: "", locationRaw,
      dispatchUnitsRaw: dispatchUnitsRaw ?? "", rawStatus: rawStatus ?? "", sourceCaseId: null };
  });
  if (/<a\b[^>]*href=["'][^"']*(?:News119)?\?[^"']*(?:page(?:index)?|p)=/iu.test(html) ||
      /<form\b[^>]*(?:action=["'][^"']*News119[^"']*["'])?[^>]*>[\s\S]*?<input\b[^>]*name=["'](?:page(?:index)?|p)["']/iu.test(html)) {
    throw new ParserStructureError("Pingtung pagination needs verification");
  }
  return { observations, headers };
}

async function fetchPingtung(source: SourceDefinition): Promise<SourceFetchResult> {
  const { response, html, htmlBytes } = await fetchHtmlPage(source.sourceUrl, {
    sourceUrl: source.sourceUrl, crawlMaxPages: 1,
    crawlTimeoutMs: source.crawl.timeoutMs, crawlMaxHtmlBytes: source.crawl.maxResponseBytes,
  });
  const parsed = parsePingtungHtml(html);
  return { observations: parsed.observations, pageCount: 1, sourcePageCount: 1, listingComplete: true,
    httpStatus: response.status, sourceLastModifiedRaw: null,
    responseLastModified: response.headers.get("last-modified"), contentType: response.headers.get("content-type"),
    etag: response.headers.get("etag"), responseBytes: htmlBytes, headers: parsed.headers, paginationUrls: [] };
}

export const pingtungAdapter: SourceAdapter = {
  id: "pingtung-html", parserVersion: PINGTUNG_PARSER_VERSION, fetch: fetchPingtung,
  parse: (body) => ({ ...parsePingtungHtml(body), paginationUrls: [], pageCount: 1, sourceLastModifiedRaw: null }),
  normalize: normalizeObservation,
};
