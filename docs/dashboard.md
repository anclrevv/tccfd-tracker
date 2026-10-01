# Dashboard

Dashboard 由同一個 Cloudflare Worker 提供，不加入 React、額外 build pipeline 或新的儲存服務。

## Routes

| Route | 用途 |
|---|---|
| `/`、`/dashboard` | Dashboard HTML shell |
| `/dashboard.css` | 響應式樣式 |
| `/dashboard.js` | API client、case diff、Live Feed、地圖聯動與自動更新 |
| `/history` | 按 Asia/Taipei 日期顯示完整日歸檔與統計 |
| `/history.js` | 歷史頁日期查詢、cursor 收集與頁內分頁 |
| `/analytics` | 7／30／90 天進階分析中心 |
| `/analytics.js` | 有界統計 API client 與無框架圖表 rendering |

Dashboard 使用 `/api/v1/cases`、`/api/v1/cases/:id/events`、`/api/v1/stats/summary`、`/api/v1/stats/daily`、`/api/v1/stats/analytics` 與 `/health`。Live Feed、詳情與歷史頁都顯示官方 `case_class`，首頁可用案類下拉選單篩選緊急救護、火災、災害搶救等實際出現的值。

進階分析頁只接受最近 7、30 或 90 天，避免任意無界查詢。內容包含每日趨勢、24 小時與星期分布、案類、案別、行政區、分隊派遣觀察量、最新狀態、事件類型以及 crawler 可靠性。分隊統計不能解讀為人力負荷；事件時間也只代表系統觀察時間。圖表以原生 DOM、`progress` 與 CSS 建立，不載入第三方圖表程式庫，也不使用動態 `innerHTML`。

消防局資料由 Worker Cron 每分鐘在背景同步，與是否有人開啟 Dashboard 無關。瀏覽器每 60 秒重新讀取 D1 中已保存的結果；頁面不可見時不主動輪詢。首頁一次取得有上限的完整 `ACTIVE` snapshot，供 Live Feed、地圖與 client-side filters 共用，不再為案件與地圖重複查詢。

首頁只呈現即時案件。`NOT_LISTED` 與當日完整案件由 `/history` 查詢；`NOT_LISTED` 只代表連續完整 crawl 未在官方列表中看見，不等於已完成。歷史頁依日期讀取當日所有 cursor pages（設有瀏覽器端上限），資料仍留在同一個 `cases` table，不做刪除或搬移。

「立即同步」只重新讀取 TCFD Tracker API（不會額外觸發一次消防局 crawler），會顯示旋轉圖示與完成回饋。「下次同步」倒數代表瀏覽器下一次讀取已保存資料的時間，不代表消防局一定會在該秒發布新資料；手動同步或分頁恢復後會重新開始 60 秒週期。倒數不是 live region，避免讀屏軟體每秒朗讀，實際同步結果另由隱藏的 polite status 宣告。地圖固定顯示全部已定位且尚未觀察為 `RETURNED` 的 `ACTIVE` 案件，不會因 Live Feed 篩選而漏掉其他進行中案件。前端 API fetch 使用 `no-store`，且刷新鎖一定在 `finally` 釋放；單次網路或 marker render 失敗不會永久停止後續輪詢。

## Live diff 與 motion

- `src/dashboard/case-diff.ts` 以後端 `case.id` 比較相鄰的成功 snapshot，辨識 `CASE_CREATED`、`STATUS_CHANGED`、`UNITS_CHANGED`、`CASE_NOT_LISTED` 與 `CASE_REAPPEARED`。
- 初次載入只建立 baseline；相同資料不觸發 animation。離開分頁超過 2 分鐘後回來會靜默同步。單次差異超過 6 個時會抑制狀態、派遣與離場動畫，但若其中包含新案件，仍只保留時間排序最新一件的 `CASE_CREATED` motion，避免動畫風暴同時不漏掉最重要的變化。
- `CASE_CREATED` 使用 list slide/fade、NEW badge、soft highlight 與 marker pop-in；狀態或派遣更新只動局部欄位；離開即時列表先顯示正確文字再淡出。
- list node 與 Leaflet marker 都 keyed by `case.id` 並增量更新。新案件可短暫聚焦並回到全體預設範圍；使用者 click/tap 案件時才直接 `panTo`，手動操作地圖會取消自動鏡頭。
- Desktop 使用結構化 list；Mobile 在 700px 以下改為 cards，地圖維持 250–270px。主導覽與系統狀態在 Mobile 保持可見，歷史案件 table 會轉為帶欄位標籤的 cards，不再要求橫向捲動。`prefers-reduced-motion` 會停用 pop-in、鏡頭、FLIP 與位移，保留文字提示。

## 全台／縣市 scope

- 首頁 scope selector 只列出 runtime config 中已啟用且有 adapter 的來源；unavailable/unverified 來源只出現在 `/api/v1/sources` 涵蓋狀態，不提供誤導性的空選項。
- 全台模式 API 不加 filter，每筆 Live Feed 顯示縣市 badge；KPI 使用「今日公開案件／即時案件／目前有資料縣市／案件最多縣市」。
- 單一來源模式以 `source_id` filter 查 cases/stats，KPI 改回分隊與行政區，地圖切到該 SourceDefinition 的 center/zoom。
- 歷史與進階分析共用相同 scope；全台的行政區與分隊 labels 由 API 加上 municipality，避免跨縣市同名 merge。
- scope 切換是使用者操作，會重建 client baseline，避免把另一來源既有案件誤判為 CASE_CREATED。

## 地圖

消防局來源沒有提供經緯度；每分鐘 Cron 會在 crawler 完成後，以 API 可公開的位置文字進行 bounded Nominatim best-effort 定位並寫入 D1 `geocode_cache`。道路查詢無結果時，系統會再排入行政區 fallback；API 以 `coordinate_precision: "DISTRICT"` 明確標示，Dashboard 在 marker popup 顯示「行政區約略位置」，但不使用虛線圖示。Dashboard 只讀取已保存的座標並立即建立或更新標記，不會由每位訪客的瀏覽器逐筆查詢 Nominatim。這不是消防局提供的精確座標。

新案件在既有頁面輪詢中首次出現時會登記一次、最長 3 分鐘的聚焦資格；已有座標便立即執行 marker pop-in，尚在背景定位則在座標補齊時補做一次。地圖暫時聚焦該案件後，回到能一次看見全部目前案件的預設範圍；使用者在等待或動畫過程中操作地圖會取消這次自動聚焦。首次載入、長時間離開頁面後的靜默同步與 `prefers-reduced-motion` 模式不會啟動鏡頭動畫。狀態與派遣更新只更新資料及 marker，不觸發 pulse；一般後補定位也不觸發動畫，只有仍持有新案件聚焦資格者例外。

```text
https://nominatim.openstreetmap.org/search?format=jsonv2&...&q=<公開地址>
```

因此地圖是「地址搜尋結果」，不是消防局提供的精確座標。Dashboard 只使用 API 經 `PUBLIC_LOCATION_PRECISION` 處理後的 `location`：

- `FULL`：可能查詢完整來源地址。
- `ROAD`：只查詢道路層級。
- `DISTRICT`：只查詢行政區。

公開位置字串會由 Worker 傳送給 Nominatim 進行定位；成功、找不到與 bounded retry 狀態都保存在 D1，避免重複請求。道路查詢有結果時永遠優先於行政區 fallback；後續由約略座標提升為道路座標時，既有 marker 會原地安靜更新。每輪最多處理 5 個新位置、請求間隔至少 1.1 秒、回應有 timeout 與大小限制，並送出可辨識 User-Agent/Referer。正式公開前應完成隱私審查，建議優先評估 `ROAD` 或 `DISTRICT`。

## 安全措施

- API 資料全部以 `textContent` 建立，不使用動態 `innerHTML`。
- Content Security Policy 僅額外允許固定版本的 Leaflet CDN 與 OpenStreetMap 圖磚；瀏覽器 `connect-src` 維持同源。
- 設定 `X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy` 與限制式 `Permissions-Policy`。
- 不要求瀏覽器 geolocation 權限。
- Dashboard 不直接取得 `location_raw`；公開精度仍由 server config 控制。

## 本機預覽

```bash
pnpm db:migrate:local
pnpm dev
```

開啟 Wrangler 顯示的 localhost URL。若 local D1 尚無案件，案件表格會顯示沒有符合條件的案件。
