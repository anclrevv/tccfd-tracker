import { fetchHtmlPage } from "../../crawler/fetch";
import { normalizeObservation, normalizeWhitespace } from "../../crawler/normalize";
import { ParserStructureError } from "../../crawler/parser";
import type { RawCaseObservation } from "../../crawler/types";
import type { SourceAdapter, SourceDefinition, SourceFetchResult } from "../types";

export const DTS_PARSER_VERSION = "dts@1.0.0";

type Field = "sequence" | "officialNumber" | "acceptedAt" | "caseClass" | "caseType" | "location" | "units" | "status";
interface DtsSchema { headers: readonly string[]; fields: readonly Field[] }

const DTS_SCHEMAS: Readonly<Record<string, DtsSchema>> = {
  "keelung-fire": { headers: ["序號", "受理時間", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"], fields: ["sequence", "acceptedAt", "caseClass", "caseType", "location", "units", "status"] },
  "hsinchu-city-fire": { headers: ["序號", "受理時間", "案類", "發生地點", "派遣分隊", "執行狀況"], fields: ["sequence", "acceptedAt", "caseClass", "location", "units", "status"] },
  "miaoli-fire": { headers: ["序號", "受理時間", "案類", "發生地點", "派遣分隊", "執行狀況"], fields: ["sequence", "acceptedAt", "caseClass", "location", "units", "status"] },
  "yunlin-fire": { headers: ["序號", "受理時間", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"], fields: ["sequence", "acceptedAt", "caseClass", "caseType", "location", "units", "status"] },
  "tainan-fire": { headers: ["序號", "編號", "受理時間", "案類", "發生地點", "派遣分隊", "執行狀況"], fields: ["sequence", "officialNumber", "acceptedAt", "caseClass", "location", "units", "status"] },
  // Kaohsiung renders 序 and 號 on separate lines; text extraction safely
  // preserves that structural whitespace rather than weakening all guards.
  "kaohsiung-fire": { headers: ["序 號", "受理時間", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"], fields: ["sequence", "acceptedAt", "caseClass", "caseType", "location", "units", "status"] },
  "yilan-fire": { headers: ["序號", "受理時間", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"], fields: ["sequence", "acceptedAt", "caseClass", "caseType", "location", "units", "status"] },
  "taitung-fire": { headers: ["序號", "受理時間", "案類", "發生地點", "派遣分隊", "執行狀況"], fields: ["sequence", "acceptedAt", "caseClass", "location", "units", "status"] },
  // The HTTP transport is explicitly allowed only for this source. The empty
  // listing contract remains unverified and is rejected by fetchDts.
  "penghu-fire": { headers: ["序號", "受理時間", "案類", "發生地點", "派遣分隊", "執行狀況"], fields: ["sequence", "acceptedAt", "caseClass", "location", "units", "status"] },
};

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: "\"" };
function decode(value: string): string {
  return value.replace(/&(#(?:x[0-9a-f]+|\d+)|[a-z][a-z0-9]+);/giu, (entity, body: string) => {
    if (!body.startsWith("#")) return ENTITIES[body.toLowerCase()] ?? entity;
    const hex = body[1]?.toLowerCase() === "x";
    const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "�";
  });
}

function text(cell: string): string {
  return normalizeWhitespace(decode(cell.replace(/<[^>]*>/gu, " ")));
}

function oneTable(html: string): string {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/gu, "");
  const tables = [...withoutComments.matchAll(/<table\b[^>]*\bid\s*=\s*["']dataTable["'][^>]*>[\s\S]*?<\/table>/giu)];
  if (tables.length !== 1) throw new ParserStructureError(`DTS expected exactly one #dataTable; found ${tables.length}`);
  return tables[0]![0];
}

export function parseDtsHtml(html: string, source: SourceDefinition): { observations: RawCaseObservation[]; headers: string[] } {
  let schema = DTS_SCHEMAS[source.id];
  if (!schema) throw new ParserStructureError(`No DTS schema registered for ${source.id}`);
  const rows = [...oneTable(html).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)].map((match) => match[1]!);
  if (rows.length < 1) throw new ParserStructureError("DTS table has no header row");
  const headers = [...rows[0]!.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/giu)].map((match) => text(match[1]!));
  // Penghu has been observed with both six and seven columns. Accept the
  // seven-column form only when its complete header matches exactly.
  if (source.id === "penghu-fire" && headers.length === 7 &&
      headers.every((header, index) => header === DTS_SCHEMAS["yunlin-fire"]!.headers[index])) {
    schema = DTS_SCHEMAS["yunlin-fire"]!;
  }
  // Tainan's official table was observed with an additional empty column
  // between case class and location. Only accept it while every cell is empty.
  const tainanBlankColumn = source.id === "tainan-fire" && headers.length === 8 && headers[4] === "" &&
    headers.filter((_, index) => index !== 4).every((header, index) => header === schema.headers[index]);
  if (!tainanBlankColumn && (headers.length !== schema.headers.length || headers.some((header, index) => header !== schema.headers[index]))) {
    throw new ParserStructureError(`Unexpected DTS headers for ${source.id}: ${JSON.stringify(headers)}`);
  }
  const observations = rows.slice(1).map((row, index) => {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/giu)].map((match) => text(match[1]!));
    if (tainanBlankColumn) {
      if (cells.length !== 8 || cells[4] !== "") throw new ParserStructureError(`DTS row ${index + 1} has an unexpected Tainan column`);
      cells.splice(4, 1);
    }
    if (cells.length !== schema.fields.length) {
      throw new ParserStructureError(`DTS row ${index + 1} has ${cells.length} fields; expected ${schema.fields.length}`);
    }
    const values = Object.fromEntries(schema.fields.map((field, fieldIndex) => [field, cells[fieldIndex] ?? ""]));
    if (!values.acceptedAt || !values.caseClass || !values.location) {
      throw new ParserStructureError(`DTS row ${index + 1} is missing an identity-critical field`);
    }
    return {
      acceptedAtRaw: values.acceptedAt,
      caseClassRaw: values.caseClass,
      caseTypeRaw: values.caseType ?? "",
      locationRaw: values.location,
      dispatchUnitsRaw: values.units ?? "",
      rawStatus: values.status ?? "",
      // The short, time-derived display number observed in Tainan is not
      // documented as a stable globally unique official case identifier.
      sourceCaseId: null,
    };
  });
  if (source.id === "penghu-fire" && observations.length === 0) {
    throw new ParserStructureError("Penghu empty listing is not yet verified");
  }
  return { observations, headers };
}

async function fetchDts(source: SourceDefinition): Promise<SourceFetchResult> {
  const { response, html, htmlBytes } = await fetchHtmlPage(source.sourceUrl, {
    sourceUrl: source.sourceUrl, crawlMaxPages: 1,
    crawlTimeoutMs: source.crawl.timeoutMs, crawlMaxHtmlBytes: source.crawl.maxResponseBytes,
  });
  const parsed = parseDtsHtml(html, source);
  return {
    observations: parsed.observations, pageCount: 1, sourcePageCount: 1, listingComplete: true,
    httpStatus: response.status, sourceLastModifiedRaw: null,
    responseLastModified: response.headers.get("last-modified"), contentType: response.headers.get("content-type"),
    etag: response.headers.get("etag"), responseBytes: htmlBytes, headers: parsed.headers, paginationUrls: [],
  };
}

export const dtsAdapter: SourceAdapter = {
  id: "dts", parserVersion: DTS_PARSER_VERSION, fetch: fetchDts,
  parse: (body, source) => ({ ...parseDtsHtml(body, source), paginationUrls: [], pageCount: 1, sourceLastModifiedRaw: null }),
  normalize: normalizeObservation,
};
