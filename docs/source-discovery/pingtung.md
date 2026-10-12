# 屏東縣（PIF）來源診斷，2026-10-01

- 官方 URL：<https://pteoc.pthg.gov.tw/News119>。本機 GET 200，約 40 KB；先前 Worker GET 200。
- 真實逐案資料：`table.table-hover.news-table`，`thead` 五欄「案類、發生地點、派遣分隊、執行狀況、受理時間」，`tbody > tr` 各有五個 `td`。頁面實際顯示多筆緊急救護案件，並非純新聞列表。
- 多數文字為 HTML 十六進位 numeric entities。時間只有 `YYYY/MM/DD HH:mm`，adapter 在內部補 `:00`；這表示**分鐘精度**，不能當成官方秒數。
- 未見逐案官方 ID、案別或已驗證 pagination。當同分鐘、同案類、同地點出現兩筆事件時 synthetic identity 可能相撞；現有欄位不足以無歧義區分。
- 本輪 HTML 未見 `<form>`、案件查詢 hidden input 或指向 `News119?page=…` 的分頁 link；頁面導覽中的 `/News119` 連結本身不是案件 pagination。這僅是此刻觀察，不能保證永遠不分頁。
- `pingtung-news119@0.1.0` 已有專屬五欄 Parser Guard 與最小匿名 fixture；空清單官方標記尚未確認，遇到零筆會 fail closed，不會觸發 NOT_LISTED。
- 準備狀態：**adapter prototype；不可進 SHADOW**。先驗證 minute-level collision、真實空清單與分頁。

## 2026-10-04 live structure probe

Live GET 為 HTTP 200、39,764 bytes；解析到 10 rows、固定五欄，頁面沒有 form 或可用的 pagination href。當下 10 個 `minute + class + location` 比較鍵皆不同，但這只能描述該 snapshot，不能排除未來同分鐘同案類同地點的真實多案碰撞。

官方仍未提供 stable row ID，real-empty DOM 也未取得；因此 adapter 繼續 fail closed，來源標記 **`PIF_IDENTITY_BLOCKED`**。HTTP 200 與目前沒有碰撞，不足以解除 identity／empty gate。

## 2026-10-05 hidden-field recheck

再次讀取官方 `/News119` live HTML（約 39 KB）後，案件列仍是純五個 `td`：案類、發生地點、派遣分隊、執行狀況、受理時間。未發現 row `id`、案件 `data-*`、hidden input、onclick parameter、detail URL、XHR contract 或帶秒數的隱藏 timestamp；頁面只載入 Bootstrap。

既有同分鐘／同案類／同地點 collision fixture 因此仍是決定性反例。未出現新的官方 entropy，維持 **`PIF_IDENTITY_BLOCKED`**；只在官方改版新增 stable field、detail endpoint 或高精度 timestamp 時重開。

## 2026-10-11 focused recheck

Live GET 仍為 HTTP 200、40,010 bytes、10 rows、固定五欄。案件 `<tr>` 仍沒有 row id、`data-*`、hidden input、onclick parameter、detail link 或 second-level timestamp；頁面未載入 source-specific XHR script，只有通用 Bootstrap。當下已有同分鐘同案類的多案，但地點／分隊不同；這再次說明 row index 與 minute-only key 不可用，卻沒有提供能解除既有 C4 collision fixture的新 entropy。

Pi observer 本機 report 本輪因 SSH public-key authentication unavailable 無法唯讀取得；repository-side report 沒有 Pi state，不能宣稱 0 observation 是 observer 真實狀態。PIF 維持 **Diagnostic / `IDENTITY_BLOCKED`**，不建立 adapter、不進 Shadow。

## 2026-10-11 evidence recovery attempt

Pi SSH transport 與既有 host key 可達，但目前 macOS SSH agent 沒有可用 identity，無法安全執行遠端 aggregate report；沒有建立新 key、沒有停用 host-key verification，也沒有猜 observer storage 狀態。可在 Pi checkout 執行 `scripts/pi-observer-evidence-report.sh` 取得 TPE/PIF service、report、retention store size 與 production Collector 的彙總狀態，輸出不含 secret 或 raw rows。

本機隔離 fresh check 取得 2 個成功 snapshots、20 row instances、10 distinct C4；每份 snapshot 都有 C1/C2/C3 collision groups，兩輪合計各 4 組，但 C4/C5 collision 皆 0。沒有 status/dispatch/location mutation、row reorder、reappearance、schema/completeness change、hidden ID 或 second-level timestamp。短期 C4 無碰撞不能推翻既有決定性 collision fixture；結論仍為 **`NO_SAFE_IDENTITY_FOUND` / `PIF_IDENTITY_STILL_BLOCKED`**。

## 2026-10-12 Pi long-term evidence recovered

使用 non-root Raspberry Pi Connect 終端唯讀執行既有 observer report。觀測期間為 `2026-10-07T10:56:14.930Z` 至 `2026-10-11T23:36:42.355Z`：6,520 observations、6,459 successful、59,093 row instances、622 distinct C4。C1/C2/C3 各有 1,739 組 collisions；此窗口 C4/C5 為 0，但這不能推翻 repo 既有的真實 C4 collision negative control。

長期資料觀察到 169 次 status transitions、4 次 dispatch mutations、3 次 location mutations、311 次 row reorders、24 次 reappearance candidates；再次證明 status、dispatch、location 與 row position 都不能被假設為 immutable identity。沒有 hidden-ID candidate、沒有 second-level timestamp、沒有 completeness drift。

另有 60 次連續的 `SCHEMA_DRIFT_ROW_3`，集中於 `2026-10-10T09:30:45.661Z` 至 `10:29:44.096Z`，之後自然恢復；observer 將它們保留為 failure，沒有當成 empty。加上 1 次 `FETCH_FAILURE`，總成功率仍高，但不改變 identity 判定。結論維持 **`NO_SAFE_IDENTITY_FOUND` / `PIF_IDENTITY_STILL_BLOCKED`**；只有官方提供 stable row/detail identifier 或可驗證更高精度 immutable entropy 才重開 adapter。
