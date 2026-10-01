# yunlin-fire（雲林縣）

- endpoint：`https://119.ylfire.gov.tw/DTS/caselist/html`
- 最後驗證：2026-10-01；HTTP 200，HTML。
- 結構：DTS 七欄（含案別）。來源註解中曾見 internal-looking 值，parser 刻意移除註解且不把它當官方 ID。
- 分頁：未觀察。座標：未觀察。
- adapter／parser：`dts`／`dts@1.0.0`。
- availability／coverage／enabled：limited；火災與 EMS；registry enabled、部署未排程。
