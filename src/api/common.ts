export const API_ATTRIBUTION = {
  source: "臺中市政府消防局「即時災情」",
  source_url: "https://www.fire.taichung.gov.tw/caselist/index.asp?Parser=99,8,226",
  disclaimer: "本系統非臺中市政府消防局官方服務。資料可能因來源更新及輪詢機制存在時間差。",
  observation_note: "事件時間是系統第一次觀察到該狀態的時間，不是消防局內部狀態發生的精確時間。",
} as const;

export function jsonResponse(data: unknown, status = 200, cacheControl = "no-store"): Response {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": cacheControl,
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
