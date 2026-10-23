export const API_ATTRIBUTION = {
  source: "各縣市消防局／政府公開即時資訊",
  source_url: null,
  disclaimer: "本系統非各縣市消防局官方服務。資料可能因來源更新及輪詢機制存在時間差。",
  observation_note: "事件時間是系統第一次觀察到該狀態的時間，不是消防局內部狀態發生的精確時間。",
} as const;

export function jsonResponse(data: unknown, status = 200, cacheControl = "no-store"): Response {
  // A caller can opt a successful public response into caching, but an error
  // must never inherit that policy through a refactor or conditional branch.
  const effectiveCacheControl = status >= 200 && status < 300 ? cacheControl : "no-store";
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": effectiveCacheControl,
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function errorResponse(status: number, code: string, message: string): Response {
  return jsonResponse({ error: { code, message } }, status);
}

export function taipeiDisplay(iso: string): string {
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}
