# pingtung-fire（屏東縣）

- 官方網址：`https://pteoc.pthg.gov.tw/News119`
- 最後驗證：2026-10-05；HTTP 200，五欄 HTML table。live HTML 未新增 row `id`、`data-*`、hidden input、onclick parameter 或案件 detail/XHR contract；僅含 Bootstrap script。
- 受理時間只見分鐘精度；identity 必須明確納入來源限制，不可捏造秒數。
- 已確認是逐案 119 table；未見 official ID。既有 collision fixture 已證明同分鐘、同案類、同地點的不同派遣可合法同時存在，故分鐘級 synthetic identity 不安全；分頁與真實 empty marker仍未驗證。
- adapter／parser：`pingtung-news119@0.1.0` prototype 與匿名最小 fixture；遇到未知空清單 fail closed，尚不可進 SHADOW。詳見 [`../source-discovery/pingtung.md`](../source-discovery/pingtung.md)。
- availability／coverage／enabled：available；火災與 EMS；disabled。
