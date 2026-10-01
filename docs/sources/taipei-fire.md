# taipei-fire（臺北市）

- 官方網址：`https://service119.tfd.gov.tw/service119/accCase`
- 最終資料線索：頁面 JavaScript POST `https://service119.tfd.gov.tw/service119/citizenCase/caseList`。
- 最後驗證：2026-10-01；入口 HTTP 200，HTML；POST schema 尚未完成 fixture 驗證。
- 可見欄位線索：`inTime`、`csKindName`、`csPlaceFuzzy`、`caseStatus`、`csX`／`csY`。
- 分頁／空清單／官方 ID／更新頻率：尚待驗證。
- 座標：欄位存在，但尚未證實為案件位置，不得在驗證前寫入案件座標。
- adapter／parser：規劃 `taipei-json`；尚未實作。
- availability／coverage／enabled：available；消防與救護；disabled。
- 注意：不得只依入口 HTML 猜測 API contract；啟用前需保存最小 JSON fixtures 與 Parser Guard。
