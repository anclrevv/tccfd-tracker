import { fetchHtmlPage } from "../../crawler/fetch";
import { normalizeObservation, normalizeWhitespace } from "../../crawler/normalize";
import { ParserStructureError } from "../../crawler/parser";
import type { RawCaseObservation } from "../../crawler/types";
import type { SourceAdapter, SourceDefinition, SourceFetchResult } from "../types";

export const TAOYUAN_PARSER_VERSION = "taoyuan-table-classic@0.1.0";
export const TAOYUAN_HEADERS = ["發生時間", "案類", "案別", "發生地點", "派遣分隊", "案件狀態"] as const;
const TAOYUAN_HEADERS_WITH_UPDATE = [...TAOYUAN_HEADERS, "更新時間"] as const;
const EMPTY_MARKERS = ["目前無案件資料", "目前無資料", "查無資料"];

function classList(openingTag: string): string[] {
  const raw = /\bclass\s*=\s*["']([^"']*)["']/iu.exec(openingTag)?.[1] ?? "";
  return raw.split(/\s+/u).filter(Boolean);
}

function balancedDiv(html: string, start: number): string {
  const tags = /<\/?div\b[^>]*>/giu;
  tags.lastIndex = start;
  let depth = 0;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    if (match.index === start && match[0].startsWith("</")) throw new ParserStructureError("Expected an opening div");
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return html.slice(start, tags.lastIndex);
  }
  throw new ParserStructureError("Unclosed Taoyuan div");
}

function divsWithClasses(html: string, required: readonly string[]): string[] {
  const result: string[] = [];
  const tags = /<div\b[^>]*>/giu;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    const classes = classList(match[0]);
    if (!required.every((value) => classes.includes(value))) continue;
    result.push(balancedDiv(html, match.index));
  }
  return result;
}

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

function cellValue(cell: string): string {
  return text(cell.replace(/<span\b[^>]*\bclass\s*=\s*["'][^"']*\btitle\b[^"']*["'][^>]*>[\s\S]*?<\/span>/giu, ""));
}

function firstDate(cell: string): string | null {
  return /<date\b[^>]*>([\s\S]*?)<\/date>/iu.exec(cell)?.[1] ? text(/<date\b[^>]*>([\s\S]*?)<\/date>/iu.exec(cell)![1]!) : null;
}

/** The current official zero-row DOM has not been observed. */
export function isVerifiedTaoyuanEmpty(_html: string): boolean {
  return false;
}

function verifyObservedSinglePagePagination(document: string): void {
  const pagination = divsWithClasses(document, ["pagination-area"]);
  if (pagination.length !== 1) {
    throw new ParserStructureError(`Taoyuan expected one pagination container; found ${pagination.length}`);
  }
  const pageNumbers = [...pagination[0]!.matchAll(/\btitle\s*=\s*["']第(\d+)頁["']/giu)]
    .map((match) => Number.parseInt(match[1]!, 10));
  const hrefs = [...pagination[0]!.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>/giu)]
    .map((match) => match[1]!.trim());
  if (pageNumbers.length !== 1 || pageNumbers[0] !== 1 || hrefs.some((href) => href !== "#")) {
    throw new ParserStructureError("Taoyuan pagination exposes more than the observed inert single-page listing");
  }
}

export function parseTaoyuanHtml(html: string): { observations: RawCaseObservation[]; headers: string[]; validEmpty: boolean } {
  // The source keeps historical sample rows in HTML comments. They are not
  // part of the official listing and must never become observations.
  const document = html.replace(/<!--[\s\S]*?-->/gu, "");
  verifyObservedSinglePagePagination(document);
  const tables = divsWithClasses(document, ["table-content", "table-classic", "has-state"]);
  if (tables.length !== 1) throw new ParserStructureError(`Taoyuan expected one live table container; found ${tables.length}`);
  const rows = divsWithClasses(tables[0]!, ["tr"]);
  if (rows.length < 1) throw new ParserStructureError("Taoyuan table has no header row");
  const headers = divsWithClasses(rows[0]!, ["th"]).map(text);
  const knownHeaderVariant = [TAOYUAN_HEADERS, TAOYUAN_HEADERS_WITH_UPDATE]
    .some((variant) => headers.length === variant.length && headers.every((header, index) => header === variant[index]));
  if (!knownHeaderVariant) {
    throw new ParserStructureError(`Unexpected Taoyuan headers: ${JSON.stringify(headers)}`);
  }
  const dataRows = rows.slice(1);
  const validEmpty = dataRows.length === 0 && EMPTY_MARKERS.some((marker) => text(tables[0]!).includes(marker));
  if (!dataRows.length && !validEmpty) throw new ParserStructureError("Taoyuan zero rows without a recognized empty marker");
  const observations = validEmpty ? [] : dataRows.map((row, index) => {
    const cells = divsWithClasses(row, ["td"]);
    if (cells.length !== headers.length) throw new ParserStructureError(`Taoyuan row ${index + 1} has ${cells.length} cells`);
    const acceptedAtMinute = firstDate(cells[0]!);
    const [, caseClassRaw, caseTypeRaw, locationRaw, dispatchUnitsRaw, rawStatus] = cells.map(cellValue);
    if (!acceptedAtMinute || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u.test(acceptedAtMinute) || !caseClassRaw || !locationRaw) {
      throw new ParserStructureError(`Taoyuan row ${index + 1} lacks identity fields`);
    }
    return { acceptedAtRaw: `${acceptedAtMinute}:00`, caseClassRaw, caseTypeRaw: caseTypeRaw ?? "", locationRaw,
      dispatchUnitsRaw: dispatchUnitsRaw ?? "", rawStatus: rawStatus ?? "", sourceCaseId: null };
  });
  return { observations, headers, validEmpty };
}

async function fetchTaoyuan(source: SourceDefinition): Promise<SourceFetchResult> {
  const { response, html, htmlBytes } = await fetchHtmlPage(source.sourceUrl, {
    sourceUrl: source.sourceUrl, crawlMaxPages: 1, crawlTimeoutMs: source.crawl.timeoutMs, crawlMaxHtmlBytes: source.crawl.maxResponseBytes,
  });
  const parsed = parseTaoyuanHtml(html);
  if (parsed.validEmpty && !isVerifiedTaoyuanEmpty(html)) {
    throw new ParserStructureError("Taoyuan zero-row listing has no verified official empty contract");
  }
  return { observations: parsed.observations, pageCount: 1, sourcePageCount: 1, listingComplete: true, httpStatus: response.status,
    sourceLastModifiedRaw: null, responseLastModified: response.headers.get("last-modified"), contentType: response.headers.get("content-type"),
    etag: response.headers.get("etag"), responseBytes: htmlBytes, headers: parsed.headers, paginationUrls: [] };
}

export const taoyuanAdapter: SourceAdapter = {
  id: "taoyuan-html", parserVersion: TAOYUAN_PARSER_VERSION, fetch: fetchTaoyuan,
  // Collector observations bypass `fetchTaoyuan`, so the signed-ingest path
  // must enforce the same zero-row gate. A syntactically plausible empty page
  // is not evidence of an official empty listing until its live contract has
  // been verified; accepting it here would reconcile active cases away.
  parse: (body) => {
    const parsed = parseTaoyuanHtml(body);
    if (parsed.validEmpty && !isVerifiedTaoyuanEmpty(body)) {
      throw new ParserStructureError("Taoyuan zero-row listing has no verified official empty contract");
    }
    return { ...parsed, paginationUrls: [], pageCount: 1, sourceLastModifiedRaw: null };
  },
  normalize: normalizeObservation,
};
