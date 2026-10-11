# penghu-fire（澎湖縣）

- 官方入口：`https://www.penghu.gov.tw/phfd/`
- 最後驗證：2026-10-05；官方入口三處都只連到 `http://210.241.42.144:8080/DTS/caselist/html`，未發現 HTTPS mirror／API／reverse proxy。對相同 IP:port 的正常 TLS probe 失敗（未使用 `-k`），不能視為 HTTPS upstream。
- Live probe 為 HTTP 200、3,453 bytes、七欄 DTS schema、10 rows；當下未見 pagination 或 form。
- 該官方 feed 僅提供明文 HTTP IP endpoint。既有 Collector 強制 HTTPS，不為單一來源關閉 TLS／origin integrity；在官方提供 HTTPS 或可驗證的安全 transport 前不得 ingestion。
- adapter／parser：none。
- availability／coverage／enabled：`TRANSPORT_BLOCKED`；逐案 feed 已發現但 transport 不符合 production 安全要求；disabled。

## 2026-10-11 focused recheck

HTTPS 官方首頁仍在多處明確連向同一個 `http://210.241.42.144:8080/DTS/caselist/html`；沒有 HTTPS mirror、官方 reverse proxy 或 HTTPS API 線索。transport policy 不變，不以 Pi 可讀 plaintext HTTP 作為繞過，因此維持 **`TRANSPORT_BLOCKED`**。
