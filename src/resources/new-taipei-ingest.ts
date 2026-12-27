import { errorResponse, jsonResponse } from "../api/common";
import {
  canonicalSignature, MAX_NWT_RESOURCE_REQUEST_BYTES, NWT_RESOURCE_INGEST_PATH,
  NWT_RESOURCE_NONCE_RETENTION_MS, NWT_RESOURCE_PROTOCOL_VERSION, sha256Hex,
  verifyCollectorSignature,
} from "../collector/protocol";
import { parseNwtResourceGeoJson, type NwtResourceSnapshot } from "./new-taipei";

type ResourceEnv = Env & { NWT_RESOURCE_COLLECTOR_CREDENTIALS?: string };
type Credential = { secrets: string[]; collectorId: string };
type RecordValue = Record<string, unknown>;

const SOURCE_ID = "new-taipei-resource-map";
const CLOCK_SKEW_MS = 5 * 60_000;
export const NWT_RESOURCE_FRESH_TTL_MS = 5 * 60_000;
export const NWT_RESOURCE_STALE_TTL_MS = 30 * 60_000;

function isRecord(value: unknown): value is RecordValue {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function reject(code: string, status: number): Response {
  return errorResponse(status, code, "Resource upload rejected");
}

function credentials(env: ResourceEnv): Credential | null {
  if (!env.NWT_RESOURCE_COLLECTOR_CREDENTIALS) return null;
  try {
    const value: unknown = JSON.parse(env.NWT_RESOURCE_COLLECTOR_CREDENTIALS);
    if (!isRecord(value) || typeof value.collector_id !== "string" || !/^[a-zA-Z0-9_-]{3,80}$/u.test(value.collector_id) ||
      typeof value.secret !== "string" || (value.next_secret !== undefined && typeof value.next_secret !== "string")) return null;
    return { collectorId: value.collector_id, secrets: [value.secret, ...(typeof value.next_secret === "string" ? [value.next_secret] : [])] };
  } catch { return null; }
}

async function readBounded(request: Request): Promise<Uint8Array | null> {
  const contentLength = Number(request.headers.get("content-length"));
  if (contentLength > MAX_NWT_RESOURCE_REQUEST_BYTES || !request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_NWT_RESOURCE_REQUEST_BYTES) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}

function validPayload(value: unknown): value is RecordValue & {
  protocol_version: number; collector_id: string; source_id: string; observed_at: string; geojson: unknown; geojson_sha256: string;
} {
  return isRecord(value) && value.protocol_version === NWT_RESOURCE_PROTOCOL_VERSION && typeof value.collector_id === "string" &&
    value.source_id === SOURCE_ID && typeof value.observed_at === "string" && typeof value.geojson_sha256 === "string" && "geojson" in value;
}

/** Independent, signed map-resource ingest. Never calls cases/reconcile. */
export async function routeNwtResourceIngest(request: Request, env: ResourceEnv): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path !== NWT_RESOURCE_INGEST_PATH) return null;
  const credential = credentials(env);
  // Closed by default until an independent secret is configured.
  if (!credential) return reject("NOT_FOUND", 404);
  if (request.method !== "POST") return reject("METHOD_NOT_ALLOWED", 405);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return reject("INVALID_CONTENT_TYPE", 415);
  const bytes = await readBounded(request);
  if (!bytes) return reject("PAYLOAD_TOO_LARGE", 413);
  const timestamp = request.headers.get("X-NWT-Resource-Timestamp") ?? "";
  const nonce = request.headers.get("X-NWT-Resource-Nonce") ?? "";
  const suppliedHash = request.headers.get("X-NWT-Resource-Content-SHA256") ?? "";
  const signature = request.headers.get("X-NWT-Resource-Signature") ?? "";
  const collectorId = request.headers.get("X-NWT-Resource-Collector-ID") ?? "";
  const now = Date.now();
  const timestampMs = Date.parse(timestamp);
  if (collectorId !== credential.collectorId || !/^[a-zA-Z0-9_-]{16,128}$/u.test(nonce) || !Number.isFinite(timestampMs) || Math.abs(now - timestampMs) > CLOCK_SKEW_MS) return reject("UNAUTHORIZED", 401);
  if (suppliedHash !== await sha256Hex(bytes)) return reject("INVALID_HASH", 401);
  const canonical = canonicalSignature("POST", path, timestamp, nonce, suppliedHash);
  if (!(await Promise.all(credential.secrets.map((secret) => verifyCollectorSignature(secret, canonical, signature)))).some(Boolean)) return reject("UNAUTHORIZED", 401);
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)); } catch { return reject("INVALID_JSON", 400); }
  if (!validPayload(payload) || payload.collector_id !== collectorId) return reject("INVALID_PAYLOAD", 422);
  const observedAt = Date.parse(payload.observed_at);
  if (!Number.isFinite(observedAt) || new Date(observedAt).toISOString() !== payload.observed_at || Math.abs(now - observedAt) > CLOCK_SKEW_MS) return reject("STALE_SNAPSHOT", 422);
  const raw = JSON.stringify(payload.geojson);
  if (payload.geojson_sha256 !== await sha256Hex(new TextEncoder().encode(raw))) return reject("INVALID_GEOJSON_HASH", 422);
  let snapshot: NwtResourceSnapshot;
  try { snapshot = parseNwtResourceGeoJson(payload.geojson, payload.observed_at); } catch { return reject("INVALID_GEOJSON", 422); }
  // Replay state is isolated from incident collector_nonces.
  await env.DB.prepare(`DELETE FROM nwt_resource_nonces WHERE rowid IN (
    SELECT rowid FROM nwt_resource_nonces WHERE expires_at < ? LIMIT 50
  )`).bind(new Date(now).toISOString()).run();
  const inserted = await env.DB.prepare(`INSERT INTO nwt_resource_nonces (collector_id, nonce, received_at, expires_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(collector_id, nonce) DO NOTHING RETURNING nonce`)
    .bind(collectorId, nonce, new Date(now).toISOString(), new Date(now + NWT_RESOURCE_NONCE_RETENTION_MS).toISOString()).first<{ nonce: string }>();
  if (!inserted) return reject("REPLAY", 409);
  const written = await persistNwtSnapshot(env.DB, snapshot, payload.geojson_sha256, now);
  if (written.results.length === 0) {
    const current = await env.DB.prepare("SELECT observed_at, geojson_sha256 FROM nwt_resource_snapshots WHERE source_id = ?")
      .bind(SOURCE_ID).first<{ observed_at: string; geojson_sha256: string }>();
    if (current?.observed_at === payload.observed_at && current.geojson_sha256 === payload.geojson_sha256) {
      return jsonResponse({ accepted: true, already_processed: true }, 200, "no-store");
    }
    return reject(current?.observed_at === payload.observed_at ? "CONFLICTING_SNAPSHOT" : "OUT_OF_ORDER_SNAPSHOT", 409);
  }
  return jsonResponse({ accepted: true, observed_at: snapshot.observed_at, hospital_count: snapshot.hospitals.length }, 200, "no-store");
}

export async function storedNwtResourceSnapshot(db: D1Database, now = new Date()): Promise<NwtResourceSnapshot | null> {
  const row = await db.prepare("SELECT snapshot_json, expires_at FROM nwt_resource_snapshots WHERE source_id = ?").bind(SOURCE_ID)
    .first<{ snapshot_json: string; expires_at: string }>();
  if (!row) return null;
  let snapshot: unknown;
  try { snapshot = JSON.parse(row.snapshot_json); } catch { return null; }
  if (!isRecord(snapshot) || snapshot.source_id !== SOURCE_ID || !Array.isArray(snapshot.hospitals) || typeof snapshot.observed_at !== "string") return null;
  const observedAt = Date.parse(snapshot.observed_at);
  const expiresAt = Date.parse(row.expires_at);
  if (!Number.isFinite(observedAt) || !Number.isFinite(expiresAt) || now.getTime() > expiresAt || now.getTime() - observedAt > NWT_RESOURCE_STALE_TTL_MS) return null;
  return { ...(snapshot as unknown as NwtResourceSnapshot), stale: now.getTime() - observedAt > NWT_RESOURCE_FRESH_TTL_MS };
}

export { SOURCE_ID as NWT_RESOURCE_SOURCE_ID };

export function persistNwtSnapshot(db: D1Database, snapshot: NwtResourceSnapshot, digest: string, now: number) {
  // Persist only the validated, minimized projection—not the official raw body.
  // The WHERE clause is the ordering fence: concurrent older writes cannot
  // replace a newer snapshot between a read and a later UPSERT.
  return db.prepare(`INSERT INTO nwt_resource_snapshots (
    source_id, observed_at, received_at, geojson_sha256, snapshot_json, expires_at
  ) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(source_id) DO UPDATE SET observed_at=excluded.observed_at, received_at=excluded.received_at,
    geojson_sha256=excluded.geojson_sha256, snapshot_json=excluded.snapshot_json, expires_at=excluded.expires_at
    WHERE excluded.observed_at > nwt_resource_snapshots.observed_at
    RETURNING observed_at, geojson_sha256`)
    .bind(SOURCE_ID, snapshot.observed_at, new Date(now).toISOString(), digest, JSON.stringify(snapshot), new Date(now + NWT_RESOURCE_STALE_TTL_MS).toISOString())
    .all<{ observed_at: string; geojson_sha256: string }>();
}
