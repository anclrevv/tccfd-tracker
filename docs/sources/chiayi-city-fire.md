# chiayi-city-fire（嘉義市）

- 官方網址：`https://cyfd.chiayi.gov.tw/DisasterPrevent.aspx?n=12579&sms=0`
- 最後驗證：2026-10-03；公開頁面以 GET `/Common/Getfdcaselist.ashx?mode=Page` 每 60 秒載入 HTML fragment；HTTP 200。
- 頁面名稱與內容明確是「火警案件即時災情」，不可宣稱 EMS coverage。
- schema：固定五欄：受理時間、案類-細項、案發地點、派遣分隊、案件狀態。adapter 為 `chiayi-city-html`／`chiayi-city-cases@0.2.0`。
- 空清單：2026-10-04 再次觀察到官方 `colspan=5`、文案為「無相關資訊」的單列 empty marker；parser 只接受既有 header-only contract 或這個 exact marker，其他單欄訊息仍 fail closed。
- pagination：fragment 未見控制項；若出現，adapter fail-closed。
- official ID：未見；時間為民國年格式時轉為 Gregorian timestamp，synthetic identity 不含狀態或分隊。
- status vocabulary：未有 active fire row 可驗證；未識別值保留 `UNKNOWN`。
- transport：Cloudflare egress 於 2026-10-04 回 520；Pi／本機 GET 200，因此只標記為 Collector candidate，不做 automatic fallback。Public landing URL 與 exact fragment fetch URL 分開記錄。
- production Shadow：截至 2026-10-05 已有 772 次 Collector observations，全部 `COMPLETED`、0 failures；751 次為官方合法 empty marker，21 次為 1 row。D1 僅累積 1 case／1 distinct source key，事件為 1 `CASE_CREATED`、1 `STATUS_CHANGED`、1 `CASE_NOT_LISTED`，沒有 reappearance 或 units update，outbox 0。
- availability／coverage／registry-ready：limited；fire=true、ems=false、rescue=unknown。合法 empty 已證實且 fail-closed contract 正常，但目前只有單一案件的 active evidence，不足以驗證長期 identity／更新完整性；維持 Collector Shadow，不進 PUBLIC。

## Public live-list strategy (2026-10-28)

The `TRACKED` promotion gate above remains blocked. The separate `LIVE_UNRESOLVED` mode can publish a verified current fire-only listing, including the official valid-empty marker, without inferring a permanent identity across observations. Rows have snapshot-scoped IDs and a 15-minute expiry. They do not enter per-case history, tracked statistics, reconciliation, or incident notifications. Historical Shadow `cases` and `case_events` stay in D1 but are not projected as public tracked cases after the mode change. List-version history starts only from observations made while public. This does not imply EMS coverage or validate the synthetic identity.

## 2026-10-11 Public readiness recheck

Collector Shadow 已累積 7,105 observations，全部 completed、0 failed；168 次 non-empty、6,937 次官方合法 empty，8 個 distinct source keys、duplicate 0。雖已觀察 3 次 status changes 與 2 次 NOT_LISTED，`max_rows` 仍只有 1，沒有兩件案件同時存在的自然資料可驗證 synthetic identity 在並存情境下是否可區分。

當日 official fragment 是合法 header-only empty contract，Shadow 同步為 0 active rows；transport、parser、failure-not-empty 與 isolation 均正常。已看見的 raw status 包含 `已派遣`、`任務完成` 與空字串，後兩者仍保留 `UNKNOWN`。結論維持 **Shadow / `insufficient_simultaneous_case_evidence`**，不以 observation 次數代替 lifecycle diversity。

## 2026-10-11 identity forensics

新的唯讀 lifecycle replay 改變了 blocker 分類。7,120 次 completed observations 中仍只有 8 個 stored source keys、168 次 non-empty、6,952 次 verified valid-empty、`max_rows=1`，但 8 個 key 內有 3 組明確的 sequential type correction pattern：

- 2026-10-05 08:43:51 UTC：同受理秒、同「嘉義市」地點、同後湖分隊、同 `已派遣`，案別由一般住宅變汽機車。
- 2026-10-07 23:22:46 UTC：同受理秒、民權路、同四個分隊、同 `任務完成`，一般住宅變誤(謊)報。
- 2026-10-11 00:14:13 UTC：同受理秒、北港路、德安分隊、同 `任務完成`，雜草變誤(謊)報。

三組都是舊 key 最後出現後約 85 秒由新 key 接續、沒有 lifecycle overlap；每組各產生新 `CASE_CREATED` 與舊 key `CASE_NOT_LISTED`。這是自然資料對「案別會修正」的直接證據，現行 synthetic key 含案別，故結論由單純 `insufficient_simultaneous_case_evidence` 升為 **`IDENTITY_CHURN_CONFIRMED`**。官方 landing page／fragment JS 仍只揭露現行 GET endpoint、60 秒 refresh 與五個 display fields；focused official-domain recheck 沒有找到 stable row ID、detail endpoint 或可替代 live evidence 的官方歷史逐案 contract。維持 Collector Shadow，不進 Public。

## 2026-10-12 evidence classification correction

三組 source-key change 與前後 case records 是 confirmed observed fact；但沒有 raw upstream 相鄰 snapshots、official ID 或 simultaneous-case evidence 可排除合法不同案件。共用 analyzer 因此把三組 logical relationship 保守列為 `POSSIBLE_REVISION`，不是自動 merge 的 `CONFIRMED_REVISION`。離線 confirmed-only replay 維持原本六個 records，不回寫 Production；CYI 繼續 Shadow。
