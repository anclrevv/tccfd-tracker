# 全台擴充準備

目前 production 仍只啟用經過實際 DOM、欄位語意與分頁驗證的 `taichung-fire`。本輪先完成「可安全增加來源」的基礎，不宣稱已涵蓋全台。

## 已完成的基礎

- `src/sources/registry.ts` 集中保存來源 ID、縣市代碼、名稱、時區、地圖中心與 geocoding 邊界。
- `cases.source_id`、`cases.jurisdiction_code` 與 `crawler_runs.source_id` 明確標示資料來源。
- 未來來源的 official / synthetic identity 會加入 source namespace，避免不同縣市使用相同官方編號或相同欄位時碰撞；既有臺中 key 保持不變。
- reconciliation 只會推進同一 source 的 `missing_streak`，避免某縣市本輪未抓取時被另一縣市誤判為離開列表。
- 地址 query、座標接受範圍與初始地圖位置由 source definition 提供，不再散落臺中硬編碼。
- `GET /api/v1/meta` 公開目前啟用來源與 scope；`additional_sources_enabled=false` 明確避免把「架構就緒」說成「資料已涵蓋」。

## 每新增一個縣市前的必要工作

1. 確認公開資料授權、robots / 使用政策與合理輪詢頻率。
2. 保存最小 HTML/JSON fixtures，驗證正常、空清單、改版、未知狀態與分頁。
3. 確認是否有官方案件 ID；沒有時為該來源定義可稽核的 synthetic identity。
4. 建立獨立 parser adapter 與 Parser Guard，不共用未經驗證的 DOM 假設。
5. 確認地址、行政區、案類、案別、分隊與狀態的語意差異。
6. 設定該縣市地圖與 geocoding 邊界；座標仍只視為 best-effort。
7. 以 fixture、live opt-in probe、local D1 migration 與 staging 驗證後，才加入 registry 並啟用排程。

## 尚未解決的全台議題

- 各縣市來源格式、更新頻率、可用頁數與服務穩定度不一致。
- 不同來源可能沒有相同狀態流程，不能硬套臺中 mapping 或強制 state machine。
- 一分鐘內逐一抓取全台可能接近來源 subrequest、CPU 或禮貌輪詢上限；正式擴充時應依來源分散排程，而不是在單一 invocation 無界迴圈。
- 統計 API 目前以所有已保存案件彙總；啟用第二來源前須加入 source / jurisdiction filters 與全台、縣市兩層 UI。
- Nominatim 公開服務不適合大規模全台地址批次定位；正式全台化前需重新評估定位服務與使用政策。
