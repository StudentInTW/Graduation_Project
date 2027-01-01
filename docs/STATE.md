# 現況板（2027-01-01）

## 目標與期限
畢業專題 Contextual Learning Extension 的 v2 全面升級：可換 LLM、UI／UX 改版、閱讀模式改成「先回想，再回顧」。期限：未定（沒問）。

## 現況
- 2027-01-01 Harry 說 push：`upgrade/v2` 已推到 GitHub（公開 repo）並開 PR，**還沒合併進 main**。推之前掃過全部 20 個 commit，沒有任何金鑰；合併了遠端 main 上隊友（TSENG SHIH-PENG）改的 README，改寫成 v2 版，加了使用方法、「每人用自己的 API key」守則和常見問題。全新 clone 照 README 裝：伺服器測試 26/26、e2e 46/46、`.env` 確認被 gitignore。
- README 寫「repo 目前沒有 LICENSE 檔」（隊友原本寫 MIT 但沒有檔案），授權要 Harry 決定。
- **真的 OpenAI 接通了**：`gpt-5.4-mini`，eval 12/12，p50 1.8 s，一輪約 US$0.012（見 LEDGER）。第一次 11/12，recap 題目被丟掉，已修（`a86faea`：OpenAI 改用固定格式回答）。
- mock 模式全過：伺服器測試 26/26；e2e 46/46（含 13 項新的 PDF 檢查，PDF 閱讀頁的 commit）。
- 實機（Harry 用 **Edge**、筆電觸控板，2026-12-27）：側邊面板、連線綠點、archive.org 選句子出解釋卡片都正常（截圖）。Edge 內建 PDF 檢視器裡選字、右鍵都沒反應 → Harry 同意後做了 **PDF 閱讀頁**（`extension/reader.html`，PDF.js 6.5.438 legacy 版，4.4 MB）：查詢、閱讀模式、回顧的頁面連結都能用，e2e 在 Chrome 122 驗過；**在 Edge 上還沒試**。
- 還沒測：Edge 上的 PDF 閱讀頁、閱讀模式與回顧流程（真模型）、Alt+Shift+E、中文或掃描 PDF。
- 舊的 OpenAI 金鑰曾寫死在 OneDrive 同步的 `server.js`：已從檔案移除、從未進 git。Harry 已存新金鑰；舊的有沒有撤銷**未確認**。

## 下一步
1. Harry：在 `edge://extensions` 按擴充功能卡片上的重新載入（↻），開一個網路上的 PDF → 面板按「Open in PDF reader」；再用「Reading a PDF? Open it here」開電腦裡的 PDF。選字、Read 分頁的閱讀模式各試一次。
2. Harry：確認舊金鑰已在 OpenAI 後台撤銷。
3. Harry：決定 PR 要不要合併進 main（別人 clone 預設拿 main，合併前他們拿到的還是 v1）；決定專案授權（要不要加 LICENSE）。
4. Claude：照實機感受調提示詞或介面。

## 在跑的工作
無。

## 授權
照協作協定 §2：本機 commit 到 `upgrade/v2` 直接做；2027-01-01 Harry 授權 push `upgrade/v2`；merge 進 main 仍要他說。本專案沒有額外授權。

## 紅線
- 金鑰只放 `server/.env`（已 gitignore），不進程式碼、不進對話；他貼了就提醒他換。
- 只在本專案的 repo commit，不在家目錄的 repo。

## 待練
- 無。（「跑 eval 前先猜」已過時：eval 已跑完。）

## 母版檔案
- 程式：`extension/`（PDF 閱讀頁 `reader.*`，PDF.js 在 `vendor/pdfjs/`，來源見其 README）、`server/`（設定範本 `server/.env.example`；存金鑰 `server/scripts/set-key.ps1`；檢查 `server/scripts/check.js`）
- 驗收：`tools/e2e/run.mjs`；截圖在 `tools/e2e/out/`（不進 git）
- 文件：`README.md`、`docs/ARCHITECTURE.md`、`docs/DECISIONS.md`、`docs/LEDGER.md`、`docs/log/2026-12.md`、`docs/log/verify_2026-12-27_v2.md`
- v1 舊文件：`docs/v1/`（沒進 git）

## 代號表
| 代號 | 意思 |
|---|---|
| v1／v2 | 原版（彈出視窗、Mermaid 心智圖、寫死 OpenAI）／這次的升級 |
| mock 模式 | 伺服器不呼叫模型、回固定假答案，不需要金鑰 |
| eval | `server/eval` 的 12 題評估集 |
| check | `npm run check`：用真金鑰前的三步檢查（設定、模型清單、一次小請求） |
| e2e | 用真的 Chrome 跑完整流程的驗收腳本 |
| digest／recap／recall | 伺服器任務：每頁一行筆記／整段回顧／比對讀者的回想 |
| PDF 閱讀頁 | `extension/reader.html`：擴充功能自己的 PDF 檢視頁（瀏覽器內建的 PDF 檢視器擋住擴充功能） |
