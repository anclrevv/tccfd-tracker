import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { publicCachePolicy } from "../src/api/cache-policy";
import { jsonResponse } from "../src/api/common";
import { statsAnalytics, statsDaily, statsSummary } from "../src/api/stats";

const PUBLIC_SOURCES = { publicSourceIds: ["taichung-fire", "taipei-fire"] };

async function insertCase(values: {
  id: string;
  sourceId: string;
  jurisdiction: string;
  acceptedAt: string;
  caseType: string;
  status?: string;
  listingState?: string;
}): Promise<void> {
  await env.DB.prepare(`INSERT INTO cases (
    id, source_key, accepted_at, case_class, case_type, district,
    location_raw, location_normalized, dispatch_units_json, raw_status,
    normalized_status, listing_state, first_seen_at, last_seen_at,
    created_at, updated_at, source_id, jurisdiction_code
  ) VALUES (?, ?, ?, '緊急救護', ?, '測試區', '測試區', '測試區',
    '["測試分隊"]', '測試狀態', ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(
      values.id,
      `${values.sourceId}:${values.id}`,
      values.acceptedAt,
      values.caseType,
      values.status ?? "DISPATCHED",
      values.listingState ?? "ACTIVE",
      values.acceptedAt,
      values.acceptedAt,
      values.acceptedAt,
      values.acceptedAt,
      values.sourceId,
      values.jurisdiction,
    ).run();
}

async function seedTrackedAndLiveRows(): Promise<void> {
  await insertCase({ id: "tracked-in-day", sourceId: "taichung-fire", jurisdiction: "TXG",
    acceptedAt: "2026-10-20T16:00:00.000Z", caseType: "急病" });
  await insertCase({ id: "tracked-returned", sourceId: "taichung-fire", jurisdiction: "TXG",
    acceptedAt: "2026-10-21T15:59:59.000Z", caseType: "車禍", status: "RETURNED", listingState: "NOT_LISTED" });
  await insertCase({ id: "tracked-before-day", sourceId: "taichung-fire", jurisdiction: "TXG",
    acceptedAt: "2026-10-20T15:59:59.000Z", caseType: "界線外" });
  // This deliberately impossible historical row protects the public contract
  // if old or malformed data ever puts a LIVE_UNRESOLVED source in cases.
  await insertCase({ id: "live-must-not-count", sourceId: "taipei-fire", jurisdiction: "TPE",
    acceptedAt: "2026-10-21T08:00:00.000Z", caseType: "不應統計" });

  await env.DB.batch([
    env.DB.prepare(`INSERT INTO case_events (case_id,event_type,observed_at,created_at)
      VALUES ('tracked-in-day','CASE_CREATED','2026-10-20T16:00:00.000Z','2026-10-20T16:00:00.000Z')`),
    env.DB.prepare(`INSERT INTO case_events (case_id,event_type,observed_at,created_at)
      VALUES ('live-must-not-count','CASE_CREATED','2026-10-21T08:00:00.000Z','2026-10-21T08:00:00.000Z')`),
    env.DB.prepare(`INSERT INTO crawler_runs
      (started_at,finished_at,success,row_count,parser_version,created_at,outcome,source_id)
      VALUES ('2026-10-21T01:00:00.000Z','2026-10-21T01:00:01.000Z',1,3,'test','2026-10-21T01:00:01.000Z','COMPLETED','taichung-fire')`),
    env.DB.prepare(`INSERT INTO crawler_runs
      (started_at,finished_at,success,row_count,parser_version,created_at,outcome,source_id)
      VALUES ('2026-10-21T02:00:00.000Z','2026-10-21T02:00:01.000Z',1,99,'test','2026-10-21T02:00:01.000Z','COMPLETED','taipei-fire')`),
  ]);
}

describe("stats query consolidation and public caching", () => {
  it("preserves Taipei-day values while excluding LIVE_UNRESOLVED rows and runs", async () => {
    await seedTrackedAndLiveRows();
    const now = new Date("2026-10-21T12:00:00.000Z");
    const request = new Request("https://tracker.example/api/v1/stats/summary");
    const preparedSql: string[] = [];
    const countedDb = new Proxy(env.DB, {
      get(target, property) {
        if (property === "prepare") {
          return (sql: string) => { preparedSql.push(sql); return target.prepare(sql); };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const summary = await statsSummary(request, countedDb, now, PUBLIC_SOURCES);
    const body = await summary.json() as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      date: "2026-10-21",
      total: 2,
      today_total: 2,
      returned: 1,
      archived: 1,
      active: 2,
      current_dispatch: 2,
      by_type: { 急病: 1, 車禍: 1 },
    });
    expect(JSON.stringify(body)).not.toContain("不應統計");
    expect(preparedSql).toHaveLength(8);
    expect(preparedSql.filter((sql) => sql.includes("COUNT(*) total"))).toHaveLength(1);
    expect(preparedSql.filter((sql) => sql.includes("COUNT(*) active"))).toHaveLength(1);

    const analytics = await statsAnalytics(
      new Request("https://tracker.example/api/v1/stats/analytics?days=7"),
      env.DB,
      now,
      PUBLIC_SOURCES,
    );
    const analyticsBody = await analytics.json() as {
      data: { total: number; events: Record<string, number>; reliability: { total_runs: number }; source_reliability: Array<{ source_id: string }> };
    };
    expect(analyticsBody.data.total).toBe(3);
    expect(analyticsBody.data.events).toEqual({ CASE_CREATED: 1 });
    expect(analyticsBody.data.reliability.total_runs).toBe(1);
    expect(analyticsBody.data.source_reliability).toEqual([expect.objectContaining({ source_id: "taichung-fire" })]);
  });

  it("opts only anonymous successful public stats into shared caching", async () => {
    await seedTrackedAndLiveRows();
    const now = new Date("2026-10-21T12:00:00.000Z");
    const anonymous = await statsSummary(
      new Request("https://tracker.example/api/v1/stats/summary?jurisdiction=TXG"), env.DB, now, PUBLIC_SOURCES,
    );
    expect(anonymous.headers.get("Cache-Control")).toBe("public, max-age=30, stale-while-revalidate=60");

    for (const headers of [
      { Authorization: "Bearer internal" },
      { Cookie: "session=private" },
      { "CF-Access-Jwt-Assertion": "internal" },
    ]) {
      const authenticated = await statsDaily(
        new Request("https://tracker.example/api/v1/stats/daily?date=2026-10-21", { headers }), env.DB, PUBLIC_SOURCES,
      );
      expect(authenticated.headers.get("Cache-Control")).toBe("no-store");
    }

    const invalid = await statsDaily(
      new Request("https://tracker.example/api/v1/stats/daily?date=invalid"), env.DB, PUBLIC_SOURCES,
    );
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get("Cache-Control")).toBe("no-store");
    expect(jsonResponse({ error: true }, 503, "public, max-age=3600").headers.get("Cache-Control")).toBe("no-store");
  });

  it("fails closed to no-store for snapshot-backed pages that are stale or can change mid-pagination", () => {
    const request = new Request("https://tracker.example/api/v1/cases?cursor=opaque&district=測試區");
    expect(publicCachePolicy(request, "cases", false)).toBe("no-store");
    expect(publicCachePolicy(request, "resource-snapshot", false)).toBe("no-store");
  });
});
