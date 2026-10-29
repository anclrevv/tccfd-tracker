import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { getConfig } from "../src/config";
import { health } from "../src/api/health";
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
});
