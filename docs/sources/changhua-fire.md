# changhua-fire（彰化縣）

- 官方網址：`https://www.chfd.gov.tw/RealInfo/index.aspx?Parser=99,3,29`
- 最後驗證：2026-10-02；兩次 bounded GET 均為 HTTP 200，HTML `ul` 七欄列表與 exact Guard 相符。
- 已觀察狀態：已出勤、到達現場、送往醫院、到達醫院、搶救中；後兩者目前為 `UNKNOWN`。
- 目前 live HTML 未見分頁線索，觀察時一次 GET 為完整 snapshot；真實空清單與 official ID 仍未驗證。
- adapter／parser：`changhua-list@0.1.0`、四份最小 fixtures、整頁 pagination guard，且真實 empty contract 未確認前 runtime zero-row fail closed。read-only gate 判定可進下一輪單來源 Shadow canary，但本輪仍 disabled。詳見 [`../source-discovery/changhua.md`](../source-discovery/changhua.md)。
- availability／coverage／enabled：available；火災與 EMS；disabled。
