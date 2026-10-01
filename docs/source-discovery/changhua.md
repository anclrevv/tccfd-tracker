# 彰化縣（CHA）來源診斷，2026-10-01

- 官方 URL：<https://www.chfd.gov.tw/RealInfo/index.aspx?Parser=99,3,29>。本機 GET 200，約 57 KB；先前 Worker 診斷 GET 200，約 1.1 秒。此次未再次從 Worker 驗證 adapter。
- 真實 DOM：`ul.list.rwd-table[role=grid]`；標題 `li.list_head` 七欄依序為序號、受理時間、案類、案別、發生地點、派遣分隊、執行狀況。案件列為 `li.list_date`，每欄 `span[role=gridcell]`；欄內重複 `sr-only` 標籤，地點有 Google Maps 連結。
- 觀察到受理時間格式 `YYYY/MM/DD HH:mm:ss`；地址可為 `○○鄉／鎮／市`，也可能包含「透過經緯度轉換 GIS 座標」描述。不能逕將 Maps URL 視為官方案件 ID。
- 實際狀態含空字串、到達現場、送往醫院、到達醫院；後者保留 raw 並映射 `UNKNOWN`，未憑語意新增未驗證 canonical mapping。
- 本輪頁面六筆，未見案件區塊內 pagination 或官方 case ID；不是無分頁的永久證據。
- `changhua-list@0.1.0` parser 有專屬 exact-header guard、row guard 與未知狀態保留；四份最小 fixtures 中 `valid-empty.html` 是**依真實 DOM 合成**，空清單官方文案尚未實際驗證。沒有明確 marker 時 parser 拒絕零筆，以免誤歸檔。
- 準備狀態：**adapter prototype；不可進 SHADOW**。需要實際空清單、分頁與更長時間 identity 穩定性驗證。
