# taipei-fire（臺北市）

- 官方網址：`https://service119.tfd.gov.tw/service119/accCase`
- 最終資料線索：頁面 JavaScript POST `https://service119.tfd.gov.tw/service119/citizenCase/caseList`。
- 最後驗證：2026-10-05；入口與免 cookie POST 均 HTTP 200、`application/json`。
- 完整 row 欄位 inventory：`inTime`、`dpKdid`、`csKindName`、`csCodeName`、`caseStatus`、`csPlaceFuzzy`、`fuzzyAble`、`fuzzyX`、`fuzzyY`；只有部分 B/C 類列另有 `csPlace`、`csX`、`csY`。未見 `id`、`caseId`、`caseNo`、`seq`、`taskId`、`dispatchNo` 或 nested identifier；也沒有 dispatch-units 欄位。
- 分頁：官方 datagrid 以 `pagination:false` 呼叫 API，request 只有隨機 `t`；13 次 live snapshots 都有 `total === rows.length`。這是目前完整清單的正面證據，但未取代後端 pagination contract。
- empty：本輪未觀察到真實 0-row response；不得把 API error 或未知 JSON shape 當作 valid empty。
- 座標：欄位存在，但尚未證實為案件位置，不得在驗證前寫入案件座標。
- identity research：13 次 raw snapshots（約 4 分鐘）合計 200 row instances、18 個秒級 composite candidates。`inTime + dpKdid + csKindName + csCodeName + csPlaceFuzzy` 在一筆 `已派遣 → 已出勤` status 更新中保持不變，且新案／案件離開造成至少 18 次 row-index 重排，證明 status 與 row index 都不能作 identity。每份 snapshot 內未見秒級 timestamp 或該 composite 的重複，但樣本不足以排除未來合法碰撞；location 變更亦未觀察到。
- adapter／parser：規劃 `taipei-json`；尚未實作，避免把未被證明的 composite 寫入 production identity。
- availability／coverage／enabled：available；消防與救護；disabled／`IDENTITY_BLOCKED`。
- 注意：官方 UI 的 `onClickRow` 只使用公開地點／座標做地圖操作；頁面與引用 JS 未見 case detail endpoint 或 stable row parameter。完整 raw JSON 僅保存於本機 temporary research directory，不進 Git。
