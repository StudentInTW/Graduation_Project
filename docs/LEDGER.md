# 數字帳本

文件或報告裡用到的數字都登記在這裡；同一個數字出現兩個值時列在最上面，請 Harry 裁定。

| 數字 | 值與單位 | 條件 | 類型 | 出處 | 用在 |
|---|---|---|---|---|---|
| 伺服器測試 | 26/26 通過（`01e2f49` 時 20/20，之後加了 6 項供應商測試） | commit `418bec9`，Node 24.11.1，`node --test` | 實測 | 測試輸出 | `docs/STATE.md` |
| 評估集 | 12/12 通過 | mock 模式。延遲（p50 約 0.5 s）是人為的 250–700 ms 延遲，**不代表任何模型，不要引用** | 實測 | `npm run eval` 輸出 | 同上 |
| e2e | 46/46 通過，24 張截圖（`418bec9` 時 33/33、19 張，之後加了 PDF 閱讀頁的 13 項） | Chrome 122.0.6261.95 headless、mock 伺服器、仿 archive.org 的頁面、腳本產生的 3 頁 PDF；在暫存副本跑（伺服器改用 3001 埠，因為 Harry 的伺服器佔著 3000），PDF 閱讀頁的 commit | 實測 | `node tools/e2e/run.mjs` 輸出 | `docs/ARCHITECTURE.md` 驗收段 |
| PDF.js 檔案大小 | 4.4 MB | `extension/vendor/pdfjs/`：legacy 版主程式 0.54 MB＋worker 1.33 MB＋CMap 1.5 MB＋標準字型 0.82 MB＋影像解碼器 0.47 MB | 實測 | `du -sh` | 2026-12-27 給 Harry 的回覆 |
| 評估集（真模型） | 12/12 通過；延遲 p50 1791 ms、p90 2504 ms | OpenAI `gpt-5.4-mini`、commit `a86faea`、Harry 的電腦、2026-12-27。第一次跑（commit `c1e7be7`）是 11/12，recap 的題目被丟掉，修正後重跑 | 實測 | Harry 貼回的 `npm run eval` 輸出 | `docs/STATE.md` |
| eval 的 token 用量 | 輸入 4,336、輸出 1,952 token（12 次呼叫） | 同上。比 `c1e7be7` 的 3,526／1,779 多出的輸入，是每次一起送出的固定格式（schema） | 實測 | 同上（取代先前的推估 3.7 千／2.5–9 千） | 同上 |
| eval 一輪的花費 | 約 US$0.012 | 用 4,336／1,952 token × `gpt-5.4-mini` 每百萬 token 輸入 US$0.75、輸出 US$4.50 算；價格出自 OpenAI 模型頁的搜尋摘要，沒開原文 | 推論 | developers.openai.com/api/docs/models/gpt-5.4-mini | 2026-12-27 給 Harry 的回覆 |
| check 的一次小請求 | 2.6 s；輸入 323、輸出 154 token | `gpt-5.4-mini`、commit `c1e7be7` | 實測 | Harry 貼回的 `npm run check` 輸出 | 同上 |
