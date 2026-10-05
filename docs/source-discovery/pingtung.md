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
