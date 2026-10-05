# taoyuan-fire（桃園市）

- 官方網址：`https://www.tyfd.gov.tw/cht/index.php?act=caselist`
- 最後驗證：2026-10-05；HTTP 200，server-rendered custom div 列表；production Collector Shadow 持續運作。
- adapter／parser：`taoyuan-html`／`taoyuan-table-classic@0.1.0`；已以最小 fixture 與 opt-in live probe 驗證。
- 欄位：發生時間、案類、案別、發生地點、派遣分隊、案件狀態；官方頁面也曾觀察到可選的第七欄 `更新時間`。兩種已觀察 header variant 都有精確 guard，更新時間不進 identity。
- 已觀察狀態：`處理中`、`已完成`；目前均保留 `UNKNOWN`，不猜測 lifecycle。
- pagination：live HTML 有共用 pager 外框，但只顯示第 1 頁，所有連結皆為 inert `#`，官方 scripts 沒有案件 pager handler。adapter 精確允許此單頁形狀；若出現第 2 頁或實際 page URL 便 fail closed。
- 空清單：尚未取得官方 contract；zero-row 必須 fail-closed，不能 reconciliation。
- 官方 ID：未見；synthetic identity 使用 source namespace + 發生時間 + 案類／案別 + 地點，不含狀態或分隊。
- 座標：未確認。
- production Shadow：2026-10-05 本輪檢查時有 462 observations，其中 455 `COMPLETED`、7 次 `ParserStructureError`；failure 均 fail closed。最近成功 snapshot 為 13 rows；outbox 0。
- identity quality：兩個 `IDENTITY_AMBIGUITY` event（2026-10-04 23:00 UTC）已完成根因稽核。兩筆都是同一分鐘的「緊急救護／車禍」，但分別位於中壢區中園路與洽溪路／民權路四段、派遣分隊亦不同；該輪由 7 rows 正常變為 8 rows，後續快照維持 8 rows。現有 source-namespaced synthetic key 含地點，因此兩筆 key 不同、沒有 duplicate 或重複寫入。警示來自 shared ambiguity detector 的較粗 `time + class + type` 對照，不代表 parser 漂移或將兩案合併。歷史 raw HTML 不保留於 production，故只能以 canonical event snapshot 與 observation metadata 交叉驗證；對應 regression fixture 已加入。
- availability／coverage／enabled：limited；火災、EMS 與災害搶救；staging 與 production Collector Shadow 完成。Public 仍受真實 empty contract未證實、沒有官方 stable ID 與需要更長期的自然 identity evidence 阻擋，維持 Shadow。
