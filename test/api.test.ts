import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import worker from "./authorized-worker";
import { reconcileCases } from "../src/cases/reconcile";
import type { CaseObservation } from "../src/crawler/types";
import { publicLocation } from "../src/api/location";
import { statsAnalytics, statsSummary } from "../src/api/stats";
import { sourceDefinition } from "../src/sources/registry";

const first: CaseObservation = {
  acceptedAt: "2026-09-16T07:05:45.000Z",
  caseClass: "緊急救護",
  caseType: "急病",
  district: "豐原區",
  locationRaw: "豐原區中正路737巷55弄",
  locationNormalized: "豐原區中正路737巷55弄",
  dispatchUnits: ["葫蘆墩高級救護隊"],
  rawStatus: "已出動",
  normalizedStatus: "DISPATCHED",
  sourceCaseId: null,
};
const second: CaseObservation = {
  ...first,
  acceptedAt: "2026-09-16T07:06:45.000Z",
  caseType: "車禍",
  district: "北屯區",
  locationRaw: "北屯區崇德路二段123號",
  locationNormalized: "北屯區崇德路二段123號",
  rawStatus: "已返隊",
  normalizedStatus: "RETURNED",
};

async function seed(): Promise<string> {
  await reconcileCases(env.DB, [first, second], "2026-09-16T07:07:00.000Z", { missingThreshold: 3 });
  const row = await env.DB.prepare("SELECT id FROM cases WHERE case_type = '急病'").first<{ id: string }>();
  if (!row) throw new Error("case not seeded");
  return row.id;
}

async function request(path: string): Promise<Response> {
  return worker.fetch(new Request(`https://tracker.example${path}`), env);
}

describe("REST API", () => {
  it("labels explicit test calls without publishing notes or changing dispatch status", async () => {
    await seed();
    await env.DB.prepare("UPDATE cases SET location_raw = '【測試案件】內部備忘', location_normalized = NULL, case_type = '其他' WHERE case_type = '急病'").run();
    await env.DB.prepare("UPDATE cases SET location_raw = '測試區測試路' WHERE case_type = '車禍'").run();
    const readRoad = () => worker.fetch(new Request("https://tracker.example/api/v1/cases?limit=100"),
      { ...env, PUBLIC_LOCATION_PRECISION:"ROAD" } as unknown as Env);
    const result = await (await readRoad()).json() as {data: Array<Record<string,unknown>>};
    expect(result.data.filter(x => x.is_test)).toEqual([expect.objectContaining({case_type:"其他", normalized_status:"DISPATCHED"})]);
    expect(JSON.stringify(result)).not.toContain("內部備忘");
    await env.DB.prepare("UPDATE cases SET case_type = '派遣測試' WHERE case_type = '車禍'").run();
    const after = await (await readRoad()).json() as typeof result;
    expect(after.data.filter(x => x.is_test)).toHaveLength(2);
  });

  it("keeps the Stage A unscoped cases endpoint backward compatible", async () => {
    await seed();
    const response = await request("/api/v1/cases?limit=100");
    const body = await response.json() as { data: Array<{ source_id: string; municipality: string; source: { attribution: string } }> };
    expect(response.status).toBe(200);
    expect(body.data).toHaveLength(2);
    expect(body.data.every((item) => item.source_id === "taichung-fire" && item.municipality === "臺中市")).toBe(true);
    expect(body.data[0]?.source.attribution).toContain("臺中市政府消防局");
  });

  it("keeps shadow cases out of every public API surface", async () => {
    await reconcileCases(env.DB, [first], "2026-09-16T07:07:00.000Z", {
      missingThreshold: 3,
      source: sourceDefinition("keelung-fire"),
      telegramEnabled: false,
    });
    const shadow = await env.DB.prepare("SELECT id FROM cases WHERE source_id = 'keelung-fire' LIMIT 1").first<{ id: string }>();
    expect(shadow?.id).toBeTruthy();
    expect((await request("/api/v1/cases?source_id=keelung-fire")).status).toBe(404);
    expect((await request("/api/v1/cases?jurisdiction=KEL")).status).toBe(404);
    expect((await request("/api/v1/cases/" + shadow!.id)).status).toBe(404);
    expect((await request("/api/v1/cases/" + shadow!.id + "/events")).status).toBe(404);
    expect((await request("/api/v1/stats/summary?source_id=keelung-fire")).status).toBe(404);
    expect((await request("/api/v1/stats/daily?source_id=keelung-fire&date=2026-09-16")).status).toBe(404);
    expect((await request("/api/v1/stats/analytics?source_id=keelung-fire&days=7")).status).toBe(404);
    const visible = await (await request("/api/v1/cases?limit=100")).json() as { data: Array<{ source_id: string }> };
    expect(visible.data.every((row) => row.source_id === "taichung-fire")).toBe(true);
  });

  it("keeps the default 50-case page within D1 coordinate bind limits", async () => {
    const observations = Array.from({ length: 50 }, (_, index): CaseObservation => ({
      ...first,
      acceptedAt: `2026-09-16T07:${String(10 + Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}.000Z`,
      caseType: `測試案件${index}`,
      locationRaw: `豐原區測試路${index}號`,
      locationNormalized: `豐原區測試路${index}號`,
    }));
    await reconcileCases(env.DB, observations, "2026-09-16T07:30:00.000Z", { missingThreshold: 3 });
    const response = await request("/api/v1/cases");
    const body = await response.json() as { data: Array<Record<string, unknown>> };
    expect(response.status).toBe(200);
    expect(body.data).toHaveLength(50);
  });

  it.each([100, 500, 1000])("keeps public queries bounded with %i mixed-source cases", async (size) => {
    const sources = ["taichung-fire", "keelung-fire", "hsinchu-city-fire", "miaoli-fire"];
    const statements: D1PreparedStatement[] = [];
    for (let index = 0; index < size; index += 1) {
      const sourceId = sources[index % sources.length]!;
      const accepted = new Date(Date.UTC(2026, 8, 16, 7, 0, index % 60)).toISOString();
      statements.push(env.DB.prepare(`
        INSERT INTO cases (
          id, source_key, source_case_id, accepted_at, case_class, case_type, district,
          location_raw, location_normalized, dispatch_units_json, raw_status, normalized_status,
          listing_state, missing_streak, first_seen_at, last_seen_at, created_at, updated_at
        ) VALUES (?, ?, NULL, ?, '緊急救護', '負荷測試', '測試區', ?, ?, '[]', '已出動', 'DISPATCHED', 'ACTIVE', 0, ?, ?, ?, ?)
      `).bind(
        `load-${size}-${index}`, `${sourceId}:load-${size}-${index}`, accepted,
        `測試區測試路${index}號`, `測試區測試路${index}號`, accepted, accepted, accepted, accepted,
      ));
      if (statements.length === 50) {
        await env.DB.batch(statements.splice(0));
      }
    }
    if (statements.length > 0) await env.DB.batch(statements);
    const casesResponse = await request("/api/v1/cases?limit=100");
    expect(casesResponse.status).toBe(200);
    const casesBody = await casesResponse.json() as { data: Array<{ source_id: string }> };
    expect(casesBody.data.length).toBeLessThanOrEqual(100);
    expect(casesBody.data.every((row) => row.source_id === "taichung-fire")).toBe(true);
    expect((await request("/api/v1/stats/summary")).status).toBe(200);
    expect((await request("/api/v1/stats/daily?date=2026-09-16")).status).toBe(200);
    expect((await request("/api/v1/stats/analytics?days=7")).status).toBe(200);
  });

  it("lists cases with filtering, bounded cursor pagination, attribution, and short caching", async () => {
    await seed();
    const response = await request("/api/v1/cases?district=豐原區&source_id=taichung-fire&jurisdiction=TXG&limit=1");
    const body = await response.json() as { data: Array<Record<string, unknown>>; meta: { source: string } };
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(body.data).toHaveLength(1);
    expect(body.data[0]?.district).toBe("豐原區");
    expect(body.data[0]?.source_id).toBe("taichung-fire");
    expect(body.meta.source).toContain("各縣市消防局");
    expect(body.data[0]?.municipality).toBe("臺中市");
  });

  it("filters current and archived cases and validates Taipei dates", async () => {
    await seed();
    await env.DB.prepare("UPDATE cases SET listing_state = 'NOT_LISTED' WHERE case_type = '車禍'").run();
    const active = await request("/api/v1/cases?listing_state=ACTIVE&date=2026-09-16&limit=100");
    const archived = await request("/api/v1/cases?listing_state=NOT_LISTED&date=2026-09-16&limit=100");
    const activeBody = await active.json() as { data: Array<{ case_type: string }> };
    const archivedBody = await archived.json() as { data: Array<{ case_type: string }> };
    expect(activeBody.data.map((item) => item.case_type)).toEqual(["急病"]);
    expect(archivedBody.data.map((item) => item.case_type)).toEqual(["車禍"]);
    expect((await request("/api/v1/cases?listing_state=REMOVED")).status).toBe(400);
    expect((await request("/api/v1/cases?date=2026-02-30")).status).toBe(400);
  });

  it("returns coordinates prepared by the background geocoder", async () => {
    await seed();
    const at = new Date().toISOString();
    await env.DB.prepare(`
      INSERT INTO geocode_cache (
        query, latitude, longitude, status, attempts, geocoded_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'FOUND', 1, ?, ?, ?)
    `).bind("臺中市 豐原區中正路737巷55弄", 24.2521, 120.7214, at, at, at).run();

    const response = await request("/api/v1/cases?district=豐原區&limit=1");
    const body = await response.json() as { data: Array<{ coordinates: unknown; coordinate_precision: string }> };
    expect(body.data[0]?.coordinates).toEqual({ latitude: 24.2521, longitude: 120.7214 });
    expect(body.data[0]?.coordinate_precision).toBe("FULL");
  });

  it("falls back to a labelled district coordinate when the public location has no match", async () => {
    await seed();
    const at = new Date().toISOString();
    await env.DB.prepare(`
      INSERT INTO geocode_cache (
        query, latitude, longitude, status, attempts, geocoded_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'FOUND', 1, ?, ?, ?)
    `).bind("臺中市 豐原區", 24.2521, 120.7214, at, at, at).run();

    const response = await request("/api/v1/cases?district=豐原區&limit=1");
    const body = await response.json() as { data: Array<{ coordinates: unknown; coordinate_precision: string }> };
    expect(body.data[0]?.coordinates).toEqual({ latitude: 24.2521, longitude: 120.7214 });
    expect(body.data[0]?.coordinate_precision).toBe("DISTRICT");
  });

  it("returns case detail and event history", async () => {
    const id = await seed();
    const detail = await request(`/api/v1/cases/${id}`);
    const events = await request(`/api/v1/cases/${id}/events`);
    expect(detail.status).toBe(200);
    expect(events.status).toBe(200);
    const body = await events.json() as { data: Array<{ event_type: string }> };
    expect(body.data.map((event) => event.event_type)).toContain("CASE_CREATED");
  });

  it("rejects invalid query values without exposing a stack trace", async () => {
    const response = await request("/api/v1/cases?limit=10000");
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("stack");
  });

  it("returns summary statistics without inventing unobserved transition times", async () => {
    await seed();
    const response = await statsSummary(new Request("https://tracker.example/api/v1/stats/summary?jurisdiction=TXG"), env.DB, new Date("2026-09-16T12:00:00.000Z"));
    const body = await response.json() as {
      data: Record<string, unknown> & { by_class: Record<string, number>; by_type: Record<string, number> };
    };
    expect(body.data).toMatchObject({ today_total: 2, current_dispatch: 1, active: 2, returned: 1 });
    expect(body.data.by_type).toMatchObject({ 急病: 1, 車禍: 1 });
    expect(body.data.by_class).toEqual({ 緊急救護: 2 });
    expect(body.data.top_dispatch_unit).toEqual({ name: "葫蘆墩高級救護隊", count: 2 });
    expect(body.data.top_district).toEqual({ name: "北屯區", count: 1 });
  });

  it("returns complete daily history statistics and rejects invalid dates", async () => {
    await seed();
    await env.DB.prepare("UPDATE cases SET listing_state = 'NOT_LISTED' WHERE case_type = '車禍'").run();
    const response = await request("/api/v1/stats/daily?date=2026-09-16&jurisdiction=TXG");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: {
        date: "2026-09-16", total: 2, archived: 1, returned: 1,
        top_dispatch_unit: { name: "葫蘆墩高級救護隊", count: 2 },
        by_status: { DISPATCHED: 1, RETURNED: 1 },
      },
    });
    expect((await request("/api/v1/stats/daily")).status).toBe(400);
    expect((await request("/api/v1/stats/daily?date=bad")).status).toBe(400);
  });

  it("returns bounded multi-day analytics without inventing exact operational timing", async () => {
    await seed();
    const response = await statsAnalytics(
      new Request("https://tracker.example/api/v1/stats/analytics?days=7&jurisdiction=TXG"),
      env.DB,
      new Date("2026-09-21T02:00:00.000Z"),
    );
    const body = await response.json() as {
      data: {
        total: number;
        range: { days: number; start_date: string; end_date: string };
        daily: Array<{ date: string; count: number }>;
        by_hour: Record<string, number>;
        by_weekday: Record<string, number>;
        by_class: Record<string, number>;
        by_unit: Record<string, number>;
        events: Record<string, number>;
        quality: { unknown_status: number; missing_district: number };
      };
    };
    expect(body.data.range).toEqual({ days: 7, start_date: "2026-09-15", end_date: "2026-09-21", timezone: "Asia/Taipei" });
    expect(body.data.total).toBe(2);
    expect(body.data.daily).toEqual([{ date: "2026-09-16", count: 2 }]);
    expect(body.data.by_hour).toEqual({ "15": 2 });
    expect(body.data.by_weekday).toEqual({ "3": 2 });
    expect(body.data.by_class).toEqual({ 緊急救護: 2 });
    expect(body.data.by_unit).toEqual({ 葫蘆墩高級救護隊: 2 });
    expect(body.data.events).toMatchObject({ CASE_CREATED: 2 });
    expect(body.data.quality).toMatchObject({ unknown_status: 0, missing_district: 0 });
    expect(response.headers.get("Cache-Control")).toContain("max-age=120");
  });

  it("rejects unbounded analytics periods", async () => {
    expect((await request("/api/v1/stats/analytics?days=365")).status).toBe(400);
    expect((await request("/api/v1/stats/analytics?days=30x")).status).toBe(400);
  });

  it("keeps identical district and unit names separated in nationwide analytics", async () => {
    await reconcileCases(env.DB, [first], "2026-09-16T07:07:00.000Z", {
      missingThreshold: 3,
      source: sourceDefinition("taichung-fire"),
    });
    await reconcileCases(env.DB, [{ ...first, locationRaw: "新竹市豐原區中正路", locationNormalized: "豐原區中正路" }],
      "2026-09-16T07:08:00.000Z", { missingThreshold: 3, source: sourceDefinition("hsinchu-city-fire") });
    const response = await statsAnalytics(
      new Request("https://tracker.example/api/v1/stats/analytics?days=7"), env.DB,
      new Date("2026-09-21T02:00:00.000Z"),
      { publicSourceIds: ["taichung-fire", "hsinchu-city-fire"] },
    );
    const body = await response.json() as { data: { by_district: Record<string, number>; by_unit: Record<string, number> } };
    expect(body.data.by_district).toMatchObject({ "臺中市 · 豐原區": 1, "新竹市 · 豐原區": 1 });
    expect(body.data.by_unit).toMatchObject({ "臺中市 · 葫蘆墩高級救護隊": 1, "新竹市 · 葫蘆墩高級救護隊": 1 });
  });

  it("reports health from recent crawler and outbox state", async () => {
    await env.DB.prepare(`
      INSERT INTO crawler_runs (
        started_at, finished_at, success, row_count, ems_count, parser_version, created_at, outcome
      ) VALUES (?, ?, 1, 3, 2, '1.0.0', ?, 'COMPLETED')
    `).bind(new Date().toISOString(), new Date().toISOString(), new Date().toISOString()).run();
    const response = await request("/health");
    const body = await response.json() as {
      status: string;
      source: { casesSeen: number };
      telegram: { enabled: boolean; pending: number; failed: number };
      geocoding: { pending: number; processing: number; found: number; not_found: number; failed: number };
    };
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ status: "healthy", source: { casesSeen: 3 } });
    expect(body.telegram).toEqual({ enabled: false, pending: 0, failed: 0 });
    expect(body.geocoding).toEqual({ pending: 0, processing: 0, found: 0, not_found: 0, failed: 0 });
  });

  it("does not let a later lease-contention audit hide the latest crawler failure", async () => {
    const at = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO crawler_runs (
          started_at, finished_at, success, row_count, ems_count, parser_version, created_at, outcome
        ) VALUES (?, ?, 1, 2, 2, '1.0.0', ?, 'COMPLETED')
      `).bind(at, at, at),
      env.DB.prepare(`
        INSERT INTO crawler_runs (
          started_at, finished_at, success, parser_version, error_type, created_at, outcome
        ) VALUES (?, ?, 0, '1.0.0', 'ParserStructureError', ?, 'FAILED')
      `).bind(at, at, at),
      env.DB.prepare(`
        INSERT INTO crawler_runs (
          started_at, finished_at, success, parser_version, skipped_reason, created_at, outcome
        ) VALUES (?, ?, 0, '1.0.0', 'LEASE_HELD', ?, 'SKIPPED')
      `).bind(at, at, at),
    ]);
    const response = await request("/health");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "degraded", reasons: expect.arrayContaining(["latest_crawl_failed"]) });
  });

  it("distinguishes a current crawl from a RUNNING row older than its lease", async () => {
    const stale = new Date(Date.now() - 10 * 60_000).toISOString();
    await env.DB.prepare(`
      INSERT INTO crawler_runs (
        started_at, success, parser_version, created_at, outcome
      ) VALUES (?, 0, '1.1.0', ?, 'RUNNING')
    `).bind(stale, stale).run();
    const response = await request("/health");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      status: "degraded",
      reasons: expect.arrayContaining(["crawler_run_stalled"]),
    });
  });

  it("supports configurable public location precision while retaining internal raw data", () => {
    expect(publicLocation(first.locationRaw, first.locationNormalized, first.district, "FULL"))
      .toBe("豐原區中正路737巷55弄");
    expect(publicLocation(first.locationRaw, first.locationNormalized, first.district, "ROAD"))
      .toBe("豐原區中正路");
    expect(publicLocation(first.locationRaw, first.locationNormalized, first.district, "DISTRICT"))
      .toBe("豐原區");
  });

  it("returns system status and 404 JSON for unknown routes", async () => {
    expect((await request("/api/v1/system/status")).status).toBe(200);
    const metadata = await request("/api/v1/meta");
    expect(await metadata.json()).toMatchObject({
      data: {
        scope: "nationwide_public_sources",
        enabled_sources: ["taichung-fire"],
        coverage_notice: expect.stringContaining("不代表完整涵蓋"),
      },
    });
    expect((await request("/api/v1/sources")).status).toBe(200);
    expect((await request("/api/v1/cases?source_id=not-registered")).status).toBe(400);
    expect((await request("/api/v1/cases?jurisdiction=BAD")).status).toBe(400);
    const missing = await request("/api/v1/nope");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("Content-Type")).toContain("application/json");
  });
});
