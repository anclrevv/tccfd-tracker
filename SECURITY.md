# Security Policy

## Supported version

目前只維護 `main` 最新版本。尚未發布正式語意化版本或長期支援分支。

## Reporting a vulnerability

請優先使用 GitHub repository 的 Private vulnerability reporting / Security advisory 功能私下回報。若該功能尚未啟用，請先由 repository owner 啟用，再提交完整細節。

請勿在公開 issue、討論或 pull request 中貼出：

- Telegram Bot token、channel ID 或任何 API credential。
- production D1 ID、Cloudflare account identifier 或內部操作紀錄。
- 可識別個人的完整案件地址或未遮罩的資料匯出。
- 可直接利用的漏洞步驟與仍有效的憑證。

回報內容建議包含受影響版本、重現步驟、影響、已知緩解方式，以及不含真實敏感資料的最小測試案例。

一般來源資料差異、未知狀態或 ParserStructureError 屬於資料品質／可靠性問題，可改用一般 issue 回報，但仍不得附上 secrets。

