import { normalizeObservation } from "../../crawler/normalize";
import { SourceFetchError } from "../../crawler/fetch";
import { ParserStructureError } from "../../crawler/parser";
import type { CaseObservation, ParsedCaselistPage, RawCaseObservation } from "../../crawler/types";
import type { SourceAdapter, SourceDefinition, SourceFetchResult } from "../types";

export const TAIPEI_PARSER_VERSION = "taipei-json@0.1.0";
export const TAIPEI_API_URL = "https://service119.tfd.gov.tw/service119/citizenCase/caseList";
const MAX_ROWS = 200;
const ALLOWED_ROW_KEYS = new Set([
  "inTime", "dpKdid", "csKindName", "csCodeName", "caseStatus", "csPlaceFuzzy",
  "fuzzyAble", "fuzzyX", "fuzzyY", "csPlace", "csX", "csY",
]);

type TaipeiRow = {
  inTime: string; dpKdid: string; csKindName: string; csCodeName: string;
  caseStatus: string; csPlaceFuzzy: string; fuzzyAble: string; fuzzyX: number; fuzzyY: number;
  csPlace?: string; csX?: number; csY?: number;
};

function fail(message: string): never { throw new ParserStructureError(`Taipei JSON: ${message}`); }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(row: Record<string, unknown>, key: string, allowEmpty = false): string {
  if (typeof row[key] !== "string" || (!allowEmpty && row[key].trim() === "")) fail(`row field ${key} is invalid`);
  return row[key] as string;
}

function numberField(row: Record<string, unknown>, key: string): number {
  if (typeof row[key] !== "number" || !Number.isFinite(row[key])) fail(`row field ${key} is invalid`);
  return row[key] as number;
}

function parseRow(value: unknown, index: number): TaipeiRow {
  if (!isRecord(value)) fail(`row ${index + 1} is not an object`);
  for (const key of Object.keys(value)) if (!ALLOWED_ROW_KEYS.has(key)) fail(`row ${index + 1} has unknown field ${key}`);
  const row: TaipeiRow = {
    inTime: stringField(value, "inTime"), dpKdid: stringField(value, "dpKdid"),
    csKindName: stringField(value, "csKindName"), csCodeName: stringField(value, "csCodeName", true),
    caseStatus: stringField(value, "caseStatus"), csPlaceFuzzy: stringField(value, "csPlaceFuzzy"),
    fuzzyAble: stringField(value, "fuzzyAble"), fuzzyX: numberField(value, "fuzzyX"), fuzzyY: numberField(value, "fuzzyY"),
  };
  for (const key of ["csPlace"] as const) if (key in value) row[key] = stringField(value, key, true);
  for (const key of ["csX", "csY"] as const) if (key in value) row[key] = numberField(value, key);
  return row;
}

function rawObservation(row: TaipeiRow): RawCaseObservation {
  return {
    acceptedAtRaw: row.inTime,
    caseClassRaw: row.csKindName,
    caseTypeRaw: row.csCodeName,
    locationRaw: row.csPlaceFuzzy,
    // dpKdid is an official category field, not a verified dispatch-unit or case ID.
    dispatchUnitsRaw: "",
    rawStatus: row.caseStatus,
    sourceCaseId: null,
  };
}

export function parseTaipeiJson(body: string, _source?: SourceDefinition): ParsedCaselistPage {
  let value: unknown;
  try { value = JSON.parse(body); } catch { fail("response is not valid JSON"); }
  if (!isRecord(value) || Object.keys(value).some((key) => key !== "total" && key !== "rows")) {
    fail("top-level contract must contain only total and rows");
  }
  if (!Number.isSafeInteger(value.total) || (value.total as number) < 0) fail("total is invalid");
  if (!Array.isArray(value.rows) || value.rows.length > MAX_ROWS) fail("rows is invalid or exceeds the 200-row limit");
  if (value.total !== value.rows.length) fail("total does not equal rows.length");
  if (value.rows.length === 0) fail("zero rows have no verified official empty contract");
  const rows = value.rows.map(parseRow);
  return {
    observations: rows.map(rawObservation), headers: ["inTime", "dpKdid", "csKindName", "csCodeName", "caseStatus", "csPlaceFuzzy", "fuzzyAble", "fuzzyX", "fuzzyY"],
    paginationUrls: [], pageCount: 1, sourceLastModifiedRaw: null,
  };
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<{ body: string; bytes: number }> {
  const declared = Number.parseInt(response.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declared) && declared > maxBytes) { await response.body?.cancel(); throw new SourceFetchError("Taipei JSON response exceeds size limit", response.status, "SIZE"); }
  const body = await response.text();
  const bytes = new TextEncoder().encode(body).byteLength;
  if (bytes > maxBytes) throw new SourceFetchError("Taipei JSON response exceeds size limit", response.status, "SIZE");
  return { body, bytes };
}

async function fetchTaipei(source: SourceDefinition): Promise<SourceFetchResult> {
  const target = new URL(source.fetchUrl);
  if (target.protocol !== "https:" || target.origin !== new URL(TAIPEI_API_URL).origin || target.href !== TAIPEI_API_URL) {
    throw new ParserStructureError("Taipei API URL is not the verified official endpoint");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort("Taipei source timeout"), source.crawl.timeoutMs);
  try {
    const response = await fetch(target, {
      method: "POST", redirect: "error", signal: controller.signal,
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
      body: new URLSearchParams({ t: String(Math.random()) }).toString(),
    });
    if (!response.ok) throw new SourceFetchError(`Taipei source returned HTTP ${response.status}`, response.status, "HTTP");
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (!contentType.includes("application/json")) throw new SourceFetchError(`Taipei source content type is ${contentType || "missing"}`, response.status, "CONTENT_TYPE");
    const bounded = await readBoundedJson(response, source.crawl.maxResponseBytes);
    const parsed = parseTaipeiJson(bounded.body, source);
    return { observations: parsed.observations, pageCount: 1, sourcePageCount: 1, listingComplete: true,
      httpStatus: response.status, sourceLastModifiedRaw: null, responseLastModified: response.headers.get("last-modified"),
      contentType, etag: response.headers.get("etag"), responseBytes: bounded.bytes, headers: parsed.headers, paginationUrls: [] };
  } catch (error) {
    if (error instanceof ParserStructureError || error instanceof SourceFetchError) throw error;
    throw new SourceFetchError(error instanceof Error ? error.message : "Taipei source request failed");
  } finally { clearTimeout(timeout); }
}

export class TaipeiIdentityAmbiguityError extends Error {
  override readonly name = "TaipeiIdentityAmbiguityError";
}

/** Conservative guard: C4-equivalent rows cannot enter reconciliation. */
export function validateTaipeiIdentity(observations: readonly CaseObservation[], _source: SourceDefinition): void {
  const groups = new Map<string, number>();
  for (const observation of observations) {
    const key = [observation.acceptedAt, observation.caseClass, observation.caseType ?? "", observation.locationNormalized].join("|");
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  if ([...groups.values()].some((count) => count > 1)) {
    throw new TaipeiIdentityAmbiguityError("Taipei snapshot contains C4-equivalent rows; history remains unresolved");
  }
}

export const taipeiAdapter: SourceAdapter = {
  id: "taipei-json", parserVersion: TAIPEI_PARSER_VERSION, fetch: fetchTaipei,
  parse: parseTaipeiJson, normalize: normalizeObservation, validateIdentity: validateTaipeiIdentity,
};
