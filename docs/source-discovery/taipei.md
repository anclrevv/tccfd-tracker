# 臺北市（TPE）案件 API discovery，2026-10-01

- 官方頁：<https://service119.tfd.gov.tw/service119/accCase>，本機 GET 200。`frontend.js` 提供 AJAX helper；`portalApp.js` 主要處理 flow；`service119App.js` 包含其他服務呼叫。真正案件 datagrid 請求定義在 **accCase 頁面內嵌 JS**，不是推測的 JS 檔名。
- 明確 endpoint：`POST https://service119.tfd.gov.tw/service119/citizenCase/caseList`，jQuery EasyUI `datagrid`，`queryParams: {t: Math.random()}`，`Content-Type: application/x-www-form-urlencoded`。`pagination: false`、`pageSize: 10` 是 widget 設定，不足以推論 API 已完整分頁。
- 本機無 cookie／session 的單次 POST：HTTP 200，`application/json`，`{total, rows}`，觀察時 `rows.length=33`。欄位：`inTime, dpKdid, csKindName, csCodeName, caseStatus, csPlaceFuzzy, fuzzyAble, fuzzyX, fuzzyY`。未見明確官方案件 ID；`dpKdid` 為類別語意，不可當 ID。
- 隔離的暫時 Worker 以同樣 POST：HTTP 200、約 2.7 秒、同樣的 response keys/row keys。未驗證更多輪次、empty schema、identity 穩定性、可能的查詢上限。
- 座標是來源為不同類型案件選擇公開精度後的 map input；需先驗證語意與隱私政策，不能直接視為精確案件座標。
- 目前不修改 registry、也不啟用 ingestion；下一步先存匿名最小 JSON fixtures 與明確的 JSON guard。

## 2026-10-02 identity 與分頁補充

再次檢視官方頁面內嵌程式：datagrid 實際設定 `pagination:false`、`pageSize:10`、POST `citizenCase/caseList`，只帶隨機 `t`；不能單憑 `pageSize` 推論伺服器截斷。兩次相隔約 2.5 秒、免 cookie 的 bounded POST 均回 `total=rows.length=17`，17 個由 `inTime|csKindName|csCodeName|csPlaceFuzzy` 暫組的比較鍵都相同，沒有觀察到變更。這只證明短暫窗口內一致，**不證明鍵穩定或不存在隱藏分頁**。

回應只有 `inTime, dpKdid, csKindName, csCodeName, caseStatus, csPlaceFuzzy, fuzzyAble, fuzzyX, fuzzyY`，沒有已確認官方案件 ID；`dpKdid` 是分類碼。頁面明確將 `csPlaceFuzzy` 作公開模糊地點，且按案類／`fuzzyAble` 決定是否使用 `csX/csY` 或 `fuzzyX/fuzzyY` 於地圖。不得把模糊地址或座標當成精確案件位置。Adapter 前仍需跨多輪記錄狀態／地址是否修改，評估 synthetic collision，驗證合法空清單、完整性與欄位限制；本輪不啟用。

## 2026-10-04 live identity probe

兩次相隔 5 秒的 bounded POST 都回 `total=rows.length=16`，response hash 相同；以 `inTime|csKindName|csCodeName|csPlaceFuzzy` 比較時，當下沒有重複鍵。回應另外包含 `csPlace, csX, csY`，但官方公開 UI 使用的是 `csPlaceFuzzy`，adapter 不得把較精細的內部欄位誤當公開地址。

短時間相同 snapshot 仍無法證明 composite identity 能跨狀態更新保持穩定，也無法排除同時間、同分類、同模糊地點的合法碰撞。因 API 沒有已確認的官方 stable ID，目前結論為 **`IDENTITY_BLOCKED`**；不建立 speculative production identity、不進 Shadow。
