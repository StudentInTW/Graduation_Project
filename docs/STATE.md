# 現況板（2026-12-27）

## 目標與期限
畢業專題 Contextual Learning Extension 的 v2 全面升級：可換 LLM、UI／UX 改版、閱讀模式改成「先回想，再回顧」。期限：未定（沒問）。

## 現況
- 全部在分支 `upgrade/v2` 的本機 commit（`git log main..upgrade/v2` 可看），**沒有 push**。
- mock 模式全過（commit `01e2f49` 的乾淨副本）：伺服器測試 20/20、評估集 12/12、e2e 33/33。
- 還沒測：真實 LLM（沒金鑰），以及右鍵選單、Alt+Shift+E、真的側邊面板（要手動試）。
- 安全審查 7 項已修。舊的 OpenAI 金鑰曾寫死在 OneDrive 同步的 `server.js`：已從檔案移除、從未進 git，但**還沒撤銷**。

## 下一步
1. Harry：到 OpenAI 後台撤銷舊金鑰。
2. Harry：買額度 → `server/.env.example` 複製成 `.env` 填三個值 → `cd server && npm run eval`。
3. Harry：Chrome 載入 `extension/`，在 archive.org 讀一段：查字、閱讀模式、回顧、書庫。
4. Claude：照評估或試用結果修。Harry 說「上架」就 push、開 PR、合併。

## 在跑的工作
無。

## 授權
照協作協定 §2：本機 commit 到 `upgrade/v2` 直接做；push／merge 等 Harry 說「上架」。本專案沒有額外授權。

## 紅線
- 金鑰只放 `server/.env`（已 gitignore），不進程式碼、不進對話；他貼了就提醒他換。
- 只在本專案的 repo commit，不在家目錄的 repo。

## 待練
- （提議中，約 2 分鐘）換真模型前先猜：評估集 12 題會過幾題、p50 延遲多少；跑完並排對照。

## 母版檔案
- 程式：`extension/`、`server/`（設定範本 `server/.env.example`）
- 驗收：`tools/e2e/run.mjs`；截圖在 `tools/e2e/out/`（不進 git）
- 文件：`README.md`、`docs/ARCHITECTURE.md`、`docs/DECISIONS.md`、`docs/LEDGER.md`、`docs/log/2026-12.md`、`docs/log/verify_2026-12-27_v2.md`
- v1 舊文件：`docs/v1/`（沒進 git）

## 代號表
| 代號 | 意思 |
|---|---|
| v1／v2 | 原版（彈出視窗、Mermaid 心智圖、寫死 OpenAI）／這次的升級 |
| mock 模式 | 伺服器不呼叫模型、回固定假答案，不需要金鑰 |
| eval | `server/eval` 的 12 題評估集 |
| e2e | 用真的 Chrome 跑完整流程的驗收腳本 |
| digest／recap／recall | 伺服器任務：每頁一行筆記／整段回顧／比對讀者的回想 |
