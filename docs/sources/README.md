# 公開來源與涵蓋狀態

下表保留 2026-10-11 的部署紀錄，臺北、新北、桃園、嘉義市與澎湖另依 PR #28 合併後的程式更新。此清單描述「公開逐案資料能否安全接入」，不是各縣市消防服務完整度。`enabled` 是 registry adapter 能力；實際部署另由 `INGEST_SOURCE_IDS`（抓取／shadow）、`COLLECTOR_SOURCE_IDS`（Collector ownership）與 `PUBLIC_SOURCE_IDS`（公開）控制。

2026-10-11 的 production 有 12 個 PUBLIC；CYI、TAO 為 Collector Shadow。既有七個 DTS 與 CYQ、TTT 已逐來源切換 Collector 並完成 public quality gate；表中的部署紀錄不能代表當前正式環境，不應從「D1 有 rows」反推目前 transport 或 visibility。

| source id | 縣市 | availability | coverage（火災／救護／救援） | adapter | parser | registry enabled | 部署紀錄或資料模式 |
|---|---|---|---|---|---|---:|---:|
| `taipei-fire` | 臺北市 | available | 是／是／未知 | `taipei-json`，清單版本保留重複列 | JSON | 是 | `LIVE_UNRESOLVED`，依部署設定 |
| `new-taipei-fire` | 新北市 | unverified | 未知／未知／未知 | 案件來源未驗證，送醫目的地另由資源快照提供 | GeoJSON | 否 | 資源地圖依旗標，任務不計入案件統計 |
| `keelung-fire` | 基隆市 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | Collector / Public |
| `taoyuan-fire` | 桃園市 | limited | 是／是／是 | `taoyuan-html`，須完整分頁，案別修正可能導致識別變動 | HTML | 是 | `LIVE_UNRESOLVED`，依部署設定 |
| `hsinchu-city-fire` | 新竹市 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | Collector / Public |
| `hsinchu-county-fire` | 新竹縣 | unavailable | 否／否／否 | 「即時災情」為數日到數週間隔的手動公告，不是 live case feed；`NO_PUBLIC_REALTIME_SOURCE_FOUND` | — | 否 | Disabled |
| `miaoli-fire` | 苗栗縣 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | Collector / Public |
| `taichung-fire` | 臺中市 | available | 是／是／未知 | `taichung-list` | `taichung-list@1.3.0` | 是 | Direct / Public |
| `changhua-fire` | 彰化縣 | available | 是／是／未知 | `changhua-list` | `changhua-list@0.1.0` | 是 | Direct / Public |
| `nantou-fire` | 南投縣 | available | 是／是／未知 | `nantou-html` | `nantou-main-table@0.1.0`；真實空頁待驗證 | 是 | Direct / Public |
| `yunlin-fire` | 雲林縣 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | Collector / Public |
| `chiayi-city-fire` | 嘉義市 | limited | 是／否／未知 | `chiayi-city-html`，限火警，案別修正可能導致識別變動 | HTML | 是 | `LIVE_UNRESOLVED`，依部署設定 |
| `chiayi-county-fire` | 嘉義縣 | limited | 未知／未知／未知 | `chiayi-county-html` fixture／live probe／Pi signed-ingest staging 與 production quality gate 完成 | `chiayi-county-cases@0.1.0` | 是 | Collector / Public |
| `tainan-fire` | 臺南市 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | Collector / Public |
| `kaohsiung-fire` | 高雄市 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | Collector / Public |
| `pingtung-fire` | 屏東縣 | available | 是／是／未知 | `pingtung-html` prototype；重查未見 hidden official ID，`IDENTITY_BLOCKED` | `pingtung-news119@0.1.0` | 否 | Disabled |
| `yilan-fire` | 宜蘭縣 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | Collector / Public |
| `hualien-fire` | 花蓮縣 | unavailable | 否／否／否 | none；`NO_PUBLIC_REALTIME_SOURCE_FOUND` | — | 否 | Disabled |
| `taitung-fire` | 臺東縣 | limited | 是／是／未知 | 官方 DTS 六欄；staging、production Shadow 與 quality gate 完成 | `dts@1.0.0` | 是 | Collector / Public |
| `penghu-fire` | 澎湖縣 | limited | 未知／未知／未知 | `dts`，來源僅提供 HTTP，無法驗證上游傳輸 | DTS | 是 | `LIVE_UNRESOLVED`，[PR #28](https://github.com/anclrevv/tccfd-tracker/pull/28) 記錄公開即時驗收，不計入正式案件統計 |
| `kinmen-fire` | 金門縣 | unavailable | 否／否／否 | none；`NO_PUBLIC_REALTIME_SOURCE_FOUND` | — | 否 | Disabled |
| `lienchiang-fire` | 連江縣 | unavailable | 否／否／否 | none；`NO_PUBLIC_REALTIME_SOURCE_FOUND` | — | 否 | Disabled |

`limited` 表示公開欄位、案件種類或位置精度有限，不表示來源失效。任何來源只有在 live probe、最小 fixtures、Parser Guard、identity、狀態 mapping 與 local D1 測試完成後才可加入 `INGEST_SOURCE_IDS`；要升級 public 還需完成 shadow observation 與 promotion gate。

## 2026-10-11 nationwide readiness audit

- Production runtime 仍為 12 個 Public、CYI／TAO 兩個 Collector Shadow；TPE／PIF diagnostic 沒有進 ingestion、cases 或 Public API。六項 runtime source／Collector／Telegram 設定與 repository production config 一致。
- 本次 forensic query snapshot 中，CYI 有 7,120 次成功 observation、8 個 distinct source keys、`max_rows=1`。其中 3 組同秒、同地點、同分隊的記錄在相鄰輪詢只改變案別，現行 key 各產生新的 `CASE_CREATED` 與舊 key 的 `CASE_NOT_LISTED`；不再只標為樣本不足，而是確認 identity churn，維持 Shadow。
- 本次 forensic query snapshot 中，TAO 有 6,781 次 observation（6,590 completed）、703 個 distinct source keys、最多 15 案、`valid_empty=0`。離線唯讀 replay 確認 21 組案別修正 churn，另有 1 組尚不能排除合法多案的地點修正候選；全部相隔約一個輪詢週期且各造成新的 `CASE_CREATED`／舊 key `CASE_NOT_LISTED`。另有同時間、同地點、同分隊但不同案別同時存在的反例，故不能簡單從 identity 移除案別。維持 Shadow。
- TPE 當日匿名 API 仍只有既有 12-field union，沒有 official stable ID；PIF HTML 仍只有五個 visible cells，沒有 hidden ID、detail parameter 或 second-level timestamp。兩者維持 Diagnostic／Identity blocked。
- NWT menu 仍只公開 `rescue` vehicle/task GeoJSON；PEN 官方頁仍只連 plaintext HTTP DTS；HSQ、HUA、KIN、LIE focused recheck 未發現新的官方逐案 live feed。
