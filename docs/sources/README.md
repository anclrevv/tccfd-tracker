# 公開來源與涵蓋狀態

最後驗證：2026-10-01。此清單描述「公開逐案資料能否安全接入」，不是各縣市消防服務完整度。`enabled` 分成 registry 能力與實際部署設定兩層；目前 `wrangler*.jsonc` 仍只排程 `taichung-fire`（Stage A）。

| source id | 縣市 | availability | coverage（火災／救護／救援） | adapter | parser | registry enabled | 實際部署 |
|---|---|---|---|---|---|---:|---:|
| `taipei-fire` | 臺北市 | available | 是／是／未知 | 待完成 `taipei-json` | — | 否 | 否 |
| `new-taipei-fire` | 新北市 | unverified | 未知／未知／未知 | 待驗證地圖 API | — | 否 | 否 |
| `keelung-fire` | 基隆市 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | 否 |
| `taoyuan-fire` | 桃園市 | available | 是／是／未知 | 待完成 HTML | — | 否 | 否 |
| `hsinchu-city-fire` | 新竹市 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | 否 |
| `hsinchu-county-fire` | 新竹縣 | unavailable | 否／否／否 | none | — | 否 | 否 |
| `miaoli-fire` | 苗栗縣 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | 否 |
| `taichung-fire` | 臺中市 | available | 是／是／未知 | `taichung-list` | `taichung-list@1.3.0` | 是 | **是** |
| `changhua-fire` | 彰化縣 | available | 是／是／未知 | 待完成 HTML | — | 否 | 否 |
| `nantou-fire` | 南投縣 | available | 是／是／未知 | 待完成 HTML | — | 否 | 否 |
| `yunlin-fire` | 雲林縣 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | 否 |
| `chiayi-city-fire` | 嘉義市 | limited | 是／否／未知 | 待完成 HTML | — | 否 | 否 |
| `chiayi-county-fire` | 嘉義縣 | unverified | 未知／未知／未知 | 待驗證 HTML | — | 否 | 否 |
| `tainan-fire` | 臺南市 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | 否 |
| `kaohsiung-fire` | 高雄市 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | 否 |
| `pingtung-fire` | 屏東縣 | available | 是／是／未知 | 待完成 HTML | — | 否 | 否 |
| `yilan-fire` | 宜蘭縣 | limited | 是／是／未知 | `dts` | `dts@1.0.0` | 是 | 否 |
| `hualien-fire` | 花蓮縣 | unavailable | 否／否／否 | none | — | 否 | 否 |
| `taitung-fire` | 臺東縣 | unverified | 未知／未知／未知 | endpoint 待確認 | — | 否 | 否 |
| `penghu-fire` | 澎湖縣 | unverified | 未知／未知／未知 | none | — | 否 | 否 |
| `kinmen-fire` | 金門縣 | unavailable | 否／否／否 | none | — | 否 | 否 |
| `lienchiang-fire` | 連江縣 | unavailable | 否／否／否 | none | — | 否 | 否 |

`limited` 表示公開欄位、案件種類或位置精度有限，不表示來源失效。任何來源只有在 live probe、最小 fixtures、Parser Guard、identity、狀態 mapping 與 local D1 測試完成後才可加入 `ENABLED_SOURCE_IDS`。
