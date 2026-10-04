# chiayi-county-fire（嘉義縣）

- 候選網址：`https://cycfb.cyhg.gov.tw/DisasterPrevent.aspx?n=5F10482409025004&sms=ED4E0CDDC2EA92E6`
- 最後驗證：2026-10-03；HTTP 200，server-rendered `.disaster_form` table，4 筆。
- schema：固定五欄：受理時間、案類-細項、案發地點、派遣分隊、案件狀態。adapter 為 `chiayi-county-html`／`chiayi-county-cases@0.1.0`。
- 時間：民國年 `115-10-03 15:58:49`，adapter 會安全轉為 Gregorian；案類-細項僅以第一個連字號分開案類與案別。
- status：已觀察空白與 `任務完成`；保留 raw truth 並映射為 `UNKNOWN`。`返隊中` 可映射為 `RETURNING`。
- pagination：live page 的案件 table 未見控制項；若出現，adapter fail-closed。
- 空清單：尚未驗證，header-only／未標記 zero rows 一律拒絕，不得 reconciliation。
- official ID：未見；synthetic identity 使用 source namespace + time + class/type + location，不含狀態或分隊。
- transport：Cloudflare egress 於 2026-10-04 timeout；Pi／本機 GET 200，因此只標記為 Collector candidate，不做 automatic fallback。
- availability／coverage／registry-ready：limited；coverage unknown；可進 Collector staging，仍需要 repeated snapshot、Shadow observation 與真實 empty contract，尚不可 PUBLIC。
- 注意：若後續 timeout、WAF 或 schema 不穩定，保持停用，不以猜測補齊。
