# chiayi-city-fire（嘉義市）

- 官方網址：`https://cyfd.chiayi.gov.tw/DisasterPrevent.aspx?n=12579&sms=0`
- 最後驗證：2026-10-03；公開頁面以 GET `/Common/Getfdcaselist.ashx?mode=Page` 每 60 秒載入 HTML fragment；HTTP 200。
- 頁面名稱與內容明確是「火警案件即時災情」，不可宣稱 EMS coverage。
- schema：固定五欄：受理時間、案類-細項、案發地點、派遣分隊、案件狀態。adapter 為 `chiayi-city-html`／`chiayi-city-cases@0.1.0`。
- 空清單：2026-10-03 觀察到合法 header-only table，已作為這個來源專屬 valid-empty contract。
- pagination：fragment 未見控制項；若出現，adapter fail-closed。
- official ID：未見；時間為民國年格式時轉為 Gregorian timestamp，synthetic identity 不含狀態或分隊。
- status vocabulary：未有 active fire row 可驗證；未識別值保留 `UNKNOWN`。
- availability／coverage／enabled：limited；fire=true、ems=false、rescue=unknown；disabled。仍需 active-row staging、identity observation 與 Shadow natural observation。
