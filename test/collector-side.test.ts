import { networkErrorKind } from "../src/collector/network-error";
import { describe, expect, it, vi } from "vitest";
import { collectorSource, readCollectorConfig } from "../collector/src/config.ts";
import { fetchCollectorSource } from "../collector/src/fetch-source.ts";
import { runStaggered } from "../collector/src/scheduler.ts";
import { clockSkewState } from "../collector/src/doctor-checks.ts";
import { isPenghuUnverifiedEmpty } from "../collector/src/penghu-empty.ts";
import taoPage1 from "./fixtures/sources/taoyuan/multipage-page1.html?raw";
import taoPage2 from "./fixtures/sources/taoyuan/multipage-page2.html?raw";
import { TAOYUAN_BUNDLE_MEDIA_TYPE } from "../src/sources/adapters/taoyuan.ts";

describe("Pi collector bounded source fetch", () => {
  it("suppresses only exact header-only Penghu tables without treating them as valid snapshots", () => {
    const h = ["序號", "受理時間", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"].map(x => `<th>${x}</th>`).join("");
    const empty = `<table id="dataTable"><tr>${h}</tr><!-- <tr><td>sample</td></tr> --></table>`;
    expect(isPenghuUnverifiedEmpty(empty)).toBe(true);
    expect(isPenghuUnverifiedEmpty(empty.replace("案別", "未知"))).toBe(false);
    expect(isPenghuUnverifiedEmpty(empty.replace("</table>", "<tr><td>live</td></tr></table>"))).toBe(false);
    expect(isPenghuUnverifiedEmpty(empty + empty)).toBe(false);
  });
  it("accepts only allowlisted registry collector sources", () => {
    expect(collectorSource("tainan-fire").sourceUrl).toContain("tncfd.gov.tw");
    expect(collectorSource("chiayi-city-fire").fetchUrl).toContain("Getfdcaselist.ashx");
    expect(collectorSource("taitung-fire").fetchUrl).toBe("https://dt.ttfd.gov.tw/DTS/caselist/html");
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
  it("fetches only the configured Penghu HTTP endpoint and rejects redirects", async () => {
    const url = "http://210.241.42.144:8080/DTS/caselist/html";
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toBe(url);
      return new Response("sample", { headers: { "Content-Type": "text/html" } });
    });
    await expect(fetchCollectorSource("penghu-fire", fetcher as typeof fetch)).resolves.toMatchObject({ finalUrl: url, httpStatus: 200 });
    const redirect = vi.fn(async () => new Response(null, { status: 302, headers: { Location: "/other" } }));
    await expect(fetchCollectorSource("penghu-fire", redirect as typeof fetch)).rejects.toThrow("REDIRECT_ORIGIN");
  });
  it("returns a hash and metadata without parsing or identity decisions", async () => {
    const fetcher = vi.fn(async () => new Response("<html>sample</html>", { status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" } }));
    const result = await fetchCollectorSource("tainan-fire", fetcher as typeof fetch);
    expect(result).toMatchObject({ sourceId: "tainan-fire", httpStatus: 200, bodyBytes: 19 });
    expect(result.bodySha256).toMatch(/^[0-9a-f]{64}$/u);
  });
  it("accepts a source-specific official text/plain HTML fragment", async () => {
    const fetcher = vi.fn(async () => new Response("<table class=\"disaster_form\"></table>", { status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8" } }));
    await expect(fetchCollectorSource("chiayi-city-fire", fetcher as typeof fetch)).resolves.toMatchObject({
      sourceId: "chiayi-city-fire", contentType: "text/plain; charset=utf-8",
    });
  });
  it("fetches Taipei only through the official bounded form POST", async () => {
    const body = JSON.stringify({ total: 1, rows: [{ inTime: "2026-10-19 10:08:00", dpKdid: "A",
      csKindName: "緊急救護", csCodeName: "", caseStatus: "執行中", csPlaceFuzzy: "中山區",
      fuzzyAble: "Y", fuzzyX: 300000, fuzzyY: 2770000 }] });
    const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe("https://service119.tfd.gov.tw/service119/citizenCase/caseList");
      expect(init?.method).toBe("POST"); expect(init?.redirect).toBe("error");
      expect(new URLSearchParams(String(init?.body)).has("t")).toBe(true);
      return new Response(body, { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } });
    });
    const result = await fetchCollectorSource("taipei-fire", fetcher as typeof fetch);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ sourceId: "taipei-fire", httpStatus: 200, body: JSON.stringify(JSON.parse(body)) });
  });
  it("fetches every declared Taoyuan page into one guarded collector snapshot", async () => {
    const last = taoPage2
      .replace(/<li class="page-item"><a title="第3頁"[\s\S]*?<\/li>/u, "")
      .replace('<li class="page-item"><a title="下一頁" href="http://www.tyfd.gov.tw/cht/index.php?act=caselist&amp;page=3">»</a></li>',
        '<li class="page-item"><a title="下一頁" href="#">»</a></li>');
    const fetcher = vi.fn(async (input: string | URL | Request) => new Response(
      String(input).includes("page=2") ? last : taoPage1,
      { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
    ));
    const result = await fetchCollectorSource("taoyuan-fire", fetcher as typeof fetch);
    expect(result.contentType).toBe(TAOYUAN_BUNDLE_MEDIA_TYPE);
    expect(JSON.parse(result.body)).toMatchObject({ format: "tccfd-taoyuan-multipage-v1",
      listing_complete: true, pages: [{ page: 1 }, { page: 2 }] });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("staggered cycle limits concurrency and isolates failures", async () => {
    let active = 0;
    let peak = 0;
    const result = await runStaggered(["a", "b", "c", "d"], async (id) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 8));
      active -= 1;
      if (id === "b") throw new Error("source failed");
      return id;
    }, 1, 2);
    expect(peak).toBeLessThanOrEqual(2);
    expect(result.map((item) => item.status)).toEqual(["fulfilled", "rejected", "fulfilled", "fulfilled"]);
  });
  it("doctor flags clock drift without showing or reading a secret", () => {
    const now = Date.parse("2026-10-02T00:00:00.000Z");
    expect(clockSkewState("Fri, 02 Oct 2026 00:00:00 GMT", now)).toBe("OK");
    expect(clockSkewState("Fri, 02 Oct 2026 00:06:00 GMT", now)).toBe("OUT_OF_TOLERANCE");
    expect(clockSkewState(null, now)).toBe("UNKNOWN");
  });
});

it("distinguishes expired HTTPS from an unreachable host and never exposes exception text", () => {
  const failed = (code: string) => new TypeError("fetch failed", { cause: { code } });
  expect(networkErrorKind(failed("CERT_HAS_EXPIRED"))).toBe("TLS_CERT_EXPIRED");
  expect(networkErrorKind(failed("UND_ERR_CONNECT_TIMEOUT"))).toBe("CONNECT_TIMEOUT");
  expect(networkErrorKind(failed("private information"))).toBe("NETWORK");
  expect(networkErrorKind(new DOMException("private", "TimeoutError"))).toBe("TIMEOUT");
});
