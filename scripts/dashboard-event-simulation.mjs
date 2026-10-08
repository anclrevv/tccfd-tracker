/**
 * Local-only visual fixture for the production dashboard client.
 * The real dashboard.js, dashboard.css, and HTML run unchanged; only GET API
 * responses are synthetic. No request is sent to Cloudflare or an official feed.
 */
import { createServer } from "node:http";
import { DASHBOARD_HTML, SYSTEM_HEALTH_HTML } from "../src/dashboard/templates.ts";
import { SYSTEM_HEALTH_JS } from "../src/dashboard/health-script.ts";
import { DASHBOARD_CSS } from "../src/dashboard/styles.ts";
import { LIVE_DASHBOARD_JS } from "../src/dashboard/live-script.ts";

const hostname = "127.0.0.1";
const port = Number(process.env.DASHBOARD_SIM_PORT || 4179);
const now = Date.now();
const accepted = (minutesAgo) => new Date(now - minutesAgo * 60000).toISOString();
const sources = [
  { id: "tainan-fire", municipality: "臺南市", jurisdiction: "TNN", enabled: true, map: { center: [23.02, 120.25], zoom: 10 } },
  { id: "kaohsiung-fire", municipality: "高雄市", jurisdiction: "KHH", enabled: true, map: { center: [22.67, 120.31], zoom: 10 } },
];
const makeCase = (id, source, index) => ({
  id, source_id: source.id, jurisdiction: source.jurisdiction, municipality: source.municipality,
  district: source.id === "tainan-fire" ? (index % 2 ? "永康區" : "東區") : "三民區",
  case_class: "緊急救護", case_type: index % 3 ? "急病" : "車禍",
  location: source.id === "tainan-fire" ? "臺南市永康區中山南路" : "高雄市三民區建國路",
  accepted_at: accepted(index + 5), dispatch_units: [source.id === "tainan-fire" ? "永康分隊" : "三民分隊"],
  raw_status: "已出動", normalized_status: "DISPATCHED", listing_state: "ACTIVE",
  coordinate_precision: "ROAD", location_precision: "ROAD",
  coordinates: {
    latitude: (source.id === "tainan-fire" ? 23.02 : 22.67) + (index % 12) * 0.005,
    longitude: (source.id === "tainan-fire" ? 120.25 : 120.31) + (index % 8) * 0.005,
  },
});
const baseline = Array.from({ length: 90 }, (_, index) => {
  const source = sources[index % 2];
  return makeCase(`fixture-${index}`, source, index);
});
baseline[0] = { ...baseline[0], id: "focus-case", case_type: "車禍", district: "永康區" };
baseline[1] = { ...baseline[1], id: "khh-case", case_type: "火警", case_class: "火災" };
baseline[2] = {
  ...baseline[2], id: "approximate-case", coordinate_precision: "DISTRICT", location_precision: "DISTRICT",
  location: "臺南市東區", coordinates: { latitude: 22.98, longitude: 120.23 },
};
let cases = structuredClone(baseline);
let requestCount = 0;

function applyScenario(name) {
  if (name === "RESET") { cases = structuredClone(baseline); requestCount = 0; return; }
  if (name === "CASE_CREATED_ROAD" || name === "CASE_CREATED_DISTRICT") {
    const district = name.endsWith("DISTRICT");
    cases.unshift({ ...makeCase(`created-${++requestCount}`, sources[0], 0), accepted_at: new Date().toISOString(),
      case_type: "車禍", location: district ? "臺南市東區" : "臺南市永康區復興路",
      coordinate_precision: district ? "DISTRICT" : "ROAD", location_precision: district ? "DISTRICT" : "ROAD",
      coordinates: district ? { latitude: 22.98, longitude: 120.23 } : { latitude: 23.04, longitude: 120.28 },
    });
  } else if (name === "STATUS_CHANGED") {
    const item = cases.find((row) => row.id === "focus-case");
    if (item) { item.normalized_status = "ARRIVED_SCENE"; item.raw_status = "已到達"; }
  } else if (name === "UNITS_CHANGED") {
    const item = cases.find((row) => row.id === "focus-case");
    if (item) item.dispatch_units = ["永康分隊", "復興分隊"];
  } else if (name === "MAP_POSITION_UPDATED") {
    const item = cases.find((row) => row.id === "approximate-case");
    if (item) { item.coordinate_precision = "ROAD"; item.location_precision = "ROAD"; item.location = "臺南市東區東門路"; item.coordinates = { latitude: 22.991, longitude: 120.235 }; }
  } else if (name === "CASE_NOT_LISTED") {
    cases = cases.filter((row) => row.id !== "focus-case");
  } else if (name === "CASE_REAPPEARED") {
    if (!cases.some((row) => row.id === "focus-case")) cases.unshift(structuredClone(baseline[0]));
  } else if (name === "MULTIPLE_CASE_CREATED_BURST") {
    for (let index = 0; index < 3; index += 1) {
      cases.unshift({ ...makeCase(`burst-${++requestCount}`, sources[0], index), accepted_at: new Date().toISOString() });
    }
  } else throw new Error("Unknown scenario");
}

const fixtureControls = `<aside id="fixtureControls" style="position:fixed;z-index:3000;left:8px;bottom:8px;max-width:calc(100vw - 16px);padding:8px;background:#fff;border:2px solid #b45309;border-radius:10px;box-shadow:0 6px 20px #0003;font:12px sans-serif">
  <strong>LOCAL FIXTURE · 90 synthetic cases · no production writes</strong><br>
  ${["RESET", "CASE_CREATED_ROAD", "CASE_CREATED_DISTRICT", "STATUS_CHANGED", "UNITS_CHANGED", "MAP_POSITION_UPDATED", "CASE_REAPPEARED", "CASE_NOT_LISTED", "MULTIPLE_CASE_CREATED_BURST"].map((name) => `<button type="button" data-scenario="${name}" style="margin:2px;padding:4px">${name}</button>`).join("")}
  <script>document.querySelectorAll('#fixtureControls button').forEach(button => button.addEventListener('click', async () => {
    await fetch('/__scenario', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ scenario:button.dataset.scenario }) });
    document.getElementById('refreshButton').click();
  }));</script>
</aside>`;
const page = DASHBOARD_HTML
  .replace(/(<script src="\/dashboard\.js\?v=\d+" defer><\/script>)/, '<script src="/fixture-instrument.js" defer></script>$1')
  .replace("</body>", `${fixtureControls}</body>`);
const instrumentation = `(() => {
  if (new URLSearchParams(location.search).has("reduced")) {
    const nativeMatchMedia = window.matchMedia.bind(window);
    window.matchMedia = (query) => query === "(prefers-reduced-motion: reduce)"
      ? { ...nativeMatchMedia(query), matches: true }
      : nativeMatchMedia(query);
    document.body.dataset.fixtureReducedMotion = "true";
  }
  document.body.dataset.fixtureInstrumented = String(Boolean(window.L));
  const originalMarker = window.L.marker;
  let markerCreates = 0;
  window.L.marker = function (...args) {
    markerCreates += 1;
    document.body.dataset.fixtureMarkerCreates = String(markerCreates);
    return originalMarker.apply(this, args);
  };
  const originalMap = window.L.map;
  window.__fixtureCameraCalls = [];
  window.L.map = function (...args) {
    const map = originalMap.apply(this, args);
    window.__fixtureMap = map;
    map.on("moveend", () => { const center = map.getCenter(); document.body.dataset.fixtureView = JSON.stringify({ center: [center.lat, center.lng], zoom: map.getZoom() }); });
    for (const name of ["setView", "flyTo", "fitBounds", "stop"]) {
      const original = map[name];
      map[name] = function (...parameters) {
        window.__fixtureCameraCalls.push({ name, at: Date.now(), target: parameters[0], zoom: parameters[1] });
        document.body.dataset.fixtureCameraCalls = JSON.stringify(window.__fixtureCameraCalls.slice(-20));
        return original.apply(this, parameters);
      };
    }
    return map;
  };
})();`;
const json = (response, body, status = 200) => {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
};

const server = createServer(async (request, response) => {
  const url = new URL(request.url || "/", `http://${hostname}:${port}`);
  if (url.pathname === "/__scenario" && request.method === "POST") {
    let body = "";
    for await (const chunk of request) { body += chunk; if (body.length > 1024) break; }
    try { applyScenario(JSON.parse(body).scenario); json(response, { ok: true }); }
    catch { json(response, { ok: false }, 400); }
    return;
  }
  if (url.pathname === "/") { response.writeHead(200, { "content-type": "text/html; charset=utf-8" }); response.end(page); return; }
  if (url.pathname === "/system-health") { response.writeHead(200, { "content-type": "text/html; charset=utf-8" }); response.end(SYSTEM_HEALTH_HTML); return; }
  if (url.pathname === "/system-health.js") { response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" }); response.end(SYSTEM_HEALTH_JS); return; }
  if (url.pathname === "/dashboard.js") { response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" }); response.end(LIVE_DASHBOARD_JS); return; }
  if (url.pathname === "/fixture-instrument.js") { response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" }); response.end(instrumentation); return; }
  if (url.pathname === "/dashboard.css") { response.writeHead(200, { "content-type": "text/css; charset=utf-8" }); response.end(DASHBOARD_CSS); return; }
  if (url.pathname === "/api/v1/meta") {
    json(response, { data: { registered_sources: sources, enabled_sources: sources.map((source) => source.id), map: { center: [23.1, 120.55], zoom: 8 } } }); return;
  }
  if (url.pathname === "/api/v1/cases") {
    const sourceId = url.searchParams.get("source_id");
    json(response, { data: cases.filter((item) => !sourceId || item.source_id === sourceId), next_cursor: null }); return;
  }
  if (url.pathname === "/api/v1/stats/summary") {
    const sourceId = url.searchParams.get("source_id"); const selected = cases.filter((item) => !sourceId || item.source_id === sourceId);
    json(response, { data: { today_total: selected.length, current_dispatch: selected.length,
      by_jurisdiction: Object.fromEntries(sources.map((source) => [source.jurisdiction, selected.filter((item) => item.source_id === source.id).length])),
      top_dispatch_unit: { name: "永康分隊", count: 1 }, top_district: { name: "永康區", count: 1 } } }); return;
  }
  if (url.pathname === "/health") {
    const healthSources = Object.fromEntries(sources.map((source) => [source.id,
      { source_id: source.id, municipality: source.municipality, lifecycle: "PUBLIC", transport: "COLLECTOR", status: "healthy", operational_status: "HEALTHY", freshness: "fresh", lastSuccessfulFetch: new Date().toISOString(), reasons: ["parser_failures_recent"], warnings: ["parser_failures_recent"], quality: { window_hours: 24, successful_observations: 100, failed_observations: 1, parser_failures: 1 } }]));
    json(response, { status: "degraded", public_status: { healthy_sources: 2, enabled_sources: 2, reasons: ["parser_failures_recent"] }, ingestion_status: { healthy_sources: 2, enabled_sources: 2, reasons: ["parser_failures_recent"] }, collector: { enabled: true, active_sources: 2 }, sources: healthSources, ingestion_sources: healthSources }); return;
  }
  response.writeHead(404); response.end();
});
server.listen(port, hostname, () => process.stdout.write(`Dashboard fixture: http://${hostname}:${port}/\n`));
