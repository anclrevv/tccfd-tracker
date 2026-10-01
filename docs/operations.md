# 上線前操作與可靠性手冊

本文件描述 staging／production 維運流程。Repository 的一般測試與 CI 不會建立或變更任何 remote Cloudflare 或 Telegram 資源；所有遠端 migration、secret 與 deployment 都必須由維運者明確執行。

2026-10-02 Collector 準備架構詳見 [`../collector/README.md`](../collector/README.md)。七個 DTS 是 COLLECTOR candidate，但直到 `COLLECTOR_ENABLED=true` 且逐一加入 `COLLECTOR_SOURCE_IDS`，新程式仍保留原有 DIRECT 排程。這只是維持既有行為，並未修復 Worker 對 DTS 的抓取失敗。production 尚未部署這版，也未接通 Pi。

0009／0010 套用後的本機／未來 staging 可用 `collector_observations`（`source_id/status/fetched_at/received_at/parser_version/row_count/error_type`）、`collector_status`（heartbeat/fetch failure）、`collector_rejection_metrics` 與 `crawler_runs` 做只讀品質統計；`/health` 的 ingestion scope 顯示目標／實際 transport、`WAITING_FOR_COLLECTOR` 與最近 collector seen。完整 HTML 不落 D1。安全拒絕計數每個**已知** collector 只有一個 aggregate row；未知 ID 不建立 D1 row，也不保存 signature、nonce、payload 或 secret。遭人偽造已知 ID 時仍可能造成計數寫入放大，正式啟用前應加 Cloudflare 邊緣 rate limiting 並監測 D1 writes，不得把這些計數當成完整攻擊審計。

可信任操作者可對指定的 local／staging D1 執行只讀查詢：`SELECT collector_id, last_rejection_at, last_reason, signature_failure_count, replay_rejected_count, timestamp_rejected_count, source_unauthorized_count, body_hash_failure_count, oversized_payload_count, invalid_protocol_count, invalid_observation_count FROM collector_rejection_metrics`。不要在 public API／Dashboard 暴露此表。Staging 與停機／重送／回退演練見 [`collector-staging.md`](collector-staging.md)。

目前 production rollout 以 `INGEST_SOURCE_IDS` 與 `PUBLIC_SOURCE_IDS` 分離 ingestion/public。Shadow source 會完整保存案件、events、crawler audit、health 與 bounded quality metrics，但不進入 public API／Dashboard。`TELEGRAM_ENABLED=false` 時任何 source 都不建立通知工作；完整部署流程見 [`deployment.md`](deployment.md)。

## Source quality snapshot

`pnpm source:quality -- --remote --config wrangler.production.jsonc` 直接對指定 D1 做 read-only 聚合，輸出每個已觀察 source 的 crawler success/failure、ParserStructureError、最後成功時間、row count、duration、active/created/status/not-listed、UNKNOWN raw status 與 geocode FOUND/NOT_FOUND/FAILED。這是維運工具，不是 public API；它不會改變 `INGEST_SOURCE_IDS` 或 `PUBLIC_SOURCE_IDS`。

## Shadow scheduler rotation

Production Shadow 的八個來源使用每 5 分鐘 slot，臺中每分鐘抓取，單次最多三個 source；DTS endpoint 的 production fetch timeout 為 30 秒（本機與臺中仍可用較短的 15 秒設定），仍受 120 秒 source lease、response bytes 與單頁 bounds 限制：

| 分鐘 modulo 5 | 來源 |
|---:|---|
| 0 | `taichung-fire`, `kaohsiung-fire` |
| 1 | `taichung-fire`, `hsinchu-city-fire`, `yilan-fire` |
| 2 | `taichung-fire`, `keelung-fire`, `miaoli-fire` |
| 3 | `taichung-fire`, `yunlin-fire` |
| 4 | `taichung-fire`, `tainan-fire` |

因此每個 shadow source 至少每五分鐘有一次機會，來源失敗只影響自己的 run；只有成功且完整 listing 才會做該 source 的 missing reconciliation。宜蘭合法空清單可執行宜蘭自己的 reconciliation，fetch/parser failure 或 truncated listing 不會歸檔案件。

Cloudflare 行為以官方文件為準：[`ScheduledController.scheduledTime`](https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/) 是 Unix epoch milliseconds；[`D1Database.batch()`](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch) 依序執行且任一 statement 失敗會 rollback 整個 batch；來源數與頁數上限則是為了遵守 [Workers CPU、subrequest、connection 與 Cron wall-time limits](https://developers.cloudflare.com/workers/platform/limits/)。

## Crawler lease

`crawler_leases` 使用 source-scoped 名稱 `scheduled-crawler:<source-id>`。claim 是 D1 `INSERT ... ON CONFLICT ... WHERE expires_at <= ? RETURNING`，同一來源同一時間只有一個 owner token 成功，不同來源不互相阻擋。owner token 由 Web Crypto `crypto.randomUUID()` 產生。

- 預設 lease 為 `CRAWLER_LEASE_SECONDS=120`。
- fetch/parse 後若 lease 剩餘時間已進入集中設定的續租門檻，crawler 只允許目前 owner token 原子延長 expiry；過期或已被接管的 owner 無法續租。
- 重疊 Cron 建立 `crawler_runs.outcome=SKIPPED`、`skipped_reason=LEASE_HELD`，但不 fetch、不更新 cases/events/missing streak/outbox。
- reconciliation D1 batch 的第一個 statement 是 owner/expiry fence；若執行期間 lease 過期或被接管，整個 batch rollback。
- 正常或異常結束都在 `finally` 嘗試 release；DELETE 同時比對 lock name 與 owner token，舊 owner 無法刪除新 owner 的 lease。
- 如果 Worker 因 CPU/平台中止而來不及執行 `catch/finally`，下一個成功取得同來源 lease 的 owner 只會把該 `source_id` 先前殘留的 `RUNNING` audit rows 關閉為 `FAILED`，並標記 `error_type=AbandonedCrawlerRun`。這不會修改其他來源案件、events、missing streak 或 outbox。
- `/health` 只有在最新 `RUNNING` 尚未超過 crawler lease 時回報 `crawl_in_progress`；超過 lease 的舊紀錄改回報 `crawler_run_stalled`，避免把已停止的程序顯示成持續執行中。

lease 應長於正常 p99 crawler 時間，但不應長到故障後無法及時接管。若 staging 觀察到正常執行接近 120 秒，先調查來源延遲與 D1 statement 數，再決定是否調整。

2026-09-19 production 診斷曾觀察到連續 `AbandonedCrawlerRun`、最新成功輪次停在 18:38（Asia/Taipei），但同時 opt-in live probe 可在 1 秒內抓完 3 頁，D1 單次查詢 latency 亦低。Workers invocation errors 與未執行 catch/finally 的孤兒 row 指向平台中止；同時 `recoverAbandonedRuns` 因缺少 `(outcome, started_at)` index 累積超過一百萬 rows read。修正包含 guarded fragment parsing、crawler-run indexes、條件式 lease 續租、unchanged case 最小更新與 geocode cache 預先排除。部署後仍應以 Workers outcome/log 驗證是否還有 `exceededCpu`，不能只靠 lease 時間判斷已修復。

2026-09-22 由 Cloudflare Observability 明確觀察到一分鐘 Cron 的 `outcome=exceededCpu`（失敗樣本約 18 ms CPU），同時間 live source probe 仍可完整抓取來源頁面，排除來源不可達與 Parser Guard 失效。`1.2.2` 將 production `CRAWL_MAX_PAGES` 收斂為 3、直接以官方 `rwd-table` marker 定位案件片段、預先編譯 hot-path attribute regex，並用單次迭代取代遞迴／重複配置；本機三頁冷解析由約 18 ms 降至約 9 ms。部署後已連續成功並正常釋放 lease，但 Workers Free 的 10 ms CPU 上限仍是已知風險，必須持續以 Observability outcome 驗證。

2026-09-23 來源宣告 4 頁時，舊版因 `CRAWL_MAX_PAGES=3` 直接拋出錯誤，造成整輪前三頁也沒有寫入。`1.3.0` 改為先解析第一頁頁數，再只抓前三頁；`crawler_runs.page_count=3`、`source_page_count=4`、`listing_complete=0`。已抓到的新案件與更新照常保存，但 reconciliation 停用 `missing_streak`／`CASE_NOT_LISTED`，避免部分清單造成錯誤歸檔。這是受 CPU 上限約束的有界降級，不代表第四頁已被讀取。

## 背景地址定位

Dashboard 不直接呼叫 Nominatim。每次成功 crawler 後，scheduled handler 會把仍在進行中的公開位置 query 寫入 `geocode_cache`，並處理最多 5 筆：

- query 先經 `PUBLIC_LOCATION_PRECISION`，避免座標精度高於公開地址政策。
- 公開道路 query 回傳無結果時，會排入同一行政區 fallback；API 以 `coordinate_precision=DISTRICT` 標示，不能當成道路精確座標。
- 每次 claim 使用 Web Crypto owner token 與 30 秒 expiry；過期的 `PROCESSING` 可被下一輪接管，舊 owner 無法完成新 owner 的工作。
- 請求間隔至少 1.1 秒，具有 8 秒 timeout、64 KiB response limit 與可辨識 User-Agent/Referer；每筆 case 依 `source_id` 套用對應縣市與座標範圍，不共用臺中 viewbox。
- 成功、找不到與失敗都快取；暫時錯誤 exponential backoff，最多 4 次後標記 `FAILED`。
- enqueue 前會批次讀取既有 cache key，只對新 query 建立工作，避免每分鐘對已存在地址進行無效寫入。
- Geocoder 故障不會回滾已成功的案件 crawl，也不會把無座標案件丟棄。

Structured log `event=background_geocoding` 會輸出 queued/processed/found/notFound/retried/failed counts，不包含完整地址。

## Outbox linkage、合併與順序

- `case_events.event_key` 只作同一 D1 batch 內的穩定連結。
- `notification_outbox.case_event_id` 指向 primary event。
- `notification_outbox_events` 保存該工作涉及的全部 event IDs；payload 的 `eventIds` 提供等效 audit metadata。
- 同一案件尚未 claim 的多個 EDIT 透過唯一 `work_key=edit:<case_id>` 合併，但不刪除任何 `case_events`。
- EDIT formatter 永遠讀取 cases 最新狀態，所以實際 Telegram edit 使用最新快照。
- SEND 未成功時，EDIT 會回到 PENDING 並記錄 deferred 原因。SEND 若為 FAILED，EDIT 會等待人工處理。
- 每次 outbox claim 有獨立 owner token；成功、失敗與 case Telegram reference 更新都會核對 owner。lease 過期後可接管，舊 processor 無法覆寫新 owner 的 D1 結果。

Telegram 已收到請求、但 Worker 在持久化結果前中斷時，仍無法保證外部 exactly-once；這是 Telegram API 與 D1 之間的 failure boundary。

## FAILED outbox 人工恢復

專案刻意不提供未認證的管理 API。可信任的維運程式可使用：

```ts
import { listFailedOutbox, requeueFailedOutbox } from "./src/telegram/operations";

const failed = await listFailedOutbox(env.DB, 50);
await requeueFailedOutbox(env.DB, 123);
```

`listFailedOutbox` 只輸出 `id`、`case_id`、`action`、`attempts`、經 token redaction 的 `last_error`、`created_at`。`requeueFailedOutbox`：

1. 只接受明確指定的正整數 ID，且該 row 必須仍為 FAILED。
2. EDIT 必須已有 chat/message ID；SEND 若已有 message reference 則拒絕，以降低重複發送風險。
3. 若已有相同 active work key 則拒絕，不會蓋掉 PENDING/PROCESSING 工作。
4. 將先前 attempts/error 寫入 `notification_outbox_manual_retries`。
5. attempts 明確歸零、立即改為 PENDING，並增加 `requeued_count`。

沒有「重試全部 FAILED」操作。正式 staging 若需要命令列介面，應以有身分驗證、逐 ID 確認的維運入口包裝上述函式，而不是直接公開 HTTP endpoint。

## Structured logs 與建議告警

Scheduled handler 只輸出 JSON，不輸出完整地址或 Telegram token。Crawler log 包含 `run_id`、`parser_version`、`duration_ms`、實抓 `page_count`、官方宣告 `source_page_count`、`listing_complete`、row/EMS-subset counts、unknown status count、new/updated counts 與 `skipped_due_to_lease`；正式 reconciliation 使用實際抓到的 `row_count` 全部案類，`ems_count` 只用於診斷來源組成。Geocoding log 包含 queued/processed/found/notFound/retried/failed counts；Outbox log 包含 processed/sent/retried/failed/deferred/lease-lost counts。

建議 staging 告警條件：

- 超過 `HEALTH_MAX_CRAWL_AGE_MINUTES` 沒有成功 crawl。
- 最新非 SKIPPED crawl 為 FAILED。
- `error_type=ParserStructureError`。
- 原本持續有資料時 `row_count` 異常降為 0。
- `unknown_statuses > 0`。
- FAILED outbox > 0。
- pending outbox 持續增加，或頻繁出現 `lease_lost`。
- crawler duration 接近 lease 時間，或 `LEASE_HELD` 異常持續。
- `background_geocoding.failed > 0` 或 `geocode_cache` 的 PENDING/FAILED 持續增加。
- Cloudflare Workers invocation outcome 為 `exceededCpu`。Parser 只對受 Guard 保護的案件清單片段執行小型 strict tokenizer，不載入通用 DOM parser；若仍發生 CPU 超限，應先檢查來源 HTML 大小、結構變化與 Worker CPU 設定，不應單純延長 crawler lease。
- `listing_complete=false` 或 `/health` 出現 `source_listing_truncated`；這表示來源頁數超過本輪 CPU 保護上限，已觀察資料仍更新，但超額頁面沒有被抓取。

## Staging 前驗收

1. 執行 `pnpm install --frozen-lockfile`、`pnpm test`、`pnpm typecheck`、fresh/upgrade migration tests 與 `pnpm source:probe`。
2. 執行 `wrangler deploy --dry-run`；不得把 placeholder D1 ID 當成可部署設定。
3. 另建 staging D1，先備份，再套用 migrations；確認 migration list 與 tables/indexes。
4. 使用獨立 staging Telegram bot/channel，透過 Wrangler secrets 設定；先以人工 fixture 驗證 SEND、EDIT、retry、FAILED/requeue。
5. 設定 staging 的 `PUBLIC_LOCATION_PRECISION`，公開前完成隱私審查。
6. 觀察至少一段尖峰時間的 page/row count、動態分頁、UNKNOWN 狀態、crawler duration、outbox backlog。
7. 確認 log/alert、runbook、rollback 與值班責任後，才另行授權 production deploy。

部署前建立 remote resource、上傳 secret、套用 remote migration 與 deploy 都是外部狀態變更，必須另外明確執行；本階段不做。
