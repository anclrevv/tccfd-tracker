import { createHash, createHmac, randomUUID } from "node:crypto";
import { canonicalSignature, COLLECTOR_OBSERVATION_PATH, COLLECTOR_STATUS_PATH } from "../../src/collector/protocol.ts";
import type { CollectorConfig } from "./config.ts";
import type { FetchedSource } from "./fetch-source.ts";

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

async function submit(config: CollectorConfig, path: string, payload: object, fetcher: typeof fetch = fetch): Promise<void> {
  if (!config.ingestBaseUrl) throw new Error("INGEST_BASE_URL is required");
  const body = JSON.stringify(payload);
  const url = new URL(path, config.ingestBaseUrl);
  const response = await fetcher(url, { method: "POST", body, headers: signedHeaders(config, path, body),
    signal: AbortSignal.timeout(10_000), redirect: "error" });
  if (!response.ok) throw new Error(`COLLECTOR_INGEST_HTTP_${response.status}`);
  await response.body?.cancel();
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
