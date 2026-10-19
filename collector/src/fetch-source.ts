import { createHash } from "node:crypto";
import { collectorSource } from "./config.ts";
import { fetchTaoyuanSnapshot } from "../../src/sources/adapters/taoyuan-contract.ts";

const MAX_REDIRECTS = 3;

export interface FetchedSource {
  sourceId: string;
  fetchedAt: string;
  httpStatus: number;
  contentType: string;
  finalUrl: string;
  body: string;
  bodySha256: string;
  bodyBytes: number;
  durationMs: number;
}

export async function fetchCollectorSource(sourceId: string, fetcher: typeof fetch = fetch): Promise<FetchedSource> {
  const source = collectorSource(sourceId);
  if (sourceId === "taoyuan-fire") {
    const result = await fetchTaoyuanSnapshot(source, fetcher);
    return { sourceId, fetchedAt: result.fetchedAt, httpStatus: result.httpStatus,
      contentType: result.contentType, finalUrl: result.finalUrl, body: result.body,
      bodySha256: result.bodySha256, bodyBytes: result.bodyBytes, durationMs: result.durationMs };
  }
  const approved = new URL(source.fetchUrl);
  const started = Date.now();
  if (sourceId === "taipei-fire") {
    const response = await fetcher(approved, { method: "POST", redirect: "error",
      signal: AbortSignal.timeout(source.crawl.timeoutMs),
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
      body: new URLSearchParams({ t: String(Math.random()) }).toString() });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP_${response.status}`); }
    const contentType = response.headers.get("content-type") ?? "";
    if (!source.allowedContentTypes.some((allowed) => contentType.toLowerCase().includes(allowed))) {
      await response.body?.cancel(); throw new Error("CONTENT_TYPE");
    }
    if (Number(response.headers.get("content-length")) > source.crawl.maxResponseBytes) {
      await response.body?.cancel(); throw new Error("BODY_SIZE");
    }
    if (!response.body) throw new Error("EMPTY_BODY");
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        bytes += value.byteLength;
        if (bytes > source.crawl.maxResponseBytes) { await reader.cancel(); throw new Error("BODY_SIZE"); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bodyBytes = Buffer.concat(chunks);
    return { sourceId, fetchedAt: new Date().toISOString(), httpStatus: response.status, contentType,
      finalUrl: approved.href, body: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bodyBytes),
      bodySha256: createHash("sha256").update(bodyBytes).digest("hex"), bodyBytes: bytes, durationMs: Date.now() - started };
  }
  let current = approved;
  const signal = AbortSignal.timeout(source.crawl.timeoutMs);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const response = await fetcher(current, { method: "GET", redirect: "manual", signal,
      headers: { Accept: "text/html,application/xhtml+xml", "User-Agent": "TCFD-Collector/0.1 (public safety open data)" } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location || redirects === MAX_REDIRECTS) throw new Error("REDIRECT_LIMIT");
      const next = new URL(location, current);
      if (next.protocol !== "https:" || next.origin !== approved.origin) throw new Error("REDIRECT_ORIGIN");
      await response.body?.cancel();
      current = next;
      continue;
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP_${response.status}`); }
    const contentType = response.headers.get("content-type") ?? "";
    if (!source.allowedContentTypes.some((allowed) => contentType.toLowerCase().includes(allowed))) throw new Error("CONTENT_TYPE");
    const maxBytes = source.crawl.maxResponseBytes;
    if (Number(response.headers.get("content-length")) > maxBytes) throw new Error("BODY_SIZE");
    if (!response.body) throw new Error("EMPTY_BODY");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) { await reader.cancel(); throw new Error("BODY_SIZE"); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bodyBytes = Buffer.concat(chunks);
    return { sourceId, fetchedAt: new Date().toISOString(), httpStatus: response.status, contentType,
      finalUrl: current.href, body: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bodyBytes),
      bodySha256: createHash("sha256").update(bodyBytes).digest("hex"),
      bodyBytes: bytes, durationMs: Date.now() - started };
  }
  throw new Error("REDIRECT_LIMIT");
}
