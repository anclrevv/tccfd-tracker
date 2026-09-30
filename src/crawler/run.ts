import type { AppConfig } from "../config";
import { CRAWLER_LEASE_RENEW_THRESHOLD_SECONDS } from "../config";
import { reconcileCases, type ReconcileResult } from "../cases/reconcile";
import { fetchCaselist, SourceFetchError } from "./fetch";
import { normalizeAcceptedAt, normalizeObservation } from "./normalize";
import { PARSER_VERSION } from "./parser";
import {
  acquireCrawlerLease,
  CrawlerLeaseLostError,
  fenceCrawlerLease,
  releaseCrawlerLease,
  renewCrawlerLease,
} from "./lease";

export interface CrawlerRunResult extends ReconcileResult {
  runId: number;
  outcome: "COMPLETED" | "SKIPPED";
  parserVersion: string;
  durationMs: number;
  rowCount: number;
  emsCount: number;
  pageCount: number;
  sourcePageCount: number;
  listingComplete: boolean;
  unknownStatusCount: number;
  skippedDueToLease: boolean;
}

const EMPTY_RECONCILIATION: ReconcileResult = {
  newCases: 0,
  updatedCases: 0,
  unchangedCases: 0,
  notListedCases: 0,
  reappearedCases: 0,
};

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : "Unknown crawler error").slice(0, 1_000);
}

function errorType(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

function normalizeRunError(error: unknown): unknown {
  const message = error instanceof Error ? error.message : "";
  return message.includes("crawler_leases.owner_token") ? new CrawlerLeaseLostError() : error;
}

async function recoverAbandonedRuns(db: D1Database, takeoverAt: string): Promise<void> {
  await db.prepare(`
    UPDATE crawler_runs SET
      finished_at = ?, success = 0,
      error_message = COALESCE(error_message, 'Crawler invocation ended before releasing its expired lease'),
      outcome = 'FAILED', error_type = 'AbandonedCrawlerRun',
      duration_ms = MAX(0, CAST((julianday(?) - julianday(started_at)) * 86400000 AS INTEGER))
    WHERE outcome = 'RUNNING' AND started_at < ?
  `).bind(takeoverAt, takeoverAt, takeoverAt).run();
}

export async function runCrawler(db: D1Database, config: AppConfig, now = new Date()): Promise<CrawlerRunResult> {
  const startedAt = now.toISOString();
  let lease = await acquireCrawlerLease(db, now, config.crawlerLeaseSeconds);
  if (!lease) {
    const skipped = await db.prepare(`
      INSERT INTO crawler_runs (
        source_id, started_at, finished_at, success, parser_version, created_at,
        outcome, skipped_reason, duration_ms
      ) VALUES (?, ?, ?, 0, ?, ?, 'SKIPPED', 'LEASE_HELD', 0)
    `).bind(config.source.id, startedAt, startedAt, PARSER_VERSION, startedAt).run();
    const skippedRunId = Number(skipped.meta.last_row_id);
    if (!Number.isInteger(skippedRunId) || skippedRunId < 1) {
      throw new Error("Could not create skipped crawler run record");
    }
    return {
      runId: skippedRunId,
      outcome: "SKIPPED",
      parserVersion: PARSER_VERSION,
      durationMs: 0,
      rowCount: 0,
      emsCount: 0,
      pageCount: 0,
      sourcePageCount: 0,
      listingComplete: false,
      unknownStatusCount: 0,
      skippedDueToLease: true,
      ...EMPTY_RECONCILIATION,
    };
  }

  const wallStartedAt = Date.now();
  let runId: number | null = null;
  try {
    // Acquiring an expired lease fences the previous invocation. If that
    // invocation was terminated by the platform (for example CPU exhaustion),
    // its catch/finally blocks never ran, so close its audit row explicitly.
    await recoverAbandonedRuns(db, startedAt);
    const inserted = await db.prepare(`
      INSERT INTO crawler_runs (source_id, started_at, success, parser_version, created_at, outcome)
      VALUES (?, ?, 0, ?, ?, 'RUNNING')
    `).bind(config.source.id, startedAt, PARSER_VERSION, startedAt).run();
    runId = Number(inserted.meta.last_row_id);
    if (!Number.isInteger(runId) || runId < 1) throw new Error("Could not create crawler run record");

    const fetched = await fetchCaselist(config);
    const normalized = fetched.observations.map(normalizeObservation);
    const emsCount = normalized.filter((observation) => observation.caseClass === "緊急救護").length;
    const leaseNow = new Date(now.getTime() + Math.max(0, Date.now() - wallStartedAt));
    const renewThresholdMs = Math.min(
      CRAWLER_LEASE_RENEW_THRESHOLD_SECONDS,
      Math.max(1, Math.floor(config.crawlerLeaseSeconds / 3)),
    ) * 1_000;
    if (Date.parse(lease.expiresAt) - leaseNow.getTime() <= renewThresholdMs) {
      const renewed = await renewCrawlerLease(db, lease, leaseNow, config.crawlerLeaseSeconds);
      if (!renewed) throw new CrawlerLeaseLostError();
      lease = renewed;
    }
    let sourceLastModifiedAt: string | null = null;
    if (fetched.sourceLastModifiedRaw) {
      sourceLastModifiedAt = normalizeAcceptedAt(fetched.sourceLastModifiedRaw);
    } else if (fetched.responseLastModified) {
      const parsed = new Date(fetched.responseLastModified);
      if (!Number.isNaN(parsed.getTime())) sourceLastModifiedAt = parsed.toISOString();
    }
    const finishedAt = new Date().toISOString();
    const durationMs = Math.max(0, Date.now() - wallStartedAt);
    // Track every case class exposed by the validated official listing. The
    // ems_count column remains a useful source-composition diagnostic, but it
    // no longer controls which observations are persisted.
    const reconciliation = await reconcileCases(db, normalized, startedAt, {
      missingThreshold: config.missingThreshold,
      telegramEnabled: config.telegramEnabled,
      listingComplete: fetched.listingComplete,
      source: config.source,
    }, {
      before: [fenceCrawlerLease(db, lease)],
      after: (result) => [db.prepare(`
        UPDATE crawler_runs SET
          finished_at = ?, success = 1, http_status = ?, page_count = ?, source_page_count = ?,
          listing_complete = ?, row_count = ?,
          ems_count = ?, new_cases = ?, updated_cases = ?, source_last_modified_at = ?,
          outcome = 'COMPLETED', error_type = NULL, duration_ms = ?
        WHERE id = ? AND outcome = 'RUNNING'
      `).bind(
        finishedAt,
        fetched.httpStatus,
        fetched.pageCount,
        fetched.sourcePageCount,
        fetched.listingComplete ? 1 : 0,
        normalized.length,
        emsCount,
        result.newCases,
        result.updatedCases,
        sourceLastModifiedAt,
        durationMs,
        runId,
      )],
    });

    return {
      runId,
      outcome: "COMPLETED",
      parserVersion: PARSER_VERSION,
      durationMs,
      rowCount: normalized.length,
      emsCount,
      pageCount: fetched.pageCount,
      sourcePageCount: fetched.sourcePageCount,
      listingComplete: fetched.listingComplete,
      unknownStatusCount: normalized.filter((observation) => observation.normalizedStatus === "UNKNOWN").length,
      skippedDueToLease: false,
      ...reconciliation,
    };
  } catch (error) {
    const runError = normalizeRunError(error);
    const httpStatus = runError instanceof SourceFetchError ? runError.httpStatus : null;
    if (runId !== null) {
      await db.prepare(`
        UPDATE crawler_runs SET finished_at = ?, success = 0, http_status = ?, error_message = ?,
          outcome = 'FAILED', error_type = ?, duration_ms = ?
        WHERE id = ? AND outcome = 'RUNNING'
      `).bind(
        new Date().toISOString(),
        httpStatus,
        errorMessage(runError),
        errorType(runError),
        Math.max(0, Date.now() - wallStartedAt),
        runId,
      ).run();
    }
    throw runError;
  } finally {
    await releaseCrawlerLease(db, lease);
  }
}
