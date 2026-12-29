import { filterHistoryCases, HISTORY_STATUS_LABELS } from "./history-filter";
import type { AppConfig } from "../config";
import { D1_COORDINATE_QUERY_CHUNK_SIZE } from "../config";
import { geocodeQueryPlanForCase } from "../geocoding/query";
import { isNormalizedStatus } from "../cases/status";
import { API_ATTRIBUTION, errorResponse, jsonResponse, taipeiDisplay } from "./common";
import { taipeiDayRange } from "./date";
import { publicLocation } from "./location";
import { parsePublicScope } from "./public-scope";
import { sourceDefinition } from "../sources/registry";
import { projectPublicEvents } from "./event-public-projection";
import { taipeiDistrictCenter } from "./taipei-district-centers";
import { LIVE_CASE_FRESH_MS, LIVE_CASE_MAX_API_BYTES, LIVE_CASE_MAX_ROWS, liveRowsSha256, parseLiveSnapshotRows, type LiveCaseRow, type LiveCaseSnapshot } from "../cases/live-snapshots";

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

interface CaseCursor { acceptedAt: string; id: string }
interface UnifiedCursor {
  tracked: CaseCursor | null;
  liveOffset: number;
  snapshotVersions: Record<string, string | null>;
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

function trackedPublicSql(config: Pick<AppConfig, "publicSourceIds">, alias = ""): { sql: string; bindings: string[] } {
  const sources = config.publicSourceIds.filter((id) => sourceDefinition(id).identityMode === "TRACKED");
  const prefix = alias ? `${alias}.` : "";
  if (!sources.length) return { sql: "0 = 1", bindings: [] };
  return { sql: `${prefix}source_id IN (${sources.map(() => "?").join(",")})`, bindings: sources };
}

function decodeUnits(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : [];
  } catch {
    return [];
  }
}

function encodeCursor(cursor: UnifiedCursor | CaseCursor): string {
  return btoa(JSON.stringify(cursor)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function decodeCursor(value: string): UnifiedCursor | CaseCursor | null {
  try {
    const base64 = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const parsed: unknown = JSON.parse(atob(base64));
    if (
      typeof parsed === "object" && parsed !== null && "acceptedAt" in parsed && "id" in parsed &&
      typeof parsed.acceptedAt === "string" && typeof parsed.id === "string"
    ) {
      return { acceptedAt: parsed.acceptedAt, id: parsed.id };
    }
    if (typeof parsed === "object" && parsed !== null && "tracked" in parsed && "liveOffset" in parsed && "snapshotVersions" in parsed) {
      const cursor = parsed as Record<string, unknown>;
      if ((cursor.tracked === null || (typeof cursor.tracked === "object" && cursor.tracked !== null &&
          "acceptedAt" in cursor.tracked && "id" in cursor.tracked &&
          typeof cursor.tracked.acceptedAt === "string" && typeof cursor.tracked.id === "string")) &&
          Number.isSafeInteger(cursor.liveOffset) && Number(cursor.liveOffset) >= 0 &&
          typeof cursor.snapshotVersions === "object" && cursor.snapshotVersions !== null && !Array.isArray(cursor.snapshotVersions) &&
          Object.values(cursor.snapshotVersions).every((version) => version === null || typeof version === "string")) {
        return cursor as unknown as UnifiedCursor;
      }
    }
  } catch {
    // Invalid client cursor.
  }
  return null;
}

function searchableCaseFields(row: CaseApiRow, config: AppConfig) {
  return {
    jurisdiction_code: row.jurisdiction_code,
    municipality: sourceDefinition(row.source_id).municipality,
    case_class: row.case_class,
    case_type: row.case_type,
    district: row.district,
    location: publicLocation(row.location_raw, row.location_normalized, row.district, config.publicLocationPrecision),
    dispatch_units: decodeUnits(row.dispatch_units_json),
    raw_status: row.raw_status,
    normalized_status: row.normalized_status,
  };
}

// Display hint only. Never expose dispatch notes or infer a test from "其他".
function testCaseTag(row: CaseApiRow | LiveCaseRow) {
  const location = "location_raw" in row ? row.location_raw : row.location;
  const explicit = [row.case_class, row.case_type, row.raw_status].some(value =>
    /測試|^test(?: case)?$/i.test(value?.trim() ?? ""));
  const note = location?.trim().normalize("NFKC") ?? "";
  const tagged = /^(?:測試(?:案件?|派遣|通知)?|(?:派遣|系統|通訊|電話|電腦|119)測試)(?:$|[ :、,。])|^[【[(](?:測試(?:案件?)?|系統測試)[】\])]/.test(note);
  return explicit || tagged ? { is_test: true } : {};
}

function serializeCase(
  row: CaseApiRow,
  config: AppConfig,
  coordinates: PublicCoordinates | null = null,
  coordinatePrecision: AppConfig["publicLocationPrecision"] | null = null,
): Record<string, unknown> {
  const source = sourceDefinition(row.source_id);
  return {
    record_kind: "TRACKED",
    ...testCaseTag(row),
    identity_state: "TRACKED",
    id: row.id,
    source_id: row.source_id,
    ...searchableCaseFields(row, config),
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
    location_precision: config.publicLocationPrecision,
    coordinates,
    coordinate_precision: coordinatePrecision,
    listing_state: row.listing_state,
    first_seen_at: row.first_seen_at,
    last_seen_at: row.last_seen_at,
    completed_at: row.completed_at,
    updated_at: row.updated_at,
  };
}

function isUnifiedCursor(value: UnifiedCursor | CaseCursor): value is UnifiedCursor {
  return "snapshotVersions" in value;
}

function rowMatchesLiveFilters(row: LiveCaseRow, snapshot: LiveCaseSnapshot, params: URLSearchParams,
  dateRange: { start: string; end: string } | null, jurisdiction: string | null): boolean {
  if (params.get("status") && row.normalized_status !== params.get("status")) return false;
  if (params.get("listing_state") === "NOT_LISTED") return false;
  if (params.get("district") && row.district !== params.get("district")) return false;
  if (params.get("type") && row.case_type !== params.get("type")) return false;
  if (jurisdiction && sourceDefinition(snapshot.source_id).jurisdictionCode !== jurisdiction) return false;
  if (dateRange && !(row.accepted_at >= dateRange.start && row.accepted_at < dateRange.end)) return false;
  const keyword = params.get("q")?.trim().toLocaleLowerCase("zh-TW");
  if (keyword && ![row.case_class, row.case_type, row.district, row.location, row.raw_status]
      .filter((item): item is string => Boolean(item)).join(" ").toLocaleLowerCase("zh-TW").includes(keyword)) return false;
  return true;
}

function serializeLiveCase(snapshot: LiveCaseSnapshot, row: LiveCaseRow, ordinal: number, nowMs: number,
  config: AppConfig): Record<string, unknown> {
  const districtCenter = snapshot.source_id === "taipei-fire" ? taipeiDistrictCenter(row.district) : null;
  return {
    ...testCaseTag(row),
    record_kind: "LIVE_UNRESOLVED", identity_state: "UNRESOLVED",
    id: `live:${snapshot.snapshot_version}:${ordinal}`, snapshot_version: snapshot.snapshot_version,
    snapshot_row_ordinal: ordinal, source_id: snapshot.source_id,
    jurisdiction_code: sourceDefinition(snapshot.source_id).jurisdictionCode,
    municipality: sourceDefinition(snapshot.source_id).municipality,
    source_display_name: sourceDefinition(snapshot.source_id).displayName,
    source: { id: snapshot.source_id, jurisdiction_code: sourceDefinition(snapshot.source_id).jurisdictionCode,
      municipality: sourceDefinition(snapshot.source_id).municipality, name: sourceDefinition(snapshot.source_id).displayName,
      attribution: sourceDefinition(snapshot.source_id).attribution, url: sourceDefinition(snapshot.source_id).sourceUrl,
      coverage: sourceDefinition(snapshot.source_id).coverage },
    accepted_at: row.accepted_at, accepted_at_taipei: taipeiDisplay(row.accepted_at),
    case_class: row.case_class, case_type: row.case_type, district: row.district,
    location: publicLocation(row.location, row.location, row.district, config.publicLocationPrecision),
    location_precision: config.publicLocationPrecision === "DISTRICT" ? "DISTRICT" : "FUZZY_OFFICIAL",
    coordinates: districtCenter, coordinate_precision: districtCenter ? "DISTRICT" : null,
    coordinate_origin: districtCenter ? "OFFICIAL_DISTRICT_CENTER" : null,
    map_location_note: districtCenter ? "行政區代表點，非案件發生位置" : null,
    dispatch_units: row.dispatch_units ?? [],
    raw_status: row.raw_status, normalized_status: row.normalized_status,
    listing_state: "LIVE_UNRESOLVED", first_seen_at: null, last_seen_at: snapshot.observed_at,
    completed_at: null, updated_at: snapshot.received_at, observed_at: snapshot.observed_at,
    received_at: snapshot.received_at,
    snapshot_freshness: nowMs - Date.parse(snapshot.observed_at) <= LIVE_CASE_FRESH_MS ? "FRESH" : "STALE",
    history_available: false,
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
  const decodedCursor = cursorRaw ? decodeCursor(cursorRaw) : null;
  if (cursorRaw && !decodedCursor) return errorResponse(400, "INVALID_CURSOR", "cursor is invalid");

  const liveSourceIds = config.publicSourceIds.filter((id) => {
    const source = sourceDefinition(id);
    return source.identityMode === "LIVE_UNRESOLVED" && (!sourceId || source.id === sourceId) &&
      (!jurisdiction || source.jurisdictionCode === jurisdiction);
  }).sort();
  if (decodedCursor && !isUnifiedCursor(decodedCursor) && liveSourceIds.length) {
    return errorResponse(409, "SNAPSHOT_CHANGED", "Live snapshot pagination must be restarted");
  }
  const cursor: UnifiedCursor = decodedCursor && isUnifiedCursor(decodedCursor)
    ? decodedCursor
    : { tracked: decodedCursor as CaseCursor | null, liveOffset: 0, snapshotVersions: {} };

  // Pin all live sources in this public scope, including absent/expired ones,
  // so a page cannot silently combine different official snapshots.
  const snapshots = new Map<string, LiveCaseSnapshot>();
  const rowsBySource = new Map<string, LiveCaseRow[]>();
  if (liveSourceIds.length) {
    const placeholders = liveSourceIds.map(() => "?").join(",");
    const stored = await db.prepare(`SELECT source_id, snapshot_version, observed_at, received_at, expires_at,
      row_count, validated_rows_json, rows_sha256 FROM live_case_snapshots
      WHERE source_id IN (${placeholders})`).bind(...liveSourceIds).all<LiveCaseSnapshot>();
    const nowMs = Date.now();
    let totalSnapshotBytes = 0;
    for (const snapshot of stored.results) {
      if (Date.parse(snapshot.expires_at) <= nowMs) continue;
      const observedMs = Date.parse(snapshot.observed_at); const receivedMs = Date.parse(snapshot.received_at);
      if (sourceDefinition(snapshot.source_id).identityMode !== "LIVE_UNRESOLVED" ||
          !Number.isFinite(observedMs) || new Date(observedMs).toISOString() !== snapshot.observed_at ||
          !Number.isFinite(receivedMs) || new Date(receivedMs).toISOString() !== snapshot.received_at ||
          receivedMs < observedMs || receivedMs - observedMs > 5 * 60_000 ||
          Date.parse(snapshot.expires_at) !== observedMs + 15 * 60_000) {
        return errorResponse(503, "LIVE_SNAPSHOT_INVALID", "Live case snapshot could not be validated");
      }
      let rows: LiveCaseRow[];
      try { rows = parseLiveSnapshotRows(snapshot); }
      catch { return errorResponse(503, "LIVE_SNAPSHOT_INVALID", "Live case snapshot could not be validated"); }
      totalSnapshotBytes += new TextEncoder().encode(snapshot.validated_rows_json).byteLength;
      if (totalSnapshotBytes > LIVE_CASE_MAX_API_BYTES) return errorResponse(503, "LIVE_SNAPSHOT_INVALID", "Live case snapshot exceeds the read limit");
      if (rows.length > LIVE_CASE_MAX_ROWS || await liveRowsSha256(snapshot.validated_rows_json) !== snapshot.rows_sha256) {
        return errorResponse(503, "LIVE_SNAPSHOT_INVALID", "Live case snapshot could not be validated");
      }
      if (Date.parse(snapshot.expires_at) <= Date.now()) continue;
      snapshots.set(snapshot.source_id, snapshot);
      rowsBySource.set(snapshot.source_id, rows);
    }
  }
  const currentVersions = Object.fromEntries(liveSourceIds.map((id) => [id, snapshots.get(id)?.snapshot_version ?? null]));
  if (cursorRaw && (JSON.stringify(Object.entries(cursor.snapshotVersions).sort()) !== JSON.stringify(Object.entries(currentVersions).sort()))) {
    return errorResponse(409, "SNAPSHOT_CHANGED", "Live snapshot changed; reload the complete case list");
  }

  const liveCandidates: Array<{ snapshot: LiveCaseSnapshot; row: LiveCaseRow; ordinal: number; id: string }> = [];
  let liveTotal = 0;
  for (const snapshot of snapshots.values()) {
    const rows = rowsBySource.get(snapshot.source_id) ?? [];
    rows.forEach((row, ordinal) => {
      if (!rowMatchesLiveFilters(row, snapshot, url.searchParams, dateRange, jurisdiction)) return;
      liveTotal += 1;
      liveCandidates.push({ snapshot, row, ordinal, id: `live:${snapshot.snapshot_version}:${ordinal}` });
    });
  }
  liveCandidates.sort((left, right) => right.row.accepted_at.localeCompare(left.row.accepted_at) || right.id.localeCompare(left.id));
  const livePage = liveCandidates.slice(cursor.liveOffset, cursor.liveOffset + limit + 1);

  const trackedSourceIds = config.publicSourceIds.filter((id) => sourceDefinition(id).identityMode === "TRACKED");
  const conditions: string[] = [];
  const bindings: (string | number)[] = [];
  if (trackedSourceIds.length === 0) conditions.push("0 = 1");
  else { conditions.push(`source_id IN (${trackedSourceIds.map(() => "?").join(",")})`); bindings.push(...trackedSourceIds); }
  if (status) { conditions.push("normalized_status = ?"); bindings.push(status); }
  if (listingState) { conditions.push("listing_state = ?"); bindings.push(listingState); }
  if (district) { conditions.push("district = ?"); bindings.push(district); }
  if (caseType) { conditions.push("case_type = ?"); bindings.push(caseType); }
  if (sourceId) { conditions.push("source_id = ?"); bindings.push(sourceId); }
  if (jurisdiction) { conditions.push("jurisdiction_code = ?"); bindings.push(jurisdiction); }
  if (dateRange) { conditions.push("accepted_at >= ? AND accepted_at < ?"); bindings.push(dateRange.start, dateRange.end); }
  if (cursor.tracked) {
    conditions.push("(accepted_at < ? OR (accepted_at = ? AND id < ?))");
    bindings.push(cursor.tracked.acceptedAt, cursor.tracked.acceptedAt, cursor.tracked.id);
  }
  const result = await db.prepare(`SELECT ${SELECT_COLUMNS} FROM cases WHERE ${conditions.join(" AND ")}
    ORDER BY accepted_at DESC, id DESC LIMIT ?`).bind(...bindings, limit + 1).all<CaseApiRow>();
  const trackedRows = result.results;
  const merged: Array<{ kind: "TRACKED"; row: CaseApiRow } | { kind: "LIVE_UNRESOLVED"; item: typeof liveCandidates[number] }> = [];
  let ti = 0; let li = 0;
  while (merged.length < limit + 1 && (ti < trackedRows.length || li < livePage.length)) {
    const tracked = trackedRows[ti]; const live = livePage[li];
    if (tracked && (!live || tracked.accepted_at > live.row.accepted_at ||
        (tracked.accepted_at === live.row.accepted_at && tracked.id > live.id))) {
      merged.push({ kind: "TRACKED", row: tracked }); ti += 1;
    } else if (live) { merged.push({ kind: "LIVE_UNRESOLVED", item: live }); li += 1; }
  }
  const hasMore = merged.length > limit || trackedRows.length > ti || liveCandidates.length > cursor.liveOffset + li;
  const page = merged.slice(0, limit);
  const pageTracked = page.filter((entry): entry is { kind: "TRACKED"; row: CaseApiRow } => entry.kind === "TRACKED").map((entry) => entry.row);
  const coordinates = await loadCoordinateMap(db, pageTracked, config);
  const data = page.map((entry) => entry.kind === "TRACKED"
    ? (() => { const resolved = resolveCoordinates(entry.row, coordinates, config); return serializeCase(entry.row, config, resolved.coordinates, resolved.precision); })()
    : serializeLiveCase(entry.item.snapshot, entry.item.row, entry.item.ordinal, Date.now(), config));
  const lastTracked = pageTracked.at(-1);
  const liveConsumed = page.filter((entry) => entry.kind === "LIVE_UNRESOLVED").length;
  const nextCursor = hasMore ? encodeCursor({
    tracked: lastTracked ? { acceptedAt: lastTracked.accepted_at, id: lastTracked.id } : cursor.tracked,
    liveOffset: cursor.liveOffset + liveConsumed,
    snapshotVersions: currentVersions,
  }) : null;
  return jsonResponse({ data, next_cursor: nextCursor, meta: {
    ...API_ATTRIBUTION, limit, listing_state: listingState, date: dateRange?.date ?? null,
    scope: { source_id: scope.sourceId, jurisdiction: scope.jurisdiction },
    record_counts: { tracked: page.filter((entry) => entry.kind === "TRACKED").length, live_unresolved: liveConsumed },
    live_unresolved_total: liveTotal,
  } }, 200, liveSourceIds.length ? "no-store" : "public, max-age=10, stale-while-revalidate=20");
}

const ARCHIVE_PAGE_SIZE = 20;
const ARCHIVE_SEARCH_WINDOW = 200;

async function archiveFilters(request: Request): Promise<Record<string, unknown> | null> {
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return null;
  if (!request.body || Number(request.headers.get("content-length")) > 4096) return null;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(4096);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > bytes.length) return null;
      bytes.set(value, size);
      size += value.byteLength;
    }
    const input: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, size)));
    if (!input || typeof input !== "object" || Array.isArray(input)) return null;
    if (Object.keys(input).some(key => !["keyword", "listing", "status", "cursor"].includes(key))) return null;
    return input as Record<string, unknown>;
  } catch {
    return null;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Authenticated archive POST only. Keyset pages never append live snapshots or request geocodes. */
export async function searchArchiveCases(request: Request, db: D1Database, config: AppConfig): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const scope = parsePublicScope(request, config);
  if (scope instanceof Response) return scope;
  const range = taipeiDayRange(params.get("date") ?? "");
  if (!range || [...params.keys()].some(key => key !== "date" && key !== "source_id")) {
    return errorResponse(400, "INVALID_RANGE", "請選擇有效日期及資料範圍");
  }
  if (scope.sourceId && sourceDefinition(scope.sourceId).identityMode !== "TRACKED") {
    return errorResponse(400, "INVALID_SCOPE", "請選擇官方清單版本");
  }
  const input = await archiveFilters(request);
  const { keyword = "", listing = "", status = "", cursor = null } = input ?? {};
  if (!input || typeof keyword !== "string" || keyword.length > 100 ||
      typeof status !== "string" || (status && !isNormalizedStatus(status)) ||
      (listing !== "" && listing !== "ACTIVE" && listing !== "NOT_LISTED") ||
      (cursor !== null && (typeof cursor !== "string" || !cursor || cursor.length > 1024))) {
    return errorResponse(400, "INVALID_FILTER", "篩選條件無效");
  }
  const filter = scope.sourceId ? { sql: "source_id = ?", bindings: [scope.sourceId] } : trackedPublicSql(config);
  const conditions = [filter.sql, "accepted_at >= ? AND accepted_at < ?"];
  const bindings = [...filter.bindings, range.start, range.end];
  if (listing) { conditions.push("listing_state = ?"); bindings.push(listing); }
  if (status) { conditions.push("normalized_status = ?"); bindings.push(status); }
  if (cursor) {
    const position = decodeCursor(cursor);
    if (!position || isUnifiedCursor(position) || !position.id || position.acceptedAt < range.start || position.acceptedAt >= range.end) {
      return errorResponse(400, "INVALID_CURSOR", "請重新查詢");
    }
    conditions.push("(accepted_at,id) < (?,?)");
    bindings.push(position.acceptedAt, position.id);
  }
  // Pin the day range index. Otherwise SQLite can sort matching rows from every
  // county or scan the entire status index before applying the day boundary.
  const index = scope.sourceId ? "idx_cases_source_accepted_at" : "idx_cases_accepted_at";
  const bound = keyword.trim() ? ARCHIVE_SEARCH_WINDOW : ARCHIVE_PAGE_SIZE;
  const { results } = await db.prepare(`SELECT ${SELECT_COLUMNS} FROM cases INDEXED BY ${index}
    WHERE ${conditions.join(" AND ")} ORDER BY accepted_at DESC, id DESC LIMIT ?`)
    .bind(...bindings, bound + 1).all<CaseApiRow>();

  const data: Record<string, unknown>[] = [];
  let scanned = 0;
  for (const row of results) {
    if (scanned >= bound || data.length >= ARCHIVE_PAGE_SIZE) break;
    scanned++;
    // Do not use SQL LIKE on private location_raw or location_normalized, even for counting hits.
    if (keyword.trim() && !filterHistoryCases([searchableCaseFields(row, config)], keyword, "", "", HISTORY_STATUS_LABELS).length) continue;
    data.push(serializeCase(row, config));
  }
  const last = results[scanned - 1];
  const next = last && scanned < results.length ? encodeCursor({ acceptedAt: last.accepted_at, id: last.id }) : null;
  return jsonResponse({ data, next_cursor: next, meta: {
    ...API_ATTRIBUTION, date: range.date, source_id: scope.sourceId, scanned, limit: ARCHIVE_PAGE_SIZE,
  } });
}

export async function getCase(caseId: string, db: D1Database, config: AppConfig, activeOnly = false): Promise<Response> {
  const publicFilter = trackedPublicSql(config);
  const row = await db.prepare(`SELECT ${SELECT_COLUMNS} FROM cases WHERE id = ? AND ${publicFilter.sql}${activeOnly ? " AND listing_state = 'ACTIVE'" : ""}`)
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
  created_at: string;
}

export async function listCaseEvents(caseId: string, db: D1Database, config: AppConfig, activeOnly = false): Promise<Response> {
  const publicFilter = trackedPublicSql(config);
  const exists = await db.prepare(`SELECT id, district FROM cases WHERE id = ? AND ${publicFilter.sql}${activeOnly ? " AND listing_state = 'ACTIVE'" : ""}`)
    .bind(caseId, ...publicFilter.bindings).first<{ id: string; district: string | null }>();
  if (!exists) return errorResponse(404, "CASE_NOT_FOUND", "Case not found");
  const result = await db.prepare(`
    SELECT id, event_type, old_value, new_value, observed_at, created_at
    FROM case_events WHERE case_id = ? ${activeOnly ? "AND EXISTS (SELECT 1 FROM cases WHERE id = case_events.case_id AND listing_state = 'ACTIVE')" : ""}
    ORDER BY observed_at ASC, id ASC LIMIT 501
  `).bind(caseId).all<EventRow>();
  const hasMore = result.results.length > 500;
  const events = result.results.slice(0, 500);
  return jsonResponse({
    data: projectPublicEvents(events.map((event) => ({
      ...event,
      observed_at_taipei: taipeiDisplay(event.observed_at),
    })), config, exists.district ?? null),
    meta: { ...API_ATTRIBUTION, event_history_limit: 500, has_more: hasMore },
  }, 200, "public, max-age=10");
}
