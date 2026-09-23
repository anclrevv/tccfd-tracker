import type { AppConfig } from "../config";
import { parseCaselistPage, ParserStructureError } from "./parser";
import type { RawCaseObservation } from "./types";
import { parseSafePaginationUrl } from "./pagination";

const USER_AGENT = "TCFD-Tracker/0.1 (public-safety open-data monitor; respectful 1-minute polling)";

export class SourceFetchError extends Error {
  override readonly name = "SourceFetchError";
  constructor(
    message: string,
    readonly httpStatus: number | null = null,
    readonly kind: "NETWORK" | "HTTP" | "CONTENT_TYPE" | "SIZE" | "PAGINATION" = "NETWORK",
  ) {
    super(message);
  }
}

export type SourceFetchConfig = Pick<
  AppConfig,
  "sourceUrl" | "crawlMaxPages" | "crawlTimeoutMs" | "crawlMaxHtmlBytes"
>;

export interface FetchCaselistResult {
  observations: RawCaseObservation[];
  pageCount: number;
  sourcePageCount: number;
  listingComplete: boolean;
  httpStatus: number;
  sourceLastModifiedRaw: string | null;
  responseLastModified: string | null;
  contentType: string | null;
  etag: string | null;
  htmlBytes: number;
  headers: string[];
  paginationUrls: string[];
}

async function readBoundedHtml(response: Response, maxBytes: number): Promise<{ html: string; bytes: number }> {
  const declaredLength = Number.parseInt(response.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel();
    throw new SourceFetchError(`Source HTML exceeds ${maxBytes} bytes`, response.status, "SIZE");
  }
  if (!response.body) throw new SourceFetchError("Source response has no body", response.status);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let html = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel("HTML size limit exceeded");
        throw new SourceFetchError(`Source HTML exceeds ${maxBytes} bytes`, response.status, "SIZE");
      }
      html += decoder.decode(value, { stream: true });
    }
    html += decoder.decode();
    return { html, bytes };
  } finally {
    reader.releaseLock();
  }
}

async function fetchPage(
  url: string,
  config: SourceFetchConfig,
): Promise<{ response: Response; html: string; htmlBytes: number }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort("source timeout"), config.crawlTimeoutMs);
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": USER_AGENT,
      },
      redirect: "follow",
      signal: controller.signal,
    });
    if (!response.ok) throw new SourceFetchError(`Source returned HTTP ${response.status}`, response.status, "HTTP");
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (!contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
      throw new SourceFetchError(
        `Unexpected source content type: ${contentType || "missing"}`,
        response.status,
        "CONTENT_TYPE",
      );
    }
    const body = await readBoundedHtml(response, config.crawlMaxHtmlBytes);
    return { response, html: body.html, htmlBytes: body.bytes };
  } catch (error) {
    if (error instanceof SourceFetchError || error instanceof ParserStructureError) throw error;
    const message = error instanceof Error ? error.message : "Unknown source fetch error";
    throw new SourceFetchError(message);
  } finally {
    clearTimeout(timeout);
  }
}

function safePage(candidate: string, sourceUrl: string): { url: string; number: number } | null {
  // Only allow an explicitly observed page component to vary. A different filter
  // could look complete while silently hiding cases from reconciliation.
  return parseSafePaginationUrl(candidate, sourceUrl);
}

export async function fetchCaselist(config: SourceFetchConfig): Promise<FetchCaselistResult> {
  // The source has only been verified as a one-based listing beginning at page 1.
  // Do not synthesize missing URLs or treat a partial crawl as complete.
  const visited = new Set<number>();
  const queue = [{ url: config.sourceUrl, number: 1 }];
  let declaredPageCount = 1;
  const observations: RawCaseObservation[] = [];
  let firstHttpStatus = 0;
  let sourceLastModifiedRaw: string | null = null;
  let responseLastModified: string | null = null;
  let contentType: string | null = null;
  let etag: string | null = null;
  let htmlBytes = 0;
  let headers: string[] = [];
  const paginationUrls = new Set<string>();

  while (queue.length > 0 && visited.size < config.crawlMaxPages) {
    const next = queue.shift();
    if (!next || visited.has(next.number)) continue;
    visited.add(next.number);

    const { response, html, htmlBytes: pageHtmlBytes } = await fetchPage(next.url, config);
    htmlBytes += pageHtmlBytes;
    const page = parseCaselistPage(html, config.sourceUrl);
    declaredPageCount = Math.max(declaredPageCount, page.pageCount);
    if (firstHttpStatus === 0) {
      firstHttpStatus = response.status;
      responseLastModified = response.headers.get("last-modified");
      contentType = response.headers.get("content-type");
      etag = response.headers.get("etag");
      headers = page.headers;
    }
    sourceLastModifiedRaw ??= page.sourceLastModifiedRaw;
    observations.push(...page.observations);

    for (const candidate of page.paginationUrls) {
      paginationUrls.add(candidate);
      const safe = safePage(candidate, config.sourceUrl);
      if (!safe) {
        throw new SourceFetchError("Source contains unsupported or unsafe pagination", response.status, "PAGINATION");
      }
      // Page 1 tells us how many pages the source currently exposes. Keep
      // validating every observed URL, but never enqueue work beyond the
      // configured CPU/subrequest budget.
      if (
        safe.number <= config.crawlMaxPages &&
        !visited.has(safe.number) &&
        !queue.some((queued) => queued.number === safe.number)
      ) queue.push(safe);
    }
  }

  const requiredPageCount = Math.min(declaredPageCount, config.crawlMaxPages);
  for (let page = 1; page <= requiredPageCount; page++) {
    if (!visited.has(page)) {
      throw new SourceFetchError(
        `Incomplete bounded source pagination: page ${page} of ${requiredPageCount} was not reachable`,
        firstHttpStatus,
        "PAGINATION",
      );
    }
  }

  return {
    observations,
    pageCount: visited.size,
    sourcePageCount: declaredPageCount,
    listingComplete: declaredPageCount <= config.crawlMaxPages,
    httpStatus: firstHttpStatus,
    sourceLastModifiedRaw,
    responseLastModified,
    contentType,
    etag,
    htmlBytes,
    headers,
    paginationUrls: [...paginationUrls],
  };
}
