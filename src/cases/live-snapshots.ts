import type { CaseObservation } from "../crawler/types";
import type { SourceDefinition } from "../sources/registry";
import { isNormalizedStatus } from "./status";

export const LIVE_CASE_FRESH_MS = 5 * 60_000;
export const LIVE_CASE_MAX_AGE_MS = 15 * 60_000;
export const LIVE_CASE_MAX_ROWS = 200;
export const LIVE_CASE_MAX_API_BYTES = 2 * 1_048_576;

export interface LiveCaseRow {
  accepted_at: string;
  case_class: string;
  case_type: string | null;
  district: string | null;
  location: string;
  dispatch_units?: string[];
  raw_status: string;
  normalized_status: CaseObservation["normalizedStatus"];
}

export interface LiveCaseSnapshot {
  source_id: string;
  snapshot_version: string;
  observed_at: string;
  received_at: string;
  expires_at: string;
  row_count: number;
  validated_rows_json: string;
  rows_sha256: string;
}

export function liveRowsFromObservations(observations: readonly CaseObservation[]): LiveCaseRow[] {
  if (observations.length > LIVE_CASE_MAX_ROWS) throw new Error("LIVE_SNAPSHOT_ROW_COUNT_INVALID");
  return observations.map((row) => ({
    accepted_at: row.acceptedAt, case_class: row.caseClass, case_type: row.caseType,
    district: row.district, location: row.locationRaw, dispatch_units: row.dispatchUnits,
    raw_status: row.rawStatus,
    normalized_status: row.normalizedStatus,
  }));
}

export async function liveRowsSha256(rowsJson: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rowsJson));
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}

export async function buildLiveCaseSnapshot(
  source: SourceDefinition,
  observedAt: string,
  observations: readonly CaseObservation[],
  receivedAt = new Date().toISOString(),
): Promise<LiveCaseSnapshot> {
  if (source.identityMode !== "LIVE_UNRESOLVED") throw new Error("SOURCE_IS_NOT_LIVE_UNRESOLVED");
  const observedMs = Date.parse(observedAt);
  const receivedMs = Date.parse(receivedAt);
  if (!Number.isFinite(observedMs) || new Date(observedMs).toISOString() !== observedAt ||
      !Number.isFinite(receivedMs) || new Date(receivedMs).toISOString() !== receivedAt ||
      receivedMs < observedMs || receivedMs - observedMs > 5 * 60_000) throw new Error("LIVE_SNAPSHOT_TIMESTAMP_INVALID");
  const rows = liveRowsFromObservations(observations);
  const validatedRowsJson = JSON.stringify(rows);
  if (new TextEncoder().encode(validatedRowsJson).byteLength > LIVE_CASE_MAX_API_BYTES) {
    throw new Error("LIVE_SNAPSHOT_TOO_LARGE");
  }
  const rowsSha256 = await liveRowsSha256(validatedRowsJson);
  const snapshot: LiveCaseSnapshot = {
    source_id: source.id, snapshot_version: crypto.randomUUID(), observed_at: observedAt,
    received_at: receivedAt, expires_at: new Date(observedMs + LIVE_CASE_MAX_AGE_MS).toISOString(),
    row_count: rows.length, validated_rows_json: validatedRowsJson, rows_sha256: rowsSha256,
  };
  return snapshot;
}

export function liveCaseSnapshotUpsert(db: D1Database, snapshot: LiveCaseSnapshot): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO live_case_snapshots
      (source_id, snapshot_version, observed_at, received_at, expires_at, row_count, validated_rows_json, rows_sha256)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source_id) DO UPDATE SET
      snapshot_version=excluded.snapshot_version, observed_at=excluded.observed_at,
      received_at=excluded.received_at, expires_at=excluded.expires_at,
      row_count=excluded.row_count, validated_rows_json=excluded.validated_rows_json,
      rows_sha256=excluded.rows_sha256
    WHERE excluded.observed_at > live_case_snapshots.observed_at
    RETURNING source_id
  `).bind(snapshot.source_id, snapshot.snapshot_version, snapshot.observed_at, snapshot.received_at,
    snapshot.expires_at, snapshot.row_count, snapshot.validated_rows_json, snapshot.rows_sha256);
}

/** Run after the latest-snapshot upsert in the same D1 batch. Content is
 * de-duplicated, but every accepted observation receives its own version. */
export function liveCaseHistoryContentInsert(db: D1Database, snapshot: LiveCaseSnapshot,
  publicAtObservation: boolean): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO live_case_snapshot_contents
      (source_id, rows_sha256, row_count, validated_rows_json)
    SELECT ?, ?, ?, ?
    WHERE ?=1 AND EXISTS (SELECT 1 FROM live_case_snapshots
      WHERE source_id=? AND snapshot_version=?)
    ON CONFLICT(source_id, rows_sha256) DO NOTHING
  `).bind(snapshot.source_id, snapshot.rows_sha256, snapshot.row_count, snapshot.validated_rows_json,
    publicAtObservation ? 1 : 0, snapshot.source_id, snapshot.snapshot_version);
}

export function liveCaseHistoryVersionInsert(db: D1Database, snapshot: LiveCaseSnapshot,
  publicAtObservation: boolean): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO live_case_snapshot_history
      (source_id, snapshot_version, observed_at, received_at, row_count, rows_sha256)
    SELECT ?, ?, ?, ?, ?, ?
    WHERE ?=1 AND EXISTS (SELECT 1 FROM live_case_snapshots
      WHERE source_id=? AND snapshot_version=?)
    ON CONFLICT(source_id, snapshot_version) DO NOTHING
  `).bind(snapshot.source_id, snapshot.snapshot_version, snapshot.observed_at, snapshot.received_at,
    snapshot.row_count, snapshot.rows_sha256, publicAtObservation ? 1 : 0,
    snapshot.source_id, snapshot.snapshot_version);
}

export function parseLiveSnapshotRows(snapshot: Pick<LiveCaseSnapshot, "row_count" | "validated_rows_json">): LiveCaseRow[] {
  const rows: unknown = JSON.parse(snapshot.validated_rows_json);
  if (!Array.isArray(rows) || rows.length !== snapshot.row_count || rows.length > LIVE_CASE_MAX_ROWS ||
      !rows.every((row) => row && typeof row === "object" && !Array.isArray(row) &&
        typeof row.accepted_at === "string" && Number.isFinite(Date.parse(row.accepted_at)) &&
        typeof row.case_class === "string" && (row.case_type === null || typeof row.case_type === "string") &&
        (row.district === null || typeof row.district === "string") && typeof row.location === "string" &&
        (row.dispatch_units === undefined || (Array.isArray(row.dispatch_units) &&
          row.dispatch_units.length <= 64 && row.dispatch_units.every((unit: unknown) => typeof unit === "string" && unit.length <= 256))) &&
        typeof row.raw_status === "string" && typeof row.normalized_status === "string" && isNormalizedStatus(row.normalized_status) &&
        Object.keys(row).every((key) => ["accepted_at", "case_class", "case_type", "district", "location", "dispatch_units", "raw_status", "normalized_status"].includes(key)))) {
    throw new Error("LIVE_SNAPSHOT_STORAGE_CORRUPT");
  }
  return rows as LiveCaseRow[];
}
