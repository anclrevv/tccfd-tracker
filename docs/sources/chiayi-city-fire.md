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
- availability／coverage／registry-ready：limited；fire=true、ems=false、rescue=unknown；可進 Collector staging，但仍需 active-row identity observation 與 Shadow natural observation，尚不可 PUBLIC。
