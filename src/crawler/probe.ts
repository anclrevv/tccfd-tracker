import { sha256 } from "./identity";
import { normalizeObservation } from "./normalize";
import { PARSER_VERSION, ParserStructureError } from "./parser";
import { fetchCaselist, SourceFetchError, type SourceFetchConfig } from "./fetch";
import type { SourceDefinition } from "../sources/registry";
import { sourceAdapter } from "../sources/adapters";

export interface SourceProbeReport {
  source_id?: string;
  adapter_id?: string;
  fetched_at: string;
  http_status: number;
  response_headers: {
    content_type: string | null;
    etag: string | null;
    last_modified: string | null;
  };
  html_byte_size: number;
  page_count: number;
  source_page_count: number;
  listing_complete: boolean;
  row_count: number;
  ems_count: number;
  earliest_accepted_at: string | null;
  latest_accepted_at: string | null;
  headers: string[];
  pagination_links: string[];
  status_vocabulary: string[];
  structure_fingerprint: string;
  parser_version: string;
}

function reportFromFetch(
  fetched: Awaited<ReturnType<ReturnType<typeof sourceAdapter>["fetch"]>>,
  normalize: (raw: typeof fetched.observations[number]) => ReturnType<ReturnType<typeof sourceAdapter>["normalize"]>,
  parserVersion: string,
  now: Date,
  structure: string,
  source?: SourceDefinition,
): Promise<SourceProbeReport> {
  const normalized = fetched.observations.map((observation, index) => {
    try { return normalize(observation); }
    catch { throw new ParserStructureError(`Source observation ${index + 1} failed normalization`); }
  });
  const acceptedTimes = normalized.map((observation) => observation.acceptedAt).sort();
  return sha256(JSON.stringify({ structure, headers: fetched.headers, fieldCount: fetched.headers.length })).then((fingerprint) => ({
    ...(source ? { source_id: source.id, adapter_id: source.adapterId } : {}),
    fetched_at: now.toISOString(), http_status: fetched.httpStatus,
    response_headers: { content_type: fetched.contentType, etag: fetched.etag, last_modified: fetched.responseLastModified },
    html_byte_size: fetched.responseBytes, page_count: fetched.pageCount,
    source_page_count: fetched.sourcePageCount, listing_complete: fetched.listingComplete,
    row_count: normalized.length, ems_count: normalized.filter((item) => item.caseClass === "緊急救護").length,
    earliest_accepted_at: acceptedTimes.at(0) ?? null, latest_accepted_at: acceptedTimes.at(-1) ?? null,
    headers: fetched.headers, pagination_links: fetched.paginationUrls,
    status_vocabulary: [...new Set(normalized.map((item) => item.rawStatus))].sort(),
    structure_fingerprint: fingerprint, parser_version: parserVersion,
  }));
}

export async function probeRegisteredSource(source: SourceDefinition, now = new Date()): Promise<SourceProbeReport> {
  const adapter = sourceAdapter(source);
  const fetched = await adapter.fetch(source);
  return reportFromFetch(fetched, (raw) => adapter.normalize(raw, source), adapter.parserVersion, now, adapter.id, source);
}

export type SourceProbeErrorKind = "NETWORK" | "HTTP" | "CONTENT_TYPE" | "SIZE" | "PAGINATION" | "REDIRECT" | "PARSER" | "UNKNOWN";

export function classifySourceProbeError(error: unknown): SourceProbeErrorKind {
  if (error instanceof ParserStructureError) return "PARSER";
  if (error instanceof SourceFetchError) return error.kind;
  return "UNKNOWN";
}

export async function probeSource(
  config: SourceFetchConfig,
  now = new Date(),
): Promise<SourceProbeReport> {
  const fetched = await fetchCaselist(config);
  return reportFromFetch(
    { ...fetched, responseBytes: fetched.htmlBytes },
    normalizeObservation,
    PARSER_VERSION,
    now,
    "ul.list.rwd-table > li > span.list_word",
  );
}
