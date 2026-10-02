import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import { ANALYTICS_DASHBOARD_JS } from "../src/dashboard/analytics-script";
import { HISTORY_DASHBOARD_JS } from "../src/dashboard/history-script";
import { LIVE_DASHBOARD_JS } from "../src/dashboard/live-script";

function request(path: string, method = "GET"): Promise<Response> {
  return worker.fetch(new Request(`https://tracker.example${path}`, { method }), env);
}

describe("Dashboard", () => {
  it("ships syntactically valid browser scripts", () => {
    expect(() => new Function(LIVE_DASHBOARD_JS)).not.toThrow();
    expect(() => new Function(HISTORY_DASHBOARD_JS)).not.toThrow();
    expect(() => new Function(ANALYTICS_DASHBOARD_JS)).not.toThrow();
  });

  it("serves the dashboard shell with restrictive browser security headers", async () => {
    const response = await request("/");
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/html");
    expect(response.headers.get("Content-Security-Policy")).toContain("script-src 'self' https://unpkg.com");
    expect(response.headers.get("Content-Security-Policy")).toContain("connect-src 'self'");
    expect(response.headers.get("Content-Security-Policy")).not.toContain("nominatim.openstreetmap.org");
    expect(response.headers.get("Content-Security-Policy")).not.toContain("unsafe-inline");
    expect(response.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(html).toContain("Taiwan Fire &amp; EMS Tracker");
    expect(html).toContain("全台消防救護即時資訊觀測站");
    expect(html).toContain('id="scopeSelector"');
    expect(html).toContain('id="classFilter"');
    expect(html).toContain("今日案類分布");
    expect(html).toContain("即時案件");
    expect(html).toContain("目前有資料縣市");
    expect(html).toContain("案件最多縣市");
    expect(html).toContain("目前仍出現在消防局即時災情列表中的案件");
    expect(html).toContain("進行中案件位置");
    expect(html).toContain("本系統非各縣市消防局官方服務");
    expect(html).toContain('src="/dashboard.js?v=15"');
    expect(html).toContain('href="/analytics"');
    expect(html).toContain('href="/dashboard.css?v=15"');
    expect(html).not.toContain('id="archiveButton"');
    expect(html).toContain('id="filterForm"');
    expect(html).toContain('id="refreshButtonLabel"');
    expect(html).toContain('id="refreshFeedback"');
    expect(html).toContain('id="lastUpdated">準備自動同步');
    expect(html).not.toContain("不必保持此頁開啟");
    expect(html).toContain("leaflet@1.9.4");
    expect(html).toContain("行政區約略位置");
  });

  it("serves a responsive map-first live workspace with safe incremental JavaScript", async () => {
    const [cssResponse, jsResponse] = await Promise.all([request("/dashboard.css"), request("/dashboard.js")]);
    const [css, js] = await Promise.all([cssResponse.text(), jsResponse.text()]);
    expect(cssResponse.headers.get("Content-Type")).toContain("text/css");
    expect(jsResponse.headers.get("Content-Type")).toContain("text/javascript");
    expect(css).toContain(".live-workspace");
    expect(css).toContain("grid-template-columns:minmax(0,1.35fr) minmax(390px,1fr)");
    expect(css).toContain(".map-stage{position:relative;flex:1;min-height:520px");
    expect(css).toContain(".case-filter-bar");
    expect(css).toContain(".case-marker");
    expect(css).toContain("@media(prefers-reduced-motion:reduce)");
    expect(css).toContain("height:270px;min-height:270px");
    expect(css).not.toContain(".site-nav{display:none}");
    expect(css).toContain('grid-template-areas:"brand status" "nav nav"');
    expect(css).toContain("#historyTable td:before{content:attr(data-label)");
    expect(js).toContain("/api/v1/cases");
    expect(js).toContain('getJson("/api/v1/meta")');
    expect(js).toContain("function mapConfigForScope()");
    expect(js).toContain("enabled.length === 1");
    expect(js).toContain('params.set("source_id",state.scopeSourceId)');
    expect(js).toContain('item.municipality,"municipality-badge"');
    expect(js).toContain('populateSelect("classFilter","全部案類"');
    expect(js).toContain('item.case_class !== caseClass');
    expect(js).toContain('renderBars("classChart",data.by_class)');
    expect(js).toContain('listing_state:"ACTIVE", limit:"100"');
    expect(js).toContain("https://tile.openstreetmap.org/{z}/{x}/{y}.png");
    expect(js).not.toContain("https://nominatim.openstreetmap.org/search?");
    expect(js).toContain("item.coordinates");
    expect(js).toContain('item.coordinate_precision === "DISTRICT"');
    expect(js).toContain('types.push("MAP_POSITION_AVAILABLE")');
    expect(js).toContain('cache:"no-store"');
    expect(js).toContain('item.listing_state === "ACTIVE" && item.normalized_status !== "RETURNED"');
    expect(js).toContain('tiles.on("tileerror"');
    expect(js).toContain('crawler_run_stalled:"後台同步中斷"');
    expect(js).toContain('no_recent_successful_crawl:"資料逾時"');
    expect(js).toContain('["latest_crawl_failed","crawler_run_stalled"');
    expect(js).toContain("function detectCaseChanges");
    expect(js).toContain('"CASE_REAPPEARED" : "CASE_CREATED"');
    expect(js).toContain('type:"CASE_NOT_LISTED"');
    expect(js).toContain('state.map.panTo');
    expect(js).toContain('state.map.fitBounds');
    expect(js).toContain('state.map.flyTo');
    expect(js).toContain('function focusNewCaseAndRestore(bounds)');
    expect(js).toContain('function fitDefaultMapView(bounds, animate)');
    expect(js).toContain('change.type === "CASE_CREATED"');
    expect(js).toContain("function selectMotionChanges(changes, current)");
    expect(js).toContain("pendingNewCaseFocus");
    expect(js).toContain('pendingCaseId === item.id && !types.includes("CASE_CREATED")');
    expect(js).toContain('state.pendingNewCaseFocus = { caseId:item.id, expiresAt:Date.now() + NEW_CASE_FOCUS_TTL_MS }');
    expect(js).not.toContain('state.mapTourOrigin');
    expect(js).toContain('fitDefaultMapView(bounds,true)');
    expect(js).toContain('"資料同步 " + timeFormatter.format(new Date(lastSuccessfulFetch))');
    expect(js).toContain('reducedMotion.matches || document.hidden');
    expect(js).toContain('if (!state.mapBaselineSet)');
    expect(js).toContain('document.addEventListener("visibilitychange"');
    expect(js).toContain("LONG_RESUME_MS");
    expect(js).toContain("async function getHealth()");
    expect(js).toContain('setRefreshPresentation(true,"正在讀取最新資料…")');
    expect(js).toContain('target.textContent = "下次同步 " + minutesText + ":" + secondsText');
    expect(js).toContain("function scheduleAutoRefresh()");
    expect(js).not.toContain('setInterval(() => { if (!document.hidden) void refreshAll(false,false); },POLL_INTERVAL_MS)');
    expect(css).toContain(".refresh-button.is-refreshing .refresh-icon");
    expect(css).toContain(".case-item.is-entering");
    expect(css).toContain(".case-marker-shell.is-new .case-marker");
    expect(css).toContain("@keyframes marker-pop-in");
    expect(css).not.toContain("border-style:dashed");
    expect(css).not.toContain("status-pulse");
    expect(css).not.toContain("position-pulse");
    expect(js).not.toContain('shell.classList.add("is-approximate")');
    expect(js).not.toContain('shell.classList.add("status-pulse")');
    expect(js).not.toContain('shell.classList.add("position-pulse")');
    expect(js).not.toContain("innerHTML");
    expect(js).toContain("textContent");
  });

  it("serves a separate daily history statistics page", async () => {
    const [page, script] = await Promise.all([request("/history"), request("/history.js")]);
    const [html, js] = await Promise.all([page.text(), script.text()]);
    expect(page.status).toBe(200);
    expect(html).toContain("歷史統計");
    expect(html).toContain("當日案件歸檔");
    expect(html).toContain('type="date"');
    expect(html).toContain('src="/history.js?v=4"');
    expect(html).toContain("案類分布");
    expect(html).toContain("行政區／案類／案別");
    expect(html).toContain('id="historyScope"');
    expect(js).toContain('"/api/v1/stats/daily?" + scopedParams({ date }).toString()');
    expect(js).toContain('renderBars("historyClassChart",data.by_class)');
    expect(js).toContain('scopedParams({ date, limit:"100" })');
    expect(js).toContain('textCell("縣市",item.municipality');
    expect(js).toContain('cell.dataset.label = label');
    expect(js).not.toContain("innerHTML");
  });

  it("serves a responsive advanced analytics center", async () => {
    const [page, script] = await Promise.all([request("/analytics"), request("/analytics.js")]);
    const [html, js] = await Promise.all([page.text(), script.text()]);
    expect(page.status).toBe(200);
    expect(html).toContain("消防災情進階分析");
    expect(html).toContain("每日案件趨勢");
    expect(html).toContain("24 小時受理分布");
    expect(html).toContain("分隊派遣觀察量");
    expect(html).toContain("資料品質與來源可靠性");
    expect(html).toContain('src="/analytics.js?v=2"');
    expect(html).toContain('id="analyticsScope"');
    expect(js).toContain('"/api/v1/stats/analytics?" + scopedParams({ days:');
    expect(js).toContain("eventLabels");
    expect(js).toContain('CASE_CREATED:"首次觀察"');
    expect(js).toContain('cache:"no-store"');
    expect(js).not.toContain("innerHTML");
  });

  it("supports aliases and HEAD without a body", async () => {
    expect((await request("/dashboard")).status).toBe(200);
    expect((await request("/history")).status).toBe(200);
    expect((await request("/analytics")).status).toBe(200);
    const head = await request("/", "HEAD");
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("keeps mutation requests on the JSON API error contract", async () => {
    const response = await request("/", "POST");
    expect(response.status).toBe(405);
    expect(response.headers.get("Content-Type")).toContain("application/json");
  });
});
