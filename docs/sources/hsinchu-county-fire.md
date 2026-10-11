# hsinchu-county-fire（新竹縣）

- 官方入口：`https://fire.hsinchu.gov.tw/`
- 最後驗證：2026-10-05。官方有名稱為「即時災情」的頁面（`/cht/index.php?code=list&ids=262`），但頁面是勤務指揮科手動發佈的事件公告：最新兩筆相隔四天、後續列表相隔數日到數週，只有發佈日期、標題與 article id，沒有 active-case lifecycle、受理時間或即時完整列表。它不是本專案所需的逐案 live feed。
- 已查官方消防局網站、縣府公開資訊與即時案件線索；未找到匿名、公開的逐案 119 即時 feed。
- 新竹縣政府公開回覆說明，基於內政部消防署資安規範，目前不建置對外即時案件查詢；重大災害以官方網站、社群與 LINE 發布。這些公告不是逐案 live feed，不能作替代來源。
- adapter／parser：none。
- availability／coverage／enabled：`NO_PUBLIC_REALTIME_SOURCE_FOUND`；不宣稱逐案涵蓋；disabled。

2026-10-11 focused recheck 仍以縣府公開回覆為最明確 contract：基於 119 指揮派遣資安規範，暫不建置對外即時案件查詢；沒有新匿名逐案 feed。下次只在官方政策／入口變更時重查。
