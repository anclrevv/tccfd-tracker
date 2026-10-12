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

## 2026-10-05 bounded multi-poll identity study

- 保存 13 份完整 raw JSON snapshots 於本機 temporary research directory（不進 Git、不寫 D1）；有 timestamp 的 12 次從 `23:54:37Z` 至 `23:58:38Z`，每次約 20 秒。`total` 與 `rows.length` 每次相同，row count 依序出現 17、14、15；未見額外 request parameter、next URL 或 detail request。
- row key 聯集只有：`inTime, dpKdid, csKindName, csCodeName, caseStatus, csPlaceFuzzy, fuzzyAble, fuzzyX, fuzzyY, csPlace, csX, csY`。`csPlace/csX/csY` 只出現在部分 B/C 列；沒有任何 `id/caseId/caseNo/caseSeq/seq/taskId/eventId/dispatchNo` 類欄位或 nested object。當次 17 rows 中沒有 dispatch-unit 欄。
- 200 個 row instances 對應 18 個 `inTime|dpKdid|csKindName|csCodeName|csPlaceFuzzy` candidates；每份 snapshot 內，該 composite 與精確秒級 `inTime` 都沒有重複。這是正面但有限的 uniqueness evidence，不是對未來 collision 的證明。
- 一筆候選在 9 次連續 snapshot 中由 `已派遣` 改為 `已出勤`；`inTime`、`dpKdid`、案類／案別和公開模糊地點均未變。這證明 `caseStatus` 必須排除在 identity 外，也證明該 composite 可跨一次觀察到的 status update 穩定。
- 新案件插入與案件離開造成至少 18 次共用列的 index 改變，正式排除 row index／position 作 identity。沒有觀察到 location 修正或同秒 collision，亦未觀察到 valid-empty response。
- 重新下載並搜尋 `frontend.js`、`portalApp.js`、`service119App.js`：與此 public page 直接相關的 endpoint 仍只有 `citizenCase/caseList` 和 `appConfig/getMaps`；`getMaps` 是底圖設定。`onClickRow` 只以地點／TM97 座標呼叫地圖，無 case detail ID 或 detail endpoint。`portalApp.js` 出現的 `no/flowId/seq` 屬於其他 workflow UI，沒有與 citizen case list 連結證據。

### Candidate matrix

| candidate | cross-poll stability | uniqueness evidence | mutable-field independence | verdict |
|---|---|---|---|---|
| row index | FAIL（18 次重排） | 不適用 | 不適用 | reject |
| `caseStatus` | FAIL（已派遣→已出勤） | 不適用 | mutable | reject |
| `inTime` only | stable within sample | 當前無重複，但未證明跨未來案例 | 不足 entropy | reject |
| `inTime + dpKdid + csKindName + csCodeName + csPlaceFuzzy` | PASS（一次 status update） | 13 snapshots 未見重複 | status／row index 已排除；location update 未驗證 | **not accepted** |

結論維持 **`TPE_IDENTITY_BLOCKED`**：有秒級時間與一個 promising composite，但沒有官方 stable ID，也沒有足夠長期 update／reappearance／location-change 與 collision evidence 來安全採用它。不得實作 speculative adapter、不得進 staging 或 production Shadow。

## 2026-10-11 focused recheck

匿名 POST 再次 HTTP 200，回 `total=rows.length=18`；top-level 仍只有 `total,rows`，row key union 仍是既有 12 欄，沒有新增 `id/caseId/seq/taskId/eventId/dispatchNo`。單次 snapshot 沒有 same-second group 或 C4 collision，但這不構成唯一性證明。

隔離 Cloudflare diagnostic D1 仍只有先前 102 次 `HTTP_FAILURE_530`，沒有有效 row evidence；active Pi observer 的本機報告本輪因 SSH public-key authentication unavailable 無法唯讀取得，未以舊摘要或 Cloudflare failure records代替。TPE 因此維持 **Diagnostic / `IDENTITY_BLOCKED`**；下一次只在取得 Pi 長期報告、官方新增 stable ID/detail endpoint，或觀察到 composite collision/schema change時重開 adapter decision。

## 2026-10-11 evidence recovery attempt

Pi `192.168.1.249:22` 與既有 host key 可達，但目前 macOS SSH agent 沒有可用 identity，BatchMode 無法完成 public-key authentication；因此未宣稱取得 Pi 長期報告，也未新增或覆蓋 SSH key。repository 新增 aggregate-only `scripts/pi-observer-evidence-report.sh`，可由使用者在 Pi checkout 執行；它只讀 systemd 狀態、既有 report 與 bounded store size，不讀 env、secret 或 raw rows。

作為不取代長期資料的 fresh bounded check，本機隔離 observer 在 07:58–07:59 UTC 取得 2 個成功 snapshots、38 row instances、19 distinct C4；觀察到 1 次 status transition，C1–C4 collision、same-second group、location mutation、schema/completeness drift、valid-empty 與 official-ID candidate 都是 0。這只再次證明 C4 可跨一次 status update 穩定，不能證明唯一性；結論仍為 **`TPE_IDENTITY_STILL_BLOCKED`**。

## 2026-10-12 Pi long-term evidence recovered

經使用者已開啟的 Raspberry Pi Connect 遠端終端，以 non-root 使用者唯讀執行既有 aggregate report。觀測期間為 `2026-10-06T23:29:47.311Z` 至 `2026-10-11T23:36:08.304Z`：7,207 observations、7,206 successful、126,123 row instances、2,199 distinct C4；只有 1 次 `FETCH_FAILURE`，且 completeness drift 為 0。

長期 evidence 包含 125 組 same-second pairs、4,554 次 status transitions、57 個 location-mutation candidates、20 個 reappearance candidates。最關鍵的新證據是 **1 組 snapshot 內 C4 collision**：`2026-10-10T14:51:04.869Z` 同一 C4 candidate 對應 2 rows。Git 僅保存 aggregate metadata 與 candidate SHA-256，不保存模糊地點原文或 raw rows。

這個反例直接否決 `inTime + dpKdid + csKindName + csCodeName + csPlaceFuzzy` 作 universal identity；同時仍無 official-ID candidate、valid-empty candidate。結論從「promising but blocked」收斂為 **`TPE_COMPOSITE_REJECTED` / `TPE_IDENTITY_REJECTED`**。TPE 繼續保持 Diagnostic、不得建立正式 adapter、不得進 Staging/Shadow；只有官方新增可驗證 stable ID 或新的公開 detail contract 才重開 identity decision。
