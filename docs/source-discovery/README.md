# Non-DTS discovery（更新至 2026-10-02）

| Source | 進展 | 文件 |
|---|---|---|
| 彰化 CHA | 獨立 HTML adapter prototype；空清單待實證 | [changhua.md](changhua.md) |
| 屏東 PIF | 確認逐案五欄 feed，adapter prototype；分鐘 identity 歧義 | [pingtung.md](pingtung.md) |
| 臺北 TPE | 找到公開 POST JSON endpoint，本機與 Worker 可達；未建 adapter | [taipei.md](taipei.md) |
| 新北 NWT | 找到動態救援 GeoJSON；座標／feature 尚不能當案件 | [new-taipei.md](new-taipei.md) |
| 桃園 TAO／南投 NAN | Worker 六種 fetch variant：TAO timeout、NAN 200 | [taoyuan-nantou.md](taoyuan-nantou.md) |
| 南投 NAN | 六欄 DIRECT adapter prototype；真實空頁／分頁未驗證，維持 disabled | [nantou.md](nantou.md) |
| 嘉義市 CYI／嘉義縣 CYQ | 先前 Worker 530/1016、523；本輪未重新驗證，仍 defer | — |

所有新來源都維持非 PUBLIC／非 INGEST；不要因有 prototype 或 API URL 就直接開啟 reconciliation。頁面資料涉及位置，fixtures 僅保存 parser 必要的匿名最小結構，未保存完整 live HTML。
