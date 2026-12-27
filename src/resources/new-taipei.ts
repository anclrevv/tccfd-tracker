import { errorResponse, jsonResponse } from "../api/common";
import { storedNwtResourceSnapshot } from "./new-taipei-ingest";

export const NWT_RESOURCE_SOURCE_URL = "https://e.ntpc.gov.tw/v3/api/map/dynamic/layer/rescue";
export const NWT_RESOURCE_CACHE_KEY = "https://twfet.internal/resources/new-taipei";
export const NWT_RESOURCE_CACHE_TTL_MS = 5 * 60_000;
export const NWT_RESOURCE_STALE_TTL_MS = 30 * 60_000;
export const NWT_RESOURCE_TIMEOUT_MS = 8_000;
export const NWT_RESOURCE_MAX_BYTES = 512 * 1024;
export const NWT_RESOURCE_MAX_FEATURES = 200;
export const NWT_RESOURCE_MAX_TASKS = 400;

export interface NwtCoordinate {
  latitude: number;
  longitude: number;
}

export interface NwtAmbulanceTask {
  task_id: string;
  feature_id: string;
  vehicle_name: string | null;
  vehicle_start: NwtCoordinate | null;
  route: readonly NwtCoordinate[];
}

export interface NwtHospitalResource {
  hospital_id: string;
  hospital_name: string;
  destination: NwtCoordinate;
  task_count: number;
  tasks: readonly NwtAmbulanceTask[];
}

export interface NwtResourceSnapshot {
  source_id: "new-taipei-resource-map";
  source_url: string;
  observed_at: string;
  stale: boolean;
  hospitals: readonly NwtHospitalResource[];
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, field: string, maximum = 160): string {
  if (typeof value !== "string") throw new NwtResourceSchemaError(`${field} must be text`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum) throw new NwtResourceSchemaError(`${field} is invalid`);
  return normalized;
}

function coordinate(value: unknown, field: string): NwtCoordinate {
  if (!Array.isArray(value) || value.length !== 2 || !Number.isFinite(value[0]) || !Number.isFinite(value[1])) {
    throw new NwtResourceSchemaError(`${field} must be a coordinate pair`);
  }
  const [latitude, longitude] = value as [number, number];
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    throw new NwtResourceSchemaError(`${field} is outside valid geographic bounds`);
  }
  return { latitude, longitude };
}

function destinationCoordinate(value: unknown, field: string): NwtCoordinate {
  if (!Array.isArray(value) || value.length !== 2 || !Number.isFinite(value[0]) || !Number.isFinite(value[1])) {
    throw new NwtResourceSchemaError(`${field} must be a coordinate pair`);
  }
  const [longitude, latitude] = value as [number, number];
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    throw new NwtResourceSchemaError(`${field} is outside valid geographic bounds`);
  }
  return { latitude, longitude };
}

function optionalCoordinate(value: unknown, field: string): NwtCoordinate | null {
  if (value === null || value === undefined) return null;
  return coordinate(value, field);
}

function route(value: unknown, field: string): readonly NwtCoordinate[] {
  if (!Array.isArray(value)) throw new NwtResourceSchemaError(`${field} must be an array`);
  if (value.length === 0) return [];
  if (value.length < 2 || value.length > 1_000) throw new NwtResourceSchemaError(`${field} has an invalid length`);
  return value.map((point, index) => coordinate(point, `${field}[${index}]`));
}

function exactHospitalKey(name: string, destination: NwtCoordinate): string {
  return `${name}\u0000${destination.latitude.toFixed(7)}\u0000${destination.longitude.toFixed(7)}`;
}

function taskKey(featureId: string, startPointKey: unknown, index: number): string {
  const key = typeof startPointKey === "string" || typeof startPointKey === "number" ? String(startPointKey) : "none";
  return `${featureId}:${key}:${index}`;
}

export type NwtResourceErrorKind =
  | "CACHE_READ"
  | "CACHE_WRITE"
  | "NETWORK"
  | "HTTP"
  | "CONTENT_TYPE"
  | "SCHEMA"
  | "TIMEOUT";

/** Internal failure classification. Route responses deliberately do not expose it. */
export class NwtResourceError extends Error {
  override readonly name: string = "NwtResourceError";
  constructor(message: string, readonly kind: NwtResourceErrorKind) {
    super(message);
  }
}

export class NwtResourceSchemaError extends NwtResourceError {
  override readonly name = "NwtResourceSchemaError";
  constructor(message: string) {
    super(message, "SCHEMA");
  }
}

function classifyNwtResourceError(error: unknown, kind: NwtResourceErrorKind, message: string): NwtResourceError {
  return error instanceof NwtResourceError ? error : new NwtResourceError(message, kind);
}

/** Parse only AmbulanceBack features. FireV2 stays explicitly isolated until its geometry semantics are proven. */
export function parseNwtResourceGeoJson(payload: unknown, observedAt = new Date().toISOString()): NwtResourceSnapshot {
  if (!isRecord(payload)) throw new NwtResourceSchemaError("response envelope must be an object");
  if (payload.status !== 200) throw new NwtResourceSchemaError("official response status is invalid");
  const rawData = payload.data;
  let collection: unknown;
  try {
    collection = typeof rawData === "string" ? JSON.parse(rawData) : rawData;
  } catch {
    throw new NwtResourceSchemaError("data is not valid GeoJSON");
  }
  if (!isRecord(collection) || collection.type !== "FeatureCollection" || !Array.isArray(collection.features)) {
    throw new NwtResourceSchemaError("data must be a GeoJSON FeatureCollection");
  }
  if (collection.features.length > NWT_RESOURCE_MAX_FEATURES) throw new NwtResourceSchemaError("feature limit exceeded");

  const groups = new Map<string, { name: string; destination: NwtCoordinate; tasks: NwtAmbulanceTask[] }>();
  let taskCount = 0;
  for (const [featureIndex, feature] of collection.features.entries()) {
    if (!isRecord(feature) || feature.type !== "Feature" || !isRecord(feature.properties)) {
      throw new NwtResourceSchemaError(`features[${featureIndex}] has an invalid structure`);
    }
    const properties = feature.properties;
    if (properties.type !== "AmbulanceBack") continue;
    if (!isRecord(feature.geometry)) throw new NwtResourceSchemaError(`features[${featureIndex}].geometry is invalid`);
    if (feature.geometry.type !== "Point") throw new NwtResourceSchemaError(`features[${featureIndex}].geometry must be Point`);
    const featureId = boundedText(properties.featureId, `features[${featureIndex}].properties.featureId`, 80);
    const hospitalName = boundedText(properties.endPointInfo, `features[${featureIndex}].properties.endPointInfo`);
    const destination = destinationCoordinate(feature.geometry.coordinates, `features[${featureIndex}].geometry.coordinates`);
    const rows = properties.caseList;
    if (!Array.isArray(rows) || rows.length === 0) throw new NwtResourceSchemaError(`features[${featureIndex}].properties.caseList is invalid`);
    const key = exactHospitalKey(hospitalName, destination);
    const group = groups.get(key) || { name: hospitalName, destination, tasks: [] };
    groups.set(key, group);
    for (const [rowIndex, row] of rows.entries()) {
      if (!isRecord(row)) throw new NwtResourceSchemaError(`caseList row ${rowIndex} is invalid`);
      taskCount += 1;
      if (taskCount > NWT_RESOURCE_MAX_TASKS) throw new NwtResourceSchemaError("task limit exceeded");
      const vehicleName = row.startPointInfo === null || row.startPointInfo === undefined
        ? null : boundedText(row.startPointInfo, `caseList[${rowIndex}].startPointInfo`);
      group.tasks.push({
        task_id: taskKey(featureId, row.startPointKey, rowIndex),
        feature_id: featureId,
        vehicle_name: vehicleName,
        vehicle_start: optionalCoordinate(row.startPoint, `caseList[${rowIndex}].startPoint`),
        route: route(row.path, `caseList[${rowIndex}].path`),
      });
    }
  }
  return {
    source_id: "new-taipei-resource-map",
    source_url: NWT_RESOURCE_SOURCE_URL,
    observed_at: new Date(observedAt).toISOString(),
    stale: false,
    hospitals: [...groups.entries()].map(([hospitalId, group]) => ({
      hospital_id: hospitalId,
      hospital_name: group.name,
      destination: group.destination,
      task_count: group.tasks.length,
      tasks: group.tasks,
    })),
  };
}

async function boundedTextResponse(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new NwtResourceSchemaError("official response body is missing");
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > NWT_RESOURCE_MAX_BYTES) throw new NwtResourceSchemaError("official response exceeds the size limit");
    chunks.push(value);
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(joined);
  } catch {
    throw new NwtResourceSchemaError("official response is not valid UTF-8");
  }
}

function cacheResponse(snapshot: NwtResourceSnapshot, cachedAt: number): Response {
  return Response.json(snapshot, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60",
      "X-NWT-Resource-Cached-At": String(cachedAt),
    },
  });
}

async function cachedSnapshot(cache: Cache): Promise<{ snapshot: NwtResourceSnapshot; cachedAt: number } | null> {
  try {
    const response = await cache.match(NWT_RESOURCE_CACHE_KEY);
    if (!response) return null;
    const cachedAt = Number(response.headers.get("X-NWT-Resource-Cached-At"));
    if (!Number.isFinite(cachedAt)) return null;
    const snapshot = await response.json() as NwtResourceSnapshot;
    if (!snapshot || snapshot.source_id !== "new-taipei-resource-map" || snapshot.source_url !== NWT_RESOURCE_SOURCE_URL
      || typeof snapshot.observed_at !== "string" || typeof snapshot.stale !== "boolean" || !Array.isArray(snapshot.hospitals)) return null;
    return { snapshot, cachedAt };
  } catch {
    throw new NwtResourceError("resource cache read failed", "CACHE_READ");
  }
}

async function writeCachedSnapshot(cache: Cache, snapshot: NwtResourceSnapshot, cachedAt: number): Promise<void> {
  try {
    await cache.put(NWT_RESOURCE_CACHE_KEY, cacheResponse(snapshot, cachedAt));
  } catch (error) {
    throw classifyNwtResourceError(error, "CACHE_WRITE", "resource cache write failed");
  }
}

export async function fetchNwtResourceSnapshot(fetcher: typeof fetch, cache = caches.default, now = Date.now()): Promise<NwtResourceSnapshot> {
  let prior: { snapshot: NwtResourceSnapshot; cachedAt: number } | null = null;
  try {
    prior = await cachedSnapshot(cache);
  } catch {
    // Cache is an optimization. A cache read outage must not prevent a valid upstream response.
  }
  if (prior && now - prior.cachedAt <= NWT_RESOURCE_CACHE_TTL_MS) return { ...prior.snapshot, stale: false };
  try {
    const { snapshot } = await fetchNwtOfficialResource(fetcher, now);
    try {
      await writeCachedSnapshot(cache, snapshot, now);
    } catch {
      // A cache write outage must not discard a complete, validated upstream snapshot.
    }
    return snapshot;
  } catch (error) {
    if (prior && now - prior.cachedAt <= NWT_RESOURCE_STALE_TTL_MS) return { ...prior.snapshot, stale: true };
    throw error;
  }
}

/** Scheduled collection must never refresh D1 from a cached or stale snapshot. */
export async function fetchNwtOfficialResource(fetcher: typeof fetch, now: number) {
  const controller = new AbortController();
  let timedOut = false;
  let rejectTimeout: (() => void) | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    rejectTimeout = () => reject(new NwtResourceError("official resource request timed out", "TIMEOUT"));
  });
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); rejectTimeout?.(); }, NWT_RESOURCE_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await Promise.race([
        fetcher(NWT_RESOURCE_SOURCE_URL, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: controller.signal,
          redirect: "manual",
        }),
        timeoutPromise,
      ]);
    } catch (error) {
      if (timedOut || (error instanceof Error && error.name === "AbortError")) {
        throw new NwtResourceError("official resource request timed out", "TIMEOUT");
      }
      throw classifyNwtResourceError(error, "NETWORK", "official resource request failed");
    }
    if (response.status !== 200) throw new NwtResourceError("official resource returned an HTTP error", "HTTP");
    const contentType = response.headers.get("content-type") || "";
    if (contentType.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") throw new NwtResourceError("official resource content type is invalid", "CONTENT_TYPE");
    const body = await Promise.race([boundedTextResponse(response), timeoutPromise]);
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { throw new NwtResourceSchemaError("official resource is not valid JSON"); }
    const snapshot = parseNwtResourceGeoJson(parsed, new Date(now).toISOString());
    return { snapshot, raw: JSON.stringify(parsed) };
  } catch (error) {
    if (timedOut) throw new NwtResourceError("official resource request timed out", "TIMEOUT");
    throw classifyNwtResourceError(error, "NETWORK", "official resource request failed");
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Public reader for a validated snapshot.  Legacy fetcher-only mode remains
 * available to local NWT-R1 tests; production passes D1 and never makes an
 * outbound official request on a dashboard read.
 */
export async function routeNwtResources(request: Request, enabled: boolean, fetcher: typeof fetch = fetch,
  db?: D1Database): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/resources/new-taipei") return null;
  if (request.method !== "GET") return errorResponse(405, "METHOD_NOT_ALLOWED", "Only GET is supported");
  if (!enabled) return errorResponse(404, "NOT_FOUND", "Endpoint not found");
  try {
    const stored = db ? await storedNwtResourceSnapshot(db) : null;
    if (db && !stored) return errorResponse(503, "RESOURCE_DATA_UNAVAILABLE", "新北救援資源資料暫時無法取得");
    return jsonResponse({ data: stored ?? await fetchNwtResourceSnapshot(fetcher) }, 200, "public, max-age=60");
  } catch {
    return errorResponse(503, "RESOURCE_DATA_UNAVAILABLE", "新北救援資源資料暫時無法取得");
  }
}
