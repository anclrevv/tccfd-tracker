import { createHash, createHmac, randomUUID } from "node:crypto";
import { canonicalSignature, COLLECTOR_OBSERVATION_PATH, COLLECTOR_STATUS_PATH } from "../../src/collector/protocol.ts";
import type { CollectorConfig } from "./config.ts";
import type { FetchedSource } from "./fetch-source.ts";

// Ingest responses are tiny acknowledgements.  Keep parsing bounded so a
// misbehaving endpoint cannot make the collector buffer an arbitrary body.
export const MAX_INGEST_RESPONSE_BYTES = 16 * 1024;
export const MAX_SUBMIT_ATTEMPTS = 2;

function signedHeaders(config: CollectorConfig, path: string, body: string): Record<string, string> {
  if (!config.secret) throw new Error("Collector secret is required");
  const timestamp = new Date().toISOString();
  const nonce = randomUUID();
  const hash = createHash("sha256").update(body).digest("hex");
  const signature = createHmac("sha256", Buffer.from(config.secret, "hex"))
    .update(canonicalSignature("POST", path, timestamp, nonce, hash)).digest("hex");
  return { "Content-Type": "application/json", "X-Collector-ID": config.collectorId,
    "X-Collector-Timestamp": timestamp, "X-Collector-Nonce": nonce,
    "X-Collector-Content-SHA256": hash, "X-Collector-Signature": signature };
}

async function readBoundedResponse(response: Response): Promise<unknown> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_INGEST_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new Error("COLLECTOR_INGEST_RESPONSE_TOO_LARGE");
  }
  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_INGEST_RESPONSE_BYTES) {
      throw new Error("COLLECTOR_INGEST_RESPONSE_TOO_LARGE");
    }
    return JSON.parse(text);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_INGEST_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("COLLECTOR_INGEST_RESPONSE_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
}

async function submitOnce(config: CollectorConfig, path: string, payload: object, fetcher: typeof fetch): Promise<void> {
  if (!config.ingestBaseUrl) throw new Error("INGEST_BASE_URL is required");
  const body = JSON.stringify(payload);
  const url = new URL(path, config.ingestBaseUrl);
  const response = await fetcher(url, { method: "POST", body, headers: signedHeaders(config, path, body),
    signal: AbortSignal.timeout(10_000), redirect: "error" });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`COLLECTOR_INGEST_HTTP_${response.status}`);
  }
  let acknowledgement: unknown;
  try { acknowledgement = await readBoundedResponse(response); }
  catch (error) { throw error instanceof SyntaxError ? new Error("COLLECTOR_INGEST_RESPONSE_MALFORMED") : error; }
  if (typeof acknowledgement !== "object" || acknowledgement === null ||
    (acknowledgement as { accepted?: unknown }).accepted !== true) {
    throw new Error("COLLECTOR_INGEST_NOT_ACCEPTED");
  }
}

async function submit(config: CollectorConfig, path: string, payload: object, fetcher: typeof fetch = fetch): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_SUBMIT_ATTEMPTS; attempt += 1) {
    try { await submitOnce(config, path, payload, fetcher); return; }
    catch (error) {
      lastError = error;
      const status = error instanceof Error ? /^COLLECTOR_INGEST_HTTP_(\d{3})$/u.exec(error.message)?.[1] : undefined;
      // Do not retry deterministic client/auth/schema/replay failures. Other
      // HTTP failures are retried only for 5xx; network and 2xx acknowledgement
      // failures remain bounded and safe for the idempotent ingest protocol.
      if (status && (Number(status) < 500 || Number(status) > 599)) break;
      if (attempt < MAX_SUBMIT_ATTEMPTS) await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("COLLECTOR_INGEST_FAILED");
}

export async function submitObservation(config: CollectorConfig, fetched: FetchedSource, fetcher: typeof fetch = fetch): Promise<void> {
  await submit(config, COLLECTOR_OBSERVATION_PATH, {
    protocol_version: 1, collector_id: config.collectorId, source_id: fetched.sourceId,
    fetched_at: fetched.fetchedAt, http_status: fetched.httpStatus, content_type: fetched.contentType,
    body_encoding: "utf-8", body: fetched.body, body_sha256: fetched.bodySha256,
    final_url: fetched.finalUrl, fetch_duration_ms: fetched.durationMs,
  }, fetcher);
}

export async function submitStatus(config: CollectorConfig, sourceId: string,
  kind: "HEARTBEAT" | "FETCH_FAILURE", errorKind?: string, fetcher: typeof fetch = fetch): Promise<void> {
  await submit(config, COLLECTOR_STATUS_PATH, { protocol_version: 1, collector_id: config.collectorId,
    source_id: sourceId, kind, observed_at: new Date().toISOString(),
    ...(errorKind ? { error_kind: errorKind } : {}) }, fetcher);
}
