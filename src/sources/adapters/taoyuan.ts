import { normalizeObservation } from "../../crawler/normalize";
import type { SourceAdapter, SourceDefinition, SourceFetchResult } from "../types";
import {
  fetchTaoyuanSnapshot, isVerifiedTaoyuanEmpty, parseTaoyuanHtml, parseTaoyuanPageHtml,
  parseTaoyuanSnapshotBody, TAOYUAN_BUNDLE_FORMAT, TAOYUAN_BUNDLE_MEDIA_TYPE,
  TAOYUAN_HEADERS, TAOYUAN_PARSER_VERSION,
} from "./taoyuan-contract";

export {
  fetchTaoyuanSnapshot, isVerifiedTaoyuanEmpty, parseTaoyuanHtml, parseTaoyuanPageHtml,
  parseTaoyuanSnapshotBody, TAOYUAN_BUNDLE_FORMAT, TAOYUAN_BUNDLE_MEDIA_TYPE,
  TAOYUAN_HEADERS, TAOYUAN_PARSER_VERSION,
};

async function fetchTaoyuan(source: SourceDefinition): Promise<SourceFetchResult> {
  const fetched = await fetchTaoyuanSnapshot(source);
  return { observations: fetched.parsed.observations, pageCount: fetched.parsed.pageCount,
    sourcePageCount: fetched.parsed.pageCount, listingComplete: true, httpStatus: fetched.httpStatus,
    sourceLastModifiedRaw: fetched.parsed.sourceLastModifiedRaw, responseLastModified: null,
    contentType: fetched.contentType, etag: null, responseBytes: fetched.bodyBytes,
    headers: fetched.parsed.headers, paginationUrls: fetched.parsed.paginationUrls };
}

export const taoyuanAdapter: SourceAdapter = {
  id: "taoyuan-html", parserVersion: TAOYUAN_PARSER_VERSION, fetch: fetchTaoyuan,
  parse: (body, source) => parseTaoyuanSnapshotBody(body, source),
  normalize: normalizeObservation,
};
