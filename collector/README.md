# Raspberry Pi 5 external collector prototype

本目錄只執行 **bounded HTTPS fetch、時間戳、SHA-256、HMAC delivery、heartbeat**；不解析案件、不建立 identity、不觸碰 D1、不持有 Cloudflare API Token。Worker 的 `/internal/collector/v1/observations` 才執行現有 adapter → normalize → reconcile。現在 `COLLECTOR_ENABLED=false`，production Pi ingestion 未啟用。

## Local dry-run

需要 Node 24。先於 repository root `pnpm install --frozen-lockfile`，然後：

```bash
pnpm collector:doctor -- --source tainan-fire
pnpm collector -- --source tainan-fire --dry-run
pnpm collector -- --all --dry-run
pnpm exec tsc -p collector/tsconfig.json --noEmit
```

dry-run 不需要 secret，不送 Worker；只輸出來源 ID、HTTP status、耗時、同源 final URL、content type、body bytes 與 SHA-256，不輸出 HTML。doctor 只輸出 Node/NTP、來源 DNS/TLS、staging ingest reachability 與 secret 是否存在，不輸出密鑰。URL 只能從既有 source registry 與七個 DTS allowlist 取得；跨 origin redirect、非 HTTPS、非 2xx、非 HTML、body 過大或 timeout 都失敗，不會送空 snapshot。

桃園來源是唯一需要 Collector 組合多頁的特殊 contract。Collector 只跟隨官方 HTML 中經精確驗證的同 host、同 path `next` link，對每頁套用共用的純 parser guard，最後送出一份 `application/vnd.tccfd.taoyuan-snapshot+json` snapshot。頁面缺漏、循環、跨頁重複、巡頁期間首頁改變或任何 fetch/schema failure，整份 observation 都失敗，不會提交部分頁面或空 snapshot。Worker 仍以同一 HMAC protocol 接收一次 authoritative observation。

## 未來真機準備（本輪不執行）

`collector/.env.example` 只含欄位名與非正式 placeholder。未來以可信任渠道產生至少 32 bytes random secret（例如 `openssl rand -hex 32`），Pi 只保存 `COLLECTOR_ID`、`COLLECTOR_SECRET` 與 endpoint；Worker 端以 secret binding `COLLECTOR_CREDENTIALS` 保存 JSON：

```json
{"pi5-home-01":{"secret":"<64+ hex chars>","allowed_sources":["tainan-fire"]}}
```

不得 commit 真實 secret、把 Cloudflare API Token 放 Pi，或讓 Pi 直接連 D1。正式啟用需先本地 migration／mock integration、另建非正式環境驗證、單獨審核 `INGEST_SOURCE_IDS` 與 `COLLECTOR_ENABLED`，最後才另行授權 production migration/secret/deploy。

一次 cycle 可用 `node collector/src/index.ts --run-once`。七來源依設定順序在 0、8、16、24、32、40、48 秒啟動，最多兩個同時 fetch，失敗互不阻塞；全部完成後若有失敗則非零結束。不補跑停機期間的分鐘。推薦 systemd timer + Type=oneshot service，而非長駐自建 loop；service 只在 failure 以 30 秒延遲重啟，並以 180 秒最多 6 次啟動限制同時容納正常每分鐘 timer 與 bounded retry；timer 不重疊啟動同一 unit。成功上傳 observation 後送 heartbeat；fetch 失敗只送 `FETCH_FAILURE` status，絕不送空 body 進 reconciliation。

`systemd/` 是範例；安裝前**必須**以實機的非特權 username、repository path、Node executable path 替換全部 `CHANGE_ME`，以 chmod 600 保護 EnvironmentFile。若 repository 位於 `/home`，需確認 `ProtectHome=true` 不阻擋讀取；建議安裝於受限的 `/opt` 目錄。操作命令概念：`systemctl daemon-reload`、`systemctl enable --now tccfd-collector.timer`、`systemctl status tccfd-collector.timer`、`journalctl -u tccfd-collector.service`；停止為 `systemctl disable --now tccfd-collector.timer`。

## Protocol safety

HMAC-SHA256 canonical string 為 `POST\n<path>\n<timestamp>\n<nonce>\n<body SHA-256>`，Worker 使用 Web Crypto `verify`，允許時鐘差 ±5 分鐘。D1 `(collector_id,nonce)` 唯一鍵防重放，過期 nonce 每次最多清 50 筆；相同 `collector_id + source_id + fetched_at + body hash` 的 observation 重送只回 `already_processed`，不再次 reconcile。來源 ID 同時受 Pi allowlist、Worker credential allowlist、runtime ingest allowlist 與 registry `transport=COLLECTOR` 約束。body 只在記憶體解析，D1 只存 hash、bytes、parser version、結果等 metadata。

密鑰可透過 Worker secret binding 的 `secret` + 暫時 `next_secret` 無停機輪替。營運拒絕計數見 0010 `collector_rejection_metrics`；未知 collector ID 不建立 D1 row。完整 staging、逐來源 gate 與 rollback 見 [`../docs/collector-staging.md`](../docs/collector-staging.md)。設備停機、換密鑰、時鐘偏差、封包重送與 24–72 小時可靠性仍需在真機／staging 實際演練，才能考慮 production 啟用。
