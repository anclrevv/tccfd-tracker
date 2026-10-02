# 南投縣 `nantou-fire` — adapter prototype

2026-10-02 bounded GET 實測 `https://www.ntfd.gov.tw/index.php?act=caselist`：本機 HTTP 200；獨立診斷 Worker 的六種 GET variant 亦全部 200。正式 registry 維持 `DIRECT`、`enabled=false`，不得直接進 Shadow。

案件位於唯一 `table.table.main_table`，`thead` 六欄依序為「受理案件時間、案類、案別、發生地點、派遣分隊、執行狀況」，`tbody tr` 中每個 `td` 有對應 `data-th`（第一欄為「受理案件」）。頁面另有 HTML 註解中的範例列，parser 必須先移除註解。觀察到緊急救護、其他／捉蛇等案類；狀態含已返隊、送醫中。時間只到分鐘。沒有確認穩定官方 case ID、真實空頁 marker 或案件清單 pagination。

`nantou-main-table@0.1.0` 使用 exact header/cell-label guard，保留 raw class/type/location/unit/status；未知 status 仍為 `UNKNOWN`。Synthetic identity 以 source namespace、分鐘時間、案類、案別及保守地址正規化計算，狀態和單位不參與；同分鐘同地點同案別可能撞 key。`test/fixtures/sources/nantou/valid-empty.html` 是**人工合成且未經官方真實空頁驗證**；runtime 看到該 zero-row signature 會 fail closed，絕不推進 missing reconciliation。若正式來源顯示其他 empty/pagination 結構，必須先改 guard、補 live fixture 與測試，再評估 Shadow。
