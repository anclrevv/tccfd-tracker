import { describe, expect, it } from "vitest";
import { classifySourceProbeError, probeSource } from "../src/crawler/probe";

const enabled = process.env.LIVE_SOURCE_TEST === "1";

describe.skipIf(!enabled)("live source (opt-in)", () => {
  it("produces a bounded structured source report", async () => {
    try {
      const report = await probeSource({
        sourceUrl: "https://www.fire.taichung.gov.tw/caselist/index.asp?Parser=99,8,226",
        crawlMaxPages: 3,
        crawlTimeoutMs: 20_000,
        crawlMaxHtmlBytes: 1_048_576,
      });
      console.log(JSON.stringify(report, null, 2));
      expect(report.http_status).toBe(200);
      expect(report.page_count).toBeGreaterThanOrEqual(1);
      expect(report.headers).toEqual(["受理時間", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"]);
      expect(report.html_byte_size).toBeLessThanOrEqual(5 * 1_048_576);
    } catch (error) {
      throw new Error(`Live source probe failed [${classifySourceProbeError(error)}]: ${String(error)}`, { cause: error });
    }
  });
});
