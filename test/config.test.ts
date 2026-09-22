import { describe, expect, it } from "vitest";
import { getConfig } from "../src/config";
import { env } from "cloudflare:test";

describe("configuration", () => {
  it("loads bounded defaults from Wrangler-generated bindings", () => {
    const config = getConfig(env);
    expect(config).toMatchObject({
      crawlMaxPages: 3,
      crawlTimeoutMs: 15_000,
      missingThreshold: 3,
      telegramEnabled: false,
      telegramUpdateMode: "edit_only",
      telegramMaxAttempts: 5,
      publicLocationPrecision: "FULL",
      crawlerLeaseSeconds: 120,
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
});
