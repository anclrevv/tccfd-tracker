// Temporary, read-only diagnostic Worker. Never import production bindings.
const TARGETS: Record<string, string> = {
  TAO: "https://www.tyfd.gov.tw/cht/index.php?act=caselist",
  NAN: "https://www.ntfd.gov.tw/index.php?act=caselist",
};

const VARIANTS = [
  { name: "fetch_url", init: undefined },
  { name: "explicit_get", init: { method: "GET" } },
  { name: "get_accept", init: { method: "GET", headers: { Accept: "text/html" } } },
  { name: "get_user_agent", init: { method: "GET", headers: { "User-Agent": "TCFD-Diagnostic/0.1" } } },
  { name: "redirect_manual", init: { method: "GET", redirect: "manual" as const } },
  { name: "redirect_follow", init: { method: "GET", redirect: "follow" as const } },
];

export default {
  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (request.method !== "GET") return new Response("Not found", { status: 404 });
    if (path === "/new-taipei") {
      const start = Date.now();
      try {
        const response = await fetch("https://e.ntpc.gov.tw/v3/api/map/dynamic/layer/rescue", {
          signal: AbortSignal.timeout(12_000), redirect: "manual",
        });
        const body = await response.text();
        if (body.length > 65_536) return Response.json({ status: response.status, oversized: true });
        const payload = JSON.parse(body) as { data?: string };
        const data = typeof payload.data === "string" ? JSON.parse(payload.data) as { features?: Array<{ properties?: Record<string, unknown>; geometry?: { type?: string } }> } : {};
        const first = data.features?.[0];
        return Response.json({ status: response.status, duration_ms: Date.now() - start,
          content_type: response.headers.get("content-type"), feature_count: data.features?.length ?? null,
          feature_keys: first ? Object.keys(first) : [], property_keys: first?.properties ? Object.keys(first.properties) : [],
          geometry_type: first?.geometry?.type ?? null });
      } catch (error) {
        return Response.json({ duration_ms: Date.now() - start,
          exception: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 180) : "unknown" });
      }
    }
    if (path === "/taipei") {
      const start = Date.now();
      try {
        const target = "https://service119.tfd.gov.tw/service119/citizenCase/caseList";
        const response = await fetch(target, { method: "POST", redirect: "manual",
          headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", Accept: "application/json" },
          body: `t=${Date.now()}`, signal: AbortSignal.timeout(12_000) });
        const contentLength = Number(response.headers.get("content-length"));
        if (contentLength > 65_536) return Response.json({ status: response.status, oversized: true });
        const body = await response.text();
        if (body.length > 65_536) return Response.json({ status: response.status, oversized: true });
        const data: unknown = JSON.parse(body);
        const record = data && typeof data === "object" ? data as Record<string, unknown> : {};
        const rows = Array.isArray(record.rows) ? record.rows : [];
        return Response.json({ status: response.status, duration_ms: Date.now() - start,
          content_type: response.headers.get("content-type"), keys: Object.keys(record),
          total: record.total, row_count: rows.length,
          row_keys: rows[0] && typeof rows[0] === "object" ? Object.keys(rows[0]) : [] });
      } catch (error) {
        return Response.json({ duration_ms: Date.now() - start,
          exception: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 180) : "unknown" });
      }
    }
    if (path !== "/diagnose") return new Response("Not found", { status: 404 });
    const results = [];
    for (const [source, url] of Object.entries(TARGETS)) {
      for (const variant of VARIANTS) {
        const start = Date.now();
        try {
          const response = await fetch(url, { ...variant.init, signal: AbortSignal.timeout(15_000) });
          let bodyLength = 0;
          const reader = response.body?.getReader();
          if (reader) {
            try {
              while (bodyLength < 65_536) {
                const { done, value } = await reader.read();
                if (done) break;
                bodyLength += value.byteLength;
              }
              await reader.cancel();
            } finally { reader.releaseLock(); }
          }
          results.push({ source, variant: variant.name, status: response.status, statusText: response.statusText,
            duration_ms: Date.now() - start, content_type: response.headers.get("content-type"),
            content_length: response.headers.get("content-length"), body_length: bodyLength,
            location: response.headers.get("location"), final_url: response.url,
            // Only metadata; case addresses and full HTML are never emitted.
            sanitized_preview: response.headers.get("content-type")?.slice(0, 80) ?? null });
        } catch (error) {
          results.push({ source, variant: variant.name, duration_ms: Date.now() - start,
            exception: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 180) : "unknown" });
        }
      }
    }
    return Response.json({ observed_at: new Date().toISOString(), results }, { headers: { "Cache-Control": "no-store" } });
  },
} satisfies ExportedHandler;
