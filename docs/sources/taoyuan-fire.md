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
- production Shadow：截至 2026-10-05 有 434 observations，其中 427 `COMPLETED`、7 次 `ParserStructureError`；failure 均 fail closed。成功 snapshot 為 4–15 rows，D1 有 31 cases／31 distinct source keys、10 active；outbox 0。
- identity quality：已記錄 2 個 `IDENTITY_AMBIGUITY` event；雖沒有 duplicate source key，仍表示 live 資料曾出現 composite identity 無法安全判定的形狀。
- availability／coverage／enabled：limited；火災、EMS 與災害搶救；staging 與 production Collector Shadow 完成。Public 受真實 empty contract未證實、長期 identity 與已觀察 ambiguity 阻擋，維持 Shadow。
