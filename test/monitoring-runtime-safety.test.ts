import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { getConfig } from "../src/config";
import { readMonitoringData } from "../src/monitoring/data-adapter";
import {
  listMonitoringAlertEvents,
  persistOperationalAlert,
} from "../src/monitoring/alert-state-store";
import {
  evaluateTaoyuanMultipageCanary,
  type TaoyuanCrawlerMetadata,
} from "../src/monitoring/taoyuan-multipage-canary";
import {
  persistTaoyuanCanary,
  readTaoyuanCanaryState,
} from "../src/monitoring/taoyuan-canary-store";
import type { OperationalAlert } from "../src/monitoring/alert-policy";

const alert: OperationalAlert = {
  key: "COLLECTOR_STALE:taoyuan-fire",
  dedupeKey: "COLLECTOR_STALE:taoyuan-fire",
  kind: "COLLECTOR_STALE",
  state: "ACTIVE",
  severity: "CRITICAL",
  level: "CRITICAL",
  sourceId: "taoyuan-fire",
  outage: true,
  qualityWarning: false,
  summary: "Taoyuan collector is stale.",
  observedAt: "2026-10-13T00:00:00.000Z",
  reasons: ["STALE_SOURCE"],
  suppressed: false,
  deduplicated: false,
};

const crawlerRun = (overrides: Partial<TaoyuanCrawlerMetadata> = {}): TaoyuanCrawlerMetadata => ({
  id: 42,
  source_id: "taoyuan-fire",
  started_at: "2026-10-13T01:00:00.000Z",
  finished_at: "2026-10-13T01:00:04.000Z",
  parser_version: "taoyuan-table-multipage@0.2.0",
  page_count: 2,
  source_page_count: 2,
  row_count: 14,
  listing_complete: 1,
  success: 1,
  outcome: "COMPLETED",
  ...overrides,
});

async function ensureTaoyuanTables(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS monitoring_taoyuan_canary_state (
      source_id TEXT PRIMARY KEY,
      historical_status TEXT NOT NULL,
      first_confirmed_at TEXT,
      first_confirmed_run_id INTEGER,
      first_confirmed_parser_version TEXT,
      first_confirmed_page_count INTEGER,
      first_confirmed_source_page_count INTEGER,
      first_confirmed_total_rows INTEGER,
      first_confirmed_listing_complete INTEGER,
      first_confirmed_duplicate_count INTEGER NOT NULL DEFAULT 0,
      first_confirmed_reconciliation_error_count INTEGER NOT NULL DEFAULT 0,
      current_status TEXT NOT NULL,
      current_observed_at TEXT,
      current_run_id INTEGER,
      current_parser_version TEXT,
      current_page_count INTEGER,
      current_source_page_count INTEGER,
      current_total_rows INTEGER,
      current_listing_complete INTEGER,
      current_duplicate_count INTEGER NOT NULL DEFAULT 0,
      current_reconciliation_error_count INTEGER NOT NULL DEFAULT 0,
      current_case_not_listed_count INTEGER,
      current_abnormal_case_not_listed INTEGER NOT NULL DEFAULT 0,
      last_evidence_key TEXT,
      updated_at TEXT NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS monitoring_taoyuan_canary_evidence (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id TEXT NOT NULL,
      observation_key TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      report_status TEXT NOT NULL,
      historical_confirmation INTEGER NOT NULL,
      current_status TEXT NOT NULL,
      crawler_run_id INTEGER,
      parser_version TEXT,
      page_count INTEGER,
      source_page_count INTEGER,
      total_rows INTEGER,
      listing_complete INTEGER,
      duplicate_count INTEGER NOT NULL,
      reconciliation_error_count INTEGER NOT NULL,
      case_not_listed_count INTEGER,
      abnormal_case_not_listed INTEGER NOT NULL,
      reasons_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(source_id, observation_key)
    )`),
  ]);
}

beforeEach(async () => {
  await env.DB.exec("DELETE FROM monitoring_alert_events; DELETE FROM monitoring_alert_state;");
  await ensureTaoyuanTables();
  await env.DB.exec("DELETE FROM monitoring_taoyuan_canary_evidence; DELETE FROM monitoring_taoyuan_canary_state;");
});

describe("monitoring runtime safety review", () => {
  it("deduplicates overlapping alert evaluations and never touches production cases", async () => {
    await env.DB.prepare(`INSERT INTO cases
      (id, source_key, accepted_at, case_class, normalized_status, first_seen_at, last_seen_at, created_at, updated_at)
      VALUES ('case-monitoring-keep', 'source-monitoring-keep', ?, '救護', 'UNKNOWN', ?, ?, ?, ?)`)
      .bind(alert.observedAt, alert.observedAt, alert.observedAt, alert.observedAt, alert.observedAt).run();

    const results = await Promise.all([
      persistOperationalAlert(env.DB, alert),
      persistOperationalAlert(env.DB, alert),
    ]);
    expect(results.filter((result) => result.eventInserted)).toHaveLength(1);
    expect(await listMonitoringAlertEvents(env.DB, alert.dedupeKey)).toHaveLength(1);
    expect(await env.DB.prepare("SELECT id FROM cases WHERE id='case-monitoring-keep'").first()).toEqual({ id: "case-monitoring-keep" });
  });

  it("does not classify a RUNNING crawl as a failed source", async () => {
    const config = getConfig(env);
    const now = new Date("2026-10-13T00:10:00.000Z");
    await env.DB.prepare(`INSERT INTO crawler_runs
      (source_id, adapter_id, started_at, success, outcome, created_at)
      VALUES ('taichung-fire', 'dts', ?, 0, 'RUNNING', ?)`)
      .bind("2026-10-13T00:09:00.000Z", "2026-10-13T00:09:00.000Z").run();

    const projection = await readMonitoringData(env.DB, config, {
      now,
      historyWindowMinutes: 120,
    });
    expect(projection.sources[0]).toMatchObject({
      latestAttemptAt: "2026-10-13T00:09:00.000Z",
      latestFailedObservationAt: null,
      consecutiveFailures: 0,
      failureCounts: { parser: 0, schema: 0, reconciliation: 0, total: 0 },
    });
  });

  it("retains TAO historical multipage evidence while exposing current fail-closed health", async () => {
    const firstReport = evaluateTaoyuanMultipageCanary({ runs: [crawlerRun()] });
    await persistTaoyuanCanary(env.DB, {
      report: firstReport,
      observed_at: "2026-10-13T01:00:04.000Z",
      current: {
        status: "CURRENT_MULTIPAGE_HEALTHY",
        observed_at: "2026-10-13T01:00:04.000Z",
        run_id: 42,
        page_count: 2,
        source_page_count: 2,
        total_rows: 14,
        listing_complete: true,
      },
    });
    const failedReport = evaluateTaoyuanMultipageCanary({ runs: [crawlerRun({
      id: 43,
      finished_at: "2026-10-13T02:00:04.000Z",
      outcome: "FAILED",
      success: 0,
      page_count: null,
      source_page_count: null,
      listing_complete: 0,
      error_type: "PAGINATION_DRIFT",
    })] });
    await persistTaoyuanCanary(env.DB, {
      report: failedReport,
      observed_at: "2026-10-13T02:00:04.000Z",
      current: {
        status: "CURRENT_FAIL_CLOSED",
        observed_at: "2026-10-13T02:00:04.000Z",
        run_id: 43,
        listing_complete: false,
      },
    });
    expect(await readTaoyuanCanaryState(env.DB)).toMatchObject({
      historical_status: "CONFIRMED",
      first_confirmed_run_id: 42,
      current_status: "CURRENT_FAIL_CLOSED",
      current_run_id: 43,
    });
  });
});
