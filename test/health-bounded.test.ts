import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { getConfig } from "../src/config";
import { health, systemStatus } from "../src/api/health";
import { sourceDefinition } from "../src/sources/registry";

describe("full health quality window", () => {
  beforeEach(async () => {
    await env.DB.exec("DELETE FROM crawler_runs; DELETE FROM collector_observations; DELETE FROM collector_status;");
  });

  it("limits crawler and collector quality to the 24-hour window", async () => {
    const source = sourceDefinition("tainan-fire");
    const config = {
      ...getConfig(env),
      sources: [source],
      ingestSources: [source],
      ingestSourceIds: [source.id],
      publicSources: [],
      publicSourceIds: [],
      collectorEnabled: true,
      collectorSourceIds: [source.id],
    };
    const now = new Date("2026-10-13T12:00:00.000Z");
    const old = "2026-10-11T11:00:00.000Z";
    const current = "2026-10-13T11:00:00.000Z";
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO crawler_runs
        (source_id, adapter_id, started_at, finished_at, success, row_count, parser_version, created_at, outcome)
        VALUES (?, ?, ?, ?, 0, NULL, ?, ?, 'FAILED')`)
        .bind(source.id, source.adapterId, old, old, "dts@1", old),
      env.DB.prepare(`INSERT INTO crawler_runs
        (source_id, adapter_id, started_at, finished_at, success, row_count, parser_version, created_at, outcome)
        VALUES (?, ?, ?, ?, 1, 4, ?, ?, 'COMPLETED')`)
        .bind(source.id, source.adapterId, current, current, "dts@1", current),
      env.DB.prepare(`INSERT INTO collector_observations
        (observation_key, collector_id, source_id, fetched_at, received_at, body_sha256, body_bytes, parser_version, status, owner_token, row_count, completed_at)
        VALUES (?, 'pi5', ?, ?, ?, 'hash', 10, 'dts@1', ?, 'owner', ?, ?)`)
        .bind("old-observation", source.id, old, old, "FAILED", null, old),
      env.DB.prepare(`INSERT INTO collector_observations
        (observation_key, collector_id, source_id, fetched_at, received_at, body_sha256, body_bytes, parser_version, status, owner_token, row_count, completed_at)
        VALUES (?, 'pi5', ?, ?, ?, 'hash', 10, 'dts@1', 'COMPLETED', 'owner', 2, ?)`)
        .bind("historical-success", source.id, "2026-10-10T11:00:00.000Z", "2026-10-10T11:00:00.000Z", "2026-10-10T11:00:00.000Z"),
      env.DB.prepare(`INSERT INTO collector_observations
        (observation_key, collector_id, source_id, fetched_at, received_at, body_sha256, body_bytes, parser_version, status, owner_token, row_count, completed_at)
        VALUES (?, 'pi5', ?, ?, ?, 'hash', 10, 'dts@1', ?, 'owner', ?, ?)`)
        .bind("current-observation", source.id, current, current, "COMPLETED", 4, current),
    ]);

    const body = await (await health(env.DB, config, now)).json() as Record<string, any>;
    expect(body.ingestion_sources[source.id].quality).toMatchObject({
      observations: 1,
      consecutive_failures: 0,
      collector: {
        observations: 1,
        completed: 1,
        failed: 0,
        first_observation_at: "2026-10-10T11:00:00.000Z",
        last_observation_at: current,
      },
    });
  });

  it("counts recent events by source without including older events", async () => {
    const tainan = sourceDefinition("tainan-fire");
    const taichung = sourceDefinition("taichung-fire");
    const now = new Date("2026-10-13T12:00:00.000Z");
    const recent = "2026-10-13T11:00:00.000Z";
    const old = "2026-10-11T11:00:00.000Z";
    const caseInsert = env.DB.prepare(`INSERT INTO cases
      (id,source_id,source_key,accepted_at,case_class,normalized_status,first_seen_at,last_seen_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const eventInsert = env.DB.prepare(`INSERT INTO case_events
      (case_id,event_type,observed_at,created_at) VALUES (?,?,?,?)`);
    await env.DB.batch([
      caseInsert.bind("health-index-tainan", tainan.id, "health-index-tainan", recent, "FIRE", "UNKNOWN", recent, recent, recent, recent),
      caseInsert.bind("health-index-taichung", taichung.id, "health-index-taichung", recent, "FIRE", "UNKNOWN", recent, recent, recent, recent),
      eventInsert.bind("health-index-tainan", "STATUS_CHANGED", recent, recent),
      eventInsert.bind("health-index-tainan", "UNITS_CHANGED", recent, recent),
      eventInsert.bind("health-index-tainan", "CASE_CREATED", old, old),
      eventInsert.bind("health-index-taichung", "STATUS_CHANGED", recent, recent),
    ]);

    const config = {
      ...getConfig(env),
      sources: [tainan, taichung],
      ingestSources: [tainan, taichung],
      ingestSourceIds: [tainan.id, taichung.id],
      publicSources: [],
      publicSourceIds: [],
    };
    const body = await (await health(env.DB, config, now)).json() as Record<string, any>;
    expect(body.ingestion_sources[tainan.id].quality.events).toMatchObject({ STATUS_CHANGED: 1, UNITS_CHANGED: 1 });
    expect(body.ingestion_sources[tainan.id].quality.events.CASE_CREATED ?? 0).toBe(0);
    expect(body.ingestion_sources[taichung.id].quality.events).toMatchObject({ STATUS_CHANGED: 1 });
    expect(body.ingestion_sources[taichung.id].quality.events.UNITS_CHANGED ?? 0).toBe(0);
  });

  it("uses one bounded snapshot query and exact unique-key case counts across sources", async () => {
    const publicSource = sourceDefinition("hsinchu-city-fire");
    const shadowSource = sourceDefinition("keelung-fire");
    const now = new Date("2026-10-13T12:00:00.000Z");
    const at = "2026-10-13T11:59:00.000Z";
    const config = {
      ...getConfig(env),
      sources: [publicSource, shadowSource],
      ingestSources: [publicSource, shadowSource],
      ingestSourceIds: [publicSource.id, shadowSource.id],
      publicSources: [publicSource],
      publicSourceIds: [publicSource.id],
    };
    const run = env.DB.prepare(`INSERT INTO crawler_runs
      (source_id,adapter_id,started_at,finished_at,success,row_count,parser_version,created_at,outcome)
      VALUES (?,?,?,?,?,?,?, ?,?)`);
    const caseInsert = env.DB.prepare(`INSERT INTO cases
      (id,source_id,source_key,accepted_at,case_class,normalized_status,first_seen_at,last_seen_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    await env.DB.batch([
      run.bind(publicSource.id, publicSource.adapterId, at, at, 1, 2, "test", at, "COMPLETED"),
      run.bind(publicSource.id, publicSource.adapterId, at, at, 0, null, "test", at, "SKIPPED"),
      run.bind(shadowSource.id, shadowSource.adapterId, at, at, 1, 1, "test", at, "COMPLETED"),
      caseInsert.bind("health-bounded-public", publicSource.id, "health-bounded-public", at, "FIRE", "UNKNOWN", at, at, at, at),
      caseInsert.bind("health-bounded-shadow", shadowSource.id, "health-bounded-shadow", at, "FIRE", "UNKNOWN", at, at, at, at),
    ]);
    const statements: string[] = [];
    const observedDb = {
      prepare(sql: string) {
        statements.push(sql);
        return env.DB.prepare(sql);
      },
    } as D1Database;

    const body = await (await health(observedDb, config, now)).json() as Record<string, any>;
    expect(statements.filter((sql) => sql.includes("picked.source_id,picked.kind"))).toHaveLength(1);
    expect(statements.some((sql) => sql.includes("COUNT(DISTINCT source_key)"))).toBe(false);
    expect(Object.keys(body.sources)).toEqual([publicSource.id]);
    expect(body.sources[publicSource.id].latestRun.outcome).toBe("COMPLETED");
    expect(body.sources[publicSource.id].latestRun).not.toHaveProperty("kind");
    expect(body.sources[publicSource.id].quality.cases).toMatchObject({
      total: 1, distinct_source_keys: 1, duplicate_source_keys: 0, unknown_statuses: 1,
    });
    expect(body.sources[publicSource.id].warnings).not.toContain("duplicate_source_keys");
    expect(body.ingestion_sources[shadowSource.id].quality.cases).toMatchObject({
      total: 1, distinct_source_keys: 1, duplicate_source_keys: 0,
    });

    const status = await (await systemStatus(env.DB, config)).json() as Record<string, any>;
    expect(status.data.sources[publicSource.id].latest.outcome).toBe("SKIPPED");
    expect(status.data.sources[publicSource.id].latestOperational.outcome).toBe("COMPLETED");
    expect(status.data.sources[publicSource.id].latestSuccessful.outcome).toBe("COMPLETED");
    expect(status.data.sources[publicSource.id].latest).not.toHaveProperty("kind");
    expect(status.data.sources).not.toHaveProperty(shadowSource.id);
  });
});
