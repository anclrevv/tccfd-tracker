import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { statsAnalytics } from "../src/api/stats";

const NOW = new Date("2026-11-05T12:00:00.000Z");
const SOURCES = { publicSourceIds: ["taichung-fire", "hsinchu-city-fire", "taipei-fire"] };

async function seedRuns(): Promise<void> {
  const runs: Array<[string, string, string, number | null, string | null]> = [
    ["taichung-fire", "2026-11-05T01:00:00.000Z", "COMPLETED", 2, null],
    ["taichung-fire", "2026-11-04T01:00:00.000Z", "COMPLETED", 4, null],
    ["taichung-fire", "2026-11-04T02:00:00.000Z", "FAILED", null, "ParserStructureError"],
    ["taichung-fire", "2026-11-03T01:00:00.000Z", "RUNNING", null, null],
    ["taichung-fire", "2026-11-03T02:00:00.000Z", "SKIPPED", 500, null],
    ["hsinchu-city-fire", "2026-11-05T03:00:00.000Z", "COMPLETED", 10, null],
    ["hsinchu-city-fire", "2026-11-04T03:00:00.000Z", "COMPLETED", null, null],
    ["hsinchu-city-fire", "2026-10-20T03:00:00.000Z", "FAILED", null, "ParserStructureError"],
    ["hsinchu-city-fire", "2026-09-01T03:00:00.000Z", "COMPLETED", 20, null],
    ["hsinchu-city-fire", "2026-08-01T03:00:00.000Z", "COMPLETED", 100, null],
    ["taipei-fire", "2026-11-05T04:00:00.000Z", "COMPLETED", 999, null],
    ["taichung-fire", "2026-11-05T16:00:00.000Z", "COMPLETED", 999, null],
  ];
  await env.DB.batch(runs.map(([source, started, outcome, rowCount, errorType]) =>
    env.DB.prepare(`INSERT INTO crawler_runs
      (source_id,started_at,created_at,success,parser_version,outcome,row_count,error_type)
      VALUES (?,?,?,?,?,?,?,?)`)
      .bind(source, started, started, outcome === "COMPLETED" ? 1 : 0, "test", outcome, rowCount, errorType)));
}

async function analytics(days: number, scope = "", db: D1Database = env.DB) {
  const response = await statsAnalytics(
    new Request(`https://tracker.example/api/v1/stats/analytics?days=${days}${scope}`), db, NOW, SOURCES,
  );
  expect(response.status).toBe(200);
  const body = await response.json() as {
    data: {
      reliability: { total_runs: number; completed_runs: number; failed_runs: number; average_row_count: number | null };
      source_reliability: Array<{ source_id: string; total_runs: number; completed_runs: number; failed_runs: number; parser_failures: number; last_run_at: string }>;
    };
  };
  return body.data;
}

describe("analytics crawler reliability", () => {
  it.each([
    [7, 6, 4, 1, 16 / 3],
    [30, 7, 4, 2, 16 / 3],
    [90, 8, 5, 2, 9],
  ])("preserves %i-day totals and the non-null completed-row average", async (days, total, completed, failed, average) => {
    await seedRuns();
    const preparedSql: string[] = [];
    const countedDb = new Proxy(env.DB, {
      get(target, property) {
        if (property === "prepare") return (sql: string) => { preparedSql.push(sql); return target.prepare(sql); };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const data = await analytics(days, "", countedDb);
    expect(data.reliability).toEqual({
      total_runs: total, completed_runs: completed, failed_runs: failed, average_row_count: average,
    });
    expect(data.source_reliability).toEqual([
      { source_id: "hsinchu-city-fire", total_runs: days === 7 ? 2 : days === 30 ? 3 : 4,
        completed_runs: days === 90 ? 3 : 2, failed_runs: days === 7 ? 0 : 1,
        parser_failures: days === 7 ? 0 : 1, last_run_at: "2026-11-05T03:00:00.000Z" },
      { source_id: "taichung-fire", total_runs: 4, completed_runs: 2, failed_runs: 1,
        parser_failures: 1, last_run_at: "2026-11-05T01:00:00.000Z" },
    ]);
    expect(preparedSql).toHaveLength(13);
    expect(preparedSql.filter((sql) => sql.includes("FROM crawler_runs"))).toHaveLength(1);
  });

  it("keeps source and jurisdiction filters and empty tracked results", async () => {
    await seedRuns();
    expect((await analytics(90, "&source_id=taichung-fire")).reliability).toEqual({
      total_runs: 4, completed_runs: 2, failed_runs: 1, average_row_count: 3,
    });
    const jurisdiction = await analytics(30, "&jurisdiction=HSZ");
    expect(jurisdiction.reliability).toEqual({
      total_runs: 3, completed_runs: 2, failed_runs: 1, average_row_count: 10,
    });
    expect(jurisdiction.source_reliability.map((row) => row.source_id)).toEqual(["hsinchu-city-fire"]);
    const live = await analytics(7, "&source_id=taipei-fire");
    expect(live.reliability).toEqual({
      total_runs: 0, completed_runs: 0, failed_runs: 0, average_row_count: null,
    });
    expect(live.source_reliability).toEqual([]);
  });
});
