# taoyuan-fire（桃園市）

- 官方網址：`https://www.tyfd.gov.tw/cht/index.php?act=caselist`
- 最後驗證：2026-10-12；HTTP 200，server-rendered custom div 列表；production Collector Shadow 持續運作。
- adapter／parser：`taoyuan-html`／`taoyuan-table-multipage@0.2.0`；已以去識別化的 1、2、3 頁 fixture、Collector bundle integration 與 opt-in live probe 驗證。
- 欄位：發生時間、案類、案別、發生地點、派遣分隊、案件狀態；官方頁面也曾觀察到可選的第七欄 `更新時間`。兩種已觀察 header variant 都有精確 guard，更新時間不進 identity。
- 已觀察狀態：`處理中`、`已完成`；目前均保留 `UNKNOWN`，不猜測 lifecycle。
- pagination：官方使用 server-rendered full-page `GET /cht/index.php?act=caselist&page=N`，不是 XHR 或 POST。每頁容量為 15 筆；總頁數隨當下案件數變動。程式只跟隨目前 HTML 內實際出現的官方 `next` link，不自行猜頁碼；官方 pager 雖輸出 `http://` URL，Collector 僅允許相同官方 host/path/query 並升級為 HTTPS。每頁都重新驗證 schema、active page 與前後頁關係；頁碼缺漏、循環、跨頁重複、未知參數、任何頁失敗，或巡頁後首頁 fingerprint 改變，均使整份 snapshot fail closed。未知零列仍不能 reconciliation。
- 空清單：尚未取得官方 contract；zero-row 必須 fail-closed，不能 reconciliation。
- 官方 ID：未見；synthetic identity 使用 source namespace + 發生時間 + 案類／案別 + 地點，不含狀態或分隊。
- 座標：未確認。
- production Shadow：2026-10-05 本輪檢查時有 462 observations，其中 455 `COMPLETED`、7 次 `ParserStructureError`；failure 均 fail closed。最近成功 snapshot 為 13 rows；outbox 0。
- identity quality：兩個 `IDENTITY_AMBIGUITY` event（2026-10-04 23:00 UTC）已完成根因稽核。兩筆都是同一分鐘的「緊急救護／車禍」，但分別位於中壢區中園路與洽溪路／民權路四段、派遣分隊亦不同；該輪由 7 rows 正常變為 8 rows，後續快照維持 8 rows。現有 source-namespaced synthetic key 含地點，因此兩筆 key 不同、沒有 duplicate 或重複寫入。警示來自 shared ambiguity detector 的較粗 `time + class + type` 對照，不代表 parser 漂移或將兩案合併。歷史 raw HTML 不保留於 production，故只能以 canonical event snapshot 與 observation metadata 交叉驗證；對應 regression fixture 已加入。
- availability／coverage／enabled：limited；火災、EMS 與災害搶救；staging 與 production Collector Shadow 完成。Public 仍受真實 empty contract未證實、沒有官方 stable ID 與需要更長期的自然 identity evidence 阻擋，維持 Shadow。

## Public live-list strategy (2026-10-28)

The `TRACKED` promotion gate above remains blocked. The separate `LIVE_UNRESOLVED` mode can publish only each complete, recent official listing in the existing case feed. It preserves separate rows, uses snapshot-scoped IDs, expires after 15 minutes, and never writes per-case events, permanent case identities, statistics, or incident notifications. A failed page or unknown empty listing does not replace the last valid snapshot. Historical Shadow `cases` and `case_events` remain in D1 but are not projected as public tracked cases after the mode change. List-version history begins only with observations made while public; earlier Shadow content is not backfilled. This is a live-list promotion, not proof of permanent case identity or a change to the existing reconciliation algorithm.

## 2026-10-12 multi-page contract recovery

官方列表在案件超過單頁容量時會產生真實分頁。舊 parser 的單頁 guard 因而正確拋出 `ParserStructureError`，沒有把第一頁誤標為完整清單，也沒有在失敗期間產生 `CASE_NOT_LISTED`；代價是多頁期間整份 Shadow observation 都未寫入，因此第一頁更新及第二頁案件均未被 Shadow 觀察。

修正後 Collector 先依官方 next link 抓完所有頁面，再提交單一 vendor snapshot；Worker 對每頁套用相同 parser guard，確認頁碼連續、final page 沒有 next、跨頁沒有重複案件，才將 `listingComplete=true`。多頁巡覽另要求所有頁具有一致的官方最後更新時間，並重抓第一頁核對 row/next/update fingerprint，以保守偵測巡頁時的資料移動。限制為 10 頁、1 MiB、來源 30 秒 timeout，任何不完整狀態都不 reconcile。正式 HMAC、nonce、idempotency、source ownership 與 Shadow isolation 不變。

## 2026-10-07 Public readiness recheck

Production `/health` 於 07:36 UTC 顯示 Collector Shadow 累積 2,780 observations：2,601 `COMPLETED`、179 `FAILED`，全部成功觀測皆非空；`valid_empty=0`。目前 301 個 distinct source keys、最多同時 15 案、duplicate source keys 0；已觀察到 14 次狀態、7 次派遣、8 次地點更新、98 次離開列表及 2 次重新出現。最近 24 小時成功率 97.31%（977/1004），27 次 parser/schema fail-closed，沒有 reconciliation failure。所有 TAO status 目前仍為 `UNKNOWN`；這是未猜測官方「處理中／已完成」生命週期的既定映射，不可用來掩飾 Public gate。

唯讀稽核 production `IDENTITY_AMBIGUITY` 共 18 筆 event，組成 9 對同分鐘、同案類／案別的案件；每對的地點、派遣單位、source key 均不同。這與前次兩筆相同，反映粗粒度 ambiguity detector 的提示，而不是觀察到的 key collision 或誤合併。歷史 raw HTML 不保存，不能把這項分類升格為官方 stable ID 證明。**Public gate 仍未通過**：官方真實、有效的 0-row snapshot 尚未出現；後續自然 identity lifecycle 仍需持續審查。不得用人工空頁或 mock fixture 代替 real-empty evidence。

## 2026-10-11 Public readiness recheck

Production health 顯示 6,769 次 Collector observations，其中 6,578 completed、191 failed、6,578 non-empty、`valid_empty=0`；701 個 distinct source keys、最多同時 15 案、duplicate source keys 0。最近 24 小時為 1,007/1,011 成功，4 次 parser/schema failure 均 fail closed，沒有 reconciliation failure。當日官方頁 8 rows 與 Shadow D1 的時間、案類／案別、地點、分隊、raw status 逐筆一致。

新的 ambiguity 稽核不能全部歸類為「合法並存案件」：2026-10-09 02:14 UTC 的同分鐘「緊急救護／車禍」中，一筆候選先以後寮二路／龍岡分隊出現，約六分鐘後另一 source key 以後興路二段／同一龍岡分隊出現，前一筆隨後離開列表；同時間另有華勛分隊案件並存。這可能是合法多案，也可能是官方地點修正造成 identity churn；production 不保存 raw body，現有證據無法安全裁決。加上官方 `處理中`、`已完成`、`已受理` 仍全部保留為 `UNKNOWN`，Public gate 不成立。

結論：**Shadow / not Public ready**。阻擋原因為 real valid-empty contract 未觀察、location-in-key mutation evidence 未裁決、status mapping contract 未證實，以及近期 parser/schema fail-closed 仍在品質視窗內。

## 2026-10-11 identity forensics

唯讀 D1 replay 已把上一節的「可能地點修正」提升為可重現的 identity churn 結論：

- 21 組記錄具有相同受理時間、案類、道路與派遣分隊，但案別在前一 key 最後出現後約 85 秒由另一 key 接續；常見模式是火災分類改為 `誤(謊)報`。每組都產生新 key 的 `CASE_CREATED` 與舊 key 的 `CASE_NOT_LISTED`。
- 另有 1 組相同受理時間、案類／案別、派遣分隊與狀態，只把地點由後寮二路改成後興路二段，同樣在約 85 秒後由新 key 接續；它也產生一組 `CASE_CREATED`／`CASE_NOT_LISTED`，但因沒有 raw HTML 與 official ID，仍分類為 `SOURCE_DATA_AMBIGUOUS`，不把相似直接當同案。
- 代表案例在 2026-10-09 01:48 UTC（Asia/Taipei 09:48）先以「火災／雜草、龍潭區高原路、高平分隊」出現，依序由 `已受理` 變 `處理中`；02:16:07 UTC（10:16:07）同一受理時間、地點與分隊改成「誤(謊)報／已完成」，舊 key 隨後於 02:18:57 UTC 被標為離表。
- 不能用「從 key 移除案別」直接修復：歷史資料有 1 組相同受理時間、案類、地點、分隊但不同案別**同時存在**的反例，會被此簡化 key 合併。派遣分隊亦屬 mutable field，不能拿來補足 identity。

因此結論為 **`TAO_IDENTITY_CHURN_CONFIRMED` + `VALID_EMPTY_MISSING` + `STATUS_MAPPING_INCOMPLETE`**。21 組 confirmed type corrections 對 Shadow 至少造成 21 個多出的 `CASE_CREATED` 與 21 個 continuity 被切斷後的 `CASE_NOT_LISTED`；地點候選可能再各多 1 個，但證據不足，不列為 confirmed。production D1 未回寫或刪除。新增 fixture 只保存公開、低精度道路級欄位，測試刻意證明現行 synthetic algorithm 會把官方案別修正切成不同 key；在取得 official ID 或能以更強證據排除 false merge 的保守 alias/revision model 前，不改正式 identity、不升 Public。

## 2026-10-12 evidence classification correction

共用離線 analyzer 將「觀察到的 key churn」與「已證明為同一 logical incident」分開。21 組 key switch 是 confirmed observed fact，但因 raw upstream 相鄰 snapshots／official ID 已不可得，logical relationship 均只能列為 `POSSIBLE_REVISION`，不是 `CONFIRMED_REVISION`；其潛在影響為 21 組 extra `CASE_CREATED`／continuity-breaking `CASE_NOT_LISTED` candidates，confirmed count 仍為 0。`後寮二路 → 後興路二段` 同樣維持 source-data ambiguous。已確認 overlap 的不同案別反例證明 `DROP_CASE_TYPE` 會 false merge，正式 key 與 Production rows 均未修改。
