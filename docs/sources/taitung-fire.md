# taitung-fire（臺東縣）

- 官方入口：`https://www.ttfd.gov.tw/`，首頁的「臺東縣119案件分享平台」直接連結至 `https://dt.ttfd.gov.tw/DTS/caselist/html`。
- 最後驗證：2026-10-04；Mac 與 Raspberry Pi 皆取得 HTTP 200，HTTPS 無轉址異常。
- request：`GET`；`text/html; charset=utf-8`；單頁 `#dataTable`，當前未見 pagination control。
- schema：固定六欄：序號、受理時間、案類、發生地點、派遣分隊、執行狀況；沒有案別欄。adapter 沿用精確 source guard 的 `dts` / `dts@1.0.0`。
- identity：官方可見欄位沒有已證實 stable ID，使用 source-namespaced synthetic identity（受理時間＋案類＋地點）；狀態、派遣單位、列序不參與 identity。
- update：同一案件的 raw status 與派遣單位可變動；列序只是顯示順序。
- empty：未觀察官方真實空清單；schema valid + 0 rows 仍 fail closed，不執行 missing reconciliation。
- transport：`COLLECTOR`。Pi 路徑穩定 HTTP 200；signed-ingest staging 與 production Shadow 已通過。
- production quality：截至 2026-10-04 已有 293+ 筆自然 Collector observations，均為 `COMPLETED`；最近 snapshot 為 10 rows。D1 有 34 cases／34 distinct source keys、10 active，無 duplicate source key，outbox 為 0。官方 live DTS 的 10 rows 與 Shadow active rows 相符。
- lifecycle：production Shadow quality gate、逐來源 PUBLIC canary、API／Dashboard isolation 與三輪自然 observations 均已通過；目前為 Collector / PUBLIC。
- coverage：目前可見火災、緊急救護與災害搶救大類；availability 為 limited。
