import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import worker from "../src/index";
import { compactHealth } from "../src/api/compact-health";
import { getConfig, type AppConfig } from "../src/config";
import { sourceDefinition } from "../src/sources/registry";

async function insertRun(sourceId: string, at: string, outcome: "COMPLETED" | "FAILED" = "COMPLETED") {
  await env.DB.prepare(`
    INSERT INTO crawler_runs
      (source_id, started_at, finished_at, success, created_at, outcome, listing_complete)
    VALUES (?, ?, ?, ?, ?, ?, 1)
  `).bind(sourceId, at, at, outcome === "COMPLETED" ? 1 : 0, at, outcome).run();
}

function multiSourceConfig(): AppConfig {
  const base = getConfig(env);
  const publicSource = sourceDefinition("taichung-fire");
  const shadowSource = sourceDefinition("keelung-fire");
  return {
    ...base,
    sources: [publicSource, shadowSource],
    ingestSources: [publicSource, shadowSource],
    ingestSourceIds: [publicSource.id, shadowSource.id],
    publicSources: [publicSource],
    publicSourceIds: [publicSource.id],
    collectorEnabled: true,
    collectorSourceIds: [shadowSource.id],
  };
}

describe("compact operational health", () => {
  it("returns the dashboard-compatible compact contract with current timestamps", async () => {
    const config = getConfig(env);
    const now = new Date("2026-10-22T08:00:00.000Z");
    const successAt = "2026-10-22T07:58:00.000Z";
    const monitoredAt = "2026-10-22T07:59:00.000Z";
    await insertRun("taichung-fire", successAt);
    await env.DB.prepare(`
      INSERT INTO monitoring_runs
        (started_at, finished_at, status, source_count, active_alert_count, recovered_alert_count, created_at)
      VALUES (?, ?, 'COMPLETED', 1, 0, 0, ?)
    `).bind(monitoredAt, monitoredAt, monitoredAt).run();

    const response = await compactHealth(new Request("https://tracker.example/api/v1/health/compact"), env.DB, config, now);
    const body = await response.json() as Record<string, any>;

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=10, stale-while-revalidate=20");
    expect(body).toMatchObject({
      status: "healthy",
      generated_at: now.toISOString(),
      configured: { public_sources: 1, ingest_sources: 1, collector_sources: 0 },
      monitoring: { last_completed_at: monitoredAt },
      outbox: { pending: 0, failed: 0, truncated: false },
      public_status: { status: "healthy", reasons: [], healthy_sources: 1, enabled_sources: 1 },
      ingestion_status: { status: "healthy", reasons: [], healthy_sources: 1, enabled_sources: 1 },
      sources: {
        "taichung-fire": {
          source_id: "taichung-fire",
          municipality: "臺中市",
          status: "healthy",
          operational_status: "HEALTHY",
          freshness: "fresh",
          reasons: [],
          last_success_at: successAt,
          lastSuccessfulFetch: successAt,
          latest_attempt_at: successAt,
        },
      },
    });
    expect(body).not.toHaveProperty("geocoding");
    expect(body.sources["taichung-fire"]).not.toHaveProperty("quality");
    expect(body.sources["taichung-fire"]).not.toHaveProperty("latestRun");
  });

  it("keeps shadow identities private while retaining configured and aggregate ingest counts", async () => {
    const config = multiSourceConfig();
    const now = new Date("2026-10-22T08:00:00.000Z");
    await insertRun("taichung-fire", "2026-10-22T07:58:00.000Z");
    await insertRun("keelung-fire", "2026-10-22T07:57:00.000Z");

    const body = await (await compactHealth(new Request("https://tracker.example/api/v1/health/compact"), env.DB, config, now)).json() as Record<string, any>;

    expect(Object.keys(body.sources)).toEqual(["taichung-fire"]);
    expect(body.configured).toEqual({ public_sources: 1, ingest_sources: 2, collector_sources: 1 });
    expect(body.ingestion_status).toMatchObject({ healthy_sources: 2, enabled_sources: 2 });
    expect(JSON.stringify(body)).not.toContain("keelung-fire");
  });

  it("classifies the last successful observation from source-specific current time", async () => {
    const config = getConfig(env);
    const lastSuccess = "2026-10-22T06:00:00.000Z";
    await insertRun("taichung-fire", lastSuccess);

    const stale = await compactHealth(new Request("https://tracker.example/api/v1/health/compact"), env.DB, config, new Date("2026-10-22T08:00:00.000Z"));
    const staleBody = await stale.json() as Record<string, any>;
    expect(stale.status).toBe(503);
    expect(staleBody.sources["taichung-fire"]).toMatchObject({
      freshness: "stale",
      operational_status: "STALE",
      last_success_at: lastSuccess,
      reasons: ["no_recent_successful_crawl"],
    });

    const current = await compactHealth(new Request("https://tracker.example/api/v1/health/compact"), env.DB, config, new Date("2026-10-22T06:05:00.000Z"));
    const currentBody = await current.json() as Record<string, any>;
    expect(current.status).toBe(200);
    expect(currentBody.sources["taichung-fire"].freshness).toBe("fresh");
    expect(stale.headers.get("Cache-Control")).toBe("no-store");
  });

  it("uses a fixed number of prepared, bounded reads rather than per-source or historical scans", async () => {
    const config = multiSourceConfig();
    const statements: string[] = [];
    const observedDb = {
      prepare(sql: string) {
        statements.push(sql);
        return env.DB.prepare(sql);
      },
    } as D1Database;

    await compactHealth(new Request("https://tracker.example/api/v1/health/compact"), observedDb, config, new Date("2026-10-22T08:00:00.000Z"));

    expect(statements).toHaveLength(3);
    const sourceRead = statements.find((sql) => sql.includes("FROM crawler_runs"));
    const outboxRead = statements.find((sql) => sql.includes("notification_outbox"));
    expect(sourceRead).toContain("LIMIT 1");
    expect(sourceRead).toContain("WITH configured(source_id)");
    expect(outboxRead?.match(/LIMIT \?/gu)).toHaveLength(2);
    expect(statements.join(" ")).not.toMatch(/\b(cases|case_events|geocode_cache|collector_observations)\b/u);
  });

  it("isolates optional monitoring and outbox read failures from source health", async () => {
    const config = getConfig(env);
    const now = new Date("2026-10-22T08:00:00.000Z");
    await insertRun("taichung-fire", "2026-10-22T07:58:00.000Z");
    const isolatedDb = {
      prepare(sql: string) {
        if (sql.includes("monitoring_runs") || sql.includes("notification_outbox")) {
          return { first: async () => { throw new Error("optional summary unavailable"); } } as unknown as D1PreparedStatement;
        }
        return env.DB.prepare(sql);
      },
    } as D1Database;

    const response = await compactHealth(new Request("https://tracker.example/api/v1/health/compact"), isolatedDb, config, now);
    const body = await response.json() as Record<string, any>;
    expect(response.status).toBe(200);
    expect(body.monitoring).toEqual({ last_completed_at: null });
    expect(body.outbox).toEqual({ pending: null, failed: null, truncated: false });
    expect(body.sources["taichung-fire"].status).toBe("healthy");
  });

  it("adds the compact route without changing the legacy /health contract", async () => {
    const at = new Date().toISOString();
    await insertRun("taichung-fire", at);
    const compact = await worker.fetch(new Request("https://tracker.example/api/v1/health/compact"), env);
    const legacy = await worker.fetch(new Request("https://tracker.example/health"), env);
    const compactBody = await compact.json() as Record<string, any>;
    const legacyBody = await legacy.json() as Record<string, any>;

    expect(compact.status).toBe(200);
    expect(compactBody.sources["taichung-fire"]).not.toHaveProperty("quality");
    expect(legacy.status).toBe(200);
    expect(legacyBody.sources["taichung-fire"]).toHaveProperty("quality");
    expect(legacyBody).toHaveProperty("telegram");
    expect(legacyBody).toHaveProperty("geocoding");
  });
});
