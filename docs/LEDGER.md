# 數字帳本

文件或報告裡用到的數字都登記在這裡；同一個數字出現兩個值時列在最上面，請 Harry 裁定。

| 數字 | 值與單位 | 條件 | 類型 | 出處 | 用在 |
|---|---|---|---|---|---|
| 伺服器測試 | 26/26 通過（`01e2f49` 時 20/20，之後加了 6 項供應商測試） | commit `418bec9`，Node 24.11.1，`node --test` | 實測 | 測試輸出 | `docs/STATE.md` |
| 評估集 | 12/12 通過 | mock 模式。延遲（p50 約 0.5 s）是人為的 250–700 ms 延遲，**不代表任何模型，不要引用** | 實測 | `npm run eval` 輸出 | 同上 |
| e2e | 33/33 通過，19 張截圖 | Chrome 122.0.6261.95 headless、mock 伺服器、仿 archive.org 的頁面；最近一次為 commit `418bec9` | 實測 | `node tools/e2e/run.mjs` 輸出 | `docs/ARCHITECTURE.md` 驗收段 |
| eval 的 token 用量 | 輸入約 3.7 千 token；輸出約 2.5–9 千 token（含推理） | 12 題、目前的提示詞。輸入以「英文 4 字元≈1 token、中文 1 字≈1.2 token」估；輸出照各任務的字數上限，加上 low 推理估 | 推估 | `server/tasks.js`、`server/eval/samples.json`；Harry 跑真模型後，用 eval 最後一行的實測值取代 | 2026-12-27 給 Harry 的回覆 |
