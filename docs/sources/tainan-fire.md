# tainan-fire（臺南市）

- endpoint：`https://119dts.tncfd.gov.tw/DTS/caselist/html`
- 最後驗證：2026-10-01；HTTP 200，HTML。
- 結構：DTS 七欄，含短「編號」；EMS 地點可能只到行政區。
- 編號未被官方文件證實為穩定全域案件 ID，因此目前不用作 identity。
- 分頁：未觀察。座標：未觀察。
- adapter／parser：`dts`／`dts@1.0.0`。
- availability／coverage／enabled：limited；火災與 EMS；registry enabled、部署未排程。
