import { describe, expect, it, vi } from "vitest";
import { collectorSource, readCollectorConfig } from "../collector/src/config.ts";
import { fetchCollectorSource } from "../collector/src/fetch-source.ts";

describe("Pi collector bounded source fetch", () => {
  it("accepts only allowlisted registry collector sources", () => {
    expect(collectorSource("tainan-fire").sourceUrl).toContain("tncfd.gov.tw");
    expect(() => collectorSource("taichung-fire")).toThrow();
    expect(() => collectorSource("https://example.org/")).toThrow();
    expect(() => readCollectorConfig({ SOURCE_IDS: "tainan-fire" } as unknown as NodeJS.ProcessEnv, true)).not.toThrow();
  });
  it("rejects off-origin redirects and body size violations", async () => {
    const redirect = vi.fn(async () => new Response(null, { status: 302, headers: { Location: "https://evil.example/" } }));
    await expect(fetchCollectorSource("tainan-fire", redirect as typeof fetch)).rejects.toThrow("REDIRECT_ORIGIN");
    const oversized = vi.fn(async () => new Response("x", { status: 200,
      headers: { "Content-Type": "text/html", "Content-Length": "2000000" } }));
    await expect(fetchCollectorSource("tainan-fire", oversized as typeof fetch)).rejects.toThrow("BODY_SIZE");
  });
  it("never treats HTTP failure as an empty success", async () => {
    const failed = vi.fn(async () => new Response("bad gateway", { status: 502 }));
    await expect(fetchCollectorSource("tainan-fire", failed as typeof fetch)).rejects.toThrow("HTTP_502");
  });
  it("returns a hash and metadata without parsing or identity decisions", async () => {
    const fetcher = vi.fn(async () => new Response("<html>sample</html>", { status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" } }));
    const result = await fetchCollectorSource("tainan-fire", fetcher as typeof fetch);
    expect(result).toMatchObject({ sourceId: "tainan-fire", httpStatus: 200, bodyBytes: 19 });
    expect(result.bodySha256).toMatch(/^[0-9a-f]{64}$/u);
  });
});
