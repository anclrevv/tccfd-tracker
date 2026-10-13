import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { getConfig, type AppConfig, type PublicLocationPrecision } from "../src/config";
import { listCaseEvents } from "../src/api/cases";
import { reconcileCases } from "../src/cases/reconcile";
import { sourceDefinition } from "../src/sources/registry";
import type { CaseObservation } from "../src/crawler/types";

const first: CaseObservation = {
  acceptedAt: "2026-09-16T07:05:45.000Z",
  caseClass: "緊急救護",
  caseType: "急病",
  district: "豐原區",
  locationRaw: "豐原區中正路737巷55弄123號",
  locationNormalized: "豐原區中正路737巷55弄123號",
  dispatchUnits: ["甲分隊", "乙分隊"],
  rawStatus: "已出動",
  normalizedStatus: "DISPATCHED",
  sourceCaseId: "timeline-safety-1",
};

const config = (): AppConfig => getConfig(env);

async function caseId(): Promise<string> {
  const row = await env.DB.prepare("SELECT id FROM cases WHERE source_case_id = ?")
    .bind(first.sourceCaseId)
    .first<{ id: string }>();
  if (!row) throw new Error("timeline case was not seeded");
  return row.id;
}

async function eventsFor(id: string, precision: PublicLocationPrecision = "FULL") {
  const response = await listCaseEvents(id, env.DB, { ...config(), publicLocationPrecision: precision });
  return { response, body: await response.json() as {
    data?: Array<Record<string, unknown>>;
    meta?: { has_more?: boolean; event_history_limit?: number };
    error?: unknown;
  } };
}

async function seedTimeline(): Promise<string> {
  await reconcileCases(env.DB, [first], "2026-09-16T07:06:00.000Z", { missingThreshold: 3, telegramEnabled: false });
  await reconcileCases(env.DB, [{
    ...first,
    rawStatus: "已到達",
    normalizedStatus: "ARRIVED_SCENE",
    dispatchUnits: ["乙分隊", "丙分隊"],
    locationRaw: "豐原區中山路9號",
    locationNormalized: "豐原區中山路9號",
  }], "2026-09-16T07:07:00.000Z", { missingThreshold: 3, telegramEnabled: false });
  await reconcileCases(env.DB, [{
    ...first,
    rawStatus: "已返隊",
    normalizedStatus: "RETURNED",
    dispatchUnits: ["丙分隊", "乙分隊"],
  }], "2026-09-16T07:08:00.000Z", { missingThreshold: 3, telegramEnabled: false });
  await env.DB.prepare(`INSERT INTO case_events
    (case_id,event_type,old_value,new_value,observed_at,created_at)
    SELECT id,'IDENTITY_AMBIGUITY','internal-candidate','internal-source',?,?
    FROM cases WHERE source_case_id = ?`).bind(
    "2026-09-16T07:08:00.000Z", "2026-09-16T07:08:00.000Z", first.sourceCaseId,
  ).run();
  return caseId();
}

function parsedValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value) as unknown; } catch { return value; }
}

describe("public case-event timeline safety", () => {
  it("preserves every event type and old/new unit transitions, including reorder", async () => {
    const id = await seedTimeline();
    await reconcileCases(env.DB, [], "2026-09-16T07:09:00.000Z", { missingThreshold: 3, telegramEnabled: false });
    await reconcileCases(env.DB, [], "2026-09-16T07:10:00.000Z", { missingThreshold: 3, telegramEnabled: false });
    await reconcileCases(env.DB, [], "2026-09-16T07:11:00.000Z", { missingThreshold: 3, telegramEnabled: false });
    await reconcileCases(env.DB, [{ ...first, dispatchUnits: ["乙分隊", "丙分隊"] }], "2026-09-16T07:12:00.000Z", { missingThreshold: 3, telegramEnabled: false });

    const { response, body } = await eventsFor(id);
    expect(response.status).toBe(200);
    const rows = body.data ?? [];
    expect(new Set(rows.map((row) => row.event_type))).toEqual(new Set([
      "CASE_CREATED", "STATUS_CHANGED", "UNITS_CHANGED", "LOCATION_CHANGED",
      "CASE_NOT_LISTED", "CASE_REAPPEARED", "IDENTITY_AMBIGUITY",
    ]));

    const unitRows = rows.filter((row) => row.event_type === "UNITS_CHANGED");
    expect(unitRows.length).toBeGreaterThanOrEqual(2);
    expect(parsedValue(unitRows[0]?.old_value)).toEqual(["甲分隊", "乙分隊"]);
    expect(parsedValue(unitRows[0]?.new_value)).toEqual(["乙分隊", "丙分隊"]);
    expect(parsedValue(unitRows.at(-1)?.old_value)).toEqual(["丙分隊", "乙分隊"]);
    expect(parsedValue(unitRows.at(-1)?.new_value)).toEqual(["乙分隊", "丙分隊"]);

    const times = rows.map((row) => Date.parse(String(row.observed_at)));
    expect(times.every((time, index) => index === 0 || time >= times[index - 1]!)).toBe(true);
    expect(rows.every((row) => typeof row.observed_at_taipei === "string")).toBe(true);
  });

  it.each(["FULL", "ROAD", "DISTRICT"] as const)(
    "applies public location precision to both old and new values (%s)",
    async (precision) => {
      const id = await seedTimeline();
      const { response, body } = await eventsFor(id, precision);
      expect(response.status).toBe(200);
      const location = (body.data ?? []).find((row) => row.event_type === "LOCATION_CHANGED");
      expect(location).toBeTruthy();
      const oldValue = String(location?.old_value ?? "");
      const newValue = String(location?.new_value ?? "");
      if (precision === "FULL") {
        expect(oldValue).toContain("737巷55弄123號");
        expect(newValue).toContain("中山路9號");
      } else if (precision === "ROAD") {
        expect(oldValue).toContain("中正路");
        expect(oldValue).not.toContain("737巷55弄123號");
        expect(newValue).toContain("中山路");
        expect(newValue).not.toContain("9號");
      } else {
        expect(oldValue).toBe("豐原區");
        expect(newValue).toBe("豐原區");
      }
    },
  );

  it("fails safely for null, malformed, legacy, and same-minute rows without exposing snapshots", async () => {
    const id = await seedTimeline();
    const at = "2026-09-16T07:13:00.000Z";
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO case_events (case_id,event_type,old_value,new_value,observed_at,raw_snapshot_json,created_at)
        VALUES (?,?,?,?,?,?,?)`).bind(id, "LEGACY_EVENT", null, "legacy-value", at, "{malformed", at),
      env.DB.prepare(`INSERT INTO case_events (case_id,event_type,old_value,new_value,observed_at,raw_snapshot_json,created_at)
        VALUES (?,?,?,?,?,?,?)`).bind(id, "STATUS_CHANGED", "<script>alert(1)</script>", null, at, JSON.stringify({ source_key: "internal-secret", raw: "private" }), at),
      env.DB.prepare(`INSERT INTO case_events (case_id,event_type,old_value,new_value,observed_at,created_at)
        VALUES (?,?,?,?,?,?)`).bind(
        id,
        "LOCATION_CHANGED",
        JSON.stringify({ raw: "長字串".repeat(10_000), normalized: "長字串".repeat(10_000) }),
        JSON.stringify({ raw: "<img src=x onerror=alert(1)>".repeat(1_000), normalized: "<img src=x onerror=alert(1)>".repeat(1_000) }),
        at,
        at,
      ),
    ]);

    const { response, body } = await eventsFor(id);
    expect(response.status).toBe(200);
    expect(body.data).toEqual(expect.arrayContaining([
      expect.objectContaining({ event_type: "LEGACY_EVENT", old_value: null, new_value: "legacy-value" }),
    ]));
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("raw_snapshot");
    expect(serialized).not.toContain("internal-secret");
    expect(serialized).not.toContain("source_key");
    // API values remain inert strings; the dashboard uses textContent instead
    // of HTML insertion for all of them.
    const locationRows = (body.data ?? []).filter((row) => row.event_type === "LOCATION_CHANGED");
    expect(locationRows.length).toBeGreaterThan(0);
    expect(locationRows.every((row) => String(row.old_value ?? "").length <= 500 &&
      String(row.new_value ?? "").length <= 500)).toBe(true);
  });

  it("keeps history bounded and never exposes a public shadow or diagnostic case", async () => {
    const id = await seedTimeline();
    const at = "2026-09-16T07:14:00.000Z";
    const statements = Array.from({ length: 510 }, (_, index) => env.DB.prepare(`
      INSERT INTO case_events (case_id,event_type,old_value,new_value,observed_at,created_at)
      VALUES (?,?,?,?,?,?)
    `).bind(id, "LEGACY_EVENT", String(index), null, at, at));
    for (let offset = 0; offset < statements.length; offset += 50) await env.DB.batch(statements.slice(offset, offset + 50));
    const { response, body } = await eventsFor(id);
    expect(response.status).toBe(200);
    expect((body.data ?? []).length).toBe(500);
    expect(body.meta).toMatchObject({ has_more: true, event_history_limit: 500 });

    await reconcileCases(env.DB, [first], at, {
      missingThreshold: 3,
      telegramEnabled: false,
      source: sourceDefinition("chiayi-city-fire"),
    });
    const shadow = await env.DB.prepare("SELECT id FROM cases WHERE source_id = 'chiayi-city-fire' LIMIT 1").first<{ id: string }>();
    expect(shadow?.id).toBeTruthy();
    const shadowResult = await eventsFor(shadow!.id);
    expect(shadowResult.response.status).toBe(404);

    const diagnostic = await listCaseEvents("diagnostic-case", env.DB, config());
    expect(diagnostic.status).toBe(404);
  });
});
