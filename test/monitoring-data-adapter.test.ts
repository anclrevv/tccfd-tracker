import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { getConfig } from "../src/config";
import { readMonitoringData } from "../src/monitoring/data-adapter";
import { enabledSources, sourceDefinition } from "../src/sources/registry";

describe("monitoring data adapter", () => {
  beforeEach(async () => {
    await env.DB.exec("DELETE FROM crawler_runs; DELETE FROM collector_observations; DELETE FROM collector_status;");
  });

  it("returns a bounded read-only projection with no observations", async () => {
    const config = getConfig(env);
    const now = new Date("2026-10-13T00:00:00.000Z");
    const projection = await readMonitoringData(env.DB, config, { now, historyWindowMinutes: 120 });
    expect(projection.generatedAt).toBe(now.toISOString());
    expect(projection.historyWindowMinutes).toBe(120);
    expect(projection.sources).toHaveLength(1);
    expect(projection.sources[0]).toMatchObject({
      sourceId: "taichung-fire",
      lifecycle: "PUBLIC",
      transport: "DIRECT",
      latestAttemptAt: null,
      latestSuccessfulObservationAt: null,
      latestFailedObservationAt: null,
      consecutiveFailures: 0,
      failureCounts: { parser: 0, schema: 0, reconciliation: 0, total: 0 },
      collector: { configured: false },
    });
  });

  it("splits a production-sized source set before D1's compound SELECT limit", async () => {
    const sources = enabledSources().slice(0, 15);
    expect(sources).toHaveLength(15);
    const config = {
      ...getConfig(env), sources, ingestSources: sources,
      ingestSourceIds: sources.map((source) => source.id),
      publicSources: [], publicSourceIds: [], collectorEnabled: false, collectorSourceIds: [],
    };
    const statements: string[] = [];
    const guardedDb = {
      prepare(sql: string) {
        statements.push(sql);
        if ((sql.match(/UNION ALL/gu) ?? []).length > 3) throw new Error("compound SELECT limit exceeded");
        return env.DB.prepare(sql);
      },
    } as unknown as D1Database;
    const projection = await readMonitoringData(guardedDb, config, {
      now: new Date("2026-10-13T00:00:00.000Z"), schedulerHorizonMinutes: 10,
    });
    expect(projection.sources).toHaveLength(15);
    expect(statements.filter((sql) => sql.includes("FROM crawler_runs"))).toHaveLength(4);
    expect(statements.filter((sql) => sql.includes("FROM collector_observations"))).toHaveLength(4);
  });

  it("uses the actual bounded direct scheduler rotation to derive effective cadence", async () => {
    const base = getConfig(env);
    const sources = ["keelung-fire", "miaoli-fire", "yunlin-fire"].map((id) => ({
      ...sourceDefinition(id),
      transport: "DIRECT" as const,
      crawl: { ...sourceDefinition(id).crawl, intervalMinutes: 5, offsetMinutes: 0 },
    }));
    const config = {
      ...base,
      sources,
      ingestSources: sources,
      ingestSourceIds: sources.map((source) => source.id),
      publicSources: [],
      publicSourceIds: [],
      maxSourcesPerInvocation: 1,
      collectorEnabled: false,
      collectorSourceIds: [],
    };
    const projection = await readMonitoringData(env.DB, config, {
      now: new Date("2026-10-13T00:00:00.000Z"),
      schedulerHorizonMinutes: 24 * 60,
    });
    const cadences = projection.sources.map((source) => source.cadence);
    expect(cadences.every((cadence) => cadence.effectiveCadenceMinutes >= 5)).toBe(true);
    expect(new Set(cadences.map((cadence) => cadence.evidence))).toEqual(new Set(["SCHEDULER_SIMULATION"]));
    expect(cadences.some((cadence) => cadence.effectiveCadenceMinutes > 5)).toBe(true);
    expect(cadences.every((cadence) => cadence.schedulerMaxSourcesPerInvocation === 1)).toBe(true);
  });

  it("projects collector cadence, latest failure, bounded error counts, and ingestion metadata", async () => {
    const base = getConfig(env);
    const source = sourceDefinition("tainan-fire");
    const config = {
      ...base,
      sources: [source],
      ingestSources: [source],
      ingestSourceIds: [source.id],
      publicSources: [],
      publicSourceIds: [],
      collectorEnabled: true,
      collectorSourceIds: [source.id],
    };
    const now = new Date("2026-10-13T00:10:00.000Z");
    const success = "2026-10-13T00:00:00.000Z";
    const failed = "2026-10-13T00:05:00.000Z";
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO crawler_runs
        (source_id,adapter_id,started_at,finished_at,success,row_count,parser_version,created_at,outcome)
        VALUES (?,?,?,?,1,4,?,?, 'COMPLETED')`)
        .bind(source.id, source.adapterId, success, success, "dts@1.0.0", success),
      env.DB.prepare(`INSERT INTO crawler_runs
        (source_id,adapter_id,started_at,finished_at,success,error_type,error_message,parser_version,created_at,outcome)
        VALUES (?,?,?,?,0,'ParserStructureError','parser changed',?,?, 'FAILED')`)
        .bind(source.id, source.adapterId, failed, failed, "dts@1.0.0", failed),
      env.DB.prepare(`INSERT INTO collector_observations
        (observation_key,collector_id,source_id,fetched_at,received_at,body_sha256,body_bytes,parser_version,status,owner_token,row_count,completed_at)
        VALUES ('obs-1','pi5',?,?,?,'hash',10,?,'COMPLETED','owner',4,?)`)
        .bind(source.id, success, success, "dts@1.0.0", success),
      env.DB.prepare(`INSERT INTO collector_status
        (collector_id,source_id,last_seen_at,last_kind,last_fetch_error)
        VALUES ('pi5',?,'2026-10-13T00:09:00.000Z','HEARTBEAT',NULL)`)
        .bind(source.id),
    ]);
    const projection = await readMonitoringData(env.DB, config, {
      now,
      collectorCadenceMinutes: { [source.id]: 5 },
    });
    expect(projection.sources[0]).toMatchObject({
      sourceId: source.id,
      transport: "COLLECTOR",
      latestAttemptAt: failed,
      latestSuccessfulObservationAt: success,
      latestFailedObservationAt: failed,
      consecutiveFailures: 1,
      failureCounts: { parser: 1, schema: 0, reconciliation: 0, total: 1 },
      collector: {
        configured: true,
        collectorId: "pi5",
        lastKind: "HEARTBEAT",
        latestStatus: "COMPLETED",
        completedObservations: 1,
        failedObservations: 0,
        averageIngestionDelayMs: 0,
      },
    });
    expect(projection.sources[0]!.cadence).toMatchObject({
      effectiveCadenceMinutes: 5,
      collectorCadenceMinutes: 5,
      evidence: "COLLECTOR_OVERRIDE",
    });
  });

  it("reads only recent per-source evidence when old collector history grows", async () => {
    const source = sourceDefinition("tainan-fire");
    const config = {
      ...getConfig(env), sources: [source], ingestSources: [source], ingestSourceIds: [source.id],
      publicSources: [], publicSourceIds: [], collectorEnabled: true, collectorSourceIds: [source.id],
    };
    for (const [prefix, at, count] of [
      ["old", "2026-10-01T00:00:00.000Z", 1_000],
      ["recent", "2026-10-13T00:00:00.000Z", 120],
    ] as const) {
      await env.DB.prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<?)
        INSERT INTO crawler_runs (source_id,started_at,finished_at,success,created_at,outcome)
        SELECT ?,?,?,1,?,'COMPLETED' FROM seq`).bind(count, source.id, at, at, at).run();
      await env.DB.prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<?)
        INSERT INTO collector_observations
        (observation_key,collector_id,source_id,fetched_at,received_at,body_sha256,body_bytes,status,owner_token,completed_at)
        SELECT ? || '-' || n,'pi5',?,?,?,'hash',10,'COMPLETED','owner',? FROM seq`)
        .bind(count, prefix, source.id, at, at, at).run();
    }

    const rowsRead = new Map<string, number>();
    let crawlerSql = "";
    const measuredDb = {
      prepare(sql: string) {
        if (sql.includes("FROM crawler_runs")) crawlerSql = sql;
        const statement = env.DB.prepare(sql);
        return {
          bind(...values: Parameters<typeof statement.bind>) {
            const bound = statement.bind(...values);
            return { async all() {
              const result = await bound.all();
              const table = sql.includes("FROM crawler_runs") ? "crawler_runs"
                : sql.includes("FROM collector_observations") ? "collector_observations" : null;
              if (table) rowsRead.set(table, result.meta.rows_read);
              return result;
            } };
          },
        };
      },
    } as unknown as D1Database;
    const projection = await readMonitoringData(measuredDb, config, {
      now: new Date("2026-10-13T00:10:00.000Z"),
      maxRunsPerSource: 12, maxCollectorObservationsPerSource: 12,
    });
    expect(projection.sources[0]?.collector.completedObservations).toBe(12);
    expect(projection.sources[0]?.latestSuccessfulObservationAt).toBe("2026-10-13T00:00:00.000Z");
    expect(rowsRead.get("crawler_runs")).toBeGreaterThan(0);
    expect(rowsRead.get("collector_observations")).toBeGreaterThan(0);
    expect(rowsRead.get("crawler_runs")).toBeLessThan(40);
    expect(rowsRead.get("collector_observations")).toBeLessThan(100);
    const crawlerPlan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${crawlerSql}`)
      .bind(source.id, 12).all<{ detail: string }>();
    expect(crawlerPlan.results.some((row) => row.detail.includes("idx_crawler_runs_source_id_desc"))).toBe(true);
    expect(crawlerPlan.results.some((row) => row.detail.includes("USE TEMP B-TREE"))).toBe(false);

    rowsRead.clear();
    const expired = await readMonitoringData(measuredDb, config, {
      now: new Date("2026-11-01T00:00:00.000Z"),
      maxRunsPerSource: 12, maxCollectorObservationsPerSource: 12,
    });
    expect(expired.sources[0]?.latestSuccessfulObservationAt).toBeNull();
    expect(rowsRead.get("crawler_runs")).toBeLessThan(100);
    expect(rowsRead.get("collector_observations")).toBeLessThan(100);
  });

  it("uses the newest run id when a later inserted failure has an older timestamp", async () => {
    const source = sourceDefinition("taichung-fire");
    const newer = "2026-10-13T00:05:00.000Z";
    const older = "2026-10-13T00:01:00.000Z";
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO crawler_runs
        (source_id,started_at,finished_at,success,created_at,outcome)
        VALUES (?,?,?,1,?,'COMPLETED')`).bind(source.id, newer, newer, newer),
      env.DB.prepare(`INSERT INTO crawler_runs
        (source_id,started_at,finished_at,success,created_at,outcome)
        VALUES (?,?,?,0,?,'FAILED')`).bind(source.id, older, older, older),
    ]);
    const projection = await readMonitoringData(env.DB, getConfig(env), {
      now: new Date("2026-10-13T00:10:00.000Z"), maxRunsPerSource: 1,
    });
    expect(projection.sources[0]).toMatchObject({
      latestAttemptAt: older,
      latestOutcome: "FAILED",
      latestSuccessfulObservationAt: null,
      failureCounts: { total: 1 },
    });
  });

  it("keeps each source's newest observation when the per-source cap is one", async () => {
    const sources = ["tainan-fire", "kaohsiung-fire"].map(sourceDefinition);
    const config = {
      ...getConfig(env), sources, ingestSources: sources, ingestSourceIds: sources.map((source) => source.id),
      publicSources: [], publicSourceIds: [], collectorEnabled: true,
      collectorSourceIds: sources.map((source) => source.id),
    };
    const first = "2026-10-13T00:00:00.000Z";
    const second = "2026-10-13T00:05:00.000Z";
    for (const source of sources) {
      for (const [ordinal, at] of [first, second].entries()) {
        await env.DB.batch([
          env.DB.prepare(`INSERT INTO crawler_runs
            (source_id,started_at,finished_at,success,created_at,outcome)
            VALUES (?,?,?,1,?,'COMPLETED')`).bind(source.id, at, at, at),
          env.DB.prepare(`INSERT INTO collector_observations
            (observation_key,collector_id,source_id,fetched_at,received_at,body_sha256,body_bytes,status,owner_token,completed_at)
            VALUES (?,'pi5',?,?,?,'hash',10,'COMPLETED','owner',?)`)
            .bind(`${source.id}-${ordinal}`, source.id, at, at, at),
        ]);
      }
    }
    const projection = await readMonitoringData(env.DB, config, {
      now: new Date("2026-10-13T00:10:00.000Z"),
      maxRunsPerSource: 1, maxCollectorObservationsPerSource: 1,
    });
    expect(projection.sources.map((source) => [source.sourceId, source.latestSuccessfulObservationAt,
      source.collector.latestFetchedAt])).toEqual(sources.map((source) => [source.id, second, second]));
  });

  it("does not return records outside the bounded history window", async () => {
    const base = getConfig(env);
    const source = sourceDefinition("taichung-fire");
    const old = "2026-10-11T00:00:00.000Z";
    await env.DB.prepare(`INSERT INTO crawler_runs
      (source_id,adapter_id,started_at,finished_at,success,row_count,parser_version,created_at,outcome)
      VALUES (?,?,?,?,1,9,?,?, 'COMPLETED')`)
      .bind(source.id, source.adapterId, old, old, "taichung-list@1.3.0", old).run();
    const projection = await readMonitoringData(env.DB, base, {
      now: new Date("2026-10-13T00:00:00.000Z"),
      historyWindowMinutes: 60,
    });
    expect(projection.sources[0]).toMatchObject({
      latestSuccessfulObservationAt: null,
      latestAttemptAt: null,
      metadata: { latestRowCount: null },
    });
  });

  it("caps crawler and collector metadata per source before projecting health", async () => {
    const base = getConfig(env);
    const source = sourceDefinition("tainan-fire");
    const config = {
      ...base, sources: [source], ingestSources: [source], ingestSourceIds: [source.id],
      publicSources: [], publicSourceIds: [], collectorEnabled: true, collectorSourceIds: [source.id],
    };
    const times = ["2026-10-13T00:01:00.000Z", "2026-10-13T00:02:00.000Z", "2026-10-13T00:03:00.000Z"];
    for (const [index, at] of times.entries()) {
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO crawler_runs
          (source_id,adapter_id,started_at,finished_at,success,error_type,parser_version,created_at,outcome)
          VALUES (?,?,?,?,?,?,?,?,'FAILED')`)
          .bind(source.id, source.adapterId, at, at, 0, `Failure${index}`, "dts@1", at),
        env.DB.prepare(`INSERT INTO collector_observations
          (observation_key,collector_id,source_id,fetched_at,received_at,body_sha256,body_bytes,parser_version,status,owner_token,completed_at)
          VALUES (?,?,?,?,?,'hash',10,'dts@1','COMPLETED',?,?)`)
          .bind(`bounded-${index}`, "pi5", source.id, at, at, `owner-${index}`, at),
      ]);
    }

    const projection = await readMonitoringData(env.DB, config, {
      now: new Date("2026-10-13T00:10:00.000Z"),
      maxRunsPerSource: 2,
      maxCollectorObservationsPerSource: 2,
    });

    expect(projection.sources[0]).toMatchObject({
      consecutiveFailures: 2,
      failureCounts: { total: 2 },
      collector: { completedObservations: 2 },
    });
  });
});
