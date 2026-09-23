import { afterEach, describe, expect, it, vi } from "vitest";
import normalHtml from "./fixtures/caselist-normal.html?raw";
import invalidHtml from "./fixtures/caselist-invalid.html?raw";
import emptyHtml from "./fixtures/caselist-empty.html?raw";
import { classifySourceProbeError, probeSource } from "../src/crawler/probe";

const config = {
  sourceUrl: "https://www.fire.taichung.gov.tw/caselist/index.asp?Parser=99,8,226",
  crawlMaxPages: 5,
  crawlTimeoutMs: 15_000,
  crawlMaxHtmlBytes: 1_048_576,
};

function htmlResponse(html: string): Response {
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      ETag: '"fixture-etag"',
      "Last-Modified": "Wed, 16 Sep 2026 07:05:45 GMT",
    },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("source probe", () => {
  it("reports bounded response, structure, range, status, and EMS metadata", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(normalHtml)));
    const report = await probeSource(config, new Date("2026-09-16T07:06:00.000Z"));
    expect(report).toMatchObject({
      fetched_at: "2026-09-16T07:06:00.000Z",
      http_status: 200,
      page_count: 1,
      source_page_count: 1,
      listing_complete: true,
      row_count: 3,
      ems_count: 2,
      earliest_accepted_at: "2026-09-16T03:11:00.000Z",
      latest_accepted_at: "2026-09-16T07:05:45.000Z",
      response_headers: {
        content_type: "text/html; charset=utf-8",
        etag: '"fixture-etag"',
        last_modified: "Wed, 16 Sep 2026 07:05:45 GMT",
      },
      headers: ["受理時間", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"],
      pagination_links: [],
      status_vocabulary: ["已出動", "已返隊", "返隊中"],
      parser_version: "1.3.0",
    });
    expect(report.html_byte_size).toBeGreaterThan(0);
    expect(report.structure_fingerprint).toMatch(/^[a-f0-9]{64}$/u);
    expect(report.html_byte_size).toBe(new TextEncoder().encode(normalHtml).byteLength);
  });

  it("fails closed and classifies a source structure change", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(invalidHtml)));
    try {
      await probeSource(config);
      throw new Error("probe unexpectedly succeeded");
    } catch (error) {
      expect(classifySourceProbeError(error)).toBe("PARSER");
    }
  });

  it("reports a structurally valid empty listing without inventing time or status data", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(emptyHtml)));
    expect(await probeSource(config)).toMatchObject({
      row_count: 0, ems_count: 0, earliest_accepted_at: null, latest_accepted_at: null,
      status_vocabulary: [], page_count: 1,
    });
  });

  it("keeps the structural fingerprint stable across changing case values", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(normalHtml)));
    const first = await probeSource(config);
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(emptyHtml)));
    const second = await probeSource(config);
    expect(first.structure_fingerprint).toBe(second.structure_fingerprint);
  });

  it.each([
    ["NETWORK", async () => { throw new TypeError("network unavailable"); }],
    ["HTTP", async () => new Response("Unavailable", { status: 503 })],
    ["CONTENT_TYPE", async () => new Response("{}", { headers: { "Content-Type": "application/json" } })],
    ["SIZE", async () => new Response(normalHtml, {
      headers: { "Content-Type": "text/html", "Content-Length": "9999999" },
    })],
    ["PARSER", async () => htmlResponse(invalidHtml)],
    ["PAGINATION", async () => htmlResponse(normalHtml + '<a href="?Parser=99,8,226&page=99">99</a>')],
  ] as const)("classifies %s failures without returning an empty success report", async (expected, response) => {
    vi.stubGlobal("fetch", vi.fn(response));
    const error = await probeSource(config).then(() => null, (caught: unknown) => caught);
    expect(error).not.toBeNull();
    expect(classifySourceProbeError(error)).toBe(expected);
  });

  it("classifies normalization-invalid source content as PARSER", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(normalHtml.replace("2026/09/16", "2026/99/16"))));
    const error = await probeSource(config).catch((caught: unknown) => caught);
    expect(classifySourceProbeError(error)).toBe("PARSER");
    expect(String(error)).not.toContain("中正路");
  });

  it("enforces streaming size limits even without Content-Length", async () => {
    const cancel = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(200)); },
      cancel,
    }), { headers: { "Content-Type": "text/html" } })));
    const error = await probeSource({ ...config, crawlMaxHtmlBytes: 100 }).catch((caught: unknown) => caught);
    expect(classifySourceProbeError(error)).toBe("SIZE");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("uses a timeout signal and classifies a timed-out request as NETWORK", async () => {
    const sourceFetch = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("Timed out", "AbortError")));
    }));
    vi.stubGlobal("fetch", sourceFetch);
    const error = await probeSource({ ...config, crawlTimeoutMs: 5 }).catch((caught: unknown) => caught);
    expect(classifySourceProbeError(error)).toBe("NETWORK");
    expect(sourceFetch.mock.calls[0]?.[1].headers).toMatchObject({
      "User-Agent": expect.stringContaining("TCFD-Tracker"),
    });
  });

  it("fetches all observed pagination links and deduplicates page 1 and fragment aliases", async () => {
    const pageOne = normalHtml + '<a href="?Parser=99,8,226&page=1">1</a><a href="?Parser=99,8,226&page=2">2</a>';
    const pageTwo = emptyHtml + '<a href="?Parser=99,8,226&page=3">3</a><a href="?Parser=99,8,226&page=3#top">3</a>';
    const sourceFetch = vi.fn(async (url: string) => htmlResponse(
      new URL(url).searchParams.get("page") === "2" ? pageTwo :
        new URL(url).searchParams.get("page") === "3" ? emptyHtml : pageOne,
    ));
    vi.stubGlobal("fetch", sourceFetch);
    const report = await probeSource(config);
    expect(report).toMatchObject({ page_count: 3, row_count: 3, ems_count: 2 });
    expect(sourceFetch).toHaveBeenCalledTimes(3);
  });

  it("reports a safe bounded crawl when the source has more pages than the CPU budget", async () => {
    const page = emptyHtml.replace("</body>", `
      <nav class="pagination">
        <a href="?Parser=99,8,226&amp;page=1">1</a>
        <a href="?Parser=99,8,226&amp;page=2">2</a>
        <a href="?Parser=99,8,226&amp;page=3">3</a>
        <a href="?Parser=99,8,226&amp;page=4">4</a>
      </nav></body>`);
    const sourceFetch = vi.fn(async () => htmlResponse(page));
    vi.stubGlobal("fetch", sourceFetch);
    const report = await probeSource({ ...config, crawlMaxPages: 3 });
    expect(report).toMatchObject({
      page_count: 3, source_page_count: 4, listing_complete: false,
    });
    expect(sourceFetch).toHaveBeenCalledTimes(3);
  });

  it("rejects an unreachable intermediate page instead of silently accepting a partial crawl", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(emptyHtml +
      '<a href="?Parser=99,8,226&page=3">3</a><a href="?Parser=99,8,226&page=3#top">3</a>')));
    const error = await probeSource(config).catch((caught: unknown) => caught);
    expect(classifySourceProbeError(error)).toBe("PAGINATION");
    expect(String(error)).toContain("page 2 of 3 was not reachable");
  });

  it.each([
    "https://other.example/caselist/index.asp?Parser=99,8,226&page=2",
    "/different/path?Parser=99,8,226&page=2",
    "?Parser=99,8,226&page=2&filter=another-list",
    "?Parser=99,8,226&page=2invalid",
    "/caselist/index.asp?Parser=1,2,3,,,,,,,,2",
    "https://other.example/caselist/index.asp?Parser=99,8,226,,,,,,,,2",
  ])("rejects unsupported pagination without following it: %s", async (href) => {
    const sourceFetch = vi.fn(async () => htmlResponse(emptyHtml + `<a href="${href}">2</a>`));
    vi.stubGlobal("fetch", sourceFetch);
    const error = await probeSource(config).catch((caught: unknown) => caught);
    expect(classifySourceProbeError(error)).toBe("PAGINATION");
    expect(sourceFetch).toHaveBeenCalledOnce();
  });
});
