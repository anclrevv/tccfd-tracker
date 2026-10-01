# 部署準備（Telegram 暫緩）

本階段的 production baseline 會部署 Worker、Dashboard、REST API、每分鐘 Cron 與 D1 ingestion，但明確保持 `TELEGRAM_ENABLED=false`。不需要建立 Telegram Bot，也不要設定 Telegram secrets。

## 安全語意

- Telegram 停用時，crawler 仍保存 `cases`、`case_events`、`crawler_runs` 與 missing streak。
- 停用期間不建立 `notification_outbox` 工作，因此不會形成永遠無法消化的 pending backlog。
- 日後啟用時，不會自動補送所有停用期間的歷史案件。
- 已存在但從未通知的案件，開啟 Telegram 後第一次觀察到新異動時會建立 `SEND`，而不是無 message ID 的 `EDIT`。
- `TELEGRAM_ENABLED=true` 但缺少 bot token 或 channel ID 時，scheduled invocation 會明確失敗並留下安全 log。

## 1. 建立 production config

不要直接部署 repository 內含 local placeholder 的 `wrangler.jsonc`。

```bash
cp wrangler.production.example.jsonc wrangler.production.jsonc
```

`wrangler.production.jsonc` 已被 `.gitignore` 排除。將新建 production D1 回傳的 `database_id` 填入此檔；`database_name` 也必須和實際資源一致。第一階段保持：

```json
"TELEGRAM_ENABLED": "false",
"INGEST_SOURCE_IDS": "taichung-fire",
"PUBLIC_SOURCE_IDS": "taichung-fire",
"MAX_SOURCES_PER_INVOCATION": "3",
"PUBLIC_LOCATION_PRECISION": "ROAD"
```

全台架構上線不等於應同時公開所有來源。加入 `INGEST_SOURCE_IDS` 會啟動 shadow ingestion；只有加入 `PUBLIC_SOURCE_IDS` 才能讓 public API／Dashboard 看見，且必須是 ingest 子集。每次加入前必須確認該來源在 [`sources/README.md`](sources/README.md) 有 adapter/parser version、fixtures、probe 與 staging 結果。unavailable/unverified source 不能排程。

Production Shadow rollout 的設定為：

```json
"INGEST_SOURCE_IDS": "taichung-fire,keelung-fire,hsinchu-city-fire,miaoli-fire,yunlin-fire,tainan-fire,kaohsiung-fire,yilan-fire",
"PUBLIC_SOURCE_IDS": "taichung-fire",
"TELEGRAM_ENABLED": "false"
```

**Collector 準備版安全語意（2026-10-02）：**七個 DTS registry 來源是 `transport=COLLECTOR` 候選，但只有 `COLLECTOR_ENABLED=true` 且 source 明列在 `COLLECTOR_SOURCE_IDS` 時才切換。兩者未開啟時保留既有 DIRECT Cron 行為；這不表示已修復 DTS 的 Worker direct-fetch 失敗。`/health` 另顯示候選來源 `state=WAITING_FOR_COLLECTOR`、`active_transport=DIRECT`。來源切換必須逐一進行，不能只把 endpoint 打開就一次切七個。此版本仍不得在本輪部署 production。

Collector 上線程序另見 [`collector-staging.md`](collector-staging.md)：專用 staging Worker/D1、0009/0010、Pi dry-run、TNN 單來源 canary、雙密鑰輪替、停機與回退驗證。`COLLECTOR_SOURCE_IDS` 是唯一切換清單；`transport=COLLECTOR` 不會自動切換，也不提供失敗後自動 fallback。Production 必須先備份並套用 additive migrations，部署程式時仍關閉 collector，最後逐來源切換，所有 DTS 保持 SHADOW 且 Telegram 停用。

Shadow DTS endpoint 在 production 使用 `CRAWL_TIMEOUT_MS=30000`，原因是 Cloudflare egress 對部分政府 HTTPS endpoint 的連線延遲高於本機 probe；這不是無界等待，仍受 3 sources/invocation、120 秒 lease、response size 與 parser bounds 限制。

Shadow cases、events、crawler runs 與 geocode quality 會保留在 D1；public query 會以 `PUBLIC_SOURCE_IDS` 加上 request scope 的交集過濾，不能用 `source_id`、`jurisdiction` 或 case ID 繞過。

若隱私評估要求更保守，可將位置精度改為 `DISTRICT`。

## 2. 建立並遷移 D1

下列是需要登入 Cloudflare 且會改變遠端狀態的命令，只有在正式授權部署時才執行：

```bash
wrangler d1 create tcfd-tracker-production
wrangler d1 migrations apply tcfd-tracker-production --remote --config wrangler.production.jsonc
```

建立完成後，先檢查 migration 狀態與核心資料表：

```bash
wrangler d1 migrations list tcfd-tracker-production --remote --config wrangler.production.jsonc
wrangler d1 execute tcfd-tracker-production --remote --config wrangler.production.jsonc \
  --command "SELECT name FROM sqlite_master WHERE type IN ('table','index') ORDER BY name"
```

請優先使用固定的 database name 執行 migration，降低 binding 指錯資料庫的風險。

## 3. 部署前驗證

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
pnpm source:probe
cp wrangler.production.example.jsonc wrangler.production.jsonc
# 填入真正的 production D1 UUID 後：
pnpm deploy:check
```

`pnpm deploy:check` 會拒絕 placeholder D1、local database name、非預期的 ingest/public 清單、`FULL` 公開地址、Telegram 被打開、缺少每分鐘 Cron，然後才執行 production config 的 Wrangler dry-run。它不會部署。

Shadow observation 可取得每個已 ingest source 的 bounded quality snapshot（read-only）：

```bash
pnpm source:quality -- --remote --config wrangler.production.jsonc
```

## 4. 正式部署（需另行確認）

完成 D1 remote migration 與上列驗證後，才執行：

```bash
wrangler deploy --config wrangler.production.jsonc
```

部署後需驗證：

1. `/health` 在首次成功 Cron 前可能回傳 503；等一輪後應轉為 healthy。
2. `/api/v1/system/status` 有成功的 `crawler_runs`。
3. Dashboard 可載入 cases、summary 與經遮罩的位置。
4. 下一輪 Cron 後 `geocode_cache` 開始出現 FOUND/NOT_FOUND，Dashboard 地圖直接使用 API `coordinates`，瀏覽器不呼叫 Nominatim。
5. Workers Logs 出現 `crawler_run` 與 `background_geocoding`，而 notification log 是 `SKIPPED` / `disabled`。
6. D1 `notification_outbox` 維持為零；Telegram 未發出任何請求。
7. 觀察來源筆數、UNKNOWN status、ParserStructureError、Cron overlap、geocode backlog 與 D1 成長。

若維運要求不使用 Wrangler 變更 production，可在本機只執行 `wrangler deploy --dry-run --minify --outdir <temporary-directory>` 產生單一 `index.js`，再於 Cloudflare Worker 編輯器貼入並使用 Preview 驗證；這個 dry-run 不連線或部署。Production D1 migration 則在 D1 Console 逐條執行 repository 中尚未套用的 migration，並立刻查詢 `sqlite_master` 驗證 index。最後按下 Worker Deploy 與執行 production D1 DDL 都是 production 外部狀態變更，必須在操作當下確認。不要把 local `wrangler.jsonc` 的 placeholder binding 或 development vars 覆蓋到既有 production 設定。

`0004_query_optimization.sql` 與 `0005_analytics_indexes.sql` 只新增 indexes，沒有重寫或刪除資料；`0006_bounded_listing_audit.sql` 為 `crawler_runs` 新增 `source_page_count`、`listing_complete`。`0007_source_scope.sql` 為既有資料回填 `taichung-fire` / `TXG`。`0008_multi_source_runtime.sql` 新增 `crawler_runs.adapter_id`、`geocode_cache.source_id`（既有 cache 安全回填 `taichung-fire`）及 source/jurisdiction 查詢 indexes。應先套用 migration，再部署會查詢新欄位的 Worker code。

付費方案 production config 明確設 `limits.cpu_ms = 250` 與 `CRAWL_MAX_PAGES = 5`：足以涵蓋已觀察到的四頁情境，同時保留每輪固定工作量與 runaway protection。Cloudflare 方案升級不會取代應用層的 HTML size、pagination、retry 與 D1 statement bounds。

## 5. Rollback

程式版本可使用 Wrangler versions/rollback。D1 migration 不應靠部署 rollback 反向回復；套用 migration 前由 Wrangler 建立的備份與額外人工 export 應納入操作紀錄。若 crawler 行為異常，先停用 Cron 或 rollback Worker，再判斷 D1 資料修復，不要直接刪除案件歷史。

## Telegram 日後啟用

Telegram 是另一個獨立變更窗口。先建立測試 bot/channel、跑 SEND/EDIT/retry 測試，再以 Wrangler secret 設定 token 和 channel ID，最後才把 `TELEGRAM_ENABLED` 改為 `true`。不要把 token 或 channel ID 放入 config、命令列參數或 log。
