import type { CoverageValue, SourceAvailability, SourceDefinition, SourceIdentityMode, SourceTransport } from "./types";

export type { CoverageValue, SourceAvailability, SourceDefinition, SourceLifecycle, SourceTransport } from "./types";

type Seed = {
  id: string; code: string; municipality: string; displayName: string; attribution: string;
  url: string; fetchUrl?: string; allowedContentTypes?: readonly string[]; adapterId: string; enabled?: boolean; availability: SourceAvailability;
  coverage?: { fire: CoverageValue; ems: CoverageValue; rescue: CoverageValue };
  center: readonly [number, number]; zoom?: number; bounds: readonly [number, number, number, number];
  interval?: number; offset?: number; maxPages?: number; timeoutMs?: number; geocoding?: boolean; notes?: string;
  transport?: SourceTransport; collectorEligible?: boolean;
  identityMode?: SourceIdentityMode;
};

const FULL = { fire: true, ems: true, rescue: "unknown" } as const;
const NONE = { fire: false, ems: false, rescue: false } as const;
const UNKNOWN = { fire: "unknown", ems: "unknown", rescue: "unknown" } as const;

function make(seed: Seed): SourceDefinition {
  const [west, south, east, north] = seed.bounds;
  return {
    id: seed.id, jurisdictionCode: seed.code, municipality: seed.municipality,
    displayName: seed.displayName, attribution: seed.attribution, sourceUrl: seed.url,
    fetchUrl: seed.fetchUrl ?? seed.url,
    allowedContentTypes: seed.allowedContentTypes ?? ["text/html", "application/xhtml+xml"],
    enabled: seed.enabled ?? false, availability: seed.availability,
    coverage: seed.coverage ?? FULL, adapterId: seed.adapterId, identityMode: seed.identityMode ?? "TRACKED",
    collectorEligible: seed.collectorEligible ?? false, transport: seed.transport ?? "DIRECT", timeZone: "Asia/Taipei",
    lastVerified: "2026-10-01",
    ...(seed.notes ? { notes: seed.notes } : {}),
    crawl: {
      intervalMinutes: seed.interval ?? 5, offsetMinutes: seed.offset ?? 0,
      maxPages: seed.maxPages ?? 1, timeoutMs: seed.timeoutMs ?? 15_000, maxResponseBytes: 1_048_576,
    },
    map: { center: seed.center, zoom: seed.zoom ?? 10 },
    geocoding: {
      enabled: seed.geocoding ?? true, countryCode: "tw",
      viewbox: `${west},${north},${east},${south}`,
      latitudeRange: [south, north], longitudeRange: [west, east],
    },
  };
}

const SEEDS: readonly Seed[] = [
  { id: "taipei-fire", code: "TPE", municipality: "臺北市", displayName: "臺北市119即時案件資訊", attribution: "臺北市政府消防局「119即時案件資訊網」", url: "https://service119.tfd.gov.tw/service119/accCase", fetchUrl: "https://service119.tfd.gov.tw/service119/citizenCase/caseList", allowedContentTypes: ["application/json"], adapterId: "taipei-json", identityMode: "LIVE_UNRESOLVED", collectorEligible: true, enabled: true, availability: "available", center: [25.0375, 121.5637], zoom: 12, bounds: [121.42, 24.95, 121.68, 25.22], notes: "官方即時列使用通用 LIVE_UNRESOLVED 快照；不建立永久案件歷程。" },
  { id: "new-taipei-fire", code: "NWT", municipality: "新北市", displayName: "新北市消防救護資訊", attribution: "新北市政府消防局公開救援資訊", url: "https://e.ntpc.gov.tw/news-info/rescue", adapterId: "new-taipei-map", availability: "unverified", coverage: UNKNOWN, center: [25.0169, 121.4628], bounds: [121.25, 24.65, 122.03, 25.33], notes: "JavaScript 地圖應用且載入 reCAPTCHA；尚未驗證穩定公開案件 API。" },
  { id: "keelung-fire", code: "KEL", municipality: "基隆市", displayName: "基隆市119即時案件資訊", attribution: "基隆市消防局「119即時案件資訊網」", url: "https://klc-dt.klfd.klcg.gov.tw/DTS/caselist/html", adapterId: "dts", collectorEligible: true, enabled: true, availability: "limited", center: [25.1276, 121.7392], zoom: 12, bounds: [121.60, 25.03, 121.90, 25.22], offset: 2, timeoutMs: 30_000, notes: "DIRECT 輪詢有間歇成功與失敗；未來可由 operator 明確切換至 Collector。" },
  { id: "taoyuan-fire", code: "TAO", municipality: "桃園市", displayName: "桃園市消防局即時災情", attribution: "桃園市政府消防局「即時災情」", url: "https://www.tyfd.gov.tw/cht/index.php?act=caselist", allowedContentTypes: ["text/html", "application/xhtml+xml", "application/vnd.tccfd.taoyuan-snapshot+json"], adapterId: "taoyuan-html", identityMode: "LIVE_UNRESOLVED", enabled: true, collectorEligible: true, availability: "limited", coverage: { fire: true, ems: true, rescue: true }, center: [24.9937, 121.301], bounds: [120.95, 24.55, 121.52, 25.16], maxPages: 10, timeoutMs: 30_000, notes: "Only complete official multi-page listings may become snapshot-scoped live rows. Unknown empty fails closed; no permanent case identity or per-case history is inferred." },
  { id: "hsinchu-city-fire", code: "HSZ", municipality: "新竹市", displayName: "新竹市119即時案件", attribution: "新竹市消防局119即時案件", url: "https://119.hcfd.gov.tw/DTS/caselist/html", adapterId: "dts", collectorEligible: true, enabled: true, availability: "limited", center: [24.8138, 120.9675], zoom: 12, bounds: [120.82, 24.68, 121.07, 24.89], offset: 1, timeoutMs: 30_000, notes: "DTS feed 無案別欄；DIRECT 輪詢維持現況，Collector 可於未來明確切換。" },
  { id: "hsinchu-county-fire", code: "HSQ", municipality: "新竹縣", displayName: "新竹縣消防公開資訊", attribution: "新竹縣政府消防局", url: "https://fire.hsinchu.gov.tw/", adapterId: "none", availability: "unavailable", coverage: NONE, center: [24.7033, 121.1252], bounds: [120.9, 24.4, 121.48, 24.97], geocoding: false, notes: "未確認有公開逐案即時 feed。" },
  { id: "miaoli-fire", code: "MIA", municipality: "苗栗縣", displayName: "苗栗縣119即時案件", attribution: "苗栗縣政府消防局119即時案件", url: "https://119mlfire.mlfd.gov.tw/DTS/caselist/html", adapterId: "dts", collectorEligible: true, enabled: true, availability: "limited", center: [24.5602, 120.8214], bounds: [120.57, 24.27, 121.31, 24.78], offset: 2, timeoutMs: 30_000, notes: "DTS feed 無案別欄；DIRECT 輪詢維持現況，Collector 可於未來明確切換。" },
  { id: "taichung-fire", code: "TXG", municipality: "臺中市", displayName: "臺中市消防局即時災情", attribution: "臺中市政府消防局「即時災情」", url: "https://www.fire.taichung.gov.tw/caselist/index.asp?Parser=99,8,226", adapterId: "taichung-list", enabled: true, availability: "available", center: [24.1477, 120.6736], zoom: 11, bounds: [120.4, 23.8, 121.6, 24.6], interval: 1, maxPages: 5 },
  { id: "changhua-fire", code: "CHA", municipality: "彰化縣", displayName: "彰化縣消防局即時災情", attribution: "彰化縣消防局「即時災情」", url: "https://www.chfd.gov.tw/RealInfo/index.aspx?Parser=99,3,29", adapterId: "changhua-list", enabled: true, availability: "available", center: [24.0756, 120.544], bounds: [120.2, 23.77, 120.7, 24.24], notes: "七欄獨立 adapter；2026-10-02 read-only gate 未見分頁且 identity 穩定。真實空清單仍未驗證，runtime zero-row fail closed；僅能由明確 INGEST_SOURCE_IDS 啟用 Shadow。" },
  { id: "nantou-fire", code: "NAN", municipality: "南投縣", displayName: "南投縣119訊息", attribution: "南投縣政府消防局「119訊息」", url: "https://www.ntfd.gov.tw/index.php?act=caselist", adapterId: "nantou-html", enabled: true, availability: "available", center: [23.9609, 120.9719], zoom: 9, bounds: [120.55, 23.4, 121.38, 24.28], notes: "DIRECT Shadow canary：目前 HTML 為無 pagination 的完整表格；官方真實空頁尚未驗證，zero-row runtime fail closed。" },
  { id: "yunlin-fire", code: "YUN", municipality: "雲林縣", displayName: "雲林縣119即時案件", attribution: "雲林縣政府消防局119即時案件", url: "https://119.ylfire.gov.tw/DTS/caselist/html", adapterId: "dts", collectorEligible: true, enabled: true, availability: "limited", center: [23.7092, 120.4313], bounds: [120.1, 23.46, 120.7, 23.86], offset: 3, timeoutMs: 30_000 },
  { id: "chiayi-city-fire", code: "CYI", municipality: "嘉義市", displayName: "嘉義市火警案件即時災情", attribution: "嘉義市政府消防局「火警案件即時災情」", url: "https://cyfd.chiayi.gov.tw/DisasterPrevent.aspx?n=12579&sms=0", fetchUrl: "https://cyfd.chiayi.gov.tw/Common/Getfdcaselist.ashx?mode=Page", allowedContentTypes: ["text/html", "application/xhtml+xml", "text/plain"], adapterId: "chiayi-city-html", identityMode: "LIVE_UNRESOLVED", enabled: true, collectorEligible: true, availability: "limited", coverage: { fire: true, ems: false, rescue: "unknown" }, center: [23.48, 120.4491], zoom: 12, bounds: [120.34, 23.38, 120.56, 23.57], notes: "Fire-only current listing; verified official empty marker. Snapshot-scoped live rows avoid unproven permanent identity and per-case history." },
  { id: "chiayi-county-fire", code: "CYQ", municipality: "嘉義縣", displayName: "嘉義縣即時災情", attribution: "嘉義縣消防局「即時災情」", url: "https://cycfb.cyhg.gov.tw/DisasterPrevent.aspx?n=5F10482409025004&sms=ED4E0CDDC2EA92E6", adapterId: "chiayi-county-html", enabled: true, collectorEligible: true, availability: "limited", coverage: UNKNOWN, center: [23.4518, 120.2555], zoom: 9, bounds: [120.0, 23.18, 121.0, 23.67], notes: "Live rows/schema and Pi signed-ingest staging verified; zero-row remains fail-closed. Production Shadow observation is required before any public promotion." },
  { id: "tainan-fire", code: "TNN", municipality: "臺南市", displayName: "臺南市119即時案件", attribution: "臺南市政府消防局119即時案件", url: "https://119dts.tncfd.gov.tw/DTS/caselist/html", adapterId: "dts", collectorEligible: true, enabled: true, availability: "limited", center: [22.9999, 120.227], zoom: 9, bounds: [119.97, 22.8, 120.7, 23.45], offset: 4, timeoutMs: 30_000, notes: "EMS 地點只公開至行政區；顯示編號不作全域官方 ID。DIRECT 輪詢維持現況；Collector 尚未切換。" },
  { id: "kaohsiung-fire", code: "KHH", municipality: "高雄市", displayName: "高雄市119即時案件", attribution: "高雄市政府消防局119即時案件", url: "https://119dts.fdkc.gov.tw/DTS/caselist/html", adapterId: "dts", collectorEligible: true, enabled: true, availability: "limited", center: [22.6273, 120.3014], zoom: 9, bounds: [120.12, 22.44, 121.1, 23.52] },
  { id: "pingtung-fire", code: "PIF", municipality: "屏東縣", displayName: "屏東縣119消息", attribution: "屏東縣政府消防局「119消息」", url: "https://pteoc.pthg.gov.tw/News119", adapterId: "pingtung-html", availability: "available", center: [22.5519, 120.5488], zoom: 9, bounds: [120.29, 21.82, 121.03, 22.91], notes: "五欄逐案 table prototype；時間僅分鐘精度，有 identity 歧義，維持 disabled。" },
  { id: "yilan-fire", code: "ILA", municipality: "宜蘭縣", displayName: "宜蘭縣119即時案件", attribution: "宜蘭縣政府消防局119即時案件", url: "https://nfa119.e-land.gov.tw/DTS/caselist/html", adapterId: "dts", collectorEligible: true, enabled: true, availability: "limited", center: [24.7021, 121.7378], bounds: [121.25, 24.25, 122.08, 25.02], offset: 1, timeoutMs: 30_000, notes: "驗證時為合法空清單；DIRECT 輪詢維持現況，Collector 可於未來明確切換。" },
  { id: "hualien-fire", code: "HUA", municipality: "花蓮縣", displayName: "花蓮縣消防公開資訊", attribution: "花蓮縣消防局", url: "https://www.hlcfd.gov.tw/", adapterId: "none", availability: "unavailable", coverage: NONE, center: [23.9911, 121.6112], zoom: 9, bounds: [120.94, 23.0, 121.82, 24.68], geocoding: false, notes: "未確認有公開逐案即時 feed。" },
  { id: "taitung-fire", code: "TTT", municipality: "臺東縣", displayName: "臺東縣119案件分享平台", attribution: "臺東縣消防局「119案件分享平台」", url: "https://dt.ttfd.gov.tw/DTS/caselist/html", adapterId: "dts", enabled: true, collectorEligible: true, availability: "limited", coverage: { fire: true, ems: true, rescue: "unknown" }, center: [22.7554, 121.15], zoom: 9, bounds: [120.69, 21.87, 121.63, 23.48], offset: 4, timeoutMs: 30_000, notes: "官方消防局首頁直接連結的 DTS 六欄清單；2026-10-04 Mac/Pi 取得 HTTP 200。無案別欄與已證實 real-empty contract，必須先經 Collector staging 與 production Shadow。" },
  { id: "penghu-fire", code: "PEN", municipality: "澎湖縣", displayName: "澎湖縣即時災情訊息", attribution: "澎湖縣政府消防局「即時災情訊息」", url: "http://210.241.42.144:8080/DTS/caselist/html", adapterId: "dts", identityMode: "LIVE_UNRESOLVED", enabled: true, collectorEligible: true, availability: "limited", coverage: UNKNOWN, center: [23.5712, 119.5793], bounds: [119.27, 23.12, 119.78, 23.83], geocoding: false, notes: "官方來源僅提供明文 HTTP，傳輸內容無法驗證；案件身分未經確認，僅保存當次觀測，空清單尚未驗證。" },
  { id: "kinmen-fire", code: "KIN", municipality: "金門縣", displayName: "金門縣消防公開資訊", attribution: "金門縣消防局", url: "https://www.kinmen.gov.tw/", adapterId: "none", availability: "unavailable", coverage: NONE, center: [24.4368, 118.3186], zoom: 11, bounds: [118.15, 24.3, 118.53, 24.56], geocoding: false, notes: "未確認有公開逐案即時 feed。" },
  { id: "lienchiang-fire", code: "LIE", municipality: "連江縣", displayName: "連江縣消防公開資訊", attribution: "連江縣消防局", url: "https://www.matsu.gov.tw/", adapterId: "none", availability: "unavailable", coverage: NONE, center: [26.1605, 119.9517], bounds: [119.85, 25.88, 120.58, 26.42], geocoding: false, notes: "未確認有公開逐案即時 feed。" },
];

const SOURCES = SEEDS.map(make);
const BY_ID = new Map(SOURCES.map((item) => [item.id, item]));
export const DEFAULT_SOURCE_ID = "taichung-fire";

export function sourceDefinition(sourceId: string): SourceDefinition {
  const result = BY_ID.get(sourceId);
  if (!result) throw new Error(`SOURCE_ID is not registered: ${sourceId}`);
  return result;
}
export function registeredSources(): readonly SourceDefinition[] { return SOURCES; }
export function enabledSources(): readonly SourceDefinition[] { return SOURCES.filter((item) => item.enabled); }
export function sourceByJurisdiction(code: string): SourceDefinition | null {
  return SOURCES.find((item) => item.jurisdictionCode === code) ?? null;
}
