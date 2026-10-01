# taichung-fire（臺中市）

- 官方網址／endpoint：`https://www.fire.taichung.gov.tw/caselist/index.asp?Parser=99,8,226`
- 最後驗證：2026-10-01；HTTP 200，HTML。
- 結構：`ul.list.rwd-table`，六欄（受理時間、案類、案別、發生地點、派遣分隊、執行狀況）。
- 分頁：官方 `Parser=99,8,226,,,,,,,,N` links；有界抓取，超過上限時 `listing_complete=false`。
- 官方 ID：未發現；沿用既有、不可變更的臺中 synthetic identity。
- 時間／行政區：Asia/Taipei；`○○區`。
- 狀態：已出動、已到達、送醫中、已離院、返隊中、已返隊及未知原文。
- 座標：來源未提供案件座標；背景 geocoding。
- adapter／parser：`taichung-list`／`taichung-list@1.3.0`。
- availability／coverage／enabled：available；火災與 EMS；registry enabled，Stage A 唯一實際排程來源。
- 注意：來源只顯示有限近期頁面，無法保證捕捉短暫出現後移除的案件。
