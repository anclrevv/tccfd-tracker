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
- staging：2026-10-04 Pi signed ingest 兩輪皆完成，觀察 3–4 rows、4 個 distinct source keys；第二輪未產生重複 case/event，公開 staging API 維持 404。
- availability／coverage／registry-ready：limited；coverage unknown。2026-10-04 production Shadow 累積 315 次 completed observations、0 failures、44 distinct identities；live 2 rows 與 2 active rows 一致，source-aware geocodes 無越界，quality gate 通過後逐一進 Public canary。真實 empty contract仍未確認，因此 zero-row 繼續 fail-closed。
- 注意：若後續 timeout、WAF 或 schema 不穩定，保持停用，不以猜測補齊。
