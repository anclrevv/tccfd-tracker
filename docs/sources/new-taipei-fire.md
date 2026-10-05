# new-taipei-fire（新北市）

- 官方網址：`https://e.ntpc.gov.tw/news-info/rescue`
- 最後驗證：2026-10-05；HTTP 200，JavaScript/Vite 地圖 shell。公開 menu endpoint 為 `GET /v3/api/menu/newsInfo`，其中唯一的「目前救援」圖層指向 `GET /v3/api/map/dynamic/layer/rescue`。
- 文字案件 feed：未發現。menu metadata 只公開 `layerName=rescue` 的 map layer，沒有含受理時間、案別、狀態、文字地點或案件 ID 的獨立 list endpoint。
- GeoJSON：endpoint 回傳包裝 JSON，`data` 為 GeoJSON 字串。2026-10-05 live sample 有 5 個 `AmbulanceBack` features；feature properties 僅 `type, featureId, caseList, lat, lng, fireType, endPointInfo`，`caseList` 只有 `path,startPoint,startPointInfo,startPointKey`。官方前端將 `AmbulanceBack` 顯示為「救護車」及「起點 前往 終點」，而 `FireV2` 顯示為「出勤消防車」。這是 vehicle／operational-resource presentation，不是已證明的 incident record。
- identity／completeness／empty semantics：GeoJSON featureId 的跨輪穩定性、Point 的 incident 語意、事件時間與完整列表皆未證明；不能以 geometry 或 featureId 建立案件 identity。
- adapter／parser：未實作。若未來公開文字案件 endpoint 提供 deterministic identity 與完整性，允許使用現有 geocoder；在此之前不得把 GeoJSON Point 寫為案件座標。
- availability／coverage／enabled：`SEMANTIC_BLOCKED`；disabled。注意：不繞過 CAPTCHA/WAF。
