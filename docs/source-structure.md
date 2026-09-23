# 消防局來源結構確認

確認時間：2026-09-16、2026-09-18、2026-09-19、2026-09-21、2026-09-23（Asia/Taipei）

2026-09-17 的 opt-in probe 確認相同六欄 DOM、當時為單頁 10 筆。2026-09-18 實際觀察到 2 頁；2026-09-19 21:17 probe 再確認分頁動態增加到 3 頁且仍維持相同結構。結構化結果與限制見 [`source-probe.md`](source-probe.md)。

來源：臺中市政府消防局「即時災情」

## 實際 DOM

- 案件容器是 `ul.list.rwd-table`，不是 HTML `table`。
- `li.list_head` 含六個標題：受理時間、案類、案別、發生地點、派遣分隊、執行狀況。
- 每筆案件是一個後續 `li`，內含六個 `span.list_word`，欄位順序與標題相同。
- 地點欄內嵌 `.map_icon` 按鈕、modal 與 iframe；按鈕有 `js_addr`、`js_time`，但沒有官方案件 ID。
- `.update` 提供頁面的「最後異動時間」。

## Identity 與分頁

- 未發現案件詳情 link、案件 hidden input、`data-id`、Google Maps URL ID 或其他穩定官方案件 ID。
- 分頁會隨案件數動態出現。實際確認的 link 是 `/caselist/index.asp?Parser=99,8,226,,,,,,,,N`，2026-09-19 頁面可達第 1–3 頁。
- Fetcher 先從第一頁判斷官方宣告頁數，只接受同 HTTPS origin、同 path、同 filter 的已觀察分頁 link；一般 page query 與官方逗號尾碼格式都受 `CRAWL_MAX_PAGES` 限制。bounded prefix 內宣告不完整或格式不安全時整輪 fail closed；只有「官方頁數超過上限」會改成有界部分成功，並停止任何缺席／消失推論。
- 2026-09-19 21:17 的 live probe 實際取得 3 頁、22 筆，其中 21 筆為緊急救護。
- 2026-09-21 10:12 的 live probe 實際取得 4 頁、31 筆：緊急救護 28、火災 2、災害搶救 1；災害搶救的案別為「山域事故」。Crawler 會保存全部案類，`ems_count` 僅保留作來源組成診斷。
- 2026-09-23 production 來源再次宣告 4 頁，而 CPU 保護上限為 3。Parser `1.3.0` 起會抓前三頁、保存已觀察資料，並記錄 `listing_complete=false`；第四頁不會在該輪被觀察，也不會令前三頁 ingestion 失敗。

## 已觀察 edge cases

- 狀態實際看到：`已出動`、`已到達`、`已離院`、`返隊中`、`已返隊`。
- 其中一筆案件的執行狀況是空字串；應保存 raw 值並正規化為 `UNKNOWN`，不能令整輪失敗。
- 派遣分隊可為逗號分隔的多分隊。
- 每筆案件重複使用同一個 modal `id`，因此 parser 不可依賴 DOM ID 唯一性。
