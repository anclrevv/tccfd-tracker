import { fetchCaselist } from "../../crawler/fetch";
import { normalizeObservation } from "../../crawler/normalize";
import { PARSER_VERSION } from "../../crawler/parser";
import type { SourceAdapter } from "../types";

export const taichungAdapter: SourceAdapter = {
  id: "taichung-list",
  parserVersion: `taichung-list@${PARSER_VERSION}`,
  async fetch(source) {
    const result = await fetchCaselist({
      sourceUrl: source.sourceUrl,
      crawlMaxPages: source.crawl.maxPages,
      crawlTimeoutMs: source.crawl.timeoutMs,
      crawlMaxHtmlBytes: source.crawl.maxResponseBytes,
    });
    return { ...result, responseBytes: result.htmlBytes };
  },
  normalize: normalizeObservation,
};
