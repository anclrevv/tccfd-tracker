import { describe, expect, it, vi } from "vitest";
import { runStaggered } from "../collector/src/scheduler";
import { submitObservation } from "../collector/src/submit";
import type { CollectorConfig } from "../collector/src/config";
import type { FetchedSource } from "../collector/src/fetch-source";

const config: CollectorConfig = {
  collectorId: "collector-test", secret: "ab".repeat(32),
  ingestBaseUrl: "https://ingest.example", sourceIds: ["tainan-fire"],
};
const fetched: FetchedSource = {
  sourceId: "tainan-fire", fetchedAt: "2026-10-30T00:00:00.000Z", httpStatus: 200,
  contentType: "text/html", finalUrl: "https://source.example", body: "snapshot",
  bodySha256: "aa".repeat(32), bodyBytes: 8, durationMs: 20,
};

describe("collector delivery", () => {
  it("does not treat a 2xx accepted:false response as success", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(JSON.stringify({ accepted: false }), { status: 200 }));
    await expect(submitObservation(config, fetched, fetcher)).rejects.toThrow("COLLECTOR_INGEST_NOT_ACCEPTED");
  });

  it("rejects malformed and oversized acknowledgements", async () => {
    const malformed = vi.fn<typeof fetch>().mockResolvedValue(new Response("not-json", { status: 200 }));
    await expect(submitObservation(config, fetched, malformed)).rejects.toThrow("COLLECTOR_INGEST_RESPONSE_MALFORMED");
    const oversized = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response("x".repeat(17 * 1024), { status: 200 }));
    await expect(submitObservation(config, fetched, oversized)).rejects.toThrow("COLLECTOR_INGEST_RESPONSE_TOO_LARGE");
  });

  it("retries one rejected acknowledgement without refetching the source", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ accepted: false }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ accepted: true }), { status: 200 }));
    await expect(submitObservation(config, fetched, fetcher)).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not retry a deterministic 4xx ingest failure", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response("unauthorized", { status: 401 }));
    await expect(submitObservation(config, fetched, fetcher)).rejects.toThrow("COLLECTOR_INGEST_HTTP_401");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("isolates a failed source from the other staggered sources", async () => {
    const run = vi.fn(async (id: string) => {
      if (id === "bad") throw new Error("failed");
      return id;
    });
    const results = await runStaggered(["bad", "good"], run, 0, 2);
    expect(results.map((result) => result.status)).toEqual(["rejected", "fulfilled"]);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
