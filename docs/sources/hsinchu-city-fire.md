# hsinchu-city-fire（新竹市）

- endpoint：`https://119.hcfd.gov.tw/DTS/caselist/html`
- 最後驗證：2026-10-01；HTTP 200，HTML。
- 結構：DTS 六欄，沒有案別（序號、受理時間、案類、發生地點、派遣分隊、執行狀況）。
- 已觀察狀態：已派遣、已到達、送醫中、已到院、已返隊；未知值保留 raw。
- 分頁：未觀察。官方 ID：序號不作 ID。座標：未觀察。
- adapter／parser：`dts`／`dts@1.0.0`。
- availability／coverage／enabled：limited；火災與 EMS；registry enabled、部署未排程。
