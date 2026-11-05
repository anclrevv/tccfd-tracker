import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { evaluateTaoyuanMultipageCanary, type TaoyuanCrawlerMetadata } from "../src/monitoring/taoyuan-multipage-canary";
import {
  listRecentTaoyuanCanaryEvidence,
  persistTaoyuanCanary,
  pruneTaoyuanCanaryEvidence,
  readTaoyuanCanaryState,
} from "../src/monitoring/taoyuan-canary-store";

const schema = [
  `CREATE TABLE IF NOT EXISTS monitoring_taoyuan_canary_state (
    source_id TEXT PRIMARY KEY,
    historical_status TEXT NOT NULL CHECK (historical_status IN ('UNCONFIRMED', 'CONFIRMED')),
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
  );`,
  `CREATE TABLE IF NOT EXISTS monitoring_taoyuan_canary_evidence (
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
  );`,
];

const run = (overrides: Partial<TaoyuanCrawlerMetadata> = {}): TaoyuanCrawlerMetadata => ({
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

const report = (overrides: Partial<TaoyuanCrawlerMetadata> = {}) => evaluateTaoyuanMultipageCanary({ runs: [run(overrides)] });

beforeEach(async () => {
  await env.DB.batch(schema.map((statement) => env.DB.prepare(statement)));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM monitoring_taoyuan_canary_evidence"),
    env.DB.prepare("DELETE FROM monitoring_taoyuan_canary_state"),
  ]);
});

describe("Taoyuan canary persistence", () => {
  it("persists an unconfirmed one-page observation without claiming history", async () => {
    const result = await persistTaoyuanCanary(env.DB, {
      report: report({ id: 1, page_count: 1, source_page_count: 1 }),
      observed_at: "2026-10-13T02:00:00.000Z",
      current: { status: "CURRENT_SINGLE_PAGE_HEALTHY", run_id: 1, observed_at: "2026-10-13T02:00:04.000Z", page_count: 1, source_page_count: 1, listing_complete: true },
    });

    expect(result).toMatchObject({ historical_status: "UNCONFIRMED", historical_confirmation_recorded: false, current_status: "CURRENT_SINGLE_PAGE_HEALTHY" });
    expect(await readTaoyuanCanaryState(env.DB)).toMatchObject({
      historical_status: "UNCONFIRMED",
      first_confirmed_at: null,
      current_status: "CURRENT_SINGLE_PAGE_HEALTHY",
      current_page_count: 1,
      current_listing_complete: 1,
    });
  });

  it("records first natural confirmation once and deduplicates repeated crawler runs", async () => {
    const first = await persistTaoyuanCanary(env.DB, {
      report: report(),
      observed_at: "2026-10-13T03:00:00.000Z",
      current: { status: "CURRENT_MULTIPAGE_HEALTHY", run_id: 42, observed_at: "2026-10-13T03:00:04.000Z", page_count: 2, source_page_count: 2, total_rows: 14, listing_complete: true },
    });
    const second = await persistTaoyuanCanary(env.DB, {
      report: report({ id: 42, row_count: 15 }),
      observed_at: "2026-10-13T03:01:00.000Z",
      current: { status: "CURRENT_MULTIPAGE_HEALTHY", run_id: 42, observed_at: "2026-10-13T03:01:04.000Z", page_count: 2, source_page_count: 2, total_rows: 15, listing_complete: true },
    });

    expect(first).toMatchObject({ evidence_inserted: true, historical_status: "CONFIRMED" });
    expect(second.evidence_inserted).toBe(false);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM monitoring_taoyuan_canary_evidence").first()).toMatchObject({ count: 1 });
    expect(await readTaoyuanCanaryState(env.DB)).toMatchObject({
      historical_status: "CONFIRMED",
      first_confirmed_at: "2026-10-13T03:00:00.000Z",
      first_confirmed_run_id: 42,
      first_confirmed_total_rows: 14,
      current_total_rows: 15,
    });
  });

  it("keeps historical confirmation while recording a later fail-closed current health", async () => {
    await persistTaoyuanCanary(env.DB, {
      report: report(),
      observed_at: "2026-10-13T03:00:00.000Z",
      current: { status: "CURRENT_MULTIPAGE_HEALTHY", run_id: 42, observed_at: "2026-10-13T03:00:04.000Z", page_count: 2, source_page_count: 2, listing_complete: true },
    });
    await persistTaoyuanCanary(env.DB, {
      report: evaluateTaoyuanMultipageCanary({ runs: [run({ id: 43, outcome: "FAILED", success: 0, listing_complete: 0, page_count: null, source_page_count: null, error_type: "PAGINATION_DRIFT" })] }),
      observed_at: "2026-10-13T04:00:00.000Z",
      current: { status: "CURRENT_FAIL_CLOSED", run_id: 43, observed_at: "2026-10-13T04:00:04.000Z", listing_complete: false },
    });

    expect(await readTaoyuanCanaryState(env.DB)).toMatchObject({
      historical_status: "CONFIRMED",
      first_confirmed_run_id: 42,
      current_status: "CURRENT_FAIL_CLOSED",
      current_run_id: 43,
      current_listing_complete: 0,
    });
  });

  it("does not let an older observation roll current health backwards", async () => {
    await persistTaoyuanCanary(env.DB, {
      report: report({ id: 10, page_count: 1, source_page_count: 1 }),
      observed_at: "2026-10-13T05:00:00.000Z",
      current: { status: "CURRENT_SINGLE_PAGE_HEALTHY", observed_at: "2026-10-13T05:00:04.000Z", run_id: 10, page_count: 1, source_page_count: 1, listing_complete: true },
    });
    await persistTaoyuanCanary(env.DB, {
      report: report({ id: 11 }),
      observed_at: "2026-10-13T04:00:00.000Z",
      current: { status: "CURRENT_MULTIPAGE_HEALTHY", observed_at: "2026-10-13T04:00:04.000Z", run_id: 11, page_count: 2, source_page_count: 2, listing_complete: true },
    });
    expect(await readTaoyuanCanaryState(env.DB)).toMatchObject({ current_status: "CURRENT_SINGLE_PAGE_HEALTHY", current_run_id: 10 });
  });

  it("rejects an inconsistent caller projection that claims healthy multipage data", async () => {
    await persistTaoyuanCanary(env.DB, {
      report: report({ id: 13, page_count: 1, source_page_count: 1 }),
      observed_at: "2026-10-13T05:30:00.000Z",
      current: { status: "CURRENT_MULTIPAGE_HEALTHY", run_id: 13, observed_at: "2026-10-13T05:30:04.000Z", page_count: 1, source_page_count: 1, listing_complete: true },
    });
    expect(await readTaoyuanCanaryState(env.DB)).toMatchObject({ current_status: "CURRENT_FAIL_CLOSED" });
  });

  it("bounds evidence reads and keeps failure metadata sanitized", async () => {
    await persistTaoyuanCanary(env.DB, {
      report: evaluateTaoyuanMultipageCanary({ runs: [run({ id: 12, outcome: "FAILED", success: 0, listing_complete: 0, error_message: "private body must not be stored" })] }),
      observed_at: "2026-10-13T06:00:00.000Z",
    });
    const rows = await listRecentTaoyuanCanaryEvidence(env.DB, 0);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("private body");
    expect(rows[0]).toMatchObject({ report_status: "MULTIPAGE_FAIL_CLOSED", current_status: "CURRENT_FAIL_CLOSED" });
  });

  it("bounds diagnostic evidence by age and count without deleting durable confirmation", async () => {
    for (const [id, observedAt] of [[20, "2026-09-01T00:00:00.000Z"], [21, "2026-10-12T00:00:00.000Z"], [22, "2026-10-13T00:00:00.000Z"]] as const) {
      await persistTaoyuanCanary(env.DB, {
        report: report({ id }),
        observed_at: observedAt,
        current: { status: "CURRENT_MULTIPAGE_HEALTHY", run_id: id, observed_at: observedAt, page_count: 2, source_page_count: 2, listing_complete: true },
      });
    }

    await pruneTaoyuanCanaryEvidence(env.DB, new Date("2026-10-13T01:00:00.000Z"), 30, 1);

    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM monitoring_taoyuan_canary_evidence").first()).toMatchObject({ count: 1 });
    expect(await readTaoyuanCanaryState(env.DB)).toMatchObject({
      historical_status: "CONFIRMED",
      first_confirmed_run_id: 20,
    });
  });

  it("keeps exactly the newest evidence by timestamp and id across ties", async () => {
    for (const [id, observedAt] of [
      [30, "2026-10-13T00:01:00.000Z"],
      [31, "2026-10-13T00:03:00.000Z"],
      [32, "2026-10-13T00:02:00.000Z"],
      [33, "2026-10-13T00:03:00.000Z"],
    ] as const) {
      await persistTaoyuanCanary(env.DB, { report: report({ id }), observed_at: observedAt });
    }
    await pruneTaoyuanCanaryEvidence(env.DB, new Date("2026-10-13T01:00:00.000Z"), 30, 2);
    const rows = await env.DB.prepare(`SELECT crawler_run_id FROM monitoring_taoyuan_canary_evidence
      ORDER BY observed_at DESC, id DESC`).all<{ crawler_run_id: number }>();
    expect(rows.results.map((row) => row.crawler_run_id)).toEqual([33, 31]);

    await persistTaoyuanCanary(env.DB, {
      report: report({ id: 34 }), observed_at: "2026-10-13T00:04:00.000Z",
    });
    await pruneTaoyuanCanaryEvidence(env.DB, new Date("2026-10-13T01:05:00.000Z"), 30, 2);
    const nextRows = await env.DB.prepare(`SELECT crawler_run_id FROM monitoring_taoyuan_canary_evidence
      ORDER BY observed_at DESC, id DESC`).all<{ crawler_run_id: number }>();
    expect(nextRows.results.map((row) => row.crawler_run_id)).toEqual([34, 33]);

    await pruneTaoyuanCanaryEvidence(env.DB, new Date("2026-11-13T01:05:00.000Z"), 30, 2);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM monitoring_taoyuan_canary_evidence").first())
      .toMatchObject({ count: 0 });
    expect(await readTaoyuanCanaryState(env.DB)).toMatchObject({
      historical_status: "CONFIRMED",
      first_confirmed_run_id: 30,
    });
  });
});
