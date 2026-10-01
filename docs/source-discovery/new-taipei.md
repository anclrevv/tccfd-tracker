# 新北市（NWT）救援資料 discovery，2026-10-01

- 官方頁：<https://e.ntpc.gov.tw/news-info/rescue>，SPA shell GET 200。
- 靜態分析 `/assets/main-01f90226.js` 及 lazy chunks `NewsInfoView-d8c5433c.js`、`useDataStorage_Main-c586e6a3.js`：Axios base URL `/v3/api`；頁面先 GET `menu/newsInfo`，再使用選單資料中的 `apiUrl` GET 圖層資料。
- 實際 GET <https://e.ntpc.gov.tw/v3/api/menu/newsInfo> 回傳 `status/message/data`；其中 `layerName=rescue` 的 `apiUrl=v3/api/map/dynamic/layer/rescue`，不是自行猜測的 query 參數。
- 實際 GET <https://e.ntpc.gov.tw/v3/api/map/dynamic/layer/rescue> 回傳 JSON，`data` 是序列化 GeoJSON 字串，`FeatureCollection.features`。本機觀察到 4 個 feature；暫時 Worker GET 200、約 0.6 秒、觀察到 2 個 feature。動態筆數不應固定。
- feature properties 包含 `type, featureId, caseList, lat, lng, fireType, endPointInfo`；觀察到 `type=AmbulanceBack`，`caseList` 內有 `path/startPointInfo/startPoint/startPointKey`。**目前不能證明 `geometry.Point` 是案件位置，極可能是救護車／任務位置；不得存為 case coordinates。** `featureId` 也尚未證明是穩定官方案件 ID。
- 不需 browser automation 即找到資料鏈，但這個 GeoJSON 尚不能直接當逐案案件 feed；不建立 adapter、不啟用 ingestion。後續需透過官方欄位說明或跨輪比較釐清 feature/vehicle/case 的關係。

## 2026-10-02 結構補充

本輪 bounded GET 為 5 個 feature（動態值）。`Point.coordinates` 與同 feature 的 `properties.lng/lat` 相同，但這只能確認欄位重複，**不能確認 Point 是案件地點**。觀察到 `type=AmbulanceBack`、`FireV2`；單 feature 可有 1–2 筆 `caseList`。`caseList` 的鍵僅 `path,startPointInfo,startPoint,startPointKey`，其中 `path` 是座標序列，未見可供案件 identity 的受理時間、案別或狀態欄位。`featureId` 是字串，但是否跨刷新穩定尚未證明。此圖層可能反映救援任務或車輛路徑；在官方語意與跨輪關聯確認前，不應建立案件 adapter，更不能把其 geometry 存成 incident coordinates。
