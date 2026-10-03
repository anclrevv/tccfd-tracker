# taoyuan-fire（桃園市）

- 官方網址：`https://www.tyfd.gov.tw/cht/index.php?act=caselist`
- 最後驗證：2026-10-03；HTTP 200，server-rendered custom div 列表，9 筆。
- adapter／parser：`taoyuan-html`／`taoyuan-table-classic@0.1.0`；已以最小 fixture 與 opt-in live probe 驗證。
- 欄位：發生時間、案類、案別、發生地點、派遣分隊、案件狀態；官方頁面也曾觀察到可選的第七欄 `更新時間`。兩種已觀察 header variant 都有精確 guard，更新時間不進 identity。
- 已觀察狀態：`處理中`、`已完成`；目前均保留 `UNKNOWN`，不猜測 lifecycle。
- pagination：2026-10-03 兩次 live HTML 均未見控制項；若出現，adapter fail-closed。
- 空清單：尚未取得官方 contract；zero-row 必須 fail-closed，不能 reconciliation。
- 官方 ID：未見；synthetic identity 使用 source namespace + 發生時間 + 案類／案別 + 地點，不含狀態或分隊。
- 座標：未確認。
- availability／coverage／enabled：available；火災與 EMS；disabled。尚未經 staging／production Shadow observation，不得啟用。
