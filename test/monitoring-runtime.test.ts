import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { getConfig } from "../src/config";
import { runScheduledMonitoring, runScheduledMonitoringSafely } from "../src/monitoring/runtime";
import { readOperationsMonitoring } from "../src/monitoring/operations";

const NOW = new Date("2026-10-13T00:10:00.000Z");

beforeEach(async () => {
  await env.DB.exec("DELETE FROM monitoring_runs; DELETE FROM monitoring_alert_events; DELETE FROM monitoring_alert_state; DELETE FROM crawler_runs;");
});

describe("scheduled monitoring runtime", () => {
  it("persists a bounded health evaluation without touching cases or case events", async () => {
    const config = getConfig(env);
    const at = "2026-10-13T00:09:00.000Z";
    await env.DB.prepare(`INSERT INTO crawler_runs
      (source_id, adapter_id, started_at, finished_at, success, outcome, row_count, parser_version, listing_complete, source_page_count, created_at)
      VALUES ('taichung-fire', 'taichung-list', ?, ?, 1, 'COMPLETED', 2, 'taichung-list@1.3.0', 1, 1, ?)`)
      .bind(at, at, at).run();
    const before = await env.DB.prepare("SELECT COUNT(*) AS count FROM cases").first<{ count: number }>();

    const result = await runScheduledMonitoring(env.DB, config, NOW);

    expect(result).toMatchObject({ status: "COMPLETED", sourceCount: 1 });
    expect(await env.DB.prepare("SELECT status, source_count FROM monitoring_runs").first())
      .toMatchObject({ status: "COMPLETED", source_count: 1 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM cases").first()).toEqual(before);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM case_events").first()).toMatchObject({ count: 0 });
  });

  it("records TAO historical and current canary state only when TAO is configured", async () => {
    const base = getConfig(env);
    const tao = (await import("../src/sources/registry")).sourceDefinition("taoyuan-fire");
    const config = {
      ...base,
      sources: [tao], ingestSources: [tao], ingestSourceIds: [tao.id],
      publicSources: [], publicSourceIds: [], collectorEnabled: true,
      collectorSourceIds: [tao.id],
    };
    const at = "2026-10-13T00:09:00.000Z";
    await env.DB.prepare(`INSERT INTO crawler_runs
      (source_id, adapter_id, started_at, finished_at, success, outcome, row_count, parser_version, listing_complete, page_count, source_page_count, created_at)
      VALUES ('taoyuan-fire', ?, ?, ?, 1, 'COMPLETED', 12, 'taoyuan-table-multipage@0.2.0', 1, 2, 2, ?)`)
      .bind(tao.adapterId, at, at, at).run();

    const result = await runScheduledMonitoring(env.DB, config, NOW);
    expect(result.taoyuanCanary).toMatchObject({ status: "NATURAL_MULTIPAGE_CONFIRMED" });
    expect(await env.DB.prepare(`SELECT historical_status, current_status, first_confirmed_run_id
      FROM monitoring_taoyuan_canary_state`).first()).toMatchObject({
      historical_status: "CONFIRMED", current_status: "CURRENT_MULTIPAGE_HEALTHY",
    });
  });

  it("contains a monitoring-table failure without changing source data", async () => {
    const config = getConfig(env);
    const before = await env.DB.prepare("SELECT COUNT(*) AS count FROM crawler_runs").first<{ count: number }>();
    await env.DB.exec("DROP TABLE monitoring_runs;");

    const result = await runScheduledMonitoringSafely(env.DB, config, NOW);

    expect(result.status).toBe("FAILED");
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM crawler_runs").first()).toEqual(before);
  });

  it("provides a bounded internal operations projection without creating a public route", async () => {
    const config = getConfig(env);
    await runScheduledMonitoring(env.DB, config, NOW);
    const operations = await readOperationsMonitoring(env.DB, config, NOW);
    expect(operations).toMatchObject({
      generatedAt: NOW.toISOString(),
      latestMonitoringExecution: { status: "COMPLETED" },
    });
    expect(operations.sourceHealth).toHaveLength(1);
    expect(JSON.stringify(operations)).not.toContain("TELEGRAM_BOT_TOKEN");
  });
});
