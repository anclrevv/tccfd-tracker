import { describe, expect, it } from "vitest";
import { getConfig } from "../src/config";
import { env } from "cloudflare:test";

describe("configuration", () => {
  it("loads bounded defaults from Wrangler-generated bindings", () => {
    const config = getConfig(env);
    expect(config).toMatchObject({
      crawlMaxPages: 5,
      sources: [{ id: "taichung-fire", jurisdictionCode: "TXG", municipality: "臺中市" }],
      ingestSourceIds: ["taichung-fire"],
      publicSourceIds: ["taichung-fire"],
      maxSourcesPerInvocation: 3,
      crawlTimeoutMs: 15_000,
      missingThreshold: 3,
      telegramEnabled: false,
      telegramUpdateMode: "edit_only",
      telegramMaxAttempts: 5,
      publicLocationPrecision: "FULL",
      crawlerLeaseSeconds: 120,
      monitoringEvaluationEnabled: true,
      nwtResourceMapEnabled: false,
    });
  });

  it("rejects partially numeric settings instead of accepting a prefix", () => {
    expect(() => getConfig({ ...env, CRAWL_MAX_PAGES: "5oops" } as unknown as Env))
      .toThrow(/CRAWL_MAX_PAGES must be an integer/u);
  });

  it("requires an explicit boolean Telegram switch", () => {
    expect(() => getConfig({ ...env, TELEGRAM_ENABLED: "yes" } as unknown as Env))
      .toThrow(/TELEGRAM_ENABLED must be true or false/u);
  });

  it("keeps the New Taipei resource map independently feature-flagged", () => {
    expect(getConfig({ ...env, NWT_RESOURCE_MAP_ENABLED: "true" } as unknown as Env).nwtResourceMapEnabled).toBe(true);
    expect(() => getConfig({ ...env, NWT_RESOURCE_MAP_ENABLED: "yes" } as unknown as Env)).toThrow(/NWT_RESOURCE_MAP_ENABLED must be true or false/u);
  });

  it("can disable monitoring without changing source configuration", () => {
    const config = getConfig({ ...env, MONITORING_EVALUATION_ENABLED: "false" } as unknown as Env);
    expect(config.monitoringEvaluationEnabled).toBe(false);
    expect(config.ingestSourceIds).toEqual(getConfig(env).ingestSourceIds);
    expect(() => getConfig({ ...env, MONITORING_EVALUATION_ENABLED: "off" } as unknown as Env))
      .toThrow(/MONITORING_EVALUATION_ENABLED must be true or false/u);
  });

  it("fails closed for an unreviewed source adapter", () => {
    expect(() => getConfig({ ...env, INGEST_SOURCE_IDS: "taichung-fier" } as unknown as Env))
      .toThrow(/not registered/u);
  });

  it("requires an explicit source allowlist instead of silently enabling registry entries", () => {
    expect(() => getConfig({ ...env, INGEST_SOURCE_IDS: "" } as unknown as Env))
      .toThrow(/INGEST_SOURCE_IDS must contain at least one source/u);
  });

  it("does not accept an unavailable source in the schedule", () => {
    expect(() => getConfig({ ...env, INGEST_SOURCE_IDS: "hsinchu-county-fire" } as unknown as Env))
      .toThrow(/not enabled in the registry/u);
  });

  it("requires public sources to be an ingest subset", () => {
    expect(() => getConfig({ ...env, INGEST_SOURCE_IDS: "taichung-fire", PUBLIC_SOURCE_IDS: "keelung-fire" } as unknown as Env))
      .toThrow(/subset of INGEST_SOURCE_IDS/u);
  });

  it("accepts shadow ingest sources while keeping Taichung public", () => {
    const config = getConfig({
      ...env,
      INGEST_SOURCE_IDS: "taichung-fire,keelung-fire",
      PUBLIC_SOURCE_IDS: "taichung-fire",
    } as unknown as Env);
    expect(config.ingestSourceIds).toEqual(["taichung-fire", "keelung-fire"]);
    expect(config.publicSourceIds).toEqual(["taichung-fire"]);
  });

  it("accepts the validated Changhua adapter only when it is explicitly allowlisted", () => {
    const config = getConfig({
      ...env,
      INGEST_SOURCE_IDS: "taichung-fire,changhua-fire",
      PUBLIC_SOURCE_IDS: "taichung-fire",
    } as unknown as Env);
    expect(config.ingestSourceIds).toEqual(["taichung-fire", "changhua-fire"]);
    expect(config.publicSourceIds).toEqual(["taichung-fire"]);
  });

  it("accepts Nantou as an explicit public subset without exposing other ingest sources", () => {
    const config = getConfig({
      ...env,
      INGEST_SOURCE_IDS: "taichung-fire,nantou-fire,changhua-fire",
      PUBLIC_SOURCE_IDS: "taichung-fire,nantou-fire",
    } as unknown as Env);
    expect(config.publicSourceIds).toEqual(["taichung-fire", "nantou-fire"]);
    expect(config.ingestSourceIds).toContain("changhua-fire");
  });

  it("accepts Chiayi County as an explicit collector Shadow source", () => {
    const config = getConfig({
      ...env,
      INGEST_SOURCE_IDS: "taichung-fire,chiayi-county-fire",
      PUBLIC_SOURCE_IDS: "taichung-fire",
      COLLECTOR_ENABLED: "true",
      COLLECTOR_SOURCE_IDS: "chiayi-county-fire",
    } as unknown as Env);
    expect(config.collectorSourceIds).toEqual(["chiayi-county-fire"]);
    expect(config.publicSourceIds).toEqual(["taichung-fire"]);
  });

  it("takes source URLs only from the server-side registry", () => {
    const config = getConfig({ ...env, SOURCE_URL: "https://example.com/cases" } as unknown as Env);
    expect(config.sources[0]?.sourceUrl).toContain("fire.taichung.gov.tw");
  });
});
