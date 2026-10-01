# kaohsiung-fire（高雄市）

- endpoint：`https://119dts.fdkc.gov.tw/DTS/caselist/html`
- 最後驗證：2026-10-01；HTTP 200，HTML。
- 結構：DTS 七欄（含案別）；第一欄以換行顯示「序 號」，已保留成 source-specific exact Guard。
- live status vocabulary 包含已出動、已到達、已到院、已派遣、送醫中；`已到院` 暫保留 UNKNOWN。
- 分頁：未觀察。官方 ID：序號不作 ID。座標：未觀察。
- adapter／parser：`dts`／`dts@1.0.0`。
- availability／coverage／enabled：limited；火災與 EMS；registry enabled、部署未排程。
