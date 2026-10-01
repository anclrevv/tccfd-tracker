# keelung-fire（基隆市）

- 官方入口：`https://www.klfd.klcg.gov.tw/tw/klfd1/4243.html`
- 最終 endpoint：`https://klc-dt.klfd.klcg.gov.tw/DTS/caselist/html`
- 最後驗證：2026-10-01；HTTP 200，HTML。
- 結構：DTS `#dataTable` 七欄（序號、受理時間、案類、案別、發生地點、派遣分隊、執行狀況）。
- 分頁：未觀察；adapter 僅接受單一完整頁。官方 ID：未確認，序號不作 ID。
- 時間／行政區：Asia/Taipei；基隆市各區。
- live status vocabulary 包含已出動、已受理、已返隊、返隊中；`已受理` 暫保留 UNKNOWN。
- 座標：未觀察官方案件座標；背景 geocoding。
- adapter／parser：`dts`／`dts@1.0.0`；family fixture 已驗證 normal/empty/unknown/invalid。
- availability／coverage／enabled：limited；火災與 EMS；registry enabled、部署未排程。
