# hualien-fire（花蓮縣）

- 官方入口：`https://www.hlcfd.gov.tw/`
- 最後驗證：2026-10-05。官方首頁僅見公告、新聞與登入／內部業務系統連結；舊 `dpro.hlcfd.gov.tw` public-link target 目前無 DNS，沒有可驗證的 HTTPS 逐案資料端點。
- 已查官方消防局網站、災情平台、ePCR／救護系統與頁面 API 線索；未找到匿名公開的逐案即時案件 feed。需登入的業務系統不嘗試繞過，新聞／災情公告也不當作 live case substitute。
- adapter／parser：none。
- availability／coverage／enabled：`NO_PUBLIC_REALTIME_SOURCE_FOUND`；不宣稱逐案涵蓋；disabled。

2026-10-11 focused recheck 只找到官方新聞、災害專區與應變中心災情彙整，未出現匿名逐案 119 active-case contract；結論不變。下次只在官方新增案件頁或 API 時重查。
