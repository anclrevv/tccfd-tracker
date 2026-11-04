import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { applyD1Migrations, reset } from "cloudflare:test";

async function tableNames(): Promise<string[]> {
  const rows = await env.DB.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name
  `).all<{ name: string }>();
  return rows.results.map((row) => row.name);
}

describe("D1 migrations", () => {
  it("creates the reliability schema from a fresh database", async () => {
    expect(await tableNames()).toEqual(expect.arrayContaining([
      "cases", "case_events", "crawler_leases", "crawler_runs",
      "geocode_cache", "notification_outbox", "notification_outbox_events", "notification_outbox_manual_retries",
      "collector_nonces", "collector_observations", "collector_status",
      "collector_rejection_metrics",
      "monitoring_alert_state", "monitoring_alert_events",
      "monitoring_taoyuan_canary_state", "monitoring_taoyuan_canary_evidence",
      "monitoring_runs",
      "identity_collision_telemetry", "ops_alert_delivery_state",
      "ops_alert_delivery_outbox", "ops_alert_delivery_bootstrap",
      "live_case_snapshots", "live_case_snapshot_history", "live_case_snapshot_contents",
    ]));
    const outboxColumns = await env.DB.prepare("PRAGMA table_info(notification_outbox)")
      .all<{ name: string }>();
    expect(outboxColumns.results.map((column) => column.name)).toEqual(expect.arrayContaining([
      "work_key", "event_count", "requeued_count", "last_requeued_at", "lease_owner",
    ]));
    const crawlerRunColumns = await env.DB.prepare("PRAGMA table_info(crawler_runs)")
      .all<{ name: string }>();
    expect(crawlerRunColumns.results.map((column) => column.name)).toEqual(expect.arrayContaining([
      "source_page_count", "listing_complete", "source_id", "adapter_id",
    ]));
    const caseColumns = await env.DB.prepare("PRAGMA table_info(cases)").all<{ name: string }>();
    expect(caseColumns.results.map((column) => column.name)).toEqual(expect.arrayContaining([
      "source_id", "jurisdiction_code",
    ]));
    const geocodeColumns = await env.DB.prepare("PRAGMA table_info(geocode_cache)").all<{ name: string }>();
    expect(geocodeColumns.results.map((column) => column.name)).toContain("source_id");
    const indexes = await env.DB.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name
    `).all<{ name: string }>();
    expect(indexes.results.map((row) => row.name)).toEqual(expect.arrayContaining([
      "idx_case_events_event_key", "idx_notification_outbox_case_order",
      "idx_notification_outbox_events_event", "idx_notification_outbox_work_key",
      "idx_geocode_cache_work", "idx_crawler_runs_outcome_started_at",
      "idx_crawler_runs_success_id", "idx_cases_active_status_accepted_at",
      "idx_cases_synthetic_candidate",
      "idx_case_events_observed_at_event_type",
      "idx_cases_source_listing_accepted_at", "idx_cases_source_identity_candidate",
      "idx_crawler_runs_source_success_id",
      "idx_crawler_runs_source_id_desc",
      "idx_crawler_runs_source_started_desc",
      "idx_cases_source_accepted_at", "idx_cases_jurisdiction_accepted_at",
      "idx_crawler_runs_source_outcome_started", "idx_geocode_cache_source_status",
      "idx_collector_nonces_expires", "idx_collector_observations_source_received",
      "idx_collector_observations_source_order",
      "idx_collector_observations_source_fetched_desc",
      "idx_monitoring_alert_state_status", "idx_monitoring_alert_state_source",
      "idx_monitoring_alert_events_key_time", "idx_monitoring_alert_events_recorded",
      "idx_monitoring_tao_canary_evidence_observed", "idx_monitoring_runs_finished",
      "idx_identity_collision_telemetry_source_recorded",
      "idx_ops_alert_delivery_state_status", "idx_ops_alert_delivery_outbox_due",
      "idx_ops_alert_delivery_outbox_lease",
      "idx_live_case_history_source_time",
    ]));
  });

  it("upgrades a populated 0002 database with an empty background geocode cache", async () => {
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, 2));
    const at = "2026-09-16T07:00:00.000Z";
    await env.DB.prepare(`
      INSERT INTO cases (
        id, source_key, accepted_at, case_class, location_raw, location_normalized,
        dispatch_units_json, normalized_status, first_seen_at, last_seen_at, created_at, updated_at
      ) VALUES ('case-1', 'source-1', ?, '緊急救護', '豐原區中正路', '豐原區中正路',
        '[]', 'DISPATCHED', ?, ?, ?, ?)
    `).bind(at, at, at, at, at).run();

    await applyD1Migrations(env.DB, [env.TEST_MIGRATIONS[2]!]);

    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM cases").first()).toMatchObject({ count: 1 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM geocode_cache").first()).toMatchObject({ count: 0 });
  });

  it("upgrades a populated 0001 database without losing history", async () => {
    await reset();
    await applyD1Migrations(env.DB, [env.TEST_MIGRATIONS[0]!]);
    const at = "2026-09-16T07:00:00.000Z";
    await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO cases (
          id, source_key, accepted_at, case_class, dispatch_units_json, normalized_status,
          first_seen_at, last_seen_at, created_at, updated_at
        ) VALUES ('case-1', 'source-1', ?, '緊急救護', '[]', 'DISPATCHED', ?, ?, ?, ?)
      `).bind(at, at, at, at, at),
      env.DB.prepare(`
        INSERT INTO case_events (case_id, event_type, observed_at, created_at)
        VALUES ('case-1', 'CASE_CREATED', ?, ?)
      `).bind(at, at),
      env.DB.prepare(`
        INSERT INTO crawler_runs (started_at, finished_at, success, parser_version, created_at)
        VALUES (?, ?, 1, '1.0.0', ?)
      `).bind(at, at, at),
    ]);
    const event = await env.DB.prepare("SELECT id FROM case_events").first<{ id: number }>();
    if (!event) throw new Error("event not seeded");
    await env.DB.prepare(`
      INSERT INTO notification_outbox (
        case_id, case_event_id, action, payload_json, status, attempts, created_at
      ) VALUES ('case-1', ?, 'SEND', '{}', 'SENT', 1, ?)
    `).bind(event.id, at).run();

    await applyD1Migrations(env.DB, [env.TEST_MIGRATIONS[1]!]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM case_events").first()).toMatchObject({ count: 1 });
    expect(await env.DB.prepare("SELECT outcome FROM crawler_runs").first()).toMatchObject({ outcome: "COMPLETED" });
    expect(await env.DB.prepare("SELECT event_count FROM notification_outbox").first()).toMatchObject({ event_count: 1 });
    expect(await env.DB.prepare(`
      SELECT outbox_id, case_event_id FROM notification_outbox_events
    `).first()).toMatchObject({ outbox_id: 1, case_event_id: event.id });
  });

  it("upgrades a populated 0003 database with query indexes and no data loss", async () => {
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, 3));
    const at = "2026-09-16T07:00:00.000Z";
    await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO cases (
          id, source_key, accepted_at, case_class, case_type, dispatch_units_json,
          normalized_status, first_seen_at, last_seen_at, created_at, updated_at
        ) VALUES ('case-1', 'source-1', ?, '緊急救護', '急病', '[]',
          'DISPATCHED', ?, ?, ?, ?)
      `).bind(at, at, at, at, at),
      env.DB.prepare(`
        INSERT INTO crawler_runs (started_at, success, parser_version, created_at, outcome)
        VALUES (?, 0, '1.1.0', ?, 'RUNNING')
      `).bind(at, at),
    ]);

    await applyD1Migrations(env.DB, [env.TEST_MIGRATIONS[3]!]);

    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM cases").first()).toMatchObject({ count: 1 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM crawler_runs").first()).toMatchObject({ count: 1 });
    const plan = await env.DB.prepare(`
      EXPLAIN QUERY PLAN SELECT id FROM crawler_runs
      WHERE outcome = 'RUNNING' AND started_at < ?
    `).bind("2026-09-16T08:00:00.000Z").all<{ detail: string }>();
    expect(plan.results.some((row) => row.detail.includes("idx_crawler_runs_outcome_started_at"))).toBe(true);
  });

  it("upgrades a populated 0004 database with an indexed analytics event range", async () => {
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, 4));
    const at = "2026-09-16T07:00:00.000Z";
    await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO cases (
          id, source_key, accepted_at, case_class, dispatch_units_json, normalized_status,
          first_seen_at, last_seen_at, created_at, updated_at
        ) VALUES ('case-analytics', 'source-analytics', ?, '火災', '[]', 'UNKNOWN', ?, ?, ?, ?)
      `).bind(at, at, at, at, at),
      env.DB.prepare(`
        INSERT INTO case_events (case_id, event_type, observed_at, created_at)
        VALUES ('case-analytics', 'CASE_CREATED', ?, ?)
      `).bind(at, at),
    ]);

    await applyD1Migrations(env.DB, [env.TEST_MIGRATIONS[4]!]);

    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM case_events").first()).toMatchObject({ count: 1 });
    const plan = await env.DB.prepare(`
      EXPLAIN QUERY PLAN SELECT event_type, COUNT(*) FROM case_events
      WHERE observed_at >= ? AND observed_at < ? GROUP BY event_type
    `).bind("2026-09-16T00:00:00.000Z", "2026-09-17T00:00:00.000Z").all<{ detail: string }>();
    expect(plan.results.some((row) => row.detail.includes("idx_case_events_observed_at_event_type"))).toBe(true);
  });

  it("upgrades existing crawler runs with complete-listing audit defaults", async () => {
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, 5));
    const at = "2026-09-16T07:00:00.000Z";
    await env.DB.prepare(`
      INSERT INTO crawler_runs (
        started_at, finished_at, success, page_count, parser_version, created_at, outcome
      ) VALUES (?, ?, 1, 3, '1.2.2', ?, 'COMPLETED')
    `).bind(at, at, at).run();

    await applyD1Migrations(env.DB, [env.TEST_MIGRATIONS[5]!]);

    expect(await env.DB.prepare(`
      SELECT source_page_count, listing_complete FROM crawler_runs
    `).first()).toMatchObject({ source_page_count: 3, listing_complete: 1 });
  });

  it("upgrades an existing 0006 database with source scope and preserves data", async () => {
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, 6));
    const at = "2026-09-16T07:00:00.000Z";
    await env.DB.prepare(`
      INSERT INTO cases (
        id, source_key, accepted_at, case_class, dispatch_units_json, normalized_status,
        first_seen_at, last_seen_at, created_at, updated_at
      ) VALUES ('case-scope', 'source-scope', ?, '火災', '[]', 'UNKNOWN', ?, ?, ?, ?)
    `).bind(at, at, at, at, at).run();
    await applyD1Migrations(env.DB, [env.TEST_MIGRATIONS[6]!]);
    expect(await env.DB.prepare(`
      SELECT source_id, jurisdiction_code FROM cases WHERE id = 'case-scope'
    `).first()).toEqual({ source_id: "taichung-fire", jurisdiction_code: "TXG" });
  });

  it("upgrades an existing 0007 database with adapter audit and source-scoped geocode cache", async () => {
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, 7));
    const at = "2026-09-16T07:00:00.000Z";
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO cases (
        id, source_id, jurisdiction_code, source_key, accepted_at, case_class, dispatch_units_json,
        normalized_status, first_seen_at, last_seen_at, created_at, updated_at
      ) VALUES ('existing-taichung-case', 'taichung-fire', 'TXG', 'synthetic:existing-key', ?, '緊急救護', '[]',
        'DISPATCHED', ?, ?, ?, ?)`)
        .bind(at, at, at, at, at),
      env.DB.prepare(`INSERT INTO crawler_runs (
        source_id, started_at, finished_at, success, parser_version, created_at, outcome
      ) VALUES ('taichung-fire', ?, ?, 1, '1.3.0', ?, 'COMPLETED')`).bind(at, at, at),
      env.DB.prepare(`INSERT INTO geocode_cache (
        query, status, attempts, created_at, updated_at
      ) VALUES ('臺中市 豐原區', 'NOT_FOUND', 1, ?, ?)`).bind(at, at),
    ]);

    await applyD1Migrations(env.DB, [env.TEST_MIGRATIONS[7]!]);

    expect(await env.DB.prepare("SELECT source_id FROM geocode_cache").first())
      .toEqual({ source_id: "taichung-fire" });
    expect(await env.DB.prepare("SELECT adapter_id FROM crawler_runs").first())
      .toEqual({ adapter_id: null });
    expect(await env.DB.prepare(`
      SELECT id, source_id, jurisdiction_code, source_key FROM cases WHERE id = 'existing-taichung-case'
    `).first()).toEqual({
      id: "existing-taichung-case", source_id: "taichung-fire", jurisdiction_code: "TXG", source_key: "synthetic:existing-key",
    });
  });

  it("upgrades populated 0008 to 0009 without changing Taichung identity or events", async () => {
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, 8));
    const at = "2026-10-01T00:00:00.000Z";
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO cases (
        id, source_id, jurisdiction_code, source_key, accepted_at, case_class, dispatch_units_json,
        normalized_status, first_seen_at, last_seen_at, created_at, updated_at
      ) VALUES ('txg-legacy', 'taichung-fire', 'TXG', 'synthetic:unchanged', ?, '緊急救護', '[]',
        'DISPATCHED', ?, ?, ?, ?)`).bind(at, at, at, at, at),
      env.DB.prepare(`INSERT INTO case_events (case_id, event_type, observed_at, created_at)
        VALUES ('txg-legacy', 'CASE_CREATED', ?, ?)`).bind(at, at),
    ]);
    await applyD1Migrations(env.DB, [env.TEST_MIGRATIONS[8]!]);
    expect(await env.DB.prepare("SELECT id, source_id, jurisdiction_code, source_key FROM cases").first())
      .toEqual({ id: "txg-legacy", source_id: "taichung-fire", jurisdiction_code: "TXG", source_key: "synthetic:unchanged" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM case_events").first()).toEqual({ n: 1 });
    expect(await tableNames()).toEqual(expect.arrayContaining(["collector_nonces", "collector_observations", "collector_status"]));
  });

  it("upgrades populated 0009 to 0010 without changing cases, events, or observations", async () => {
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, 9));
    const at = "2026-10-02T00:00:00.000Z";
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO cases (id, source_id, jurisdiction_code, source_key, accepted_at, case_class,
        dispatch_units_json, normalized_status, first_seen_at, last_seen_at, created_at, updated_at)
        VALUES ('txg-preserved', 'taichung-fire', 'TXG', 'synthetic:stable', ?, '緊急救護', '[]',
          'DISPATCHED', ?, ?, ?, ?)`).bind(at, at, at, at, at),
      env.DB.prepare(`INSERT INTO case_events (case_id, event_type, observed_at, created_at)
        VALUES ('txg-preserved', 'CASE_CREATED', ?, ?)`).bind(at, at),
      env.DB.prepare(`INSERT INTO collector_observations (observation_key, collector_id, source_id, fetched_at,
        received_at, body_sha256, body_bytes, status, owner_token)
        VALUES ('obs-stable', 'pi-test', 'tainan-fire', ?, ?, 'abc', 100, 'COMPLETED', 'owner')`).bind(at, at),
    ]);
    await applyD1Migrations(env.DB, [env.TEST_MIGRATIONS[9]!]);
    expect(await env.DB.prepare("SELECT id, source_key FROM cases").first()).toEqual({ id: "txg-preserved", source_key: "synthetic:stable" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM case_events").first()).toEqual({ n: 1 });
    expect(await env.DB.prepare("SELECT observation_key FROM collector_observations").first()).toEqual({ observation_key: "obs-stable" });
    expect(await tableNames()).toContain("collector_rejection_metrics");
  });

  it("upgrades a populated 0014 database without rewriting latest snapshots or tracked cases", async () => {
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, 14));
    const at = "2026-10-20T00:00:00.000Z";
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO live_case_snapshots
        (source_id,snapshot_version,observed_at,received_at,expires_at,row_count,validated_rows_json,rows_sha256)
        VALUES ('taipei-fire','legacy',?,?,?,0,'[]','legacy-hash')`)
        .bind(at, at, new Date(Date.parse(at) + 900_000).toISOString()),
      env.DB.prepare(`INSERT INTO cases (id,source_id,jurisdiction_code,source_key,accepted_at,case_class,
        dispatch_units_json,normalized_status,first_seen_at,last_seen_at,created_at,updated_at)
        VALUES ('tracked','taichung-fire','TXG','synthetic:stable',?,'緊急救護','[]','DISPATCHED',?,?,?,?)`)
        .bind(at, at, at, at, at),
    ]);
    await applyD1Migrations(env.DB, [env.TEST_MIGRATIONS[14]!]);
    expect(await env.DB.prepare("SELECT snapshot_version,row_count FROM live_case_snapshots WHERE source_id='taipei-fire'").first())
      .toEqual({ snapshot_version: "legacy", row_count: 0 });
    expect(await env.DB.prepare("SELECT id,source_key FROM cases WHERE id='tracked'").first())
      .toEqual({ id: "tracked", source_key: "synthetic:stable" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM live_case_snapshot_history").first()).toEqual({ n: 0 });
  });

  it("adds monitoring read indexes to a populated 0015 database without changing records", async () => {
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, 15));
    const at = "2026-10-20T00:00:00.000Z";
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO crawler_runs
        (source_id,started_at,finished_at,success,parser_version,created_at,outcome)
        VALUES ('taichung-fire',?,?,1,'test@1',?,'COMPLETED')`).bind(at, at, at),
      env.DB.prepare(`INSERT INTO collector_observations
        (observation_key,collector_id,source_id,fetched_at,received_at,body_sha256,body_bytes,status,owner_token)
        VALUES ('existing-observation','pi5','taichung-fire',?,?,'hash',10,'COMPLETED','owner')`).bind(at, at),
    ]);
    await applyD1Migrations(env.DB, [env.TEST_MIGRATIONS[15]!]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM crawler_runs").first()).toEqual({ n: 1 });
    expect(await env.DB.prepare("SELECT observation_key FROM collector_observations").first())
      .toEqual({ observation_key: "existing-observation" });
    const crawlerPlan = await env.DB.prepare(`EXPLAIN QUERY PLAN SELECT id FROM crawler_runs
      WHERE source_id='taichung-fire' ORDER BY id DESC LIMIT 1`).all<{ detail: string }>();
    const collectorPlan = await env.DB.prepare(`EXPLAIN QUERY PLAN SELECT fetched_at FROM collector_observations
      WHERE source_id='taichung-fire' AND fetched_at>=? ORDER BY fetched_at DESC,observation_key DESC LIMIT 1`)
      .bind(at).all<{ detail: string }>();
    expect(crawlerPlan.results.some((row) => row.detail.includes("idx_crawler_runs_source_id_desc"))).toBe(true);
    const rangePlan = await env.DB.prepare(`EXPLAIN QUERY PLAN SELECT id FROM crawler_runs
      INDEXED BY idx_crawler_runs_source_started_desc
      WHERE source_id='taichung-fire' AND started_at>=? ORDER BY id DESC LIMIT 1`)
      .bind(at).all<{ detail: string }>();
    expect(rangePlan.results.some((row) => row.detail.includes("idx_crawler_runs_source_started_desc")
      && row.detail.includes("started_at>"))).toBe(true);
    expect(collectorPlan.results.some((row) => row.detail.includes("idx_collector_observations_source_fetched_desc"))).toBe(true);
  });
});
