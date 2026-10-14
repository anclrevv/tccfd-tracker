# TWFET / Taiwan Fire & EMS Tracker / 全台消防救護即時資訊觀測站

TWFET（Taiwan Fire & EMS Tracker／全台消防救護即時資訊觀測站）正在擴充為「全台消防救護公開即時資訊聚合系統」：以可驗證、來源隔離的 adapters 彙整各縣市目前公開可取得的逐案資訊，保存完整觀察歷史，並提供 Dashboard 與 REST API。Repository 已具 nationwide architecture，但 deployment Stage A 仍只排程既有 `taichung-fire`，不宣稱完整涵蓋全台所有 119 案件。Telegram outbox 已完成但目前停用。

資料來源矩陣：[`docs/sources/README.md`](docs/sources/README.md)。臺中 regression baseline：[臺中市政府消防局「即時災情」](https://www.fire.taichung.gov.tw/caselist/index.asp?Parser=99,8,226)。

> 本系統非各縣市消防局官方服務。資料可能因來源更新及輪詢機制存在時間差；只呈現各來源公開範圍，不代表完整涵蓋全台所有案件。

`fd.hacandrew.net` 已有既有 Cloudflare Worker 與 production D1；repository 仍不保存 production D1 ID 或 secrets。Telegram Bot 與 secrets 暫緩。

## 實際確認的來源結構

2026-09-16 實際下載並檢查來源 HTML；2026-09-17 與 2026-09-18 再以有界 live probe 驗證。完整觀察記錄見 [`docs/source-structure.md`](docs/source-structure.md) 與 [`docs/source-probe.md`](docs/source-probe.md)。

- 案件不是 HTML `<table>`，而是 `ul.list.rwd-table`。
- `li.list_head` 內有六個標題：受理時間、案類、案別、發生地點、派遣分隊、執行狀況。
- 每筆案件是後續 `li`，內含六個 `span.list_word`。
- 地點欄另含 `.map_icon`、modal、iframe；按鈕的 `js_addr` / `js_time` 只是地圖與顯示資料。
- 未發現案件詳情 link、案件 hidden input、`data-case-id`、Google Maps case ID 或其他穩定官方案件 ID。
- 分頁是動態的：案件較少時只顯示單頁；2026-09-21 已實際確認 4 頁，官方 link 使用 `Parser=99,8,226,,,,,,,,N` 格式，而不是一般 `page=N`。
- 實際看見 `已出動`、`已到達`、`已離院`、`返隊中`、`已返隊`，也看見執行狀況為空字串的案件。
- 多個派遣分隊以逗號分隔；頁面內每筆案件重複使用相同 modal DOM `id`，parser 不依賴其唯一性。

## 架構

```mermaid
flowchart LR
  Cron --> Scheduler[Bounded Source Scheduler]
  Scheduler --> Lease[Source-scoped D1 leases]
  Lease --> Adapters[Source Adapter Registry]
  Adapters --> Guard[Per-source Parser Guard]
  Guard --> Normalize[Normalize all validated case classes]
  Normalize --> Identity[Official ID or synthetic key]
  Identity --> Reconcile[D1 reconciliation batch]
  Reconcile --> Cases[(cases)]
  Reconcile --> Events[(case_events)]
  Reconcile --> Outbox[(notification_outbox)]
  Reconcile --> Geocode[Bounded background geocoding]
  Geocode --> GeoCache[(geocode_cache)]
  Outbox --> Telegram[Telegram sendMessage / editMessageText]
  Fetch --> Runs[(crawler_runs)]
  API[REST API] --> Cases
  API --> Events
  API --> Runs
  API --> Outbox
  Dashboard[Dashboard + Map] --> API
```

模組責任：

- `src/sources/`：22 縣市 registry、availability/coverage、deterministic scheduler、adapter registry 與 DTS family。
- `transport` 是目前實際 transport；`collectorEligible=true` 只表示未來允許人工切換。只有 `COLLECTOR_ENABLED=true` 且明列於 `COLLECTOR_SOURCE_IDS` 時，來源才停止 DIRECT Cron 並接受簽署 observation。未切換的 DTS 維持 DIRECT，health 顯示 `DIRECT_ACTIVE`；這不是 direct-fetch 故障已修復。見 [`collector/README.md`](collector/README.md)。
- `src/crawler/`：有界下載、臺中 parser、source-aware 正規化、identity 與單來源 crawler orchestration。
- `src/cases/`：observed events 與 D1 reconciliation；沒有 enforced workflow state machine。
- `src/telegram/`：HTML-safe formatter、Bot API client、可恢復 lease、SEND/EDIT 與 bounded retry。
- `src/api/`：cases、events、stats、system status、health 與公開地點精度。
- `src/dashboard/`：同源 HTML/CSS/JavaScript Dashboard 與安全標頭。
- `src/geocoding/`：Cron 背景定位、D1 cache、claim lease、bounded retry 與公開精度 query。
- `src/config.ts`：`INGEST_SOURCE_IDS`／`PUBLIC_SOURCE_IDS`、單輪來源上限與所有可調整限制的集中入口。兩個清單都必須明確設定；PUBLIC 必須是 INGEST 子集。

Non-DTS 本輪實測與 adapter prototype 見 [`docs/source-discovery/`](docs/source-discovery/)；彰化、屏東 parser 仍 fail closed，尚未加入 runtime ingest allowlist。

### Source lifecycle（Shadow rollout）

- `DISABLED`：不抓取、不公開。
- `SHADOW`：抓取、解析、正規化、identity、D1 reconciliation、health 與 quality metrics 都執行，但不進入 public API／Dashboard，也不因狀態自動送 Telegram。
- `PUBLIC`：抓取且可由 public API／Dashboard 使用。

`INGEST_SOURCE_IDS` 控制 ingestion，`PUBLIC_SOURCE_IDS` 控制公開範圍，後者必須是前者子集；`TELEGRAM_ENABLED` 是獨立開關。未列入清單的 registry source 不會因 probe 成功而自動啟用。

刻意未加入 Durable Objects、R2、Queues、React、認證或 AI。地址定位只使用既有 Cron、D1 與受限的 Nominatim 查詢。

## Dashboard

開啟 `/` 或 `/dashboard` 可使用圖形化介面：

- 首屏以約 58/42 的 Live Map 與 Live Feed 為核心；Mobile 保留 250–270px 地圖並將案件改為 cards，且保留即時總覽、進階分析、歷史統計與完整系統狀態入口。
- 首頁、歷史與分析頁提供「全台／單一已啟用縣市」範圍選擇；全台案件顯示 municipality badge，地圖使用全台或來源 map 設定。
- 今日案件、即時案件（官方列表可見且未觀察為已返隊）、今日出勤最多分隊與案件最多行政區。
- 首頁只顯示 `ACTIVE` 即時案件；歸檔與今日完整案件統一由 `/history` 查詢，不混入 Live Feed。
- 快速狀態 chips、搜尋與案類／行政區／案別／分隊／狀態下拉選單都在 client 端篩選同一份資料，不重複查詢 D1。
- 每 60 秒以後端 case id 比對新舊 snapshot；資料相同時不重建列表、不重畫地圖，也不觸發動畫。
- 新案件、狀態／派遣更新、離開即時列表與重新出現，各自使用不同強度的局部 motion。初次載入與長時間離開分頁後的恢復只建立 baseline，避免動畫風暴。
- 案件與地圖 marker 可透過 hover、keyboard focus 與 click 互相 highlight；新案件只會進行一次短暫聚焦並回到可看見全部進行中案件的預設範圍，使用者操作地圖會立刻取消自動鏡頭。
- 案件詳情使用既有 `/api/v1/cases/:id/events` 顯示 timeline，並清楚標示為「系統觀察時間」。
- 支援 `prefers-reduced-motion`：保留 NEW／更新文字提示，但停用 ripple、FLIP 與大幅位移。
- 行政區與案類分布圖；歷史頁另保留案別與狀態分布。
- `/analytics` 提供最近 7／30／90 天的每日、時段、星期、行政區、案類、案別、分隊、狀態、事件與來源品質分析。
- 進行中案件以背景預先定位的座標顯示在 OpenStreetMap；道路查詢無結果時改用有明確精度標示的行政區約略位置，仍在定位中的案件完整保留於 Live Feed。
- 每 60 秒自動更新；頁面不可見時暫停自動輪詢，離開超過 2 分鐘後回到頁面會先靜默同步最新 baseline。

開啟 `/history` 可按 Asia/Taipei 日期檢視一整天的案件、歸檔數、分隊／行政區排行、案件類型與狀態分布。這是保留資料的查詢視圖，不會從 D1 刪除或搬移案件。

消防局沒有提供座標，地圖不是精確座標資料。Cron 只會把 API 依 `PUBLIC_LOCATION_PRECISION` 公開後的地址送交 Nominatim，並將結果快取在 D1；開啟網頁不會觸發外部地址定位。詳細安全與隱私說明見 [`docs/dashboard.md`](docs/dashboard.md)。

## 本機需求與啟動

- Node.js 24 以上
- pnpm 11
- Wrangler 4

```bash
pnpm install
pnpm db:migrate:local
pnpm test
pnpm typecheck
pnpm dev
```

`pnpm dev` 使用 local bindings 並帶入已安裝 Wrangler 4.132.0 的 `--test-scheduled`；該 CLI 目前提示以 `/__scheduled` 觸發。Cloudflare 通用本機 Cron 文件另記載 `/cdn-cgi/local/scheduled`，實際操作時應以當前 Wrangler 啟動訊息為準。兩者都只供本機測試，不應當成 production API。

## D1 migration

`wrangler.jsonc` 的 D1 binding 名稱是 `DB`，database name 是 `tcfd-tracker-local`。`database_id` 目前是明確標示的 local-only placeholder，不是 production D1 ID。

```bash
pnpm db:migrate:local
pnpm db:query:local
```

Migration 建立：

| Table | 用途 |
|---|---|
| `cases` | 案件目前觀察值、listing state、missing streak、Telegram message reference |
| `case_events` | 不可丟棄的觀察事件歷史、raw snapshot 與 batch linkage key |
| `notification_outbox` | 與案件異動同一 D1 batch 建立的 SEND/EDIT 工作 |
| `notification_outbox_events` | coalesced outbox 工作與全部觸發 events 的 audit linkage |
| `notification_outbox_manual_retries` | 指定 FAILED 工作的人工重排紀錄 |
| `crawler_runs` | 每次來源請求、SKIPPED/成功/失敗、筆數與錯誤摘要 |
| `crawler_leases` | Cron 重疊防護與 owner/expiry fencing |
| `collector_nonces` | Collector request replay protection（TTL 清理） |
| `collector_observations` | 原始 observation hash、來源、parser version 與處理結果；不存完整 HTML |
| `collector_status` | Collector heartbeat 與 fetch failure（不進 reconciliation） |
| `collector_rejection_metrics` | 每個已知 collector 固定一列的安全拒絕彙總（0010） |
| `geocode_cache` | 背景地址定位結果、claim lease、attempts 與 bounded retry |

Indexes：

- `cases(source_key)` 由 `UNIQUE` constraint 保證。
- `cases(accepted_at DESC)`。
- `cases(normalized_status)`。
- `cases(district, accepted_at DESC)`。
- `cases(listing_state, accepted_at DESC)`。
- `case_events(case_id, observed_at DESC)`。
- `case_events(observed_at, event_type)`，供有界期間事件分析。
- `notification_outbox(status, next_attempt_at, id)`。
- `notification_outbox(case_id, status, id)`、唯一 active `work_key`。
- `notification_outbox_events(case_event_id, outbox_id)`。
- `crawler_runs(started_at DESC)`。
- `crawler_runs(outcome, started_at)`，供過期 `RUNNING` 稽核紀錄回收，不再每分鐘掃描整張表。
- `crawler_runs(success, id DESC)`，供 health 查詢最近成功輪次。
- `cases(listing_state, normalized_status, accepted_at DESC)`，供目前出勤與清單查詢。
- `cases(source_case_id, accepted_at, case_class, case_type)`，供 synthetic 地址修正候選查詢。
- `geocode_cache(status, next_attempt_at, lease_expires_at, updated_at)`。
- `cases(source_id, listing_state, accepted_at DESC)`、`crawler_runs(source_id, success, id DESC)`，供未來多縣市來源隔離。

## Case identity

Parser 會先尋找明確的官方 case ID 來源：row `data-case-id`、已知名稱的 hidden input、或案件 link 的明確 case-id query parameter。當前頁面沒有找到這類值。

沒有官方 ID 時使用：

```text
synthetic:SHA-256(
  accepted_at + "|" +
  case_class + "|" +
  case_type + "|" +
  location_normalized
)
```

狀態與派遣分隊不參與 identity，因此兩者更新不會建立新案件。新 synthetic case 的 `id` 直接重用 source key 中 SHA-256 digest 的前 128 bits，避免同一筆資料重複執行第二次雜湊；既有資料仍以 unique `source_key` 找回並保留原 `id`，不需 migration。Location 參與 synthetic key；若地址被官方修正，reconciliation 會以 `accepted_at + case_class + case_type` 尋找唯一候選並更新原案件的 source key、建立 `LOCATION_CHANGED`。若候選不唯一，不會猜測合併，而會建立新案件並留下 `IDENTITY_AMBIGUITY` event。這仍無法完全排除同秒、同案類、同案別案件造成的來源歧義，是已知風險。

## Normalization

- 來源時間視為 `Asia/Taipei`，D1 保存 UTC ISO 8601。
- `location_raw` 保存來源文字；`location_normalized` 只做 Unicode NFKC、空白收斂與依 SourceDefinition municipality context 的安全前綴處理，不移除路、段、巷、弄或門牌數字。鄉鎮市區 extraction 依來源縣市判讀 `區／鄉／鎮／市`，不以全域寬鬆 regex 猜測。
- 派遣分隊在程式內是 `string[]`，D1 第一版存 JSON TEXT，保留原順序並去除完全重複項。
- `raw_status` 永遠保留來源字串；未知或空狀態正規化為 `UNKNOWN`。

狀態 enum：`DISPATCHED`、`ARRIVED_SCENE`、`TRANSPORTING`、`LEFT_HOSPITAL`、`RETURNING`、`RETURNED`、`UNKNOWN`。

狀態 mapping 不是狀態機。像 `ARRIVED_SCENE → DISPATCHED` 的觀察倒退仍會保存，絕不因推測流程順序而拒絕官方資料。

## Observed state 不等於實際事件時間

`case_events.observed_at` 表示「本系統在輪詢時第一次看到這個值的時間」，不是消防局內部真正變更狀態的精確時間。沒有觀察到 `送醫中` 就不會推論送醫起訖；之後看見 `已離院` 也不會反推精確送醫時間。

案件從清單消失時只累加 `missing_streak`。連續成功且完整的 crawl 達 `MISSING_THRESHOLD` 後，才改成 `listing_state = NOT_LISTED` 並建立 `CASE_NOT_LISTED`。不會把消失推論為 `RETURNED`，也不會設定 `completed_at`；只有實際觀察到 `已返隊` 才設定完成時間。

## Parser Guard

Parser version 改為逐 adapter 記錄，例如臺中 `taichung-list@1.3.0`、已驗證 DTS family `dts@1.0.0`。臺中 adapter 會先用官方清單的 `rwd-table` 結構標記定位唯一且受 Guard 保護的案件片段，再用小型 strict tokenizer 處理該片段；不把通用 DOM parser 打進 production bundle。Tokenizer 要求 tag 正確閉合，並保留 header/row 結構驗證、HTML entity 解碼、排除 map/modal 內容與官方 ID 探測。常用 attribute patterns 於 isolate 啟動時預先編譯，文字與 descendant traversal 採單次迭代，降低每分鐘排程的 CPU 成本。分頁只掃描案件清單後方最多 32 KiB 的 bounded region；同時支援一般 page query 與已實際確認的消防局 `Parser=99,8,226,,,,,,,,N` 格式，只追蹤同 origin、同 path、同 filter 的已觀察連結。每個 DTS 來源另有精確欄位 schema Guard，不因同屬 DTS family 就放寬驗證。付費方案 production 的臺中 `CRAWL_MAX_PAGES` 提升為 5，仍是固定上限；Worker 另設 250ms CPU safety ceiling。

每個實際抓取頁必須恰有一個 `ul.list.rwd-table`，且 header 必須依序完整符合六個欄位；每個案件 row 也必須有六個直接欄位。結構遺失、header 改名、row 欄數改變、HTML 過大、非 HTML content type、超時、HTTP 非 2xx，或在允許抓取的 bounded prefix 內缺頁／出現不安全連結都會 throw。

失敗時：

1. `crawler_runs.success = 0` 並保存安全的錯誤摘要。
2. 不呼叫 reconciliation。
3. 不累加任何案件的 `missing_streak`。
4. 不把案件標成 `NOT_LISTED`。

只有「header 結構完整、案件 row 真的是零筆」才會接受空清單。Fetcher 先解析第一頁的官方分頁，再只抓 `min(官方頁數, CRAWL_MAX_PAGES)`；若官方頁數超過上限，該輪標記為 `listing_complete=false`，仍保存已觀察頁面的新案件與欄位變更，但絕不累加未出現案件的 `missing_streak`，也不建立 `CASE_NOT_LISTED`。`crawler_runs` 同時保存實抓 `page_count` 與官方宣告的 `source_page_count`，`/health` 以 `source_listing_truncated` 提醒資料不完整。這避免四頁以上直接令 ingestion 停止，也把每分鐘 fetch、parse 與 D1 工作量限制在固定上限。

## Telegram

目前 deployment baseline 設為 `TELEGRAM_ENABLED=false`。停用時案件與 events 照常保存，但不建立 outbox 工作，也不需要 Telegram secrets。日後啟用時不會自動補送全部歷史案件；既有未通知案件第一次出現新異動時會先 `SEND`。

本機 secrets 放在 `.dev.vars`，不要 commit。可從 `.dev.vars.example` 複製：

```dotenv
TELEGRAM_BOT_TOKEN=...
TELEGRAM_CHANNEL_ID=...
```

未來 production 設定應使用互動式 Wrangler secret command，不要把 token 放進 command arguments、`wrangler.jsonc` 或 log：

```bash
wrangler secret put TELEGRAM_BOT_TOKEN
wrangler secret put TELEGRAM_CHANNEL_ID
```

流程：

- 新案件在同一 D1 batch 建立 case、`CASE_CREATED` 與 outbox `SEND`。
- SEND 成功後保存 `telegram_chat_id`、`telegram_message_id`。
- 後續狀態、分隊、地址、消失或重新出現建立 outbox `EDIT`，用 `editMessageText` 更新原訊息。
- Outbox 以條件式 claim 與 60 秒 lease 避免永久卡在 `PROCESSING`。
- 每次 claim 使用 Web Crypto owner token；舊 processor 的 D1 completion 會被 fencing 拒絕。
- 尚未處理的同案件 EDIT 會合併成一個 Telegram 工作，但全部 case events 與 event linkage 都保留。
- SEND 永遠先於 EDIT；SEND retry/FAILED 期間 EDIT 安全等待，不會永久變成 PROCESSING。
- 失敗以 30 秒為基底做 exponential backoff，最多 30 分鐘；達 `TELEGRAM_MAX_ATTEMPTS` 後成為 `FAILED`。
- Telegram 失敗不回滾案件與事件資料。
- 動態來源文字一律 escape `&`、`<`、`>` 後才放進 Telegram HTML。
- `TELEGRAM_UPDATE_MODE=edit_only` 是 v1 唯一實作模式；`important_events`、`all_events` 已保留在型別與 config validation 中，但 v1 設定它們會明確失敗，不會悄悄使用錯誤語意。

## REST API

| Endpoint | 說明 |
|---|---|
| `GET /api/v1/cases` | 案件清單；query 增加 `source_id`、`jurisdiction`，另支援 `status`、`district`、`type`、`listing_state`、Asia/Taipei `date`、`limit`、cursor |
| `GET /api/v1/cases/:id` | 案件目前觀察值 |
| `GET /api/v1/cases/:id/events` | 事件歷史，依觀察時間排序，第一版最多 500 筆 |
| `GET /api/v1/stats/summary` | 今日總數、即時數與來源範圍統計；支援 `source_id`／`jurisdiction` |
| `GET /api/v1/stats/daily?date=YYYY-MM-DD` | 指定 Asia/Taipei 日期的完整每日統計與歸檔數 |
| `GET /api/v1/stats/analytics?days=7\|30\|90` | 有界期間趨勢、時段、分布、事件及來源可靠性分析 |
| `GET /api/v1/system/status` | 最新 crawler run、最近成功 run、outbox counts |
| `GET /api/v1/meta`、`GET /api/v1/sources` | registry、enabled、availability、coverage、adapter、map 與 last verified |
| `GET /health` | aggregate 與 per-source freshness、最近 crawl、parser version、outbox/geocoding |

案件回應包含可用時的 `coordinates` 與 `coordinate_precision`；座標來自背景 best-effort 定位，不是官方座標。道路搜尋無結果時可能回傳 `coordinate_precision = DISTRICT` 的行政區約略位置。即時案件 cache 10 秒，summary cache 30 秒；health/system status 不 cache。所有 SQL 值都用 D1 bind parameter，API 不回傳 stack trace。

Summary 定義：`today_total`、`returned`、`by_type`、`by_district`、`top_dispatch_unit` 與 `top_district` 以 Asia/Taipei 當日受理案件計算；`current_dispatch` 是目前 `listing_state = ACTIVE` 且狀態不是 `RETURNED` 的總數。歷史日期與進階分析都採 UTC half-open range 查詢，避免把跨日案件算到錯誤日期。進階分析只允許 7／30／90 天，分隊數字是公開列表派遣觀察量，不代表實際人力負荷或勤務工時。

每個資料 API 都包含來源 attribution、非官方聲明與 observed-time 說明。

## Privacy / public location precision

D1 始終保留 `location_raw` 供稽核，但 API 只輸出單一 `location` 欄位，受 `PUBLIC_LOCATION_PRECISION` 控制：

- `FULL`：來源完整地點。
- `ROAD`：盡可能保留行政區與道路/街/段，移除後續巷弄門牌；無法安全辨識時降為行政區。
- `DISTRICT`：只輸出行政區。

正式公開 API 前應重新檢查預設值；公開服務不建議在未完成隱私評估前使用 `FULL`。

## 集中設定

非 secret 設定在 `wrangler.jsonc`，解析與 bounds validation 在 `src/config.ts`：

- `INGEST_SOURCE_IDS`（comma-separated server-side ingestion allowlist）
- `PUBLIC_SOURCE_IDS`（comma-separated public subset of the ingest allowlist）
- `MAX_SOURCES_PER_INVOCATION`
- `CRAWL_MAX_PAGES`
- `CRAWL_TIMEOUT_MS`
- `CRAWL_MAX_HTML_BYTES`
- `MISSING_THRESHOLD`
- `TELEGRAM_ENABLED`
- `TELEGRAM_UPDATE_MODE`
- `TELEGRAM_MAX_ATTEMPTS`
- `PUBLIC_LOCATION_PRECISION`
- `HEALTH_MAX_CRAWL_AGE_MINUTES`
- `CRAWLER_LEASE_SECONDS`

## 全台擴充狀態

目前 production 可先維持只有臺中公開；Shadow rollout 可把已驗證 DTS source 加入 ingestion，但仍維持 `PUBLIC_SOURCE_IDS=taichung-fire`。程式已加入 22 縣市 registry、source scheduler、source-scoped lease、`source_id`／`jurisdiction_code` 隔離、namespaced identity、DTS adapter family、來源式 geocoding、全台 API scope、aggregate health 與 Dashboard selector。詳細清單見 [`docs/nationwide-expansion.md`](docs/nationwide-expansion.md) 與 [`docs/sources/README.md`](docs/sources/README.md)。

Cron 是 `* * * * *`，即每分鐘一次。Cloudflare Cron 使用 UTC，但此排程沒有時區相依。

同一個 scheduled invocation 先抓取、驗證並 reconcile 消防局資料，再處理最多 5 個尚未定位的公開地址。道路 query 明確找不到時會排入 bounded 行政區 fallback；已快取的道路或行政區 query 都不會重複查詢。Crawler 只在接近 lease expiry 時以 owner token 原子續租；背景定位先排除已快取 query，不再每分鐘對相同地址重送 `INSERT OR IGNORE`。Crawler 與背景定位都不依賴 Dashboard 是否開啟；Dashboard 的「重新載入」只讀取已保存結果。

## 測試

一般測試完全使用精簡 fixtures，不依賴消防局線上網站。Vitest plugin 在 workerd/Miniflare 內提供真實 local D1 binding，每個 integration test 先 reset 並套用正式 migration。

```bash
pnpm test
pnpm typecheck
```

Opt-in live source guard test 不屬於一般 `pnpm test`：

```bash
pnpm test:live-source
# 或輸出完整結構化報告
SOURCE_ID=taichung-fire pnpm source:probe
SOURCE_ID=all pnpm source:probe
```

涵蓋 parser、normalization、identity、config、D1 reconciliation、crawler fail-closed/overlap/fencing、背景 geocoding/retry/cache、event linkage、EDIT coalescing、Telegram SEND/EDIT/retry/escaping、FAILED 人工恢復、fresh/upgrade migrations、REST API、daily/period analytics、health 與 location privacy。

維運、structured logs、FAILED recovery 與 staging 驗收詳見 [`docs/operations.md`](docs/operations.md)。

Production config、D1 migration、dry-run、部署後 smoke test 與 rollback 步驟見 [`docs/deployment.md`](docs/deployment.md)。

## GitHub 與公開協作

- GitHub Actions 會在 push 與 pull request 執行 frozen dependency install、完整自動測試、TypeScript/Wrangler typecheck 與 Worker dry-run；不接觸 live source、Telegram 或 remote Cloudflare resource。
- [`CONTRIBUTING.md`](CONTRIBUTING.md) 說明 migration、測試、Parser Guard 與隱私要求。
- [`SECURITY.md`](SECURITY.md) 說明私下回報安全問題與不得公開的資料類型。
- `wrangler.production.jsonc`、`.dev.vars`、`node_modules`、`.wrangler`、log 與 macOS metadata 均由 `.gitignore` 排除。

本 repository 採用 [MIT License](LICENSE) 授權。

## 正式部署前 checklist

- [ ] 建立獨立 production D1，替換 placeholder database ID。
- [ ] 在 production D1 套用 migrations 並驗證 indexes。
- [x] Telegram 明確設為停用，不要求 Bot、channel 或 secrets；啟用留待獨立變更窗口。
- [ ] 將 `PUBLIC_LOCATION_PRECISION` 改為通過隱私審查的值。
- [ ] 執行 `pnpm check` 與 opt-in live source test。
- [ ] 確認來源網站允許預定輪詢頻率，持續維持有辨識度且克制的 User-Agent。
- [ ] 設定 Workers logs/traces sampling、outbox FAILED 與 stale crawler alerts。
- [ ] 依 `docs/operations.md` 驗證 crawler lease、EDIT coalescing、指定 ID FAILED requeue 與 staging rollback。
- [ ] 先以較低風險環境觀察 parser、D1 成長與 Telegram API rate limits。
- [ ] 對公開 API 補上正式 abuse/rate-limit policy；第一階段刻意沒有 authentication。
- [ ] 審查 `__scheduled` 本機測試入口在實際部署設定中的暴露行為。
- [x] 已選定 MIT License 並新增 `LICENSE`。

## 已知限制與風險

- 來源沒有官方 case ID；synthetic identity 無法從資訊不足的來源消除所有碰撞或修正歧義。
- 來源通常每頁最多約 10 筆並會動態出現分頁；Crawler 每輪最多抓取 `CRAWL_MAX_PAGES`。當來源宣告更多頁時，超過上限的頁面不會在該輪被觀察，因此系統既不能保證捕捉其中案件，也不會據此推論既有案件已離開列表。即使抓完整個來源，案件仍可能在兩次一分鐘輪詢間出現並消失，系統無法還原未曾觀察到的案件。
- 地址、案別或受理時間若被官方修正，可能影響 synthetic identity；地址有唯一候選修正策略，其他 identity 欄位仍可能形成新案件。
- Nominatim 是 best-effort 外部定位服務；道路找不到時只顯示明確標示的行政區約略位置，若連行政區也無法定位，案件仍保存但地圖可能只有部分標記。D1 cache、每輪上限與至少 1.1 秒間隔避免把訪客數轉化成外部查詢量。
- 狀態 vocabulary 可隨時新增；未知值會保存但顯示為 `UNKNOWN`，需透過 events/監控補充 mapping。
- Telegram API 成功但 Worker 在保存 message ID 前中斷時，Telegram 本身沒有本專案可用的 exactly-once idempotency key，極端情況可能重複 SEND。
- D1 batch 將本輪 cases/events/outbox/crawler success update 放在同一 transaction，且首 statement 驗證 crawler lease；仍無法把外部 Telegram API 納入相同 transaction。
