import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import normalHtml from "./fixtures/caselist-normal.html?raw";
import invalidHtml from "./fixtures/caselist-invalid.html?raw";
import officialPaginationHtml from "./fixtures/caselist-pagination-official.html?raw";
import invalidDtsHtml from "./fixtures/sources/dts-invalid.html?raw";
import { getConfig } from "../src/config";
import { fetchHtmlPage } from "../src/crawler/fetch";
import { runCrawler } from "../src/crawler/run";
import { reconcileCases } from "../src/cases/reconcile";
import type { CaseObservation } from "../src/crawler/types";
import { sourceDefinition } from "../src/sources/registry";

const base: CaseObservation = {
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

function htmlResponse(html: string, headers: Record<string, string> = {}): Response {
  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", ...headers },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("crawler orchestration", () => {
  it("fetches, validates, normalizes, reconciles every case class, and completes crawler_runs", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(normalHtml)));
    const result = await runCrawler(env.DB, getConfig(env), new Date());
    expect(result).toMatchObject({ rowCount: 3, emsCount: 2, pageCount: 1, newCases: 3 });
    expect(await env.DB.prepare("SELECT success, row_count, ems_count FROM crawler_runs").first())
      .toMatchObject({ success: 1, row_count: 3, ems_count: 2 });
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM cases").first<{ count: number }>())?.count).toBe(3);
    expect(await env.DB.prepare(`
      SELECT case_type, dispatch_units_json, normalized_status FROM cases WHERE case_class = '火災'
    `).first()).toMatchObject({
      case_type: "雜草(含廢棄物、墓地)",
      dispatch_units_json: '["梧棲分隊","沙鹿分隊"]',
      normalized_status: "RETURNING",
    });
  });

  it("records parser failure and does not advance missing streak or listing state", async () => {
    await reconcileCases(env.DB, [base], "2026-09-16T07:05:50.000Z", { missingThreshold: 3 });
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(invalidHtml)));
    await expect(runCrawler(env.DB, getConfig(env), new Date("2026-09-16T07:06:00.000Z")))
      .rejects.toThrow(/caselist container/u);
    expect(await env.DB.prepare("SELECT success, error_message FROM crawler_runs").first())
      .toMatchObject({ success: 0 });
    expect(await env.DB.prepare("SELECT listing_state, missing_streak FROM cases").first())
      .toMatchObject({ listing_state: "ACTIVE", missing_streak: 0 });
  });

  it("persists disaster-rescue cases and preserves an empty official status as UNKNOWN", async () => {
    const rescueHtml = normalHtml
      .replace("火災", "災害搶救")
      .replace("雜草(含廢棄物、墓地)", "山域事故")
      .replace(">返隊中</span>", "></span>");
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(rescueHtml)));

    await runCrawler(env.DB, getConfig(env), new Date());

    expect(await env.DB.prepare(`
      SELECT case_class, case_type, raw_status, normalized_status
      FROM cases WHERE case_class = '災害搶救'
    `).first()).toMatchObject({
      case_class: "災害搶救",
      case_type: "山域事故",
      raw_status: "",
      normalized_status: "UNKNOWN",
    });
  });

  it("ingests a bounded prefix without advancing missing state when the source reports more pages", async () => {
    const fourPageHtml = normalHtml.replace("</body>", `
      <nav class="pagination" aria-label="分頁">
        <a href="?Parser=99,8,226&amp;page=1">1</a>
        <a href="?Parser=99,8,226&amp;page=2">2</a>
        <a href="?Parser=99,8,226&amp;page=3">3</a>
        <a href="?Parser=99,8,226&amp;page=4">4</a>
      </nav></body>`);
    await reconcileCases(env.DB, [{
      ...base,
      acceptedAt: "2026-09-16T06:00:00.000Z",
      district: "南屯區",
      locationRaw: "南屯區測試路",
      locationNormalized: "南屯區測試路",
    }], "2026-09-16T07:00:00.000Z", { missingThreshold: 3 });
    const fetchMock = vi.fn(async () => htmlResponse(fourPageHtml));
    vi.stubGlobal("fetch", fetchMock);

    const result = await runCrawler(env.DB, { ...getConfig(env), crawlMaxPages: 2 }, new Date());

    expect(result).toMatchObject({
      outcome: "COMPLETED", pageCount: 2, sourcePageCount: 4, listingComplete: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await env.DB.prepare(`
      SELECT success, page_count, source_page_count, listing_complete FROM crawler_runs ORDER BY id DESC LIMIT 1
    `).first()).toMatchObject({ success: 1, page_count: 2, source_page_count: 4, listing_complete: 0 });
    expect(await env.DB.prepare(`
      SELECT listing_state, missing_streak FROM cases WHERE location_raw = '南屯區測試路'
    `).first()).toMatchObject({ listing_state: "ACTIVE", missing_streak: 0 });
  });

  it("fetches every observed official comma-tail page before reconciliation", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      return htmlResponse(url.includes(",,,,,,,,2") ? normalHtml : officialPaginationHtml);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await runCrawler(env.DB, getConfig(env), new Date());

    expect(result).toMatchObject({ pageCount: 2, rowCount: 3, emsCount: 2, newCases: 3 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("Parser=99,8,226,,,,,,,,2");
  });

  it("rejects source HTML larger than the configured maximum", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(normalHtml, { "Content-Length": "9999999" })));
    await expect(runCrawler(env.DB, getConfig(env), new Date())).rejects.toThrow(/exceeds/u);
  });

  it("rejects a redirect that leaves the registry-approved source origin", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, {
      status: 302,
      headers: { Location: "https://example.invalid/cases" },
    })));
    await expect(fetchHtmlPage(sourceDefinition("taichung-fire").sourceUrl, {
      sourceUrl: sourceDefinition("taichung-fire").sourceUrl,
      crawlMaxPages: 1, crawlTimeoutMs: 10_000, crawlMaxHtmlBytes: 1_048_576,
    })).rejects.toMatchObject({ kind: "REDIRECT" });
  });

  it("follows a bounded same-origin redirect without weakening the origin policy", async () => {
    const source = sourceDefinition("taichung-fire");
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (!url.endsWith("approved")) return new Response(null, { status: 302, headers: { Location: "/approved" } });
      return htmlResponse(normalHtml);
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchHtmlPage(source.sourceUrl, {
      sourceUrl: source.sourceUrl, crawlMaxPages: 1, crawlTimeoutMs: 10_000, crawlMaxHtmlBytes: 1_048_576,
    })).resolves.toMatchObject({ html: expect.stringContaining("rwd-table") });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not advance another source when one source fails Parser Guard", async () => {
    const taichung = sourceDefinition("taichung-fire");
    const hsinchu = sourceDefinition("hsinchu-city-fire");
    await reconcileCases(env.DB, [base], "2026-09-16T07:05:50.000Z", { missingThreshold: 3, source: taichung });
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(invalidDtsHtml)));
    // Isolate Parser Guard semantics from the new production transport gate.
    const directHsinchu = { ...hsinchu, transport: "DIRECT" as const };
    const config = { ...getConfig(env), sources: [taichung, directHsinchu] };

    await expect(runCrawler(env.DB, config, directHsinchu, new Date("2026-09-16T07:06:00.000Z")))
      .rejects.toThrow(/Unexpected DTS headers/u);
    expect(await env.DB.prepare(`SELECT listing_state, missing_streak FROM cases WHERE source_id = ?`)
      .bind(taichung.id).first()).toMatchObject({ listing_state: "ACTIVE", missing_streak: 0 });
  });

  it("recovers abandoned crawler runs only inside the current source", async () => {
    const taichung = sourceDefinition("taichung-fire");
    const hsinchu = sourceDefinition("hsinchu-city-fire");
    const runAt = new Date();
    const stale = new Date(runAt.getTime() - 60 * 60_000).toISOString();
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO crawler_runs (source_id, started_at, success, parser_version, created_at, outcome)
        VALUES (?, ?, 0, 'old', ?, 'RUNNING')`).bind(taichung.id, stale, stale),
      env.DB.prepare(`INSERT INTO crawler_runs (source_id, started_at, success, parser_version, created_at, outcome)
        VALUES (?, ?, 0, 'old', ?, 'RUNNING')`).bind(hsinchu.id, stale, stale),
    ]);
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(normalHtml)));

    await runCrawler(env.DB, { ...getConfig(env), sources: [taichung, hsinchu] }, taichung, runAt);

    expect(await env.DB.prepare("SELECT outcome FROM crawler_runs WHERE source_id=? AND started_at=?")
      .bind(taichung.id, stale).first()).toEqual({ outcome: "FAILED" });
    expect(await env.DB.prepare("SELECT outcome FROM crawler_runs WHERE source_id=? AND started_at=?")
      .bind(hsinchu.id, stale).first()).toEqual({ outcome: "RUNNING" });
  });
});
