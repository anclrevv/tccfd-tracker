# Collector 非正式環境與回退演練

本文件同時記錄已完成的**非 production staging mock 演練**與尚未執行的 Pi 真機程序。Raspberry Pi 尚未連線。正式 `tcfd-tracker`、`tcfd-tracker-production`、`fd.hacandrew.net` 不在此程序的目標內。先用 `pnpm collector:staging:dry-run` 驗證隔離 config；所有 remote 命令執行前，須核對帳號、config 及 database ID，不能複製 production UUID。

## 隔離目標

- Worker：`tcfd-tracker-collector-staging`；僅 workers.dev，沒有自訂 domain、route 或 Cron。
- D1：`tcfd-tracker-collector-staging`，與 production 完全不同。
- `ENVIRONMENT=collector-staging`、`INGEST_SOURCE_IDS=tainan-fire`、`PUBLIC_SOURCE_IDS=none`、`COLLECTOR_ENABLED=true`、`COLLECTOR_SOURCE_IDS=tainan-fire`、`TELEGRAM_ENABLED=false`。
- Collector endpoint 仍是有 HMAC 的 `/internal/collector/v1/observations`、`/status`；其餘 Dashboard、health、API 一律 404。營運資訊由可信任操作者讀 staging D1，不建立無認證 admin API。
- 獨立 staging `COLLECTOR_CREDENTIALS` secret binding，只允許 TNN。此密鑰不得沿用未來 production secret，也不得 commit、寫進 JSONC 或日誌。

## 建置／dry-run 順序（remote 需另確認帳號）

1. `cp wrangler.collector-staging.example.jsonc wrangler.collector-staging.jsonc`。該檔已 gitignore；檢查它不含任何 production ID。建立專用 D1：`pnpm exec wrangler d1 create tcfd-tracker-collector-staging`，把回傳 UUID 填入**此 staging config**。不要改 production config。
2. `node scripts/check-collector-staging-config.mjs wrangler.collector-staging.jsonc` 必須通過。以此 config 對 staging D1 跑 `pnpm exec wrangler d1 migrations apply tcfd-tracker-collector-staging --remote --config wrangler.collector-staging.jsonc`，確認 0001–0010；若有不預期 migration state，停下。
3. 只為 staging 建立 256-bit 以上隨機 HMAC secret；Worker secret binding `COLLECTOR_CREDENTIALS` JSON 形狀為 `{"pi5-staging":{"secret":"<hex>","allowed_sources":["tainan-fire"]}}`。使用互動式 `pnpm exec wrangler secret put COLLECTOR_CREDENTIALS --config wrangler.collector-staging.jsonc`，不可在命令參數或 repo 輸出值。將同一密鑰僅放入 Pi 的受限 EnvironmentFile。
4. `pnpm exec wrangler deploy --config wrangler.collector-staging.jsonc --dry-run` 後，再明確批准 `pnpm exec wrangler deploy --config wrangler.collector-staging.jsonc`。記錄 staging version ID。GET `/`、`/api/v1/cases` 應為 404；無簽章 POST 應為 401；不得有 production route/Cron。

### 已完成的 staging mock 演練（2026-10-02）

已建立獨立 `tcfd-tracker-collector-staging` Worker 與同名 D1，套用 0001–0010；沒有 Cron、production route 或 custom domain。`STAGING_BASE_URL=https://tcfd-tracker-collector-staging.andrewchen815.workers.dev pnpm collector:staging:smoke` 會先嚴格核對 staging config 與 URL、拒絕覆寫既有 staging credential，然後只在記憶體產生臨時 256-bit 密鑰，以 Wrangler secret binding 暫時安裝、使用匿名化 DTS fixture 驗證、最後刪除 binding。密鑰不輸出、不寫入 repository。**這不是 Pi 真機或真實來源 POST。**

遠端驗證結果：首頁/API 404、未簽 POST 401；TNN 首筆 signed observation 寫入 staging D1，同份不同 nonce 重送回 `already_processed`；較舊 snapshot 409；malformed HTML 422；`FETCH_FAILURE` 不 reconciliation；三份合法空頁成功並在缺席門檻後標為 `NOT_LISTED`。演練後讀取 staging D1：1 case、2 events、6 completed observations、1 failed parser observation、0 outbox；staging `COLLECTOR_CREDENTIALS` 已刪除。**D1 中包含匿名 fixture 案件；未來真機品質觀察須使用新隔離 D1 或明確排除該筆，不能誤當真實來源數據。**

也已在 staging 演練 `COLLECTOR_ENABLED=false` 與空 `COLLECTOR_SOURCE_IDS` 的快速關閉：endpoint 回 404；恢復 TNN-only config 後，因 credential 已刪除，未簽 POST 回 401。Production 沒有進行任何相同步驟。密鑰版本寫入後有短暫傳播時間，smoke 腳本只對 401 作最多 10 次、每 2 秒的有界等待，不重新抓來源。

## Pi 真機前置與七來源 dry-run

Node 24、非 root user、NTP 同步。將 repo 安裝於 Pi 可讀目錄，`pnpm install --frozen-lockfile`；不要把 Cloudflare API Token 放 Pi。先只配置 `SOURCE_IDS`（可無 secret）執行：

```bash
pnpm collector:doctor -- --all
pnpm collector -- --source tainan-fire --dry-run
pnpm collector -- --all --dry-run
```

`--all --dry-run` 以 KEL、HSZ、MIA、YUN、TNN、KHH、ILA 順序錯開 0／8／16／24／32／40／48 秒，最多兩個同時請求；每個來源最多 30 秒。輸出只有來源、HTTP status、耗時、content type、body bytes、SHA-256，不輸出 HTML。逐筆核對 200、同源 HTTPS final URL、已知內容類型、合理大小及無 redirect 異常。**這只能證明網路取得，不能證明合法案件或合法空清單；後者仍由 Worker Parser Guard 決定。** 此步不 POST、不寫 D1。

## 單來源 TNN signed staging 演練

先 `SOURCE_IDS=tainan-fire`、`INGEST_BASE_URL=<專用 staging workers.dev URL>`、`COLLECTOR_ID=pi5-staging`、`COLLECTOR_SECRET=<僅 staging 使用的 hex>`；用 `pnpm collector:doctor -- --source tainan-fire` 確認時鐘／DNS／HTTPS，再手動 `pnpm collector -- --source tainan-fire` 傳一份目前 snapshot。查看 staging D1 的 `collector_observations`、`crawler_runs`、`cases`、`case_events`、`collector_status`；不得出現 PUBLIC 或 Telegram outbox 工作。

同份 observation 的**真正重送**應重用原 `fetched_at` 與 body hash（重新 GET 不算同份），預期 `already_processed`，cases/events 不增。以較舊已簽 observation 重送，預期 `OUT_OF_ORDER_OBSERVATION`，狀態與 missing streak 不變。以 malformed/login/WAF HTML 組成簽署觀察，預期 Parser Guard failure，不能當 valid empty；以現有 DTS valid-empty fixture 簽署，才可測 missing threshold。先在 local Worker/D1 完成上述測試，再用 staging 獨立資料庫演練，不要把假案件送 production。

停止 Pi timer 至少兩個預定週期，staging `cases.missing_streak`、`listing_state` 與 NOT_LISTED event 數應不變；`collector_status` 最後 seen 不更新，來源 health 應能標示 stale/offline。完成 TNN 全套 gate 後才逐一加入 KEL、HSZ、MIA、YUN、KHH、ILA，每次先改**staging** allowlist／config 並重做 guard、identity、health 與 D1 檢查，切勿一次全開。

## 密鑰輪替

Worker secret binding `COLLECTOR_CREDENTIALS` 中每個已知 ID 接受 `secret` 與可選 `next_secret`；兩者只存在 secret binding，不寫 D1。先以互動式 secret 更新加入 `next_secret`，確認舊密鑰仍可用；在 Pi 受限 EnvironmentFile 換成 next，確認 signed staging 請求成功；最後把 next 提升為唯一 `secret`、刪掉舊值，驗證舊簽章 401。每次修改 binding 都要核對只指向 staging Worker。未知 ID 不產生 D1 拒絕列；已知 ID 的拒絕只累加固定八個安全計數，不保存 payload 或 signature。

## Production rollout（**本輪不執行**）

1. 備份／export production D1，確認 migration state，套用 0009、0010；保留既有 cases/events。
2. 先部署程式但保持 `COLLECTOR_ENABLED=false`、`COLLECTOR_SOURCE_IDS=` 空；既有 DIRECT 排程保持，確認臺中 PUBLIC 與 shadow isolation 未退化。
3. 為 production 另建獨立 collector secret、配置 Pi，先確認 doctor/dry-run，不傳 production。
4. 開啟 endpoint，**只**把 `tainan-fire` 加進 `COLLECTOR_SOURCE_IDS`；同時該來源停止 DIRECT，Pi 才可送 signed observation。觀察 D1、health、拒絕計數與 PUBLIC=TXG；再逐一切其他 DTS，保持 SHADOW。
5. 24–72 小時觀察 parser、identity、missing streak、UNKNOWN、geo、D1/Worker usage。PUBLIC promotion 是另一個獨立決策。

## 幾分鐘內回退

先停止 Pi 的 `tccfd-collector.timer`；對問題來源從 `COLLECTOR_SOURCE_IDS` 移除（會恢復既有 DIRECT 排程，**但 DTS Worker direct 已知可能失敗**），或全域改 `COLLECTOR_ENABLED=false` 並清空來源清單。留存 cases、events、observation metadata、missing streak，不刪資料、不手動逆轉 migration。若 Worker 程式本身有問題，查詢 `pnpm exec wrangler versions list --config wrangler.production.jsonc`，由值班者確認上一版 ID 與 vars/bindings 後用 Wrangler rollback；若前版不懂 0009/0010，additive schema 可保留，**不要回滾 D1 migration**。在 staging 先練習停 timer、切回 DIRECT、確認下一個排程與歷史資料不變；production rollback 指令只在事故授權時執行。
