# nantou-fire（南投縣）

- 官方網址：`https://www.ntfd.gov.tw/index.php?act=caselist`
- 最後驗證：2026-10-02；本機與獨立 Worker HTTP 200，`table.main_table` 六欄。
- 已觀察狀態包含 `已返隊`、`送醫中`；raw status 必須保留。
- 地址支援市、鎮、鄉；無已確認 official ID，時間只到分鐘。分頁與真實空清單尚未驗證。
- adapter／parser：`nantou-html`／`nantou-main-table@0.1.0` prototype；fixture 的 empty marker 為人工合成。
- availability／coverage／enabled：available；火災與 EMS；disabled。
