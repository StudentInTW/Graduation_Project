# Contextual Learning Extension（閱讀助手）v2

在 archive.org 這類線上書頁閱讀英文時：

- **查詢**：選一個字、片語或一段話，側邊面板立刻說明「在這一句裡是什麼意思」（會一併送出前後文）。
- **閱讀模式**：每停留幾秒的一頁變成一行筆記；讀完先寫下記得什麼，再看回顧、要點和自我測驗題。
- **書庫**：每本書的閱讀地圖、查過的字、每次回顧，以及混合的間隔複習（1 → 3 → 7 → 14 → 30 天）。
- **PDF**：瀏覽器內建的 PDF 檢視器不讓擴充功能讀，所以 PDF 改在助手自己的閱讀頁開，查詢和閱讀模式跟 archive.org 一樣能用。分頁是 PDF 時面板會出現「Open in PDF reader」；電腦裡的檔案按「Reading a PDF? Open it here」再選檔或拖進去。掃描成圖片、沒有文字層的 PDF 只能看，不能查。

## 結構

```
extension/   Chrome MV3 擴充功能（側邊面板、內容腳本、書庫頁、PDF 閱讀頁；vendor/pdfjs 是 Mozilla 的 PDF.js）
server/      本機 Node 伺服器：零依賴，可切換 LLM 供應商，內建 mock 模式
tools/e2e/   用真的 Chrome 跑整個流程的驗收腳本
docs/        架構與決策紀錄
```

架構細節見 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 開始使用

需要 Node.js 20.12 以上、Chrome 116 以上（Edge 也可以：`edge://extensions` →「載入解壓縮」）。

1. 啟動伺服器（沒有金鑰也能跑，會用 mock 模式回假答案）：

   ```
   cd server
   npm start
   ```

2. 載入擴充功能：Chrome 開 `chrome://extensions` → 右上角開「開發人員模式」→「載入未封裝項目」→ 選 `extension` 資料夾。
3. 點工具列上的圖示打開側邊面板，到書頁上選字。也可以右鍵 →「Explain」，或按 `Alt+Shift+E`。

## 換成真的 LLM

在 `server` 資料夾依序執行：

1. 存金鑰。畫面不會顯示金鑰，只寫進 `server/.env`（已列入 `.gitignore`）。預設是 OpenAI；其他供應商加 `-Provider anthropic`、`gemini` 或 `openai-compatible`。

   ```
   powershell -ExecutionPolicy Bypass -File scripts\set-key.ps1
   ```

2. 檢查：先列出這把金鑰能用的模型（不花額度），再打一個小請求（幾百 token）。不確定模型名稱時，它會列出可以填的。

   ```
   npm run check
   ```

3. 跑評估集，12 題都過再用。最後一行印出總共用掉的 token。

   ```
   npm run eval
   ```

4. `npm start`。伺服器視窗每個請求都印出用了多少 token；重複的請求走快取，不花錢。

也可以手動把 `.env.example` 複製成 `.env` 再填：

| 供應商 | `LLM_PROVIDER` | 另外要填 |
| --- | --- | --- |
| OpenAI | `openai` | `LLM_MODEL`、`LLM_API_KEY` |
| Anthropic Claude | `anthropic` | `LLM_MODEL`、`LLM_API_KEY` |
| Google Gemini | `gemini` | `LLM_MODEL`、`LLM_API_KEY` |
| 其他 OpenAI 相容服務（OpenRouter、Groq、DeepSeek、本機 Ollama／LM Studio…） | `openai-compatible` | `LLM_BASE_URL`、`LLM_MODEL`，需要的話 `LLM_API_KEY` |

選填：`LLM_EFFORT` 是推理型模型的思考量。空白時查字用 `low`、回顧用 `medium`；`off` 是不送；也可以填一個值套用到全部任務（例如 `minimal`）。模型不接受這個參數時，伺服器會自動拿掉再送一次。其他選項見 `.env.example`。

金鑰只放在 `server/.env`，擴充功能本身不碰金鑰。

## 測試

| 指令 | 測什麼 |
| --- | --- |
| `cd server && npm test` | 伺服器與各供應商介面的單元／契約測試（不連網） |
| `cd server && npm run check` | 用真金鑰前的檢查：設定、這把金鑰能用的模型（免費）、一次小請求 |
| `cd server && npm run eval` | 用目前設定的模型跑 12 個樣本，檢查格式與內容，印出延遲 p50／p90；接真模型時也印出 token 用量 |
| `node tools/e2e/run.mjs` | 真的 Chrome + 擴充功能 + mock 伺服器，跑查詢、閱讀模式、回顧、書庫、練習、斷線、PDF 閱讀頁、v1 資料轉移；截圖存到 `tools/e2e/out/`。3000 埠要空著（先關掉 `npm start`） |

e2e 需要仍接受 `--load-extension` 的 Chrome（136 版以前、Chromium 或 Chrome for Testing），用 `CHROME=<chrome.exe 路徑>` 指定。

## 隱私與安全

- 伺服器只聽 `127.0.0.1`，只回應擴充功能，也拒絕不是 localhost 的 Host（防 DNS rebinding），一般網站不能拿它花你的額度。用真金鑰後建議在 `.env` 設 `ALLOWED_ORIGINS=chrome-extension://<這個擴充的 id>`，連其他擴充也擋掉。
- 只有真的滑鼠或鍵盤選取會觸發查詢（網頁自己的程式偽造不了），每分鐘最多 20 次；閱讀模式只擷取開始時那個網站的頁面，每次最多 200 頁。
- 匯入的備份逐欄檢查；連結只開 http／https。
- 書頁全文只在閱讀時暫存記憶體，存下來的只有每頁一行筆記。
- 網頁內容與模型輸出一律當純文字顯示（不用 `innerHTML`）；提示詞把書頁內容標成資料，不當指令。

## 從 v1 升級

第一次開啟 v2 時，舊資料會自動轉成新格式：書、查詢紀錄、舊的閱讀紀錄（v1 的心智圖不再顯示，摘要保留）。原始資料備份在 `chrome.storage.local` 的 `backupV1`。
