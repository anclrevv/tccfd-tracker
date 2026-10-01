import type { AppConfig } from "../config";
import { D1_COORDINATE_QUERY_CHUNK_SIZE } from "../config";
import { geocodeQueryPlanForCase } from "../geocoding/query";
import { isNormalizedStatus } from "../cases/status";
import { API_ATTRIBUTION, errorResponse, jsonResponse, taipeiDisplay } from "./common";
import { taipeiDayRange } from "./date";
import { publicLocation } from "./location";
import { parsePublicScope, publicSourceSql } from "./public-scope";
import { sourceDefinition } from "../sources/registry";

interface CaseApiRow {
  id: string;
  source_id: string;
  jurisdiction_code: string;
  accepted_at: string;
  case_class: string;
  case_type: string | null;
  district: string | null;
  location_raw: string | null;
  location_normalized: string | null;
  dispatch_units_json: string;
  raw_status: string | null;
  normalized_status: string;
  listing_state: string;
  first_seen_at: string;
  last_seen_at: string;
  completed_at: string | null;
  updated_at: string;
}

interface CaseCursor {
  acceptedAt: string;
  id: string;
}

interface GeocodeRow {
  query: string;
  source_id: string;
  latitude: number;
  longitude: number;
}

interface PublicCoordinates {
  latitude: number;
  longitude: number;
}

interface ResolvedCoordinates {
  coordinates: PublicCoordinates | null;
  precision: AppConfig["publicLocationPrecision"] | null;
}

const SELECT_COLUMNS = `
  id, source_id, jurisdiction_code, accepted_at, case_class, case_type, district, location_raw, location_normalized,
  dispatch_units_json, raw_status, normalized_status, listing_state, first_seen_at,
  last_seen_at, completed_at, updated_at
`;

function decodeUnits(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : [];
  } catch {
    return [];
  }
}

function encodeCursor(cursor: CaseCursor): string {
  return btoa(JSON.stringify(cursor)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function decodeCursor(value: string): CaseCursor | null {
  try {
    const base64 = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const parsed: unknown = JSON.parse(atob(base64));
    if (
      typeof parsed === "object" && parsed !== null && "acceptedAt" in parsed && "id" in parsed &&
      typeof parsed.acceptedAt === "string" && typeof parsed.id === "string"
    ) {
      return { acceptedAt: parsed.acceptedAt, id: parsed.id };
    }
  } catch {
    // Invalid client cursor.
  }
  return null;
}

function serializeCase(
  row: CaseApiRow,
  config: AppConfig,
  coordinates: PublicCoordinates | null = null,
  coordinatePrecision: AppConfig["publicLocationPrecision"] | null = null,
): Record<string, unknown> {
  const source = sourceDefinition(row.source_id);
  return {
    id: row.id,
    source_id: row.source_id,
    jurisdiction_code: row.jurisdiction_code,
    municipality: source.municipality,
    source_display_name: source.displayName,
    source: {
      id: source.id,
      jurisdiction_code: source.jurisdictionCode,
      municipality: source.municipality,
      name: source.displayName,
      attribution: source.attribution,
      url: source.sourceUrl,
      coverage: source.coverage,
    },
    accepted_at: row.accepted_at,
    accepted_at_taipei: taipeiDisplay(row.accepted_at),
    case_class: row.case_class,
    case_type: row.case_type,
    district: row.district,
    location: publicLocation(row.location_raw, row.location_normalized, row.district, config.publicLocationPrecision),
    location_precision: config.publicLocationPrecision,
    coordinates,
    coordinate_precision: coordinatePrecision,
    dispatch_units: decodeUnits(row.dispatch_units_json),
    raw_status: row.raw_status,
    normalized_status: row.normalized_status,
    listing_state: row.listing_state,
    first_seen_at: row.first_seen_at,
    last_seen_at: row.last_seen_at,
    completed_at: row.completed_at,
    updated_at: row.updated_at,
  };
}

async function loadCoordinateMap(
  db: D1Database,
  rows: CaseApiRow[],
  config: AppConfig,
): Promise<Map<string, PublicCoordinates>> {
  const cacheKey = (sourceId: string, query: string) => `${sourceId}\0${query}`;
  const requests = [...new Map(rows.flatMap((row) => {
    const plan = geocodeQueryPlanForCase(row, config);
    return [plan.primary, plan.fallback].filter((query): query is string => Boolean(query))
      .map((query) => [cacheKey(row.source_id, query), { sourceId: row.source_id, query }]);
  })).values()];
  if (requests.length === 0) return new Map();
  const statements: D1PreparedStatement[] = [];
  for (let index = 0; index < requests.length; index += D1_COORDINATE_QUERY_CHUNK_SIZE) {
    const chunk = requests.slice(index, index + D1_COORDINATE_QUERY_CHUNK_SIZE);
    const clauses = chunk.map(() => "(source_id = ? AND query = ?)").join(" OR ");
    const bindings = chunk.flatMap((request) => [request.sourceId, request.query]);
    statements.push(db.prepare(`
      SELECT query, source_id, latitude, longitude FROM geocode_cache
      WHERE status = 'FOUND' AND (${clauses})
    `).bind(...bindings));
  }
  const results = await db.batch<GeocodeRow>(statements);
  return new Map(results.flatMap((result) => result.results).map((row) => [
    cacheKey(row.source_id, row.query),
    { latitude: row.latitude, longitude: row.longitude },
  ]));
}

function resolveCoordinates(
  row: CaseApiRow,
  coordinates: Map<string, PublicCoordinates>,
  config: AppConfig,
): ResolvedCoordinates {
  const plan = geocodeQueryPlanForCase(row, config);
  const cacheKey = (query: string) => `${row.source_id}\0${query}`;
  if (plan.primary) {
    const primary = coordinates.get(cacheKey(plan.primary));
    if (primary) return { coordinates: primary, precision: config.publicLocationPrecision };
  }
  if (plan.fallback) {
    const fallback = coordinates.get(cacheKey(plan.fallback));
    if (fallback) return { coordinates: fallback, precision: "DISTRICT" };
  }
  return { coordinates: null, precision: null };
}

export async function listCases(request: Request, db: D1Database, config: AppConfig): Promise<Response> {
  const url = new URL(request.url);
  const status = url.searchParams.get("status");
  const district = url.searchParams.get("district");
  const caseType = url.searchParams.get("type");
  const sourceId = url.searchParams.get("source_id");
  const jurisdiction = url.searchParams.get("jurisdiction");
  const scope = parsePublicScope(request, config);
  if (scope instanceof Response) return scope;
  const limitRaw = url.searchParams.get("limit") ?? "50";
  const limit = Number.parseInt(limitRaw, 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return errorResponse(400, "INVALID_LIMIT", "limit must be an integer from 1 to 100");
  }
  if (status && !isNormalizedStatus(status)) {
    return errorResponse(400, "INVALID_STATUS", "status is not a supported normalized status");
  }
  const listingState = url.searchParams.get("listing_state");
  if (listingState && listingState !== "ACTIVE" && listingState !== "NOT_LISTED") {
    return errorResponse(400, "INVALID_LISTING_STATE", "listing_state must be ACTIVE or NOT_LISTED");
  }
  const dateRaw = url.searchParams.get("date");
  const dateRange = dateRaw ? taipeiDayRange(dateRaw) : null;
  if (dateRaw && !dateRange) {
    return errorResponse(400, "INVALID_DATE", "date must be a valid YYYY-MM-DD date in Asia/Taipei");
  }
  const cursorRaw = url.searchParams.get("cursor");
  const cursor = cursorRaw ? decodeCursor(cursorRaw) : null;
  if (cursorRaw && !cursor) return errorResponse(400, "INVALID_CURSOR", "cursor is invalid");

  const conditions: string[] = [];
  const bindings: (string | number)[] = [];
  const publicFilter = publicSourceSql(config);
  conditions.push(publicFilter.sql);
  bindings.push(...publicFilter.bindings);
  if (status) { conditions.push("normalized_status = ?"); bindings.push(status); }
  if (listingState) { conditions.push("listing_state = ?"); bindings.push(listingState); }
  if (district) { conditions.push("district = ?"); bindings.push(district); }
  if (caseType) { conditions.push("case_type = ?"); bindings.push(caseType); }
  if (sourceId) { conditions.push("source_id = ?"); bindings.push(sourceId); }
  if (jurisdiction) { conditions.push("jurisdiction_code = ?"); bindings.push(jurisdiction); }
  if (dateRange) {
    conditions.push("accepted_at >= ? AND accepted_at < ?");
    bindings.push(dateRange.start, dateRange.end);
  }
  if (cursor) {
    conditions.push("(accepted_at < ? OR (accepted_at = ? AND id < ?))");
    bindings.push(cursor.acceptedAt, cursor.acceptedAt, cursor.id);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await db.prepare(`
    SELECT ${SELECT_COLUMNS} FROM cases
    ${where}
    ORDER BY accepted_at DESC, id DESC
    LIMIT ?
  `).bind(...bindings, limit + 1).all<CaseApiRow>();
  const hasMore = result.results.length > limit;
  const rows = result.results.slice(0, limit);
  const last = rows.at(-1);
  const coordinates = await loadCoordinateMap(db, rows, config);
  return jsonResponse({
    data: rows.map((row) => {
      const resolved = resolveCoordinates(row, coordinates, config);
      return serializeCase(row, config, resolved.coordinates, resolved.precision);
    }),
    next_cursor: hasMore && last ? encodeCursor({ acceptedAt: last.accepted_at, id: last.id }) : null,
    meta: {
      ...API_ATTRIBUTION, limit, listing_state: listingState, date: dateRange?.date ?? null,
    scope: { source_id: scope.sourceId, jurisdiction: scope.jurisdiction },
    },
  }, 200, "public, max-age=10, stale-while-revalidate=20");
}

export async function getCase(caseId: string, db: D1Database, config: AppConfig): Promise<Response> {
  const publicFilter = publicSourceSql(config);
  const row = await db.prepare(`SELECT ${SELECT_COLUMNS} FROM cases WHERE id = ? AND ${publicFilter.sql}`)
    .bind(caseId, ...publicFilter.bindings).first<CaseApiRow>();
  if (!row) return errorResponse(404, "CASE_NOT_FOUND", "Case not found");
  const coordinates = await loadCoordinateMap(db, [row], config);
  const resolved = resolveCoordinates(row, coordinates, config);
  return jsonResponse({
    data: serializeCase(row, config, resolved.coordinates, resolved.precision),
    meta: API_ATTRIBUTION,
  }, 200, "public, max-age=10");
}

interface EventRow {
  id: number;
  event_type: string;
  old_value: string | null;
  new_value: string | null;
  observed_at: string;
  raw_snapshot_json: string | null;
  created_at: string;
}

export async function listCaseEvents(caseId: string, db: D1Database, config: AppConfig): Promise<Response> {
  const publicFilter = publicSourceSql(config);
  const exists = await db.prepare(`SELECT id FROM cases WHERE id = ? AND ${publicFilter.sql}`)
    .bind(caseId, ...publicFilter.bindings).first<{ id: string }>();
  if (!exists) return errorResponse(404, "CASE_NOT_FOUND", "Case not found");
  const result = await db.prepare(`
    SELECT id, event_type, old_value, new_value, observed_at, raw_snapshot_json, created_at
    FROM case_events WHERE case_id = ? ORDER BY observed_at ASC, id ASC LIMIT 500
  `).bind(caseId).all<EventRow>();
  return jsonResponse({
    data: result.results.map((event) => ({
      id: event.id,
      event_type: event.event_type,
      old_value: event.old_value,
      new_value: event.new_value,
      observed_at: event.observed_at,
      observed_at_taipei: taipeiDisplay(event.observed_at),
      raw_snapshot: event.raw_snapshot_json ? JSON.parse(event.raw_snapshot_json) as unknown : null,
      created_at: event.created_at,
    })),
    meta: API_ATTRIBUTION,
  }, 200, "public, max-age=10");
}
