import { sha256 } from "./identity";
import { normalizeObservation } from "./normalize";
import { PARSER_VERSION, ParserStructureError } from "./parser";
import { fetchCaselist, SourceFetchError, type SourceFetchConfig } from "./fetch";

export interface SourceProbeReport {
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

export type SourceProbeErrorKind = "NETWORK" | "HTTP" | "CONTENT_TYPE" | "SIZE" | "PAGINATION" | "PARSER" | "UNKNOWN";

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
  const normalized = fetched.observations.map((observation, index) => {
    try {
      return normalizeObservation(observation);
    } catch {
      // Avoid emitting source addresses or other raw row contents in probe errors.
      throw new ParserStructureError(`Source observation ${index + 1} failed normalization`);
    }
  });
  const acceptedTimes = normalized.map((observation) => observation.acceptedAt).sort();
  const statusVocabulary = [...new Set(normalized.map((observation) => observation.rawStatus))].sort();
  const structureMaterial = JSON.stringify({
    container: "ul.list.rwd-table",
    row: "li > span.list_word",
    headers: fetched.headers,
    fieldCount: fetched.headers.length,
  });

  return {
    fetched_at: now.toISOString(),
    http_status: fetched.httpStatus,
    response_headers: {
      content_type: fetched.contentType,
      etag: fetched.etag,
      last_modified: fetched.responseLastModified,
    },
    html_byte_size: fetched.htmlBytes,
    page_count: fetched.pageCount,
    source_page_count: fetched.sourcePageCount,
    listing_complete: fetched.listingComplete,
    row_count: normalized.length,
    ems_count: normalized.filter((observation) => observation.caseClass === "緊急救護").length,
    earliest_accepted_at: acceptedTimes.at(0) ?? null,
    latest_accepted_at: acceptedTimes.at(-1) ?? null,
    headers: fetched.headers,
    pagination_links: fetched.paginationUrls,
    status_vocabulary: statusVocabulary,
    structure_fingerprint: await sha256(structureMaterial),
    parser_version: PARSER_VERSION,
  };
}
