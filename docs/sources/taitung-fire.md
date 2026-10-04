# taitung-fire（臺東縣）

- 官方入口：`https://www.ttfd.gov.tw/`，首頁的「臺東縣119案件分享平台」直接連結至 `https://dt.ttfd.gov.tw/DTS/caselist/html`。
- 最後驗證：2026-10-04；Mac 與 Raspberry Pi 皆取得 HTTP 200，HTTPS 無轉址異常。
- request：`GET`；`text/html; charset=utf-8`；單頁 `#dataTable`，當前未見 pagination control。
- schema：固定六欄：序號、受理時間、案類、發生地點、派遣分隊、執行狀況；沒有案別欄。adapter 沿用精確 source guard 的 `dts` / `dts@1.0.0`。
- identity：官方可見欄位沒有已證實 stable ID，使用 source-namespaced synthetic identity（受理時間＋案類＋地點）；狀態、派遣單位、列序不參與 identity。
- update：同一案件的 raw status 與派遣單位可變動；列序只是顯示順序。
- empty：未觀察官方真實空清單；即使 schema valid + 0 rows 也必須在 production Shadow 先以 fail-closed 保護驗證。
- transport：Cloudflare Worker 尚未有穩定性樣本；Pi 路徑 HTTP 200，列為 Collector eligible，但仍需 staging signed-ingest 通過才能加入 production Shadow。
- coverage：目前可見火災、緊急救護與災害搶救大類；availability 為 limited。
