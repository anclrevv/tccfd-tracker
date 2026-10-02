import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import { getConfig } from "../src/config";
import { reconcileCases } from "../src/cases/reconcile";
import type { CaseObservation } from "../src/crawler/types";
import { processBackgroundGeocoding } from "../src/geocoding/background";
import { sourceDefinition } from "../src/sources/registry";

const observation: CaseObservation = {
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

afterEach(() => vi.unstubAllGlobals());

async function seedCase(): Promise<void> {
  await reconcileCases(env.DB, [observation], "2026-09-16T07:06:00.000Z", { missingThreshold: 3 });
}

describe("background geocoding", () => {
  it("geocodes an active case once, persists it, and exposes no repeat lookup", async () => {
    await seedCase();
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("User-Agent")).toContain("TCFD-Tracker");
      return new Response(JSON.stringify([{ lat: "24.2521", lon: "120.7214" }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(await processBackgroundGeocoding(env.DB, getConfig(env))).toMatchObject({
      queued: 1, processed: 1, found: 1, notFound: 0,
    });
    expect(await env.DB.prepare(`
      SELECT query, latitude, longitude, status, attempts FROM geocode_cache
    `).first()).toMatchObject({
      query: "臺中市 豐原區中正路737巷55弄",
      latitude: 24.2521,
      longitude: 120.7214,
      status: "FOUND",
      attempts: 1,
    });

    expect(await processBackgroundGeocoding(env.DB, getConfig(env))).toMatchObject({ processed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to a bounded district lookup and stores no-result outcomes without retrying forever", async () => {
    await seedCase();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })));

    expect(await processBackgroundGeocoding(env.DB, getConfig(env))).toMatchObject({
      queued: 2, processed: 2, notFound: 2,
    });
    const rows = await env.DB.prepare("SELECT query, status, attempts FROM geocode_cache ORDER BY query").all();
    expect(rows.results).toEqual([
      { query: "臺中市 豐原區", status: "NOT_FOUND", attempts: 1 },
      { query: "臺中市 豐原區中正路737巷55弄", status: "NOT_FOUND", attempts: 1 },
    ]);
  });

  it("backs off transient failures and stops after the configured attempt limit", async () => {
    await seedCase();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("unavailable", { status: 503 })));

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const result = await processBackgroundGeocoding(env.DB, getConfig(env));
      expect(result.processed).toBe(1);
      expect(result.failed).toBe(attempt === 4 ? 1 : 0);
      if (attempt < 4) {
        await env.DB.prepare("UPDATE geocode_cache SET next_attempt_at = '2000-01-01T00:00:00.000Z'").run();
      }
    }
    expect(await env.DB.prepare("SELECT status, attempts, last_error FROM geocode_cache").first())
      .toMatchObject({ status: "FAILED", attempts: 4, last_error: "Geocoding HTTP 503" });
  });

  it("uses each case source municipality and bounds instead of the configured Taichung profile", async () => {
    const hsinchu = sourceDefinition("hsinchu-city-fire");
    await reconcileCases(env.DB, [{
      ...observation,
      district: "東區",
      locationRaw: "新竹市東區光復路二段",
      locationNormalized: "東區光復路二段",
    }], "2026-09-16T07:06:00.000Z", { missingThreshold: 3, source: hsinchu });
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      expect(url.searchParams.get("q")).toBe("新竹市 東區光復路二段");
      expect(url.searchParams.get("viewbox")).toBe(hsinchu.geocoding.viewbox);
      return Response.json([{ lat: "24.8000", lon: "120.9800" }]);
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(await processBackgroundGeocoding(env.DB, getConfig(env))).toMatchObject({ found: 1 });
    expect(await env.DB.prepare("SELECT source_id, query FROM geocode_cache").first()).toEqual({
      source_id: "hsinchu-city-fire",
      query: "新竹市 東區光復路二段",
    });
  });

  it("chunks coordinate cache lookups below the D1 bind-variable limit", async () => {
    const observations = Array.from({ length: 60 }, (_, index): CaseObservation => ({
      ...observation,
      acceptedAt: `2026-09-16T07:${String(index).padStart(2, "0")}:00.000Z`,
      locationRaw: `豐原區測試路${index}號`,
      locationNormalized: `豐原區測試路${index}號`,
    }));
    await reconcileCases(env.DB, observations, "2026-09-16T08:10:00.000Z", { missingThreshold: 3 });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json([{ lat: "24.2521", lon: "120.7214" }])));

    expect(await processBackgroundGeocoding(env.DB, getConfig(env))).toMatchObject({
      queued: 60,
      processed: 5,
      found: 5,
    });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM geocode_cache").first())
      .toEqual({ count: 60 });
  });
});
