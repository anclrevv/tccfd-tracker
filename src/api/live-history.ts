import type { AppConfig } from "../config";
import { LIVE_CASE_MAX_API_BYTES, liveRowsSha256, parseLiveSnapshotRows } from "../cases/live-snapshots";
import { sourceDefinition } from "../sources/registry";
import { errorResponse, jsonResponse, taipeiDisplay } from "./common";
import { taipeiDayRange } from "./date";
import { publicLocation } from "./location";
import { parsePublicScope } from "./public-scope";

interface ArchivedSnapshot {
  source_id: string;
  snapshot_version: string;
  observed_at: string;
  received_at: string;
  row_count: number;
  validated_rows_json: string;
  rows_sha256: string;
}

function livePublicSource(request: Request, config: AppConfig): string | Response {
  const scope = parsePublicScope(request, config);
  if (scope instanceof Response) return scope;
  if (!scope.sourceId) return errorResponse(400, "SOURCE_REQUIRED", "A public source_id is required");
  if (sourceDefinition(scope.sourceId).identityMode !== "LIVE_UNRESOLVED") {
    return errorResponse(400, "SOURCE_NOT_LIVE", "This source has tracked case history");
  }
  return scope.sourceId;
}

export async function listLiveHistory(request: Request, db: D1Database, config: AppConfig): Promise<Response> {
  const sourceId = livePublicSource(request, config);
  if (sourceId instanceof Response) return sourceId;
  const params = new URL(request.url).searchParams;
  const date = params.get("date");
  const range = date ? taipeiDayRange(date) : null;
  if (!range) return errorResponse(400, "INVALID_DATE", "A valid Asia/Taipei date is required");
  const before = params.get("before");
  if (before && (!Number.isFinite(Date.parse(before)) || new Date(before).toISOString() !== before)) {
    return errorResponse(400, "INVALID_CURSOR", "Invalid history cursor");
  }
  const rows = await db.prepare(`SELECT snapshot_version, observed_at, received_at, row_count
    FROM live_case_snapshot_history WHERE source_id=? AND observed_at>=? AND observed_at<?
      AND observed_at<? ORDER BY observed_at DESC LIMIT 101`)
    .bind(sourceId, range.start, range.end, before ?? range.end).all<Pick<ArchivedSnapshot,
      "snapshot_version" | "observed_at" | "received_at" | "row_count">>();
  const hasMore = rows.results.length > 100;
  const page = rows.results.slice(0, 100);
  return jsonResponse({ data: page, next_before: hasMore ? page.at(-1)?.observed_at : null,
    meta: { source_id: sourceId, date, historical_listing_versions: true,
      note: "Each version is an observed official list; rows are not linked to permanent case identities." } });
}

export async function getLiveHistoryVersion(request: Request, db: D1Database, config: AppConfig,
  version: string): Promise<Response> {
  const sourceId = livePublicSource(request, config);
  if (sourceId instanceof Response) return sourceId;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(version)) {
    return errorResponse(400, "INVALID_VERSION", "Invalid snapshot version");
  }
  const snapshot = await db.prepare(`SELECT h.source_id, h.snapshot_version, h.observed_at, h.received_at,
    h.row_count, c.validated_rows_json, h.rows_sha256 FROM live_case_snapshot_history h
    JOIN live_case_snapshot_contents c ON c.source_id=h.source_id AND c.rows_sha256=h.rows_sha256
    WHERE h.source_id=? AND h.snapshot_version=? LIMIT 1`).bind(sourceId, version).first<ArchivedSnapshot>();
  if (!snapshot) return errorResponse(404, "NOT_FOUND", "History version not found");
  if (new TextEncoder().encode(snapshot.validated_rows_json).byteLength > LIVE_CASE_MAX_API_BYTES ||
      await liveRowsSha256(snapshot.validated_rows_json) !== snapshot.rows_sha256) {
    return errorResponse(503, "HISTORY_INVALID", "Stored history could not be validated");
  }
  let rows;
  try { rows = parseLiveSnapshotRows(snapshot); }
  catch { return errorResponse(503, "HISTORY_INVALID", "Stored history could not be validated"); }
  const source = sourceDefinition(sourceId);
  return jsonResponse({ data: rows.map((row, ordinal) => ({
    record_kind: "LIVE_UNRESOLVED", identity_state: "UNRESOLVED",
    // This identifier is valid only within this immutable list version.
    id: `live:${version}:${ordinal}`, snapshot_row_ordinal: ordinal,
    source_id: sourceId, municipality: source.municipality,
    accepted_at: row.accepted_at, accepted_at_taipei: taipeiDisplay(row.accepted_at),
    case_class: row.case_class, case_type: row.case_type, district: row.district,
    location: publicLocation(row.location, row.location, row.district, config.publicLocationPrecision),
    raw_status: row.raw_status, normalized_status: row.normalized_status,
    dispatch_units: row.dispatch_units ?? [], history_available: false,
  })), meta: { source_id: sourceId, snapshot_version: version, observed_at: snapshot.observed_at,
    received_at: snapshot.received_at, row_count: snapshot.row_count,
    historical_listing_version: true, permanent_case_identity: false } });
}
