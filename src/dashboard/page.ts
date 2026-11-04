import { ANALYTICS_JS, DASHBOARD_JS, HISTORY_JS, SYSTEM_HEALTH_JS } from "./scripts";
import { DASHBOARD_CSS } from "./styles";
import { ANALYTICS_AUTH_HTML, ANALYTICS_HTML, DASHBOARD_HTML, HISTORY_AUTH_HTML, HISTORY_HTML, SYSTEM_HEALTH_HTML } from "./templates";

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' https://unpkg.com; style-src 'self' https://unpkg.com; img-src 'self' data: https://unpkg.com https://tile.openstreetmap.org; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
} as const;

function staticResponse(body: string, contentType: string, request: Request, cacheControl: string): Response {
  return new Response(request.method === "HEAD" ? null : body, {
    headers: { ...SECURITY_HEADERS, "Content-Type": contentType, "Cache-Control": cacheControl, "Content-Language": "zh-TW" },
  });
}

export function routeDashboard(request: Request, archiveAuthenticated = false): Response | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const path = new URL(request.url).pathname;
  if (path === "/" || path === "/dashboard") {
    return staticResponse(DASHBOARD_HTML, "text/html; charset=utf-8", request, "public, max-age=60");
  }
  if (path === "/history") {
    return staticResponse(archiveAuthenticated ? HISTORY_AUTH_HTML : HISTORY_HTML, "text/html; charset=utf-8", request, archiveAuthenticated ? "no-store" : "public, max-age=60");
  }
  if (path === "/analytics") {
    return staticResponse(archiveAuthenticated ? ANALYTICS_AUTH_HTML : ANALYTICS_HTML, "text/html; charset=utf-8", request, archiveAuthenticated ? "no-store" : "public, max-age=60");
  }
  if (path === "/system-health") {
    return staticResponse(SYSTEM_HEALTH_HTML, "text/html; charset=utf-8", request, "public, max-age=60");
  }
  if (path === "/dashboard.css") {
    return staticResponse(DASHBOARD_CSS, "text/css; charset=utf-8", request, "public, max-age=31536000, immutable");
  }
  if (path === "/dashboard.js") {
    return staticResponse(DASHBOARD_JS, "text/javascript; charset=utf-8", request, "public, max-age=31536000, immutable");
  }
  if (path === "/history.js") {
    return staticResponse(HISTORY_JS, "text/javascript; charset=utf-8", request, "public, max-age=31536000, immutable");
  }
  if (path === "/analytics.js") {
    return staticResponse(ANALYTICS_JS, "text/javascript; charset=utf-8", request, "public, max-age=31536000, immutable");
  }
  if (path === "/system-health.js") {
    return staticResponse(SYSTEM_HEALTH_JS, "text/javascript; charset=utf-8", request, "public, max-age=31536000, immutable");
  }
  return null;
}
