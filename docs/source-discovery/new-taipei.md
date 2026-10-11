# 新北市（NWT）救援資料 discovery，2026-10-01

- 官方頁：<https://e.ntpc.gov.tw/news-info/rescue>，SPA shell GET 200。
- 靜態分析 `/assets/main-01f90226.js` 及 lazy chunks `NewsInfoView-d8c5433c.js`、`useDataStorage_Main-c586e6a3.js`：Axios base URL `/v3/api`；頁面先 GET `menu/newsInfo`，再使用選單資料中的 `apiUrl` GET 圖層資料。
- 實際 GET <https://e.ntpc.gov.tw/v3/api/menu/newsInfo> 回傳 `status/message/data`；其中 `layerName=rescue` 的 `apiUrl=v3/api/map/dynamic/layer/rescue`，不是自行猜測的 query 參數。
- 實際 GET <https://e.ntpc.gov.tw/v3/api/map/dynamic/layer/rescue> 回傳 JSON，`data` 是序列化 GeoJSON 字串，`FeatureCollection.features`。本機觀察到 4 個 feature；暫時 Worker GET 200、約 0.6 秒、觀察到 2 個 feature。動態筆數不應固定。
- feature properties 包含 `type, featureId, caseList, lat, lng, fireType, endPointInfo`；觀察到 `type=AmbulanceBack`，`caseList` 內有 `path/startPointInfo/startPoint/startPointKey`。**目前不能證明 `geometry.Point` 是案件位置，極可能是救護車／任務位置；不得存為 case coordinates。** `featureId` 也尚未證明是穩定官方案件 ID。
- 不需 browser automation 即找到資料鏈，但這個 GeoJSON 尚不能直接當逐案案件 feed；不建立 adapter、不啟用 ingestion。後續需透過官方欄位說明或跨輪比較釐清 feature/vehicle/case 的關係。

## 2026-10-02 結構補充

本輪 bounded GET 為 5 個 feature（動態值）。`Point.coordinates` 與同 feature 的 `properties.lng/lat` 相同，但這只能確認欄位重複，**不能確認 Point 是案件地點**。觀察到 `type=AmbulanceBack`、`FireV2`；單 feature 可有 1–2 筆 `caseList`。`caseList` 的鍵僅 `path,startPointInfo,startPoint,startPointKey`，其中 `path` 是座標序列，未見可供案件 identity 的受理時間、案別或狀態欄位。`featureId` 是字串，但是否跨刷新穩定尚未證明。此圖層可能反映救援任務或車輛路徑；在官方語意與跨輪關聯確認前，不應建立案件 adapter，更不能把其 geometry 存成 incident coordinates。

## 2026-10-04 live semantic probe

兩次相隔 5 秒的 API snapshot 都有 4 features、合計 5 個 `caseList` rows，feature IDs 短時間內相同；type 分布為 3 個 `AmbulanceBack`、1 個 `FireV2`。`caseList` 仍只有 `path,startPoint,startPointInfo,startPointKey`，沒有案件受理時間、案類、狀態或可驗證的 incident ID。

這些證據更符合任務／車輛或 operational resource 圖層，而不是可安全建立 identity 的逐案 feed。Point 語意仍未獲官方 schema 或 UI 行為證明，來源維持 **`NWT_SEMANTIC_BLOCKED`**；不得把 geometry 當案件座標。

## 2026-10-05 textual-feed separation

- 再讀公開 SPA menu API：`GET /v3/api/menu/newsInfo` 的「目前救援」只列出一個 `layer-rescue`，API URL 為 `v3/api/map/dynamic/layer/rescue`；沒有第二個 list／incident／dispatch endpoint。
- live API 此輪回傳 5 個 `AmbulanceBack` features。官方 bundle 將其明確渲染為「救護車」與「起點 前往 終點」；`FireV2` 則渲染為「出勤消防車」。因此 Point 是 vehicle／任務 operational view，不能推論為 incident location。
- feature 與 `caseList` 仍未提供受理時間、案類、案件狀態、文字案件地點或跨輪可驗證的 incident ID。**textual case feed track = unavailable；GeoJSON track = semantic blocked。**
- 未來只在官方 menu 新增文字案件 endpoint、feature schema 出現可驗證 incident fields，或官方說明澄清 geometry/featureId 語意時重開研究；在此之前不實作 adapter。

## 2026-10-11 focused recheck

官方 `menu/newsInfo` 仍只有一個 `layerName=rescue` 項目，仍指向 `v3/api/map/dynamic/layer/rescue`，沒有 textual incident/list endpoint。當次 GeoJSON 有 3 features（1 `AmbulanceBack`、2 `FireV2`）；properties 雖新增／出現 `dataSource,distance,layerName,title`，`caseList` 仍只有 `path,startPoint,startPointInfo,startPointKey`，沒有受理時間、案類、案件狀態、文字案件位置或 official incident ID。

結論維持 **`NWT_SEMANTIC_BLOCKED`**：新增 metadata 沒有改變 vehicle/task 圖層的語意，不能把 Point 或 featureId 當案件與 identity。
