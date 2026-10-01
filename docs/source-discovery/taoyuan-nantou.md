# TAO／NAN Worker fetch variants，2026-10-01

使用獨立、無 D1／Cron／route／secret 的暫時 Worker `tcfd-source-diagnostic-20261001`，各 variant 獨立，不 retry，15 秒 timeout，只輸出 status、耗時、content type/length、body bytes、location/exception，不輸出案件 HTML。測完已刪除此 Worker。其結果只代表本次 Cloudflare Worker egress，不證明 firewall/ACL 原因。

| 來源 | variant | Worker 結果 |
|---|---|---|
| TAO | `fetch(url)` | 15,000 ms timeout |
| TAO | 明確 GET | 15,000 ms timeout |
| TAO | GET + Accept | 15,000 ms timeout |
| TAO | GET + User-Agent | 15,000 ms timeout |
| TAO | `redirect:manual` | 15,000 ms timeout |
| TAO | `redirect:follow` | 15,000 ms timeout |
| NAN | `fetch(url)` | 200，1,072 ms，46,062 bytes |
| NAN | 明確 GET | 200，182 ms，同 bytes |
| NAN | GET + Accept | 200，246 ms，同 bytes |
| NAN | GET + User-Agent | 200，229 ms，同 bytes |
| NAN | `redirect:manual` | 200，232 ms，同 bytes |
| NAN | `redirect:follow` | 200，214 ms，同 bytes |

官方 URL：[桃園](https://www.tyfd.gov.tw/cht/index.php?act=caselist)、[南投](https://www.ntfd.gov.tw/index.php?act=caselist)。本機 GET 均 200，HEAD 404，所以不能用 HEAD 當可達判斷。TAO 不能靠改常見 headers 解決，暫列 Worker direct incompatible candidate；NAN 本次已從 Worker 達 200，先前 1042 並非持續重現，後續可做獨立 adapter prototype。兩者目前仍不 ingest/public。
