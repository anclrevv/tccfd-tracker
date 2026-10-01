# 來源完整性探測

來源探測是明確 opt-in 的線上檢查，不屬於一般 `pnpm test`，也不會永久保存完整 HTML。

```bash
SOURCE_ID=taichung-fire pnpm source:probe
SOURCE_ID=keelung-fire pnpm source:probe
SOURCE_ID=all pnpm source:probe
```

未指定時預設 `taichung-fire`。`all` 只探測 registry 中已具 adapter 且標記 enabled 的來源，並硬性限制最多 8 個，不會無界掃描全部候選。每個來源仍使用自己的 timeout、body size 與 page 上限。一般 `pnpm test` 不會連網。

探測沿用該 SourceAdapter 的 User-Agent、timeout、response size、分頁上限與 Parser Guard，輸出 source/adapter、抓取時間、HTTP status、Content-Type、ETag、Last-Modified、bytes、實抓頁數 `page_count`、官方宣告頁數 `source_page_count`、`listing_complete`、總列數、緊急救護子集列數、受理時間範圍、headers、pagination links、狀態詞彙、結構 fingerprint 與 source-specific parser version。正式 ingestion 會保存來源公開的全部案類；`ems_count` 只是來源組成診斷。

失敗會分類為：

- `NETWORK`：DNS、連線或 timeout。
- `HTTP`：來源回傳非成功狀態碼。
- `CONTENT_TYPE`：不是 HTML。
- `SIZE`：單頁超過設定上限。
- `PAGINATION`：bounded prefix 內存在不安全或不完整的分頁。單純超過設定上限會回傳 `listing_complete=false`，不偽裝成完整資料，也不視為 parser failure。
- `PARSER`：關鍵 DOM/header/row 結構改變，或資料無法正規化。

任何上述失敗都不會被當成「零案件」；正式 crawler 也不會進入 reconciliation，因此不會增加 `missing_streak`。

## 2026-09-21 實際結果

最近一次部署前探測：2026-09-21 10:12（Asia/Taipei）。

| 欄位 | 結果 |
|---|---|
| HTTP | `200` |
| Content-Type | `text/html; Charset=utf-8` |
| ETag / Last-Modified | 均未提供 |
| HTML size | `381,135` bytes（四頁合計） |
| page / row / EMS subset | `4 / 31 / 28` |
| 受理時間範圍 | `2026-09-20T20:02:31.000Z`–`2026-09-21T02:06:10.000Z` |
| pagination links | 第 1、2、3、4 頁，格式為 `Parser=99,8,226,,,,,,,,N` |
| case classes | 緊急救護 28、火災 2、災害搶救 1（案別為山域事故） |
| status vocabulary | 空字串、`已出動`、`已到達`、`已返隊`、`已離院`、`返隊中` |
| parser / fingerprint | `1.2.1` / `868fae9b6d9fea28ad86de6a32b687a8a522551f30e59cc4a9df300063dbecdc` |

六個 header 仍為：受理時間、案類、案別、發生地點、派遣分隊、執行狀況。官方頁面只有在案件量需要時才出現分頁；系統只跟隨頁面實際提供且通過安全驗證的 link，不合成或猜測未觀察到的頁碼。

上表是當時以至少四頁上限執行的歷史 probe。Production 目前為了控制 Workers Free 每分鐘 Cron CPU，`CRAWL_MAX_PAGES=3`；若同樣來源宣告四頁，報告會是 `page_count=3`、`source_page_count=4`、`listing_complete=false`。

## 解讀限制

結構 fingerprint 只描述 parser 所依賴的 DOM/header 形狀，不代表案件內容未變，也不能證明來源完整。當 `listing_complete=false` 時，超過上限頁面的案件明確不在本輪觀察範圍；系統會停用缺席推論。即使已抓取來源當下所有可見分頁，案件仍可能在兩次輪詢間短暫出現又消失；TCFD Tracker 不能保證捕捉未曾被任何一次輪詢觀察到的案件。

## 2026-10-01 12:45（Asia/Taipei）multi-source probe

`SOURCE_ID=all pnpm source:probe` 依序探測 8 個具 adapter 的來源；第一次執行在前六個成功後，由高雄 exact Guard 發現第一欄實際為換行的 `序 號`，因此當輪正確以 `PARSER` 失敗。加入高雄專屬 fixture/schema 後，個別重測高雄與宜蘭通過，最後再執行一次完整 `all` probe，8 個來源皆通過。沒有將 Guard 全域放寬。

| source | rows / EMS | pages | parser | 結果 |
|---|---:|---:|---|---|
| keelung-fire | 6 / 4 | 1 | `dts@1.0.0` | pass |
| hsinchu-city-fire | 10 / 5 | 1 | `dts@1.0.0` | pass |
| miaoli-fire | 5 / 4 | 1 | `dts@1.0.0` | pass |
| taichung-fire | 20 / 19 | 2 | `taichung-list@1.3.0` | pass，listing complete |
| yunlin-fire | 7 / 4 | 1 | `dts@1.0.0` | pass |
| tainan-fire | 19 / 12 | 1 | `dts@1.0.0` | pass |
| kaohsiung-fire | 22 / 21 | 1 | `dts@1.0.0` | source-specific Guard 修正後 pass |
| yilan-fire | 0 / 0 | 1 | `dts@1.0.0` | valid empty listing pass |

實際詞彙另出現 `已受理`、`已派遣`、`已到院` 與空字串。沒有充分語意證據的值維持 `raw_status` 並正規化為 `UNKNOWN`；不為了降低 UNKNOWN 數量猜測狀態。
