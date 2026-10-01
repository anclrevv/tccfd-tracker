# yilan-fire（宜蘭縣）

- endpoint：`https://nfa119.e-land.gov.tw/DTS/caselist/html`
- 最後驗證：2026-10-01；HTTP 200；驗證時為有合法 headers 的空清單。
- 結構：DTS 七欄；空清單與 schema-changed fixture 均 fail-closed 驗證。
- 分頁：未觀察。official ID／座標：未觀察。
- adapter／parser：`dts`／`dts@1.0.0`。
- availability／coverage／enabled：limited；火災與 EMS；registry enabled、部署未排程。
