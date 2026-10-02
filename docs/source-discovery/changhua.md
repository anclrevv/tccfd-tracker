# 彰化縣（CHA）來源診斷，2026-10-02

- 官方 URL：<https://www.chfd.gov.tw/RealInfo/index.aspx?Parser=99,3,29>。2026-10-02 本機 bounded GET 兩次均為 200、無 redirect，約 62.1 KB／60.9 KB、0.35／0.27 秒；先前 Worker 診斷 GET 200，約 1.1 秒。本輪沒有建立或部署 temporary Worker。
- 真實 DOM：`ul.list.rwd-table[role=grid]`；標題 `li.list_head` 七欄依序為序號、受理時間、案類、案別、發生地點、派遣分隊、執行狀況。案件列為 `li.list_date`，每欄 `span[role=gridcell]`；欄內重複 `sr-only` 標籤，地點有 Google Maps 連結。
- 觀察到受理時間格式 `YYYY/MM/DD HH:mm:ss`；地址可為 `○○鄉／鎮／市`，也可能包含「透過經緯度轉換 GIS 座標」描述。不能逕將 Maps URL 視為官方案件 ID。
- 兩次快照分別為 10 與 9 筆；第二次的 9 筆全部沿用相同 source key，沒有 snapshot 內 collision，另有一筆自然離開列表。這只證明觀察窗口內 identity 穩定，不是永久保證。
- 實際狀態為：`已出勤 → DISPATCHED`、`到達現場 → ARRIVED_SCENE`、`送往醫院 → TRANSPORTING`；`到達醫院` 與 `搶救中` 保留 raw 並映射 `UNKNOWN`，未憑語意猜測 canonical mapping。
- 兩份 HTML 均未見 pagination class/token、next/page 參數、頁碼或案件列表 POST；只見同一 canonical caselist link。就目前結構而言，一次 GET 是完整的 active snapshot；這不是來源未來永遠無分頁的保證，adapter 會在整頁出現 pagination 線索時 fail closed。
- `changhua-list@0.1.0` parser 有專屬 exact-header guard、row guard 與未知狀態保留；四份最小 fixtures 中 `valid-empty.html` 是**依真實 DOM 合成**，空清單官方文案尚未實際驗證。即使 synthetic marker 可供 parser contract 測試，runtime 仍會拒絕 zero-row snapshot，避免誤推進 missing reconciliation。
- 準備狀態：**READY FOR SHADOW CANARY，但仍維持 disabled**。殘餘風險為真實 empty contract 未實證，以及需要在 Shadow 期間持續觀察 identity／snapshot row-count 行為。
