import { networkErrorKind } from "../../src/collector/network-error.ts";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import {
  canonicalSignature, NWT_RESOURCE_INGEST_PATH, NWT_RESOURCE_PROTOCOL_VERSION,
} from "../../src/collector/protocol.ts";
import { NWT_RESOURCE_MAX_BYTES, NWT_RESOURCE_SOURCE_URL } from "../../src/resources/new-taipei.ts";

const MAX_AGE_MS = 5 * 60_000;

type Config = { collectorId: string; secret: string; ingestBaseUrl: string };

function config(env: NodeJS.ProcessEnv): Config {
  const collectorId = env.NWT_RESOURCE_COLLECTOR_ID ?? "";
  const secret = env.NWT_RESOURCE_COLLECTOR_SECRET ?? "";
  const ingestBaseUrl = env.NWT_RESOURCE_INGEST_BASE_URL ?? "";
  if (!/^[a-zA-Z0-9_-]{3,80}$/u.test(collectorId)) throw new Error("NWT_RESOURCE_COLLECTOR_ID is invalid");
  if (!/^[0-9a-f]{64,}$/iu.test(secret)) throw new Error("NWT_RESOURCE_COLLECTOR_SECRET must be at least 256-bit hex");
  const url = new URL(ingestBaseUrl);
  if (url.protocol !== "https:") throw new Error("NWT_RESOURCE_INGEST_BASE_URL must use HTTPS");
  return { collectorId, secret, ingestBaseUrl: url.toString() };
}

async function boundedBody(response: Response): Promise<string> {
  if (!response.body) throw new Error("NWT_RESOURCE_BODY_MISSING");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > NWT_RESOURCE_MAX_BYTES) { await reader.cancel(); throw new Error("NWT_RESOURCE_BODY_TOO_LARGE"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

async function sha256(value: string): Promise<string> {
  return createHash("sha256").update(value).digest("hex");
}

async function requestResource(fetcher: typeof fetch, stage: "UPSTREAM" | "INGEST", url: string | URL, init: RequestInit): Promise<Response> {
  try { return await fetcher(url, init); }
  catch (error) { throw new Error("NWT_RESOURCE_" + stage + "_" + networkErrorKind(error)); }
}

/** One bounded, verified HTTPS fetch. No retries and no redirects by design. */
export async function fetchNwtOfficialSnapshot(fetcher: typeof fetch = fetch): Promise<unknown> {
  const response = await requestResource(fetcher, "UPSTREAM", NWT_RESOURCE_SOURCE_URL, {
    method: "GET", headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`NWT_RESOURCE_HTTP_${response.status}`);
  if (!response.headers.get("content-type")?.toLowerCase().includes("application/json")) throw new Error("NWT_RESOURCE_CONTENT_TYPE");
  try { return JSON.parse(await boundedBody(response)); } catch (error) {
    if (error instanceof Error && error.message.startsWith("NWT_RESOURCE_")) throw error;
    throw new Error("NWT_RESOURCE_INVALID_JSON");
  }
}

export async function submitNwtOfficialSnapshot(settings = config(process.env), fetcher: typeof fetch = fetch): Promise<void> {
  const observedAt = new Date().toISOString();
  const geojson = await fetchNwtOfficialSnapshot(fetcher);
  const geojsonSha256 = await sha256(JSON.stringify(geojson));
  const payload = JSON.stringify({ protocol_version: NWT_RESOURCE_PROTOCOL_VERSION, collector_id: settings.collectorId,
    source_id: "new-taipei-resource-map", observed_at: observedAt, geojson, geojson_sha256: geojsonSha256 });
  const timestamp = new Date().toISOString(); const nonce = randomUUID(); const bodyHash = await sha256(payload);
  const canonical = canonicalSignature("POST", NWT_RESOURCE_INGEST_PATH, timestamp, nonce, bodyHash);
  const signature = createHmac("sha256", Buffer.from(settings.secret, "hex")).update(canonical).digest("hex");
  const endpoint = new URL(NWT_RESOURCE_INGEST_PATH, settings.ingestBaseUrl);
  const response = await requestResource(fetcher, "INGEST", endpoint, { method: "POST", body: payload, redirect: "error", signal: AbortSignal.timeout(10_000), headers: {
    "Content-Type": "application/json", "X-NWT-Resource-Collector-ID": settings.collectorId,
    "X-NWT-Resource-Timestamp": timestamp, "X-NWT-Resource-Nonce": nonce,
    "X-NWT-Resource-Content-SHA256": bodyHash, "X-NWT-Resource-Signature": signature,
  } });
  if (!response.ok) throw new Error(`NWT_RESOURCE_INGEST_HTTP_${response.status}`);
  let result: unknown;
  try { result = await response.json(); } catch { throw new Error("NWT_RESOURCE_INGEST_INVALID_RESPONSE"); }
  if (!result || typeof result !== "object" || (result as { accepted?: unknown }).accepted !== true) {
    throw new Error("NWT_RESOURCE_INGEST_REJECTED_RESPONSE");
  }
}

// Node 20 has no import.meta.main. The bundled artifact uses this conventional
// ESM entrypoint check and is intentionally not a directly-executed .ts file.
const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  submitNwtOfficialSnapshot().then(() => process.exitCode = 0).catch((error: unknown) => {
    // No upstream payload, URL parameters, or secret material is logged.
    console.error(error instanceof Error ? error.message : "NWT_RESOURCE_COLLECTOR_FAILED");
    process.exitCode = 1;
  });
}
