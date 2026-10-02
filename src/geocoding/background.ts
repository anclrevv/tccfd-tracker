import type { AppConfig } from "../config";
import {
  D1_COORDINATE_QUERY_CHUNK_SIZE,
  GEOCODE_BATCH_SIZE,
  GEOCODE_LEASE_SECONDS,
  GEOCODE_MAX_ATTEMPTS,
  GEOCODE_MAX_RESPONSE_BYTES,
  GEOCODE_MIN_INTERVAL_MS,
  GEOCODE_RETRY_BASE_SECONDS,
  GEOCODE_TIMEOUT_MS,
} from "../config";
import { geocodeQueryPlanForCase, type GeocodableCase } from "./query";
import { sourceDefinition, type SourceDefinition } from "../sources/registry";

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const USER_AGENT = "TCFD-Tracker/0.1 (+https://fd.hacandrew.net/)";

interface GeocodeWork {
  query: string;
  source_id: string;
  attempts: number;
}

interface CachedGeocodeWork {
  query: string;
  source_id: string;
  status: string;
}

function cacheKey(sourceId: string, query: string): string {
  return `${sourceId}\0${query}`;
}

interface SeedResult {
  queued: number;
  fallbackByPrimary: Map<string, { query: string; sourceId: string }>;
}

interface NominatimResult {
  lat?: unknown;
  lon?: unknown;
}

export interface GeocodeRunResult {
  queued: number;
  processed: number;
  found: number;
  notFound: number;
  retried: number;
  failed: number;
}

function retryAt(now: Date, attempts: number): string {
  const seconds = Math.min(3_600, GEOCODE_RETRY_BASE_SECONDS * (2 ** Math.max(0, attempts - 1)));
  return new Date(now.getTime() + seconds * 1_000).toISOString();
}

function safeError(error: unknown): string {
  return (error instanceof Error ? error.message : "Unknown geocoding error").slice(0, 500);
}

async function readBoundedText(response: Response): Promise<string> {
  const length = response.headers.get("Content-Length");
  if (length !== null && Number(length) > GEOCODE_MAX_RESPONSE_BYTES) {
    throw new Error("Geocoding response exceeds size limit");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > GEOCODE_MAX_RESPONSE_BYTES) throw new Error("Geocoding response exceeds size limit");
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function requestCoordinates(query: string, source: SourceDefinition): Promise<{ latitude: number; longitude: number } | null> {
  const [minimumLatitude, maximumLatitude] = source.geocoding.latitudeRange;
  const [minimumLongitude, maximumLongitude] = source.geocoding.longitudeRange;
  const params = new URLSearchParams({
    format: "jsonv2",
    limit: "1",
    countrycodes: source.geocoding.countryCode,
    addressdetails: "0",
    viewbox: source.geocoding.viewbox,
    bounded: "0",
    q: query,
  });
  const response = await fetch(`${NOMINATIM_URL}?${params.toString()}`, {
    headers: {
      Accept: "application/json",
      "User-Agent": USER_AGENT,
      Referer: "https://fd.hacandrew.net/",
    },
    signal: AbortSignal.timeout(GEOCODE_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Geocoding HTTP ${response.status}`);
  const parsed: unknown = JSON.parse(await readBoundedText(response));
  if (!Array.isArray(parsed)) throw new Error("Geocoding response is not an array");
  const first = parsed[0] as NominatimResult | undefined;
  if (!first) return null;
  const latitude = Number(first.lat);
  const longitude = Number(first.lon);
  if (
    !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
    latitude < minimumLatitude || latitude > maximumLatitude ||
    longitude < minimumLongitude || longitude > maximumLongitude
  ) {
    return null;
  }
  return { latitude, longitude };
}

async function insertPending(
  db: D1Database,
  queries: Array<{ query: string; sourceId: string }>,
  now: string,
): Promise<number> {
  const unique = [...new Map(queries.map((item) => [`${item.sourceId}\0${item.query}`, item])).values()];
  if (unique.length === 0) return 0;
  const inserted = await db.batch(unique.map((item) => db.prepare(`
    INSERT OR IGNORE INTO geocode_cache (query, source_id, status, created_at, updated_at)
    VALUES (?, ?, 'PENDING', ?, ?)
  `).bind(item.query, item.sourceId, now, now)));
  return inserted.reduce((count, item) => count + (item.meta.changes ?? 0), 0);
}

async function seedPending(db: D1Database, config: AppConfig, now: string): Promise<SeedResult> {
  const result = await db.prepare(`
    SELECT DISTINCT source_id, location_raw, location_normalized, district
    FROM cases
    WHERE listing_state = 'ACTIVE' AND normalized_status != 'RETURNED'
      AND COALESCE(location_normalized, location_raw, '') != ''
    ORDER BY accepted_at DESC
    LIMIT 100
  `).all<GeocodableCase>();
  const plans = result.results.flatMap((row) => {
    const source = sourceDefinition(row.source_id ?? "taichung-fire");
    return source.geocoding.enabled ? [{ row, source, plan: geocodeQueryPlanForCase(row, config, source) }] : [];
  });
  const fallbackByPrimary = new Map<string, { query: string; sourceId: string }>();
  for (const { plan, source } of plans) {
    if (plan.primary && plan.fallback) fallbackByPrimary.set(cacheKey(source.id, plan.primary), { query: plan.fallback, sourceId: source.id });
  }
  const requests = [...new Map(plans.flatMap(({ plan, source }) => [plan.primary, plan.fallback]
    .filter((query): query is string => Boolean(query))
    .map((query) => [cacheKey(source.id, query), { sourceId: source.id, query }]))).values()];
  if (requests.length === 0) return { queued: 0, fallbackByPrimary };
  const existing = new Map<string, string>();
  for (let index = 0; index < requests.length; index += D1_COORDINATE_QUERY_CHUNK_SIZE) {
    const chunk = requests.slice(index, index + D1_COORDINATE_QUERY_CHUNK_SIZE);
    const clauses = chunk.map(() => "(source_id = ? AND query = ?)").join(" OR ");
    const bindings = chunk.flatMap((request) => [request.sourceId, request.query]);
    const cached = await db.prepare(`SELECT query, source_id, status FROM geocode_cache WHERE ${clauses}`)
      .bind(...bindings).all<CachedGeocodeWork>();
    for (const row of cached.results) existing.set(cacheKey(row.source_id, row.query), row.status);
  }
  const missing: Array<{ query: string; sourceId: string }> = [];
  for (const { plan, source } of plans) {
    if (!plan.primary) continue;
    const primaryStatus = existing.get(cacheKey(source.id, plan.primary));
    if (!primaryStatus) {
      missing.push({ query: plan.primary, sourceId: source.id });
    } else if (primaryStatus === "NOT_FOUND" && plan.fallback && !existing.has(cacheKey(source.id, plan.fallback))) {
      missing.push({ query: plan.fallback, sourceId: source.id });
    }
  }
  return { queued: await insertPending(db, missing, now), fallbackByPrimary };
}

async function claimNext(db: D1Database, owner: string, now: Date): Promise<GeocodeWork | null> {
  const nowIso = now.toISOString();
  const candidate = await db.prepare(`
    SELECT query, source_id, attempts FROM geocode_cache
    WHERE (
      (status = 'PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)) OR
      (status = 'PROCESSING' AND lease_expires_at <= ?)
    ) AND attempts < ?
    ORDER BY updated_at ASC, query ASC
    LIMIT 1
  `).bind(nowIso, nowIso, GEOCODE_MAX_ATTEMPTS).first<GeocodeWork>();
  if (!candidate) return null;
  const expiresAt = new Date(now.getTime() + GEOCODE_LEASE_SECONDS * 1_000).toISOString();
  const claimed = await db.prepare(`
    UPDATE geocode_cache SET
      status = 'PROCESSING', lease_owner = ?, lease_expires_at = ?, updated_at = ?
    WHERE source_id = ? AND query = ? AND (
      (status = 'PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)) OR
      (status = 'PROCESSING' AND lease_expires_at <= ?)
    ) AND attempts < ?
  `).bind(owner, expiresAt, nowIso, candidate.source_id, candidate.query, nowIso, nowIso, GEOCODE_MAX_ATTEMPTS).run();
  return (claimed.meta.changes ?? 0) === 1 ? candidate : null;
}

async function complete(
  db: D1Database,
  owner: string,
  work: GeocodeWork,
  coordinates: { latitude: number; longitude: number } | null,
  now: Date,
): Promise<void> {
  const nowIso = now.toISOString();
  await db.prepare(`
    UPDATE geocode_cache SET
      latitude = ?, longitude = ?, status = ?, attempts = attempts + 1,
      next_attempt_at = NULL, lease_owner = NULL, lease_expires_at = NULL,
      last_error = NULL, geocoded_at = ?, updated_at = ?
    WHERE source_id = ? AND query = ? AND status = 'PROCESSING' AND lease_owner = ?
  `).bind(
    coordinates?.latitude ?? null,
    coordinates?.longitude ?? null,
    coordinates ? "FOUND" : "NOT_FOUND",
    nowIso,
    nowIso,
    work.source_id,
    work.query,
    owner,
  ).run();
}

async function fail(db: D1Database, owner: string, work: GeocodeWork, error: unknown, now: Date): Promise<"retried" | "failed"> {
  const attempts = work.attempts + 1;
  const terminal = attempts >= GEOCODE_MAX_ATTEMPTS;
  const nowIso = now.toISOString();
  await db.prepare(`
    UPDATE geocode_cache SET
      status = ?, attempts = ?, next_attempt_at = ?, lease_owner = NULL,
      lease_expires_at = NULL, last_error = ?, updated_at = ?
    WHERE source_id = ? AND query = ? AND status = 'PROCESSING' AND lease_owner = ?
  `).bind(
    terminal ? "FAILED" : "PENDING",
    attempts,
    terminal ? null : retryAt(now, attempts),
    safeError(error),
    nowIso,
    work.source_id,
    work.query,
    owner,
  ).run();
  return terminal ? "failed" : "retried";
}

export async function processBackgroundGeocoding(
  db: D1Database,
  config: AppConfig,
  now = new Date(),
): Promise<GeocodeRunResult> {
  const result: GeocodeRunResult = { queued: 0, processed: 0, found: 0, notFound: 0, retried: 0, failed: 0 };
  const seeded = await seedPending(db, config, now.toISOString());
  result.queued = seeded.queued;
  const owner = crypto.randomUUID();
  for (let index = 0; index < GEOCODE_BATCH_SIZE; index += 1) {
    const work = await claimNext(db, owner, new Date());
    if (!work) break;
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, GEOCODE_MIN_INTERVAL_MS));
    result.processed += 1;
    try {
      const source = sourceDefinition(work.source_id);
      const coordinates = await requestCoordinates(work.query, source);
      await complete(db, owner, work, coordinates, new Date());
      if (coordinates) result.found += 1;
      else {
        result.notFound += 1;
        const fallback = seeded.fallbackByPrimary.get(cacheKey(work.source_id, work.query));
        if (fallback) result.queued += await insertPending(db, [fallback], new Date().toISOString());
      }
    } catch (error) {
      const outcome = await fail(db, owner, work, error, new Date());
      result[outcome] += 1;
    }
  }
  return result;
}
