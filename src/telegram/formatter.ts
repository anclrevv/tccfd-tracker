import { sourceDefinition } from "../sources/registry";

export interface TelegramCaseView {
  sourceId?: string;
  jurisdictionCode?: string;
  acceptedAt: string;
  caseClass: string;
  caseType: string | null;
  location: string | null;
  dispatchUnits: string[];
  rawStatus: string | null;
  listingState: "ACTIVE" | "NOT_LISTED";
  updatedAt: string;
}

export function escapeTelegramHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function taipeiParts(iso: string): Record<string, string> {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

export function formatTaipeiDateTime(iso: string): string {
  const parts = taipeiParts(iso);
  return `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

export function formatTaipeiTime(iso: string): string {
  const parts = taipeiParts(iso);
  return `${parts.hour}:${parts.minute}`;
}

export function formatCaseMessage(caseView: TelegramCaseView): string {
  const source = sourceDefinition(caseView.sourceId ?? "taichung-fire");
  const units = caseView.dispatchUnits.length > 0 ? caseView.dispatchUnits.join("、") : "（未提供）";
  const listingNote = caseView.listingState === "NOT_LISTED" ? "\n\n⚪ 清單狀態\n已不在官方即時清單" : "";
  const dynamic = {
    acceptedAt: escapeTelegramHtml(formatTaipeiDateTime(caseView.acceptedAt)),
    caseClass: escapeTelegramHtml(caseView.caseClass || "未分類"),
    location: escapeTelegramHtml(caseView.location || "（未提供）"),
    caseType: escapeTelegramHtml(caseView.caseType || "（未提供）"),
    units: escapeTelegramHtml(units),
    status: escapeTelegramHtml(caseView.rawStatus || "（未提供）"),
    updatedAt: escapeTelegramHtml(formatTaipeiTime(caseView.updatedAt)),
  };
  return [
    `🚒 <b>${escapeTelegramHtml(source.municipality)}即時災情 · ${dynamic.caseClass}</b>`,
    "",
    "🕒 <b>受理時間</b>",
    dynamic.acceptedAt,
    "",
    "📍 <b>地點</b>",
    dynamic.location,
    "",
    "🏷 <b>案別</b>",
    dynamic.caseType,
    "",
    "🚒 <b>派遣</b>",
    dynamic.units,
    "",
    "🔵 <b>狀態</b>",
    dynamic.status + listingNote,
    "",
    `最後更新：${dynamic.updatedAt}`,
    `資料來源：${escapeTelegramHtml(source.attribution)}`,
    "本系統非各縣市消防局官方服務，資料可能因來源更新及輪詢機制存在時間差。",
  ].join("\n");
}
