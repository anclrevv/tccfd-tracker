# Contributing to TCFD Tracker

感謝協助改善 TCFD Tracker。請優先維護資料正確性、可追溯性與公開地址隱私，而不是增加功能數量。

## 開發流程

1. 使用 Node.js 24 與 repository 指定的 pnpm 版本。
2. 執行 `pnpm install --frozen-lockfile`。
3. 以新的 migration 檔變更 D1 schema；不要修改已發布的 migration。
4. 每個行為變更都應補充對應測試。
5. 提交前執行 `pnpm test`、`pnpm typecheck` 與 `pnpm exec wrangler deploy --dry-run`。

## Pull request 原則

- 不得提交 `wrangler.production.jsonc`、`.dev.vars`、Telegram token、production D1 ID 或其他 credentials。
- 一般測試不得依賴消防局網站、Telegram 或 remote Cloudflare resource。
- Live source 驗證必須保持 opt-in，使用 `pnpm source:probe` 執行。
- Parser 結構失效必須 fail closed；不能將解析失敗當成空案件列表。
- 案件離開官方列表不能推論為結案或已返隊。
- `case_events.observed_at` 是系統觀察時間，不是官方事件精確時間。
- 公開位置輸出必須遵守 `PUBLIC_LOCATION_PRECISION`。

## 問題回報

一般 bug、來源結構變更與資料品質問題可使用 GitHub issue。安全性問題請依 [`SECURITY.md`](SECURITY.md) 私下回報；不要在公開 issue 貼出 token、production ID、完整地址資料或其他敏感資訊。

