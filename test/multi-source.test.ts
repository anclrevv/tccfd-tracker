import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { getConfig } from "../src/config";
import { generateCaseIdentity } from "../src/crawler/identity";
import { acquireCrawlerLease, releaseCrawlerLease } from "../src/crawler/lease";
import { normalizeObservation } from "../src/crawler/normalize";
import { activeTransport, scheduledSources, shouldRunBackgroundGeocoding } from "../src/sources/scheduler";
import { enabledSources, registeredSources, sourceDefinition } from "../src/sources/registry";
import { health } from "../src/api/health";
import { apiMetadata } from "../src/api/meta";

describe("multi-source architecture", () => {
  it("continues bounded geocoding on Collector-only cron ticks", () => {
    expect(shouldRunBackgroundGeocoding(0, 0, new Date("2026-10-30T00:05:00.000Z"))).toBe(true);
    expect(shouldRunBackgroundGeocoding(0, 0, new Date("2026-10-30T00:06:00.000Z"))).toBe(false);
    expect(shouldRunBackgroundGeocoding(1, 1, new Date("2026-10-30T00:06:00.000Z"))).toBe(true);
  });
  beforeEach(async () => {
    await env.DB.exec("DELETE FROM crawler_leases");
  });

  it("registers unavailable jurisdictions without scheduling them", () => {
    expect(registeredSources()).toHaveLength(22);
    expect(sourceDefinition("hsinchu-county-fire")).toMatchObject({ enabled: false, availability: "unavailable" });
    expect(enabledSources().some((source) => source.availability === "unavailable")).toBe(false);
  });

  it("keeps Taichung synthetic identity unchanged and namespaces other sources", async () => {
    const observation = normalizeObservation({
      acceptedAtRaw: "2026/10/01 10:00:00", caseClassRaw: "緊急救護", caseTypeRaw: "急病",
      locationRaw: "臺中市中正區A路", dispatchUnitsRaw: "第一分隊", rawStatus: "已出動", sourceCaseId: null,
    });
    const legacy = await generateCaseIdentity(observation);
    const explicitLegacy = await generateCaseIdentity(observation, "");
    const taipei = await generateCaseIdentity(observation, "taipei-fire");
    expect(legacy).toEqual(explicitLegacy);
    expect(taipei.sourceKey).not.toBe(legacy.sourceKey);
  });

  it.each([
    ["苗栗縣頭份市中正路", "miaoli-fire", "頭份市"],
    ["苗栗縣竹南鎮中正路", "miaoli-fire", "竹南鎮"],
    ["苗栗縣大湖鄉中正路", "miaoli-fire", "大湖鄉"],
    ["高雄市三民區中正路", "kaohsiung-fire", "三民區"],
  ])("extracts source-aware township from %s", (location, sourceId, district) => {
    const normalized = normalizeObservation({
      acceptedAtRaw: "2026/10/01 10:00:00", caseClassRaw: "緊急救護", caseTypeRaw: "",
      locationRaw: location, dispatchUnitsRaw: "", rawStatus: "已出動", sourceCaseId: null,
    }, sourceDefinition(sourceId));
    expect(normalized.district).toBe(district);
  });

  it("uses source-scoped leases so different crawlers do not block each other", async () => {
    const now = new Date("2026-10-01T00:00:00.000Z");
    const taichung = await acquireCrawlerLease(env.DB, now, 60, "txg-owner", "taichung-fire");
    const taipei = await acquireCrawlerLease(env.DB, now, 60, "tpe-owner", "taipei-fire");
    expect(taichung?.name).toBe("scheduled-crawler:taichung-fire");
    expect(taipei?.name).toBe("scheduled-crawler:taipei-fire");
    expect(await acquireCrawlerLease(env.DB, now, 60, "overlap", "taichung-fire")).toBeNull();
    await releaseCrawlerLease(env.DB, taichung!);
    await releaseCrawlerLease(env.DB, taipei!);
  });

  it("keeps Stage A scheduling explicitly limited to Taichung even though the registry has many sources", () => {
    const config = getConfig(env);
    const due = scheduledSources(config, new Date("2026-10-01T00:00:00.000Z"));
    expect(registeredSources().length).toBeGreaterThan(1);
    expect(config.sources.map((source) => source.id)).toEqual(["taichung-fire"]);
    expect(due.map((source) => source.id)).toEqual(["taichung-fire"]);
  });

  it("labels ingested non-public sources as SHADOW in metadata", async () => {
    const base = getConfig(env);
    const shadow = sourceDefinition("keelung-fire");
    const response = apiMetadata({
      ...base,
      sources: [base.sources[0]!, shadow],
      ingestSources: [base.sources[0]!, shadow],
      ingestSourceIds: ["taichung-fire", "keelung-fire"],
      publicSources: [base.publicSources[0]!],
      publicSourceIds: ["taichung-fire"],
    });
    const body = await response.json() as { data: { registered_sources: Array<{ id: string; lifecycle: string; ingested: boolean; public: boolean }> } };
    expect(body.data.registered_sources.find((source) => source.id === "keelung-fire")).toMatchObject({
      lifecycle: "SHADOW", ingested: true, public: false, enabled: false,
    });
  });

  it("rotates bounded non-priority sources instead of starving the same tail forever", () => {
    const base = getConfig(env);
    const taichung = sourceDefinition("taichung-fire");
    const candidates = ["keelung-fire", "miaoli-fire", "yunlin-fire"].map((id) => ({
      ...sourceDefinition(id),
      transport: "DIRECT" as const,
      crawl: { ...sourceDefinition(id).crawl, intervalMinutes: 5, offsetMinutes: 0 },
    }));
    const config = {
      ...base,
      sources: [taichung, ...candidates],
      ingestSources: [taichung, ...candidates],
      ingestSourceIds: [taichung.id, ...candidates.map((source) => source.id)],
      maxSourcesPerInvocation: 2,
    };
    const first = scheduledSources(config, new Date("2026-10-01T00:00:00.000Z")).map((source) => source.id);
    const second = scheduledSources(config, new Date("2026-10-01T00:05:00.000Z")).map((source) => source.id);
    expect(first).toContain("taichung-fire"); expect(second).toContain("taichung-fire");
    expect(first[1]).not.toBe(second[1]);
  });

  it("keeps collector-eligible DTS sources on direct transport until explicit cutover", () => {
    const base = getConfig(env);
    const ids = ["taichung-fire", "keelung-fire", "hsinchu-city-fire", "miaoli-fire", "yunlin-fire", "tainan-fire", "kaohsiung-fire", "yilan-fire"];
    const sources = ids.map((id) => sourceDefinition(id));
    const config = { ...base, sources, ingestSources: sources, ingestSourceIds: ids, maxSourcesPerInvocation: 3 };
    expect(sourceDefinition("tainan-fire")).toMatchObject({ transport: "DIRECT", collectorEligible: true });
    expect(activeTransport(config, sourceDefinition("tainan-fire"))).toBe("DIRECT");
    const observed = new Set<string>();
    for (let minute = 0; minute < 5; minute += 1) {
      const due = scheduledSources(config, new Date(Date.UTC(2026, 9, 1, 0, minute)));
      expect(due.length).toBeLessThanOrEqual(3);
      for (const source of due) observed.add(source.id);
    }
    expect(observed.has("taichung-fire")).toBe(true);
    expect(observed.has("tainan-fire")).toBe(true);
    const switched = { ...config, collectorEnabled: true, collectorSourceIds: ["tainan-fire"] };
    expect(activeTransport(switched, sourceDefinition("tainan-fire"))).toBe("COLLECTOR");
    const afterCutover = new Set<string>();
    for (let minute = 0; minute < 5; minute += 1) {
      for (const source of scheduledSources(switched, new Date(Date.UTC(2026, 9, 1, 0, minute)))) {
        afterCutover.add(source.id);
      }
    }
    expect(afterCutover.has("tainan-fire")).toBe(false);
    expect(afterCutover.has("keelung-fire")).toBe(true);
  });

  it("rejects unknown, non-ingested, or non-collector source cutover settings", () => {
    const base = { ...env, INGEST_SOURCE_IDS: "taichung-fire,tainan-fire",
      PUBLIC_SOURCE_IDS: "taichung-fire", COLLECTOR_ENABLED: "true" };
    expect(() => getConfig({ ...base, COLLECTOR_SOURCE_IDS: "tainan-fire" })).not.toThrow();
    expect(() => getConfig({ ...base, COLLECTOR_SOURCE_IDS: "taichung-fire" })).toThrow("not collector-capable");
    expect(() => getConfig({ ...base, COLLECTOR_SOURCE_IDS: "keelung-fire" })).toThrow("not ingest-enabled");
    expect(() => getConfig({ ...base, COLLECTOR_SOURCE_IDS: "tainan-fier" })).toThrow("not registered");
    expect(() => getConfig({ ...base, COLLECTOR_ENABLED: "false", COLLECTOR_SOURCE_IDS: "tainan-fire" }))
      .toThrow("requires COLLECTOR_ENABLED=true");
    expect(() => getConfig({ ...base, COLLECTOR_SOURCE_IDS: "taichung-fire" })).toThrow("not collector-capable");
  });

  it("reports aggregate and per-source health without hiding a healthy source", async () => {
    const now = new Date("2026-10-01T00:10:00.000Z");
    const taichung = sourceDefinition("taichung-fire");
    const hsinchu = sourceDefinition("hsinchu-city-fire");
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO crawler_runs (
        source_id, adapter_id, started_at, finished_at, success, row_count, parser_version, created_at, outcome
      ) VALUES (?, ?, ?, ?, 1, 3, ?, ?, 'COMPLETED')`)
        .bind(taichung.id, taichung.adapterId, now.toISOString(), now.toISOString(), "taichung-list@1.3.0", now.toISOString()),
      env.DB.prepare(`INSERT INTO crawler_runs (
        source_id, adapter_id, started_at, finished_at, success, parser_version, error_type, created_at, outcome
      ) VALUES (?, ?, ?, ?, 0, ?, 'ParserStructureError', ?, 'FAILED')`)
        .bind(hsinchu.id, hsinchu.adapterId, now.toISOString(), now.toISOString(), "dts@1.0.0", now.toISOString()),
    ]);
    const response = await health(env.DB, {
      ...getConfig(env),
      sources: [taichung, hsinchu],
      ingestSources: [taichung, hsinchu],
      ingestSourceIds: [taichung.id, hsinchu.id],
      publicSources: [taichung, hsinchu],
      publicSourceIds: [taichung.id, hsinchu.id],
    }, now);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "degraded", healthy_sources: 1, enabled_sources: 2,
      sources: { "taichung-fire": { status: "healthy" }, "hsinchu-city-fire": { status: "degraded" } },
    });
  });

  it("does not count disabled registry sources as degraded in Stage A health", async () => {
    const now = new Date("2026-10-01T00:10:00.000Z");
    await env.DB.prepare(`INSERT INTO crawler_runs (
      source_id, adapter_id, started_at, finished_at, success, row_count, parser_version, created_at, outcome
    ) VALUES ('taichung-fire', 'taichung-list', ?, ?, 1, 3, 'taichung-list@1.3.0', ?, 'COMPLETED')`)
      .bind(now.toISOString(), now.toISOString(), now.toISOString()).run();
    await env.DB.prepare(`INSERT INTO crawler_runs (
      source_id, adapter_id, started_at, finished_at, success, parser_version, created_at, outcome
    ) VALUES ('hsinchu-city-fire', 'dts', ?, ?, 0, 'dts@1.0.0', ?, 'FAILED')`)
      .bind(now.toISOString(), now.toISOString(), now.toISOString()).run();

    const response = await health(env.DB, getConfig(env), now);
    expect(await response.json()).toMatchObject({
      status: "healthy", healthy_sources: 1, enabled_sources: 1,
      sources: { "taichung-fire": { status: "healthy" } },
    });
  });
});
