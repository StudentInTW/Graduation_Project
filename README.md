# 📖 Contextual Learning Extension：閱讀助手 v2（Graduation Project）

**一個 Chrome／Edge 擴充功能，幫你讀懂線上的英文書和 PDF：選字就解釋、讀完幫你回顧、之後提醒你複習。**

> **⚠️ 重要：每個人都要用自己的 API key。**
> 這個 repo 裡沒有任何 API key，也不會有。要得到真的 AI 回答，請向 OpenAI、Google（Gemini）或 Anthropic 申請**你自己的** key，用下面的指令存進你電腦上的 `server/.env`。這個檔案已列入 `.gitignore`，不會被上傳。費用由你自己的帳號支付。沒有 key 也能先試：伺服器會自動進入 mock 模式，回傳固定的示範答案。

English quick start: see [the end of this file](#-english-quick-start).

## 📝 簡介

在 [archive.org](https://archive.org) 這類線上書頁，或任何 PDF 上閱讀英文時，側邊面板會依照**你正在讀的那一句**解釋選取的字詞，而不是只給字典翻譯。開啟閱讀模式後，每讀完一頁就記成一行筆記；讀完先讓你回想，再給回顧和自我測驗題，之後照間隔複習的排程提醒你練習。

## ✨ 功能

- **🔍 查詢**：選一個字、片語或一段話，面板立刻說明它在這個上下文裡的意思。也可以按右鍵選「Explain」，或按 `Alt+Shift+E`。
- **📚 閱讀模式**：停留超過幾秒的頁面會變成一行筆記。讀完先寫下你記得什麼，再看回顧、重點和自我測驗題。
- **🗂️ 書庫與複習**：每本書有自己的閱讀地圖、查過的字和每次的回顧。複習照間隔排程（1 → 3 → 7 → 14 → 30 天）。
- **📄 PDF**：瀏覽器內建的 PDF 檢視器不讓擴充功能讀取，所以 PDF 改在助手自己的閱讀頁開，查詢和閱讀模式都能用。
- **🔌 可換模型**：OpenAI、Google Gemini、Anthropic Claude，或任何 OpenAI 相容服務（包括本機的 Ollama／LM Studio）。

## 🚀 安裝

### 事前準備

- [Node.js](https://nodejs.org) 20.12 以上。裝好後在終端機打 `node -v` 確認版本。
- Chrome 116 以上，或 Microsoft Edge。
- 一把你自己的 API key。只想先看看介面的話可以先不用。

### 1. 下載專案

```
git clone https://github.com/StudentInTW/Graduation_Project.git
cd Graduation_Project
```

不會用 git 的話，在 GitHub 頁面按「Code → Download ZIP」，下載後解壓縮即可。

### 2. 申請你自己的 API key

選一家就好：

| 供應商 | 去哪裡申請 | 備註 |
| --- | --- | --- |
| OpenAI | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) | 要先儲值。我們實測過 `gpt-5.4-mini`，評估集 12 題全過 |
| Google Gemini | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) | 有免費方案，但每分鐘和每天有次數上限；免費方案的內容可能被 Google 用來改進產品 |
| Anthropic Claude | [console.anthropic.com](https://console.anthropic.com) | 要先儲值 |
| 本機模型（Ollama 等） | [ollama.com](https://ollama.com) | 免費、不用 key，但需要夠力的電腦，品質通常比雲端模型差 |

### 3. 把 key 存進你的電腦（只存在你自己這台）

**Windows**：在專案的 `server` 資料夾打開 PowerShell，執行：

```
cd server
powershell -ExecutionPolicy Bypass -File scripts\set-key.ps1
```

它會請你貼上 key（畫面不會顯示），再問你要用哪個模型，然後寫進 `server/.env`。不是 OpenAI 的話，在指令最後加上 `-Provider gemini`、`-Provider anthropic` 或 `-Provider openai-compatible`。

**macOS／Linux，或想手動設定**：把 `server/.env.example` 複製成 `server/.env`，用文字編輯器填這三行：

```
LLM_PROVIDER=openai        # 或 gemini、anthropic、openai-compatible
LLM_MODEL=gpt-5.4-mini     # 你的帳號能用的模型 ID
LLM_API_KEY=貼上你的 key
```

不知道模型 ID 要填什麼，就先空著，下一步的 `npm run check` 會列出你的 key 能用的模型。

### 4. 檢查並啟動伺服器

在 `server` 資料夾執行：

```
npm run check
npm start
```

- `npm run check`：確認設定、列出可用模型（不花錢），再送一個很小的請求（幾百個 token）。
- `npm start`：啟動本機伺服器。**使用期間這個視窗要一直開著**。每個請求用了多少 token 都會顯示在這裡。
- 專案沒有外部套件，不需要 `npm install`。

### 5. 載入擴充功能

1. Chrome 打開 `chrome://extensions`（Edge 是 `edge://extensions`）。
2. 打開「開發人員模式」。
3. 按「載入未封裝項目」（Edge：「載入解壓縮」），選專案裡的 **`extension`** 資料夾。注意是 `extension`，不是整個專案資料夾。
4. 到工具列的拼圖圖示裡，把「Contextual Learning Extension」釘選出來，之後點它就能打開側邊面板（面板標題是 Reading Helper）。

面板上方的小圓點是綠的，代表已經連上伺服器。按齒輪打開設定，可以看到目前用的是哪個供應商和模型。

## 🖱️ 使用方法

### 查詢字詞

1. 打開一本線上書（例如 archive.org）或一個網頁，再點工具列圖示打開側邊面板。
2. 用滑鼠選一個字、片語或一段話，「Look up」分頁就會出現解釋卡片，說明它在這一句裡的意思。
3. 想知道更多就按卡片上的按鈕展開。也可以在下方的「Ask a question」直接提問。
4. 不想選了字就自動查的話，到設定關掉「Explain as soon as I select text」，之後改用右鍵「Explain」或 `Alt+Shift+E`。

### 閱讀模式（讀完自動回顧）

1. 切到「Read」分頁，按「**Start reading session**」。
2. 照常讀書。在同一頁停留超過幾秒（書頁和 PDF 約 5 秒），那一頁就會變成一行筆記。快速翻過的頁面不算。
3. 讀完按「**Finish**」。
4. 先在「Before the recap: what do you remember?」寫下你記得的內容，再按「Show my recap」。不想寫可以按「Skip」。
5. 接著會看到回顧、重點和「Check yourself」自我測驗題。按頁碼可以跳回原本那一頁。也可以「Copy as Markdown」貼到你的筆記裡。

### 書庫與複習

- 面板設定裡按「Open library」，或在回顧頁按「Open in library」。
- 書庫裡可以看到每本書的閱讀地圖、查過的字和每次的回顧。
- 「Practice」會把到期要複習的內容混在一起考你，排程是 1 → 3 → 7 → 14 → 30 天。
- 書庫也可以匯出和匯入備份。

### 讀 PDF

- **網路上的 PDF**：打開後，面板會出現「**Open in PDF reader**」，按下去就會改在助手的閱讀頁打開。
- **電腦裡的 PDF**：在面板按「**Reading a PDF? Open it here**」，再選檔案或直接拖進去。
- 之後選字查詢、閱讀模式都和一般網頁一樣。
- 掃描成圖片、沒有文字層的 PDF 只能看，不能查。

### 設定

- **Explanations in**：解釋用英文、中文或兩種都給。
- **Theme**：淺色、深色或跟著系統。
- **Server**：伺服器的網址，預設是 `http://localhost:3000`，一般不用改。

## 🔑 API key 安全守則（請務必讀）

- **只存在 `server/.env`。** 不要把 key 寫進程式碼、截圖、聊天訊息或 issue。擴充功能本身不碰 key，只有你電腦上的伺服器會用到它。
- **不要 commit `.env`。** 它已經在 `.gitignore` 裡。送出 commit 前可以用 `git status` 確認清單裡沒有 `.env`。
- **每個人用自己的 key。** 不要共用，也不要跟別人借。用量和費用都算在 key 的主人身上。
- **在供應商後台設定每月的用量或金額上限。** 就算出錯，也不會被扣到超出預算。
- **懷疑 key 外流了：** 馬上到供應商後台撤銷（revoke）它，再建一把新的，重新執行 `set-key.ps1`。
- 伺服器只接受本機連線。用真 key 之後，建議在 `.env` 加上 `ALLOWED_ORIGINS=chrome-extension://<擴充功能 id>`（id 在 `chrome://extensions` 上看得到），連你電腦上的其他擴充功能也不能用你的額度。

費用參考：用 `gpt-5.4-mini` 跑評估集的 12 個請求，合計約 4,300 個輸入 token 和 2,000 個輸出 token，照官方價格估算約 US$0.01。重複的請求會用快取，不會再花錢。

## ❓ 常見問題

| 狀況 | 怎麼辦 |
| --- | --- |
| 面板顯示「The local server is not running」 | 伺服器視窗被關掉了。在 `server` 資料夾重新執行 `npm start`，再按面板上的「Check again」 |
| 面板顯示「The server needs one more setting」 | 照訊息修改 `server/.env`，然後重新啟動伺服器（在伺服器視窗按 `Ctrl+C`，再執行 `npm start`） |
| 回答都寫「No model was called: the server runs in mock mode」 | 還沒設定 key。回到安裝第 3 步 |
| `npm run check` 說 key 無效、額度不足或被限流 | 確認 key 有沒有貼錯、帳戶有沒有儲值；Gemini 免費方案可能是碰到每分鐘或每天的上限 |
| 改了 `.env` 卻沒有生效 | 改完要重新啟動伺服器 |
| 在瀏覽器裡開的 PDF 選了字沒反應 | 內建的 PDF 檢視器不讓擴充功能讀。請按面板上的「Open in PDF reader」 |
| `npm start` 說 3000 埠被占用 | 另一個伺服器已經在跑了，先把它關掉。擴充功能只連 `localhost:3000` |

## 📂 專案結構

```
extension/   Chrome MV3 擴充功能（側邊面板、內容腳本、書庫頁、PDF 閱讀頁；vendor/pdfjs 是 Mozilla 的 PDF.js）
server/      本機 Node 伺服器：零依賴、可切換 LLM 供應商、內建 mock 模式
tools/e2e/   用真的 Chrome 跑完整流程的驗收腳本
docs/        架構與決策紀錄
```

架構細節見 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

### 各供應商的 `.env` 設定

| 供應商 | `LLM_PROVIDER` | 另外要填 |
| --- | --- | --- |
| OpenAI | `openai` | `LLM_MODEL`、`LLM_API_KEY` |
| Anthropic Claude | `anthropic` | `LLM_MODEL`、`LLM_API_KEY` |
| Google Gemini | `gemini` | `LLM_MODEL`、`LLM_API_KEY` |
| 其他 OpenAI 相容服務（OpenRouter、Groq、DeepSeek、本機 Ollama／LM Studio…） | `openai-compatible` | `LLM_BASE_URL`、`LLM_MODEL`，需要的話再填 `LLM_API_KEY` |

- 連到本機位址（例如 `http://localhost:11434/v1`）時不需要 key。
- `LLM_EFFORT` 是推理型模型的思考量。空白時，查詢用 `low`、回顧用 `medium`；填 `off` 就不送這個參數。模型不接受時，伺服器會自動拿掉再送一次。
- 其他選項見 `server/.env.example`。

## 🧪 測試（給開發者）

| 指令 | 測什麼 |
| --- | --- |
| `cd server && npm test` | 伺服器與各供應商介面的單元／契約測試（不連網） |
| `cd server && npm run check` | 用真 key 前的檢查：設定、可用模型（免費）、一次小請求 |
| `cd server && npm run eval` | 用目前設定的模型跑 12 個樣本，檢查格式與內容，並印出延遲 p50／p90 和 token 用量。接真模型時會花一點額度 |
| `node tools/e2e/run.mjs` | 真的 Chrome + 擴充功能 + mock 伺服器，跑查詢、閱讀模式、回顧、書庫、練習、斷線、PDF 閱讀頁、v1 資料轉移；截圖存到 `tools/e2e/out/`。3000 埠要空著（先關掉 `npm start`） |

e2e 需要還接受 `--load-extension` 的 Chrome（136 版以前、Chromium 或 Chrome for Testing），用 `CHROME=<chrome.exe 路徑>` 指定。

## 🔒 隱私與安全

- 伺服器只聽 `127.0.0.1`，只回應擴充功能，也會拒絕不是 localhost 的 Host（防 DNS rebinding），所以一般網站不能拿它花你的額度。
- 只有真的用滑鼠或鍵盤選取才會觸發查詢，網頁自己的程式偽造不了，而且每分鐘最多 20 次。閱讀模式只擷取開始時那個網站的頁面，每次最多 200 頁。
- 書頁全文只在閱讀時暫存在記憶體，存下來的只有每頁一行筆記。所有資料都存在你的瀏覽器裡（`chrome.storage`），不會上傳到我們這裡。
- 選取的文字和前後文會送到你設定的 AI 供應商，請不要拿它處理機密文件。
- 網頁內容和模型輸出一律當純文字顯示。提示詞會把書頁內容標成資料，不當成指令。

## ⬆️ 從 v1 升級

第一次開啟 v2 時，舊資料會自動轉成新格式，包括書、查詢紀錄和舊的閱讀紀錄。v1 的心智圖不再顯示，但摘要會保留。原始資料備份在 `chrome.storage.local` 的 `backupV1`。

## 🤝 Contributing

歡迎貢獻！

1. Fork 這個 repo。
2. 開一個新的 feature branch。
3. 提交修改前先跑 `cd server && npm test`，確認 `git status` 裡沒有 `.env`。
4. 送出 Pull Request。

## 📄 授權與致謝

- PDF 閱讀頁使用 Mozilla 的 [PDF.js](https://github.com/mozilla/pdf.js)（Apache-2.0），授權文件在 `extension/vendor/pdfjs/`。
- 本專案本身的授權：repo 目前還沒有 `LICENSE` 檔。

## 🌐 English quick start

A Chrome/Edge extension that explains selected words in the context of the sentence you are reading, turns a reading session into page notes and a recap with self-test questions, and schedules spaced review. It works on web pages and, through its own PDF reader, on PDFs.

**Bring your own API key.** This repository contains no keys. Get one from OpenAI, Google AI Studio (Gemini) or Anthropic, store it only in `server/.env` (git-ignored), and pay for your own usage. Without a key the server runs in mock mode with canned answers.

1. Install Node.js 20.12+ and Chrome 116+ (or Edge).
2. `git clone https://github.com/StudentInTW/Graduation_Project.git`
3. In `server/`, run `powershell -ExecutionPolicy Bypass -File scripts\set-key.ps1` on Windows (add `-Provider gemini` or `-Provider anthropic` if needed). On macOS/Linux, copy `.env.example` to `.env` and set `LLM_PROVIDER`, `LLM_MODEL` and `LLM_API_KEY`.
4. `npm run check`, then `npm start`. Keep that window open. No `npm install` is needed.
5. Open `chrome://extensions`, turn on Developer mode, choose "Load unpacked" and pick the **`extension`** folder.
6. Click the toolbar icon to open the side panel and select text on a page. Use the Read tab for reading sessions. PDFs open via "Open in PDF reader".

Never commit `.env`, paste keys into code or issues, or share keys. Set a monthly spending limit with your provider, and revoke a key right away if it leaks.
