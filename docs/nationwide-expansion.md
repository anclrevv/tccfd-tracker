# 全台公開來源架構與分階段啟用

系統已從「crawler 直接依賴臺中 parser」改成 source registry、deterministic scheduler 與 adapter registry。這代表程式可安全逐來源擴充，不代表已經完整涵蓋全台。來源矩陣與逐站證據見 [`sources/README.md`](sources/README.md)。

## 架構

```text
Cron
  → bounded source scheduler（interval/offset/MAX_SOURCES_PER_INVOCATION）
  → source-scoped D1 lease
  → SourceAdapter Registry
      ├─ taichung-list
      └─ dts（逐來源 exact schema）
  → Parser Guard
  → source-aware normalization / identity
  → source-isolated D1 reconciliation
  → API / Dashboard / Telegram formatter
```

`SourceDefinition` 集中保存 jurisdiction、municipality、attribution、availability、coverage、adapter、crawl policy、map 與 geocoding 邊界。runtime URL 只能取自 server-side registry，沒有任意 URL crawler API。

## 隔離保證

- lease name 是 `scheduled-crawler:<source-id>`，不同來源不互鎖；renew、fence、release 均驗證同一 source 與 owner token。
- `crawler_runs` 的 abandoned recovery、health 與最近成功查詢均以 `source_id` 限制。
- 只有該來源成功取得完整 listing 並通過 Parser Guard，才允許推進該來源 `missing_streak`。
- 來源 A 失敗、跳過或未排程，不會修改來源 B 的 cases/events/outbox/listing state。
- synthetic identity 加入 source namespace；`taichung-fire` 特別保留既有 key 演算法與資料相容性。
- geocoding 依每筆 case 的 `source_id` 選 municipality/viewbox/ranges，cache query 包含 municipality；Nominatim batch/rate limit 仍是全域共享。

## Scheduler 與資源上限

Cron 仍每分鐘觸發，但只執行符合 `minute % intervalMinutes === offsetMinutes` 的來源。單次最多 `MAX_SOURCES_PER_INVOCATION`；每分鐘來源保持 cadence，其餘 due sources以時間輪替，避免固定排序飢餓。來源各自具有 max pages、timeout、response bytes，並再受 global config 上限約束。程式不會 `Promise.all(22 × pages)`。

## Adapter family 規則

新竹市、苗栗、雲林、臺南、高雄、宜蘭與基隆已逐站 live 比對，確認可由 `dts` family 表達；family 仍為每個 `source_id` 指定 exact ordered headers。網址相似但欄位不同時（六欄、七欄、臺南編號）由 declarative schema 處理，任何缺欄、加欄、row 欄數改變都 fail closed。

## Rollout

- Stage A（production baseline）：`INGEST_SOURCE_IDS=taichung-fire`、`PUBLIC_SOURCE_IDS=taichung-fire`，驗證既有行為完全相容。
- Shadow stage：已通過 DTS Guard 的七個來源加入 `INGEST_SOURCE_IDS`，但 `PUBLIC_SOURCE_IDS` 仍只有 `taichung-fire`；真實資料累積 24–72 小時供 quality report 與 promotion gate 使用。
- Promotion stage：只有通過 parser stability、identity、status、reconciliation、geocode 與資源檢查的來源才個別加入 `PUBLIC_SOURCE_IDS`。
- 其餘來源仍維持 DISABLED，不能因 registry 或 live probe 成功而自動排程。

registry 中 `enabled=true` 代表 adapter 已具備本機啟用條件；真正 crawler 範圍由 `INGEST_SOURCE_IDS` 明確 allowlist，公開範圍由 `PUBLIC_SOURCE_IDS` 控制，後者必須是前者子集。unavailable/unverified 或沒有 adapter 的來源不能通過 config validation。

## 尚未解決的風險

- 公開 listing 可能只提供近期有限筆數，無法捕捉兩輪之間短暫出現的案件。
- synthetic identity 對來源地址修正仍有 ambiguity；不唯一時不猜測合併。
- 各站 status、位置精度、案件 coverage 不一致，不能做無條件完整度排名。
- 公共 Nominatim 不適合作為全台高量 geocoder；正式擴大前必須評估政策與替代方案，但不可透過加來源數量放大 request burst。
- Taipei/New Taipei及其他待完成 adapters 必須先驗證真正公開 endpoint；不繞過 CAPTCHA/WAF。
