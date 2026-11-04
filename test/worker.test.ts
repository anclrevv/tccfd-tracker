import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import normalHtml from "./fixtures/caselist-normal.html?raw";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Worker scheduled integration", () => {
  it("keeps ingestion running when monitoring evaluation is disabled", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(normalHtml, {
      status: 200, headers: { "Content-Type": "text/html; charset=utf-8" },
    })));
    const disabled = { ...env, MONITORING_EVALUATION_ENABLED: "false" } as Env;
    await worker.scheduled({} as ScheduledController, disabled);
    expect(await env.DB.prepare("SELECT outcome FROM crawler_runs ORDER BY id DESC LIMIT 1").first())
      .toEqual({ outcome: "COMPLETED" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM monitoring_runs").first())
      .toEqual({ count: 0 });
  });

  it("runs the scheduled ingestion against local D1 and emits bounded structured logs", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://nominatim.openstreetmap.org/")) {
        return new Response(JSON.stringify([{ lat: "24.20", lon: "120.70" }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(normalHtml, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }));
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((value?: unknown) => { logs.push(String(value)); });

    await worker.scheduled({} as ScheduledController, env);

    expect(await env.DB.prepare("SELECT outcome, success, row_count, ems_count FROM crawler_runs").first())
      .toMatchObject({ outcome: "COMPLETED", success: 1, row_count: 3, ems_count: 2 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM cases").first()).toMatchObject({ count: 3 });
    expect(await env.DB.prepare("SELECT status, source_count FROM monitoring_runs ORDER BY id DESC LIMIT 1").first())
      .toMatchObject({ status: "COMPLETED", source_count: 1 });
    const crawlerLog = logs.map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((entry) => entry.event === "crawler_run");
    expect(crawlerLog).toMatchObject({
      outcome: "COMPLETED", source_id: "taichung-fire", adapter_id: "taichung-list",
      parser_version: "taichung-list@1.3.0", page_count: 1,
      source_page_count: 1, listing_complete: true,
      row_count: 3, ems_count: 2, new_cases: 3, skipped_due_to_lease: false,
    });
    expect(crawlerLog?.duration_ms).toEqual(expect.any(Number));
    const geocodeLog = logs.map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((entry) => entry.event === "background_geocoding");
    expect(geocodeLog).toMatchObject({ outcome: "COMPLETED", processed: 2, found: 2, failed: 0 });
    expect(logs.join("\n")).not.toContain("中正路");
  });
});
