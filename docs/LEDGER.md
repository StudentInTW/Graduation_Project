# 數字帳本

文件或報告裡用到的數字都登記在這裡；同一個數字出現兩個值時列在最上面，請 Harry 裁定。

| 數字 | 值與單位 | 條件 | 類型 | 出處 | 用在 |
|---|---|---|---|---|---|
| 伺服器測試 | 20/20 通過 | commit `01e2f49`，Node 24.11.1，`node --test` | 實測 | 測試輸出 | `docs/log/verify_2026-12-27_v2.md` |
| 評估集 | 12/12 通過 | mock 模式。延遲（p50 約 0.5 s）是人為的 250–700 ms 延遲，**不代表任何模型，不要引用** | 實測 | `npm run eval` 輸出 | 同上 |
| e2e | 33/33 通過，19 張截圖 | Chrome 122.0.6261.95 headless、mock 伺服器、仿 archive.org 的頁面 | 實測 | `node tools/e2e/run.mjs` 輸出 | `docs/ARCHITECTURE.md` 驗收段 |
