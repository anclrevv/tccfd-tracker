import { describe, expect, it } from "vitest";
import { classifySourceProbeError, probeRegisteredSource } from "../src/crawler/probe";
import { enabledSources, sourceDefinition } from "../src/sources/registry";

const enabled = process.env.LIVE_SOURCE_TEST === "1";

describe.skipIf(!enabled)("live source (opt-in)", () => {
  it("produces bounded structured source reports for an explicit selection", async () => {
    const requested = process.env.SOURCE_ID ?? "taichung-fire";
    const sources = requested === "all" ? enabledSources().slice(0, 8) : [sourceDefinition(requested)];
    for (const source of sources) {
      try {
        const report = await probeRegisteredSource(source);
        console.log(JSON.stringify(report, null, 2));
        expect(report).toMatchObject({ source_id: source.id, http_status: 200 });
        expect(report.page_count).toBeGreaterThanOrEqual(1);
        expect(report.html_byte_size).toBeLessThanOrEqual(source.crawl.maxResponseBytes * source.crawl.maxPages);
      } catch (error) {
        throw new Error(`Live source probe failed for ${source.id} [${classifySourceProbeError(error)}]: ${String(error)}`, { cause: error });
      }
    }
  }, 180_000);
});
