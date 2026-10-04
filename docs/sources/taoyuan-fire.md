# taoyuan-fire（桃園市）

- 官方網址：`https://www.tyfd.gov.tw/cht/index.php?act=caselist`
- 最後驗證：2026-10-04；HTTP 200，server-rendered custom div 列表，當次 6 筆。
- adapter／parser：`taoyuan-html`／`taoyuan-table-classic@0.1.0`；已以最小 fixture 與 opt-in live probe 驗證。
- 欄位：發生時間、案類、案別、發生地點、派遣分隊、案件狀態；官方頁面也曾觀察到可選的第七欄 `更新時間`。兩種已觀察 header variant 都有精確 guard，更新時間不進 identity。
- 已觀察狀態：`處理中`、`已完成`；目前均保留 `UNKNOWN`，不猜測 lifecycle。
- pagination：live HTML 有共用 pager 外框，但只顯示第 1 頁，所有連結皆為 inert `#`，官方 scripts 沒有案件 pager handler。adapter 精確允許此單頁形狀；若出現第 2 頁或實際 page URL 便 fail closed。
- 空清單：尚未取得官方 contract；zero-row 必須 fail-closed，不能 reconciliation。
- 官方 ID：未見；synthetic identity 使用 source namespace + 發生時間 + 案類／案別 + 地點，不含狀態或分隊。
- 座標：未確認。
- availability／coverage／enabled：limited；火災、EMS 與災害搶救；兩次 Pi signed-ingest staging observations 均完成，6 rows／6 distinct identities 且第二次無重複 event。Production 僅能先進 Shadow；Public 仍受 identity／real-empty 長期品質 gate 阻擋。
