import { getConfig } from "../config";
import { reconcileCases } from "../cases/reconcile";
import { buildLiveCaseSnapshot, liveCaseHistoryContentInsert, liveCaseHistoryVersionInsert, liveCaseSnapshotUpsert } from "../cases/live-snapshots";
import { acquireCrawlerLease, fenceCrawlerLease, releaseCrawlerLease } from "../crawler/lease";
import { sourceAdapter } from "../sources/adapters";
import { sourceDefinition } from "../sources/registry";
import { isAllowedPenghuHttp } from "../sources/transport-policy";
import { recordCollectorRejection, type CollectorRejection } from "./rejections";
import { createD1IdentityTelemetrySink, runPreDedupIdentityTelemetry } from "../telemetry";
import {
  canonicalSignature, COLLECTOR_CLOCK_SKEW_MS, COLLECTOR_NONCE_RETENTION_MS,
  COLLECTOR_OBSERVATION_PATH, COLLECTOR_PROTOCOL_VERSION, COLLECTOR_STATUS_PATH,
  MAX_COLLECTOR_BODY_BYTES, MAX_COLLECTOR_REQUEST_BYTES, sha256Hex, verifyCollectorSignature,
  type CollectorObservation, type CollectorStatus,
} from "./protocol";

type CollectorEnv = Env & { COLLECTOR_CREDENTIALS?: string; COLLECTOR_ADDITIONAL_CREDENTIALS?: string; COLLECTOR_PENGHU_CREDENTIALS?: string };
type Credential = { secrets: string[]; allowed_sources: string[] };

function response(code: string, status: number): Response {
  return Response.json({ error: code }, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

function credentialFromRegistry(raw: string | undefined, id: string): { present: boolean; credential: Credential | null } {
  if (!raw) return { present: false, credential: null };
  try {
    const registry: unknown = JSON.parse(raw);
    if (!registry || typeof registry !== "object" || Array.isArray(registry)) return { present: false, credential: null };
    const item: unknown = (registry as Record<string, unknown>)[id];
    if (item === undefined) return { present: false, credential: null };
    if (!item || typeof item !== "object" || Array.isArray(item)) return { present: true, credential: null };
    const value = item as Record<string, unknown>;
    if (typeof value.secret !== "string" || (value.next_secret !== undefined && typeof value.next_secret !== "string") ||
        !Array.isArray(value.allowed_sources) ||
        !value.allowed_sources.every((source) => typeof source === "string")) return { present: true, credential: null };
    return { present: true, credential: { secrets: [value.secret, ...(typeof value.next_secret === "string" ? [value.next_secret] : [])],
      allowed_sources: value.allowed_sources as string[] } };
  } catch { return { present: false, credential: null }; }
}

function credentials(env: CollectorEnv, id: string): Credential | null {
  // An additive credential registry must never override or break an existing
  // Collector ID. Both registries use the same signed ingest protocol.
  const primary = credentialFromRegistry(env.COLLECTOR_CREDENTIALS, id);
  if (primary.present) return primary.credential;
  const additional = credentialFromRegistry(env.COLLECTOR_ADDITIONAL_CREDENTIALS, id);
  if (additional.present) return additional.credential;
  const penghu = credentialFromRegistry(env.COLLECTOR_PENGHU_CREDENTIALS, id);
  // A dedicated registry is intentionally unable to authorize any other source.
  if (!penghu.credential || penghu.credential.allowed_sources.some((source) => source !== "penghu-fire")) return null;
  return penghu.credential;
}

async function readBounded(request: Request): Promise<Uint8Array | null> {
  const length = Number(request.headers.get("content-length"));
  if (length > MAX_COLLECTOR_REQUEST_BYTES || !request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_COLLECTOR_REQUEST_BYTES) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validObservation(value: unknown): value is CollectorObservation {
  return isRecord(value) && value.protocol_version === COLLECTOR_PROTOCOL_VERSION &&
    typeof value.collector_id === "string" && typeof value.source_id === "string" &&
    typeof value.fetched_at === "string" && typeof value.http_status === "number" &&
    typeof value.content_type === "string" && value.body_encoding === "utf-8" &&
    typeof value.body === "string" && typeof value.body_sha256 === "string" &&
    typeof value.final_url === "string" && typeof value.fetch_duration_ms === "number";
}

function validStatus(value: unknown): value is CollectorStatus {
  return isRecord(value) && value.protocol_version === COLLECTOR_PROTOCOL_VERSION &&
    typeof value.collector_id === "string" && typeof value.source_id === "string" &&
    (value.kind === "HEARTBEAT" || value.kind === "FETCH_FAILURE") && typeof value.observed_at === "string";
}

export async function routeCollector(request: Request, env: CollectorEnv): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path !== COLLECTOR_OBSERVATION_PATH && path !== COLLECTOR_STATUS_PATH) return null;
  // This gate defaults closed even if code is deployed before secrets and D1 migration.
  if (String(env.COLLECTOR_ENABLED) !== "true") return response("NOT_FOUND", 404);
  const id = request.headers.get("X-Collector-ID") ?? "";
  const credential = credentials(env, id);
  async function reject(code: string, status: number, reason: CollectorRejection): Promise<Response> {
    // Unknown IDs never create rows. Known IDs use a single aggregate row;
    // persistence failure cannot turn an invalid request into acceptance.
    if (credential) {
      try { await recordCollectorRejection(env.DB, id, reason); }
      catch { /* fail closed; rejection response still stands */ }
    }
    return response(code, status);
  }
  if (request.method !== "POST") return reject("METHOD_NOT_ALLOWED", 405, "invalid_protocol");
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return reject("INVALID_CONTENT_TYPE", 415, "invalid_protocol");
  const bytes = await readBounded(request);
  if (!bytes) return reject("PAYLOAD_TOO_LARGE", 413, "oversized_payload");
  const timestamp = request.headers.get("X-Collector-Timestamp") ?? "";
  const nonce = request.headers.get("X-Collector-Nonce") ?? "";
  const suppliedHash = request.headers.get("X-Collector-Content-SHA256") ?? "";
  const signature = request.headers.get("X-Collector-Signature") ?? "";
  if (!credential) return response("UNAUTHORIZED", 401);
  if (!/^[a-zA-Z0-9_-]{16,128}$/u.test(nonce)) return reject("UNAUTHORIZED", 401, "invalid_protocol");
  const timestampMs = Date.parse(timestamp);
  const now = Date.now();
  if (!Number.isFinite(timestampMs) || Math.abs(now - timestampMs) > COLLECTOR_CLOCK_SKEW_MS) return reject("STALE_REQUEST", 401, "timestamp_rejected");
  if (suppliedHash !== await sha256Hex(bytes)) return reject("INVALID_HASH", 401, "body_hash_failure");
  const canonical = canonicalSignature("POST", path, timestamp, nonce, suppliedHash);
  const verified = await Promise.all(credential.secrets.map((secret) => verifyCollectorSignature(secret, canonical, signature)));
  if (!verified.some(Boolean)) return reject("UNAUTHORIZED", 401, "signature_failure");
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)); }
  catch { return reject("INVALID_JSON", 400, "invalid_protocol"); }
  if (!isRecord(payload) || payload.collector_id !== id || typeof payload.source_id !== "string" ||
      !credential.allowed_sources.includes(payload.source_id)) return reject("UNAUTHORIZED_SOURCE", 403, "source_unauthorized");
  const config = getConfig(env);
  if (!config.ingestSourceIds.includes(payload.source_id)) return reject("SOURCE_NOT_INGEST_ENABLED", 403, "source_unauthorized");
  if (!config.collectorSourceIds.includes(payload.source_id)) return reject("SOURCE_NOT_COLLECTOR_ENABLED", 403, "source_unauthorized");
  const source = sourceDefinition(payload.source_id);
  if (!source.collectorEligible) return reject("WRONG_TRANSPORT", 403, "source_unauthorized");
  // Incremental TTL cleanup avoids a table scan or an unbounded delete per request.
  await env.DB.prepare(`DELETE FROM collector_nonces WHERE rowid IN (
    SELECT rowid FROM collector_nonces WHERE expires_at < ? LIMIT 50
  )`).bind(new Date(now).toISOString()).run();
  const nonceStored = await env.DB.prepare(`
    INSERT INTO collector_nonces (collector_id, nonce, received_at, expires_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(collector_id, nonce) DO NOTHING RETURNING nonce
  `).bind(id, nonce, new Date(now).toISOString(), new Date(now + COLLECTOR_NONCE_RETENTION_MS).toISOString())
    .first<{ nonce: string }>();
  if (!nonceStored) return reject("REPLAY", 409, "replay_rejected");

  if (path === COLLECTOR_STATUS_PATH) {
    if (!validStatus(payload) || !Number.isFinite(Date.parse(payload.observed_at)) ||
        Math.abs(now - Date.parse(payload.observed_at)) > COLLECTOR_CLOCK_SKEW_MS) return reject("INVALID_STATUS", 422, "invalid_observation");
    await env.DB.prepare(`INSERT INTO collector_status (collector_id, source_id, last_seen_at, last_kind, last_fetch_error)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(collector_id, source_id) DO UPDATE SET
        last_seen_at = excluded.last_seen_at, last_kind = excluded.last_kind,
        last_fetch_error = excluded.last_fetch_error`).bind(
      id, source.id, new Date(now).toISOString(), payload.kind,
      payload.kind === "FETCH_FAILURE" ? String(payload.error_kind ?? "NETWORK").slice(0, 80) : null,
    ).run();
    return Response.json({ accepted: true, reconciled: false }, { headers: { "Cache-Control": "no-store" } });
  }

  if (!validObservation(payload)) return reject("INVALID_OBSERVATION", 422, "invalid_observation");
  if (!Number.isInteger(payload.http_status) || payload.http_status < 200 || payload.http_status >= 300 ||
      !sourceDefinition(payload.source_id).allowedContentTypes.some((allowed) => payload.content_type.toLowerCase().includes(allowed))) {
    return reject("FETCH_NOT_SUCCESSFUL", 422, "invalid_observation");
  }
  const fetchedAtMs = Date.parse(payload.fetched_at);
  // The latest-observation fence compares stored timestamps lexically. Require
  // one canonical UTC representation so an offset cannot bypass that ordering.
  if (!Number.isFinite(fetchedAtMs) || new Date(fetchedAtMs).toISOString() !== payload.fetched_at ||
      Math.abs(now - fetchedAtMs) > COLLECTOR_CLOCK_SKEW_MS) return reject("STALE_OBSERVATION", 422, "timestamp_rejected");
  if (new TextEncoder().encode(payload.body).byteLength > Math.min(MAX_COLLECTOR_BODY_BYTES, source.crawl.maxResponseBytes)) {
    return reject("BODY_TOO_LARGE", 413, "oversized_payload");
  }
  let finalUrl: URL;
  try { finalUrl = new URL(payload.final_url); } catch { return reject("INVALID_FINAL_URL", 422, "invalid_observation"); }
  if ((finalUrl.protocol !== "https:" && !isAllowedPenghuHttp(source.id, finalUrl.href)) || finalUrl.origin !== new URL(source.fetchUrl).origin) return reject("INVALID_FINAL_URL", 422, "invalid_observation");
  if (payload.body_sha256 !== await sha256Hex(new TextEncoder().encode(payload.body))) return reject("INVALID_BODY_HASH", 422, "body_hash_failure");
  const key = await sha256Hex(new TextEncoder().encode([id, source.id, payload.fetched_at, payload.body_sha256].join("|")));
  const adapter = sourceAdapter(source);
  if (!adapter.parse) return reject("ADAPTER_NOT_READY", 422, "invalid_observation");
  const lease = await acquireCrawlerLease(env.DB, new Date(now), config.crawlerLeaseSeconds, crypto.randomUUID(), source.id);
  if (!lease) return response("SOURCE_BUSY", 409);
  try {
    const existing = await env.DB.prepare("SELECT status FROM collector_observations WHERE observation_key = ?")
      .bind(key).first<{ status: string }>();
    if (existing?.status === "COMPLETED") return Response.json({ accepted: true, already_processed: true });
    const latest = await env.DB.prepare(`SELECT fetched_at FROM collector_observations
      WHERE source_id = ? AND status = 'COMPLETED' ORDER BY fetched_at DESC LIMIT 1`)
      .bind(source.id).first<{ fetched_at: string }>();
    if (latest && payload.fetched_at <= latest.fetched_at) return response("OUT_OF_ORDER_OBSERVATION", 409);
    await env.DB.prepare(`INSERT INTO collector_observations (
      observation_key, collector_id, source_id, fetched_at, received_at, body_sha256, body_bytes, parser_version, status, owner_token
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PROCESSING', ?)
    ON CONFLICT(observation_key) DO UPDATE SET status = 'PROCESSING', owner_token = excluded.owner_token,
      error_type = NULL`).bind(key, id, source.id, payload.fetched_at, new Date(now).toISOString(),
      payload.body_sha256, new TextEncoder().encode(payload.body).byteLength, adapter.parserVersion, lease.ownerToken).run();
    const run = await env.DB.prepare(`INSERT INTO crawler_runs (
      source_id, adapter_id, started_at, success, parser_version, created_at, outcome
    ) VALUES (?, ?, ?, 0, ?, ?, 'RUNNING')`).bind(
      source.id, adapter.id, new Date(now).toISOString(), adapter.parserVersion, new Date(now).toISOString(),
    ).run();
    const runId = Number(run.meta.last_row_id);
    if (!Number.isInteger(runId) || runId < 1) throw new Error("Collector crawler audit insert failed");
    try {
      const parsed = adapter.parse(payload.body, source);
      const observations = parsed.observations.map((raw) => adapter.normalize(raw, source));
      if (source.identityMode === "LIVE_UNRESOLVED") {
        const receivedAt = new Date().toISOString();
        const snapshot = await buildLiveCaseSnapshot(source, payload.fetched_at, observations, receivedAt);
        const committed = await env.DB.batch([
          fenceCrawlerLease(env.DB, lease),
          liveCaseSnapshotUpsert(env.DB, snapshot),
          liveCaseHistoryContentInsert(env.DB, snapshot, config.publicSourceIds.includes(source.id)),
          liveCaseHistoryVersionInsert(env.DB, snapshot, config.publicSourceIds.includes(source.id)),
          env.DB.prepare(`UPDATE collector_observations SET status='COMPLETED',row_count=?,completed_at=?
            WHERE observation_key=? AND owner_token=? AND EXISTS (SELECT 1 FROM live_case_snapshots
              WHERE source_id=? AND snapshot_version=?)`).bind(observations.length, receivedAt, key, lease.ownerToken, source.id, snapshot.snapshot_version),
          env.DB.prepare(`UPDATE crawler_runs SET finished_at=?,success=1,http_status=?,page_count=?,source_page_count=?,
            listing_complete=1,row_count=?,ems_count=?,new_cases=0,updated_cases=0,outcome='COMPLETED',duration_ms=?
            WHERE id=? AND outcome='RUNNING' AND EXISTS (SELECT 1 FROM live_case_snapshots
              WHERE source_id=? AND snapshot_version=?)`).bind(receivedAt, payload.http_status, parsed.pageCount, parsed.pageCount,
            observations.length, observations.filter((caseObservation) => caseObservation.caseClass === "緊急救護").length,
            Date.now() - now, runId, source.id, snapshot.snapshot_version),
        ]);
        if (!committed[1]?.results?.length || committed[4]?.meta.changes !== 1 || committed[5]?.meta.changes !== 1) {
          throw new Error("LIVE_SNAPSHOT_OUT_OF_ORDER_OR_AUDIT_FAILED");
        }
        return Response.json({ accepted: true, reconciled: false, record_kind: "LIVE_UNRESOLVED",
          row_count: observations.length, snapshot_version: snapshot.snapshot_version }, { headers: { "Cache-Control": "no-store" } });
      }
      adapter.validateIdentity?.(observations, source);
      // Match the direct crawler's optional pre-dedup observation path.  The
      // diagnostic result never changes the authoritative reconciliation flow.
      if (config.identityTelemetryEnabled) {
        const telemetry = await runPreDedupIdentityTelemetry({
          sourceId: source.id,
          snapshotId: `run-${runId}`,
          observations,
        }, {
          enabled: true,
          persistenceSink: createD1IdentityTelemetrySink(env.DB),
        });
        console.log(JSON.stringify({
          event: "identity_collision_telemetry",
          source_id: source.id,
          run_id: runId,
          outcome: telemetry.status,
          safe: telemetry.safe,
          persisted: telemetry.persistence?.status ?? "NOT_CONFIGURED",
        }));
      }
      const result = await reconcileCases(env.DB, observations, new Date(now).toISOString(), {
        missingThreshold: config.missingThreshold, telegramEnabled: config.telegramEnabled,
        listingComplete: true, source,
      }, {
        before: [fenceCrawlerLease(env.DB, lease)],
        after: (result) => [
          env.DB.prepare(`UPDATE collector_observations SET status = 'COMPLETED', row_count = ?, completed_at = ?
            WHERE observation_key = ? AND owner_token = ?`).bind(observations.length, new Date().toISOString(), key, lease.ownerToken),
          env.DB.prepare(`UPDATE crawler_runs SET finished_at = ?, success = 1, http_status = ?, page_count = ?,
            source_page_count = ?, listing_complete = 1, row_count = ?, ems_count = ?, new_cases = ?, updated_cases = ?,
            outcome = 'COMPLETED', duration_ms = ? WHERE id = ? AND outcome = 'RUNNING'`).bind(
            new Date().toISOString(), payload.http_status, parsed.pageCount, parsed.pageCount, observations.length,
            observations.filter((caseObservation) => caseObservation.caseClass === "緊急救護").length,
            result.newCases, result.updatedCases, Date.now() - now, runId,
          ),
        ],
      });
      return Response.json({ accepted: true, already_processed: false, row_count: observations.length,
        new_cases: result.newCases, updated_cases: result.updatedCases }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      const errorType = error instanceof Error ? error.name : "UnknownError";
      await env.DB.batch([
        env.DB.prepare(`UPDATE collector_observations SET status = 'FAILED', error_type = ?
          WHERE observation_key = ? AND owner_token = ?`).bind(errorType, key, lease.ownerToken),
        env.DB.prepare(`UPDATE crawler_runs SET finished_at = ?, success = 0, outcome = 'FAILED', error_type = ?, duration_ms = ?
          WHERE id = ? AND outcome = 'RUNNING'`).bind(new Date().toISOString(), errorType, Date.now() - now, runId),
      ]);
      return response("PARSER_OR_RECONCILIATION_FAILED", 422);
    }
  } finally { await releaseCrawlerLease(env.DB, lease); }
}
