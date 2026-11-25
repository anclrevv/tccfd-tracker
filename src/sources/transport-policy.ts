// Explicitly approved legacy upstream; HTTP provides no origin authentication
// or protection against modification in transit.
export const PENGHU_HTTP_URL = "http://210.241.42.144:8080/DTS/caselist/html";

export function isAllowedPenghuHttp(sourceId: string, url: string): boolean {
  return sourceId === "penghu-fire" && url === PENGHU_HTTP_URL;
}
