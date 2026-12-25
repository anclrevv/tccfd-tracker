// src/collector/network-error.ts
function networkErrorKind(error) {
  let current = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    if ("name" in current && current.name === "TimeoutError") return "TIMEOUT";
    const code = "code" in current ? current.code : void 0;
    switch (code) {
      case "CERT_HAS_EXPIRED":
        return "TLS_CERT_EXPIRED";
      case "CERT_NOT_YET_VALID":
        return "TLS_CERT_NOT_YET_VALID";
      case "ERR_TLS_CERT_ALTNAME_INVALID":
        return "TLS_HOSTNAME";
      case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
      case "UNABLE_TO_GET_ISSUER_CERT_LOCALLY":
      case "SELF_SIGNED_CERT_IN_CHAIN":
        return "TLS_CHAIN";
      case "ENOTFOUND":
      case "EAI_AGAIN":
        return "DNS";
      case "UND_ERR_CONNECT_TIMEOUT":
        return "CONNECT_TIMEOUT";
      case "ETIMEDOUT":
        return "TIMEOUT";
      case "ECONNREFUSED":
        return "CONNECTION_REFUSED";
      case "ECONNRESET":
        return "CONNECTION_RESET";
    }
    current = "cause" in current ? current.cause : void 0;
  }
  return "NETWORK";
}

// nwt-resource-collector/src/index.ts
import { createHash, createHmac, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

// src/collector/protocol.ts
var NWT_RESOURCE_INGEST_PATH = "/internal/resources/v1/new-taipei";
var NWT_RESOURCE_PROTOCOL_VERSION = 1;
var NWT_RESOURCE_NONCE_RETENTION_MS = 10 * 6e4;
var COLLECTOR_CLOCK_SKEW_MS = 5 * 6e4;
var COLLECTOR_NONCE_RETENTION_MS = 10 * 6e4;
function canonicalSignature(method, path, timestamp, nonce, bodyHash) {
  return [method, path, timestamp, nonce, bodyHash].join("\n");
}

// src/resources/new-taipei-ingest.ts
var CLOCK_SKEW_MS = 5 * 6e4;
var NWT_RESOURCE_FRESH_TTL_MS = 5 * 6e4;
var NWT_RESOURCE_STALE_TTL_MS = 30 * 6e4;

// src/resources/new-taipei.ts
var NWT_RESOURCE_SOURCE_URL = "https://e.ntpc.gov.tw/v3/api/map/dynamic/layer/rescue";
var NWT_RESOURCE_CACHE_TTL_MS = 5 * 6e4;
var NWT_RESOURCE_STALE_TTL_MS2 = 30 * 6e4;
var NWT_RESOURCE_MAX_BYTES = 512 * 1024;

// nwt-resource-collector/src/index.ts
var MAX_AGE_MS = 5 * 6e4;
function config(env) {
  const collectorId = env.NWT_RESOURCE_COLLECTOR_ID ?? "";
  const secret = env.NWT_RESOURCE_COLLECTOR_SECRET ?? "";
  const ingestBaseUrl = env.NWT_RESOURCE_INGEST_BASE_URL ?? "";
  if (!/^[a-zA-Z0-9_-]{3,80}$/u.test(collectorId)) throw new Error("NWT_RESOURCE_COLLECTOR_ID is invalid");
  if (!/^[0-9a-f]{64,}$/iu.test(secret)) throw new Error("NWT_RESOURCE_COLLECTOR_SECRET must be at least 256-bit hex");
  const url = new URL(ingestBaseUrl);
  if (url.protocol !== "https:") throw new Error("NWT_RESOURCE_INGEST_BASE_URL must use HTTPS");
  return { collectorId, secret, ingestBaseUrl: url.toString() };
}
async function boundedBody(response) {
  if (!response.body) throw new Error("NWT_RESOURCE_BODY_MISSING");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > NWT_RESOURCE_MAX_BYTES) {
        await reader.cancel();
        throw new Error("NWT_RESOURCE_BODY_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
async function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}
async function requestResource(fetcher, stage, url, init) {
  try {
    return await fetcher(url, init);
  } catch (error) {
    throw new Error("NWT_RESOURCE_" + stage + "_" + networkErrorKind(error));
  }
}
async function fetchNwtOfficialSnapshot(fetcher = fetch) {
  const response = await requestResource(fetcher, "UPSTREAM", NWT_RESOURCE_SOURCE_URL, {
    method: "GET",
    headers: { Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(15e3)
  });
  if (!response.ok) throw new Error(`NWT_RESOURCE_HTTP_${response.status}`);
  if (!response.headers.get("content-type")?.toLowerCase().includes("application/json")) throw new Error("NWT_RESOURCE_CONTENT_TYPE");
  try {
    return JSON.parse(await boundedBody(response));
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("NWT_RESOURCE_")) throw error;
    throw new Error("NWT_RESOURCE_INVALID_JSON");
  }
}
async function submitNwtOfficialSnapshot(settings = config(process.env), fetcher = fetch) {
  const observedAt = (/* @__PURE__ */ new Date()).toISOString();
  const geojson = await fetchNwtOfficialSnapshot(fetcher);
  const geojsonSha256 = await sha256(JSON.stringify(geojson));
  const payload = JSON.stringify({
    protocol_version: NWT_RESOURCE_PROTOCOL_VERSION,
    collector_id: settings.collectorId,
    source_id: "new-taipei-resource-map",
    observed_at: observedAt,
    geojson,
    geojson_sha256: geojsonSha256
  });
  const timestamp = (/* @__PURE__ */ new Date()).toISOString();
  const nonce = randomUUID();
  const bodyHash = await sha256(payload);
  const canonical = canonicalSignature("POST", NWT_RESOURCE_INGEST_PATH, timestamp, nonce, bodyHash);
  const signature = createHmac("sha256", Buffer.from(settings.secret, "hex")).update(canonical).digest("hex");
  const endpoint = new URL(NWT_RESOURCE_INGEST_PATH, settings.ingestBaseUrl);
  const response = await requestResource(fetcher, "INGEST", endpoint, { method: "POST", body: payload, redirect: "error", signal: AbortSignal.timeout(1e4), headers: {
    "Content-Type": "application/json",
    "X-NWT-Resource-Collector-ID": settings.collectorId,
    "X-NWT-Resource-Timestamp": timestamp,
    "X-NWT-Resource-Nonce": nonce,
    "X-NWT-Resource-Content-SHA256": bodyHash,
    "X-NWT-Resource-Signature": signature
  } });
  if (!response.ok) throw new Error(`NWT_RESOURCE_INGEST_HTTP_${response.status}`);
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("NWT_RESOURCE_INGEST_INVALID_RESPONSE");
  }
  if (!result || typeof result !== "object" || result.accepted !== true) {
    throw new Error("NWT_RESOURCE_INGEST_REJECTED_RESPONSE");
  }
}
var isMain = process.argv[1] !== void 0 && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  submitNwtOfficialSnapshot().then(() => process.exitCode = 0).catch((error) => {
    console.error(error instanceof Error ? error.message : "NWT_RESOURCE_COLLECTOR_FAILED");
    process.exitCode = 1;
  });
}
export {
  fetchNwtOfficialSnapshot,
  submitNwtOfficialSnapshot
};
