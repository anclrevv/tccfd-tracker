/**
 * Persistence adapter for the Taoyuan natural multipage canary.
 *
 * This module is deliberately monitoring-only. It stores sanitized metadata
 * from an already-evaluated canary report; it never fetches an official page,
 * writes cases/events, or participates in reconciliation.
 *
 * The migration for the two tables is intentionally kept separate from this
 * adapter so a production schema change can be reviewed by the orchestrator.
 */

import type { TaoyuanCanaryReport } from "./taoyuan-multipage-canary";

export const TAOYUAN_CANARY_STATE_TABLE = "monitoring_taoyuan_canary_state" as const;
export const TAOYUAN_CANARY_EVIDENCE_TABLE = "monitoring_taoyuan_canary_evidence" as const;
export const TAOYUAN_CANARY_SOURCE_ID = "taoyuan-fire" as const;
/**
 * Evidence is diagnostic metadata, not an archival crawler-run copy.  The
 * durable state row retains the first confirmed natural multipage proof, so
 * old per-run rows can be safely bounded without weakening that conclusion.
 */
export const TAOYUAN_CANARY_EVIDENCE_RETENTION_DAYS = 30;
export const TAOYUAN_CANARY_EVIDENCE_MAX_ROWS = 10_000;

export type HistoricalTaoyuanCanaryStatus = "UNCONFIRMED" | "CONFIRMED";
export type CurrentTaoyuanMultipageHealth =
  | "CURRENT_MULTIPAGE_HEALTHY"
  | "CURRENT_SINGLE_PAGE_HEALTHY"
  | "CURRENT_FAIL_CLOSED"
  | "CURRENT_UNKNOWN";

export interface TaoyuanCurrentHealthInput {
  status: CurrentTaoyuanMultipageHealth;
  observed_at?: string | null;
  run_id?: number | null;
  parser_version?: string | null;
  page_count?: number | null;
  source_page_count?: number | null;
  total_rows?: number | null;
  listing_complete?: boolean | null;
  duplicate_count?: number | null;
  reconciliation_error_count?: number | null;
  case_not_listed_count?: number | null;
  abnormal_case_not_listed?: boolean | null;
}

export interface PersistTaoyuanCanaryInput {
  report: TaoyuanCanaryReport;
  /** The scheduler's observation time, not a generated report timestamp. */
  observed_at: string;
  /** Required when the report retains historical evidence after a later one-page run. */
  current?: TaoyuanCurrentHealthInput;
}

export interface PersistTaoyuanCanaryResult {
  evidence_key: string;
  evidence_inserted: boolean;
  historical_status: HistoricalTaoyuanCanaryStatus;
  historical_confirmation_recorded: boolean;
  current_status: CurrentTaoyuanMultipageHealth;
}

export interface TaoyuanCanaryStateRow {
  source_id: string;
  historical_status: HistoricalTaoyuanCanaryStatus;
  first_confirmed_at: string | null;
  first_confirmed_run_id: number | null;
  first_confirmed_parser_version: string | null;
  first_confirmed_page_count: number | null;
  first_confirmed_source_page_count: number | null;
  first_confirmed_total_rows: number | null;
  first_confirmed_listing_complete: number | null;
  first_confirmed_duplicate_count: number;
  first_confirmed_reconciliation_error_count: number;
  current_status: CurrentTaoyuanMultipageHealth;
  current_observed_at: string | null;
  current_run_id: number | null;
  current_parser_version: string | null;
  current_page_count: number | null;
  current_source_page_count: number | null;
  current_total_rows: number | null;
  current_listing_complete: number | null;
  current_duplicate_count: number;
  current_reconciliation_error_count: number;
  current_case_not_listed_count: number | null;
  current_abnormal_case_not_listed: number;
  last_evidence_key: string | null;
  updated_at: string;
}

interface D1RunResult {
  meta?: { changes?: number };
}

function finiteNonNegative(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function integerOrNull(value: number | null | undefined): number | null {
  const normalized = finiteNonNegative(value);
  return normalized !== null && Number.isInteger(normalized) ? normalized : null;
}

function validIso(value: string): boolean {
  return value.length > 0 && Number.isFinite(Date.parse(value));
}

function nullableString(value: string | null | undefined): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function boolInt(value: boolean | null | undefined): number {
  return value === true ? 1 : 0;
}

function normalizedCurrentStatus(input: PersistTaoyuanCanaryInput): CurrentTaoyuanMultipageHealth {
  if (input.current) {
    const projection = input.current;
    const pageCount = integerOrNull(projection.page_count);
    const sourcePageCount = integerOrNull(projection.source_page_count);
    const listingComplete = projection.listing_complete === true;
    const duplicateCount = integerOrNull(projection.duplicate_count) ?? 0;
    const reconciliationErrorCount = integerOrNull(projection.reconciliation_error_count) ?? 0;
    if (projection.status === "CURRENT_MULTIPAGE_HEALTHY") {
      return pageCount !== null && sourcePageCount !== null && pageCount >= 2 && sourcePageCount >= 2 &&
        listingComplete && duplicateCount === 0 && reconciliationErrorCount === 0
        ? projection.status : "CURRENT_FAIL_CLOSED";
    }
    if (projection.status === "CURRENT_SINGLE_PAGE_HEALTHY") {
      return pageCount === 1 && sourcePageCount === 1 && listingComplete && duplicateCount === 0 && reconciliationErrorCount === 0
        ? projection.status : "CURRENT_UNKNOWN";
    }
    return projection.status;
  }
  // A historical confirmation retained by evaluateTaoyuanMultipageCanary does
  // not prove the current page count. Treat it as unknown unless the runtime
  // supplies an explicit current-health projection.
  return input.report.status === "MULTIPAGE_FAIL_CLOSED" ? "CURRENT_FAIL_CLOSED" : "CURRENT_UNKNOWN";
}

function confirmationEligible(report: TaoyuanCanaryReport): boolean {
  return report.status === "NATURAL_MULTIPAGE_CONFIRMED" &&
    report.evidence.natural_multipage === true &&
    report.listing_complete === true &&
    (report.page_count ?? 0) >= 2 &&
    (report.source_page_count ?? 0) >= 2 &&
    report.duplicates.count === 0 &&
    report.reconciliation_errors.count === 0 &&
    report.case_not_listed.abnormal === false;
}

function evidenceKey(input: PersistTaoyuanCanaryInput): string {
  const runId = input.report.evidence.run_id;
  if (runId !== null) return `crawler-run:${runId}`;
  const report = input.report;
  return [input.observed_at, report.status, report.timestamp ?? "none", report.page_count ?? "none",
    report.source_page_count ?? "none", report.total_rows ?? "none"].join("|");
}

function currentProjection(input: PersistTaoyuanCanaryInput): TaoyuanCurrentHealthInput {
  const explicit = input.current;
  if (explicit) return { ...explicit, status: normalizedCurrentStatus(input) };
  const report = input.report;
  return {
    status: normalizedCurrentStatus(input),
    observed_at: input.observed_at,
    run_id: null,
    parser_version: report.parser_version,
    page_count: null,
    source_page_count: null,
    total_rows: null,
    listing_complete: null,
    duplicate_count: report.duplicates.count,
    reconciliation_error_count: report.reconciliation_errors.count,
    case_not_listed_count: report.case_not_listed.count,
    abnormal_case_not_listed: report.case_not_listed.abnormal,
  };
}

/**
 * Persist one evaluated report and its current-health projection atomically.
 * The migration must create the two monitoring tables before this is called.
 */
export async function persistTaoyuanCanary(
  db: D1Database,
  input: PersistTaoyuanCanaryInput,
): Promise<PersistTaoyuanCanaryResult> {
  if (input.report.source_id !== TAOYUAN_CANARY_SOURCE_ID) throw new Error("TAO canary source mismatch");
  if (!validIso(input.observed_at)) throw new Error("TAO canary observed_at must be an ISO timestamp");

  const report = input.report;
  const projection = currentProjection(input);
  const currentObservedAt = nullableString(projection.observed_at) ?? input.observed_at;
  if (!validIso(currentObservedAt)) throw new Error("TAO current health observed_at must be an ISO timestamp");
  const key = evidenceKey(input);
  const eligible = confirmationEligible(report);
  const historicalStatus: HistoricalTaoyuanCanaryStatus = eligible ? "CONFIRMED" : "UNCONFIRMED";
  const currentStatusValue = normalizedCurrentStatus(input);
  const duplicateCount = integerOrNull(projection.duplicate_count) ?? report.duplicates.count;
  const reconciliationErrorCount = integerOrNull(projection.reconciliation_error_count) ?? report.reconciliation_errors.count;

  const evidence = db.prepare(`
    INSERT OR IGNORE INTO ${TAOYUAN_CANARY_EVIDENCE_TABLE} (
      source_id, observation_key, observed_at, report_status, historical_confirmation,
      current_status, crawler_run_id, parser_version, page_count, source_page_count,
      total_rows, listing_complete, duplicate_count, reconciliation_error_count,
      case_not_listed_count, abnormal_case_not_listed, reasons_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    TAOYUAN_CANARY_SOURCE_ID,
    key,
    input.observed_at,
    report.status,
    eligible ? 1 : 0,
    currentStatusValue,
    Number.isInteger(report.evidence.run_id) ? report.evidence.run_id : null,
    nullableString(report.parser_version),
    integerOrNull(report.page_count),
    integerOrNull(report.source_page_count),
    integerOrNull(report.total_rows),
    report.listing_complete === null ? null : boolInt(report.listing_complete),
    duplicateCount,
    reconciliationErrorCount,
    integerOrNull(projection.case_not_listed_count) ?? report.case_not_listed.count,
    boolInt(projection.abnormal_case_not_listed ?? report.case_not_listed.abnormal),
    JSON.stringify(report.reasons.slice(0, 32)),
    input.observed_at,
  );

  const state = db.prepare(`
    INSERT INTO ${TAOYUAN_CANARY_STATE_TABLE} (
      source_id, historical_status, first_confirmed_at, first_confirmed_run_id,
      first_confirmed_parser_version, first_confirmed_page_count,
      first_confirmed_source_page_count, first_confirmed_total_rows,
      first_confirmed_listing_complete, first_confirmed_duplicate_count,
      first_confirmed_reconciliation_error_count, current_status, current_observed_at,
      current_run_id, current_parser_version, current_page_count,
      current_source_page_count, current_total_rows, current_listing_complete,
      current_duplicate_count, current_reconciliation_error_count,
      current_case_not_listed_count, current_abnormal_case_not_listed,
      last_evidence_key, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source_id) DO UPDATE SET
      historical_status = CASE WHEN ${TAOYUAN_CANARY_STATE_TABLE}.historical_status = 'CONFIRMED' OR excluded.historical_status = 'CONFIRMED' THEN 'CONFIRMED' ELSE 'UNCONFIRMED' END,
      first_confirmed_at = CASE WHEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_at IS NOT NULL THEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_at WHEN excluded.historical_status = 'CONFIRMED' THEN excluded.first_confirmed_at ELSE NULL END,
      first_confirmed_run_id = CASE WHEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_at IS NOT NULL THEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_run_id WHEN excluded.historical_status = 'CONFIRMED' THEN excluded.first_confirmed_run_id ELSE NULL END,
      first_confirmed_parser_version = CASE WHEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_at IS NOT NULL THEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_parser_version WHEN excluded.historical_status = 'CONFIRMED' THEN excluded.first_confirmed_parser_version ELSE NULL END,
      first_confirmed_page_count = CASE WHEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_at IS NOT NULL THEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_page_count WHEN excluded.historical_status = 'CONFIRMED' THEN excluded.first_confirmed_page_count ELSE NULL END,
      first_confirmed_source_page_count = CASE WHEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_at IS NOT NULL THEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_source_page_count WHEN excluded.historical_status = 'CONFIRMED' THEN excluded.first_confirmed_source_page_count ELSE NULL END,
      first_confirmed_total_rows = CASE WHEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_at IS NOT NULL THEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_total_rows WHEN excluded.historical_status = 'CONFIRMED' THEN excluded.first_confirmed_total_rows ELSE NULL END,
      first_confirmed_listing_complete = CASE WHEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_at IS NOT NULL THEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_listing_complete WHEN excluded.historical_status = 'CONFIRMED' THEN excluded.first_confirmed_listing_complete ELSE NULL END,
      first_confirmed_duplicate_count = CASE WHEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_at IS NOT NULL THEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_duplicate_count WHEN excluded.historical_status = 'CONFIRMED' THEN excluded.first_confirmed_duplicate_count ELSE 0 END,
      first_confirmed_reconciliation_error_count = CASE WHEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_at IS NOT NULL THEN ${TAOYUAN_CANARY_STATE_TABLE}.first_confirmed_reconciliation_error_count WHEN excluded.historical_status = 'CONFIRMED' THEN excluded.first_confirmed_reconciliation_error_count ELSE 0 END,
      current_status = CASE WHEN excluded.current_observed_at >= COALESCE(${TAOYUAN_CANARY_STATE_TABLE}.current_observed_at, '') THEN excluded.current_status ELSE ${TAOYUAN_CANARY_STATE_TABLE}.current_status END,
      current_observed_at = CASE WHEN excluded.current_observed_at >= COALESCE(${TAOYUAN_CANARY_STATE_TABLE}.current_observed_at, '') THEN excluded.current_observed_at ELSE ${TAOYUAN_CANARY_STATE_TABLE}.current_observed_at END,
      current_run_id = CASE WHEN excluded.current_observed_at >= COALESCE(${TAOYUAN_CANARY_STATE_TABLE}.current_observed_at, '') THEN excluded.current_run_id ELSE ${TAOYUAN_CANARY_STATE_TABLE}.current_run_id END,
      current_parser_version = CASE WHEN excluded.current_observed_at >= COALESCE(${TAOYUAN_CANARY_STATE_TABLE}.current_observed_at, '') THEN excluded.current_parser_version ELSE ${TAOYUAN_CANARY_STATE_TABLE}.current_parser_version END,
      current_page_count = CASE WHEN excluded.current_observed_at >= COALESCE(${TAOYUAN_CANARY_STATE_TABLE}.current_observed_at, '') THEN excluded.current_page_count ELSE ${TAOYUAN_CANARY_STATE_TABLE}.current_page_count END,
      current_source_page_count = CASE WHEN excluded.current_observed_at >= COALESCE(${TAOYUAN_CANARY_STATE_TABLE}.current_observed_at, '') THEN excluded.current_source_page_count ELSE ${TAOYUAN_CANARY_STATE_TABLE}.current_source_page_count END,
      current_total_rows = CASE WHEN excluded.current_observed_at >= COALESCE(${TAOYUAN_CANARY_STATE_TABLE}.current_observed_at, '') THEN excluded.current_total_rows ELSE ${TAOYUAN_CANARY_STATE_TABLE}.current_total_rows END,
      current_listing_complete = CASE WHEN excluded.current_observed_at >= COALESCE(${TAOYUAN_CANARY_STATE_TABLE}.current_observed_at, '') THEN excluded.current_listing_complete ELSE ${TAOYUAN_CANARY_STATE_TABLE}.current_listing_complete END,
      current_duplicate_count = CASE WHEN excluded.current_observed_at >= COALESCE(${TAOYUAN_CANARY_STATE_TABLE}.current_observed_at, '') THEN excluded.current_duplicate_count ELSE ${TAOYUAN_CANARY_STATE_TABLE}.current_duplicate_count END,
      current_reconciliation_error_count = CASE WHEN excluded.current_observed_at >= COALESCE(${TAOYUAN_CANARY_STATE_TABLE}.current_observed_at, '') THEN excluded.current_reconciliation_error_count ELSE ${TAOYUAN_CANARY_STATE_TABLE}.current_reconciliation_error_count END,
      current_case_not_listed_count = CASE WHEN excluded.current_observed_at >= COALESCE(${TAOYUAN_CANARY_STATE_TABLE}.current_observed_at, '') THEN excluded.current_case_not_listed_count ELSE ${TAOYUAN_CANARY_STATE_TABLE}.current_case_not_listed_count END,
      current_abnormal_case_not_listed = CASE WHEN excluded.current_observed_at >= COALESCE(${TAOYUAN_CANARY_STATE_TABLE}.current_observed_at, '') THEN excluded.current_abnormal_case_not_listed ELSE ${TAOYUAN_CANARY_STATE_TABLE}.current_abnormal_case_not_listed END,
      last_evidence_key = CASE WHEN excluded.current_observed_at >= COALESCE(${TAOYUAN_CANARY_STATE_TABLE}.current_observed_at, '') THEN excluded.last_evidence_key ELSE ${TAOYUAN_CANARY_STATE_TABLE}.last_evidence_key END,
      updated_at = CASE WHEN excluded.updated_at > ${TAOYUAN_CANARY_STATE_TABLE}.updated_at THEN excluded.updated_at ELSE ${TAOYUAN_CANARY_STATE_TABLE}.updated_at END
  `).bind(
    TAOYUAN_CANARY_SOURCE_ID,
    historicalStatus,
    eligible ? input.observed_at : null,
    eligible && Number.isInteger(report.evidence.run_id) ? report.evidence.run_id : null,
    eligible ? nullableString(report.parser_version) : null,
    eligible ? integerOrNull(report.page_count) : null,
    eligible ? integerOrNull(report.source_page_count) : null,
    eligible ? integerOrNull(report.total_rows) : null,
    eligible ? 1 : null,
    eligible ? report.duplicates.count : 0,
    eligible ? report.reconciliation_errors.count : 0,
    currentStatusValue,
    currentObservedAt,
    Number.isInteger(projection.run_id) ? projection.run_id : null,
    nullableString(projection.parser_version),
    integerOrNull(projection.page_count),
    integerOrNull(projection.source_page_count),
    integerOrNull(projection.total_rows),
    projection.listing_complete === null || projection.listing_complete === undefined ? null : boolInt(projection.listing_complete),
    duplicateCount,
    reconciliationErrorCount,
    integerOrNull(projection.case_not_listed_count) ?? report.case_not_listed.count,
    boolInt(projection.abnormal_case_not_listed ?? report.case_not_listed.abnormal),
    key,
    input.observed_at,
  );

  const results = await db.batch([evidence, state]) as D1RunResult[];
  const evidenceInserted = (results[0]?.meta?.changes ?? 0) > 0;
  const row = await db.prepare(`SELECT historical_status FROM ${TAOYUAN_CANARY_STATE_TABLE} WHERE source_id=?`).bind(TAOYUAN_CANARY_SOURCE_ID).first<{ historical_status: HistoricalTaoyuanCanaryStatus }>();
  return {
    evidence_key: key,
    evidence_inserted: evidenceInserted,
    historical_status: row?.historical_status === "CONFIRMED" ? "CONFIRMED" : "UNCONFIRMED",
    historical_confirmation_recorded: eligible,
    current_status: currentStatusValue,
  };
}

export async function readTaoyuanCanaryState(db: D1Database): Promise<TaoyuanCanaryStateRow | null> {
  return db.prepare(`SELECT * FROM ${TAOYUAN_CANARY_STATE_TABLE} WHERE source_id=?`).bind(TAOYUAN_CANARY_SOURCE_ID).first<TaoyuanCanaryStateRow>();
}

export async function listRecentTaoyuanCanaryEvidence(db: D1Database, limit = 20): Promise<readonly Record<string, unknown>[]> {
  const boundedLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  const result = await db.prepare(`
    SELECT source_id, observation_key, observed_at, report_status, historical_confirmation,
      current_status, crawler_run_id, parser_version, page_count, source_page_count,
      total_rows, listing_complete, duplicate_count, reconciliation_error_count,
      case_not_listed_count, abnormal_case_not_listed, reasons_json
    FROM ${TAOYUAN_CANARY_EVIDENCE_TABLE}
    WHERE source_id=? ORDER BY observed_at DESC LIMIT ?
  `).bind(TAOYUAN_CANARY_SOURCE_ID, boundedLimit).all<Record<string, unknown>>();
  return result.results;
}

/**
 * Bound diagnostic evidence independently of crawler retention.  It never
 * touches the state row that records the first verified natural multipage
 * observation, and it is intentionally scoped to Taoyuan only.
 */
export async function pruneTaoyuanCanaryEvidence(
  db: D1Database,
  now: Date,
  retentionDays = TAOYUAN_CANARY_EVIDENCE_RETENTION_DAYS,
  maxRows = TAOYUAN_CANARY_EVIDENCE_MAX_ROWS,
): Promise<void> {
  if (!Number.isFinite(now.getTime())) throw new Error("TAO evidence prune clock must be valid");
  const boundedDays = Math.max(1, Math.min(365, Math.trunc(retentionDays)));
  const boundedRows = Math.max(1, Math.min(100_000, Math.trunc(maxRows)));
  const cutoff = new Date(now);
  cutoff.setUTCDate(cutoff.getUTCDate() - boundedDays);

  // Find the first row beyond the cap using the source/date index. The old
  // NOT IN delete scanned every retained evidence row on every monitor run.
  const overflow = await db.prepare(`SELECT observed_at, id FROM ${TAOYUAN_CANARY_EVIDENCE_TABLE}
    WHERE source_id=? ORDER BY observed_at DESC, id DESC LIMIT 1 OFFSET ?`)
    .bind(TAOYUAN_CANARY_SOURCE_ID, boundedRows)
    .first<{ observed_at: string; id: number }>();
  const ageDelete = db.prepare(`DELETE FROM ${TAOYUAN_CANARY_EVIDENCE_TABLE}
    WHERE source_id=? AND observed_at < ?`)
    .bind(TAOYUAN_CANARY_SOURCE_ID, cutoff.toISOString());
  if (!overflow) {
    await ageDelete.run();
    return;
  }
  await db.batch([
    ageDelete,
    db.prepare(`DELETE FROM ${TAOYUAN_CANARY_EVIDENCE_TABLE}
      WHERE source_id=? AND (observed_at < ? OR (observed_at = ? AND id <= ?))`)
      .bind(TAOYUAN_CANARY_SOURCE_ID, overflow.observed_at, overflow.observed_at, overflow.id),
  ]);
}
