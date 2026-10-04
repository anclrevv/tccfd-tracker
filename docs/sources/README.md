# 公開來源與涵蓋狀態

最後驗證：2026-10-01。此清單描述「公開逐案資料能否安全接入」，不是各縣市消防服務完整度。`enabled` 是 registry adapter 能力；實際部署另由 `INGEST_SOURCE_IDS`（抓取／shadow）與 `PUBLIC_SOURCE_IDS`（公開）控制。Stage A 只有臺中 public；Shadow rollout 可讓已驗證 DTS source 先 ingest 而不公開。

2026-10-02 **未部署的 Collector 準備版**：七個 DTS registry 來源維持 `transport=DIRECT`、標記 `collectorEligible=true`；只有設定 `COLLECTOR_ENABLED=true` 並逐一加入 `COLLECTOR_SOURCE_IDS` 才會明確切換。這不表示 Worker→DTS 連線問題已解決。下表 `registry enabled=是` 只表示有 adapter，不能據此宣稱 collector 已上線；production 切換前仍需 0009/0010、staging 與逐來源 gate。

| source id | 縣市 | availability | coverage（火災／救護／救援） | adapter | parser | registry enabled | 實際部署 |
|---|---|---|---|---|---|---:|---:|
| `taipei-fire` | 臺北市 | available | 是／是／未知 | 待完成 `taipei-json` | — | 否 | 否 |
| `new-taipei-fire` | 新北市 | unverified | 未知／未知／未知 | 待驗證地圖 API | — | 否 | 否 |
| `keelung-fire` | 基隆市 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | Shadow candidate |
| `taoyuan-fire` | 桃園市 | limited | 是／是／未知 | `taoyuan-html` fixture／live probe／Pi signed-ingest staging 完成；空清單仍 fail-closed | `taoyuan-table-classic@0.1.0` | 是 | 否 |
| `hsinchu-city-fire` | 新竹市 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | Shadow candidate |
| `hsinchu-county-fire` | 新竹縣 | unavailable | 否／否／否 | none | — | 否 | 否 |
| `miaoli-fire` | 苗栗縣 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | Shadow candidate |
| `taichung-fire` | 臺中市 | available | 是／是／未知 | `taichung-list` | `taichung-list@1.3.0` | 是 | **是** |
| `changhua-fire` | 彰化縣 | available | 是／是／未知 | `changhua-list`（Shadow canary ready；仍 disabled） | `changhua-list@0.1.0` | 否 | 否 |
| `nantou-fire` | 南投縣 | available | 是／是／未知 | `nantou-html` prototype | `nantou-main-table@0.1.0`；真實空頁待驗證 | 否 | 否 |
| `yunlin-fire` | 雲林縣 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | Shadow candidate |
| `chiayi-city-fire` | 嘉義市 | limited | 是／否／未知 | `chiayi-city-html` fixture／official valid empty；待 staging active row | `chiayi-city-cases@0.1.0` | 否 | 否 |
| `chiayi-county-fire` | 嘉義縣 | limited | 未知／未知／未知 | `chiayi-county-html` fixture／live probe／Pi signed-ingest staging 與 production Shadow quality gate 完成 | `chiayi-county-cases@0.1.0` | 是 | 是 |
| `tainan-fire` | 臺南市 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | Shadow candidate |
| `kaohsiung-fire` | 高雄市 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | Shadow candidate |
| `pingtung-fire` | 屏東縣 | available | 是／是／未知 | `pingtung-html` prototype | `pingtung-news119@0.1.0` | 否 | 否 |
| `yilan-fire` | 宜蘭縣 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | Shadow candidate |
| `hualien-fire` | 花蓮縣 | unavailable | 否／否／否 | none | — | 否 | 否 |
| `taitung-fire` | 臺東縣 | limited | 是／是／未知 | 官方 DTS 六欄 live probe／fixture／identity guard | `dts@1.0.0` | 是 | 待 Collector staging |
| `penghu-fire` | 澎湖縣 | unverified | 未知／未知／未知 | none | — | 否 | 否 |
| `kinmen-fire` | 金門縣 | unavailable | 否／否／否 | none | — | 否 | 否 |
| `lienchiang-fire` | 連江縣 | unavailable | 否／否／否 | none | — | 否 | 否 |

`limited` 表示公開欄位、案件種類或位置精度有限，不表示來源失效。任何來源只有在 live probe、最小 fixtures、Parser Guard、identity、狀態 mapping 與 local D1 測試完成後才可加入 `INGEST_SOURCE_IDS`；要升級 public 還需完成 shadow observation 與 promotion gate。
