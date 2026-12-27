# 架構（v2）

## 一張圖

```
 book tab                     side panel                        local server (127.0.0.1:3000)       LLM
 ┌────────────────┐  lookup   ┌─────────────────────────┐ POST  ┌──────────────────────────┐ HTTPS ┌──────────────┐
 │ content.js     │  page     │ sidepanel.js            │ /api/*│ server.js                │ ────▶ │ OpenAI       │
 │ selection,     │ ────────▶ │ the only API caller     │ ────▶ │ tasks.js  validate+schema│       │ Claude       │
 │ page capture   │ ◀──────── │ lib/store.js → storage  │ ◀──── │ llm/providers.js retry   │ ◀──── │ Gemini / ... │
 └────────────────┘  mode     └─────────────────────────┘ JSON  └──────────────────────────┘       └──────────────┘
   background.js: toolbar icon opens the panel; right-click / Alt+Shift+E hands the selection over (storage.session)
   library.html: books, map, lookups, recaps, practice — reads and writes chrome.storage only
   reader.html: the helper's own PDF reader (PDF.js draws pages + a selectable text layer); content.js runs inside it too
```

- **側邊面板是唯一呼叫伺服器的地方。** 內容腳本只回報「選了什麼」和「讀了哪一頁」；面板沒開時它完全不動作。
- **伺服器是唯一碰金鑰、唯一重試的地方。** 換模型只改 `server/.env`，擴充功能不用動。

## 擴充功能（`extension/`）

| 檔案 | 做什麼 |
| --- | --- |
| `manifest.json` | MV3；權限只有 `storage`、`sidePanel`、`contextMenus`，主機權限只有本機 3000 埠；`optional_host_permissions` 只在閱讀頁抓不到某網站的 PDF 時，由讀者按「Allow」逐站要 |
| `background.js` | 開面板；右鍵選單與快捷鍵把選取文字放進 `storage.session` 交給面板 |
| `content.js` | 選取：整字擷取（archive.org 一個字一個 `span`；PDF 文字層把半個字補成整字、換行當空格），附上所在句子；閱讀模式：每 2 秒看哪些頁在畫面上，停留夠久（BookReader 與 PDF 5 秒、一般網頁 8 秒）才回報；在瀏覽器自己的 PDF 檢視器裡只回報「這是 PDF」 |
| `reader.*` | PDF 閱讀頁：PDF.js 逐頁畫 canvas 加文字層，只畫畫面附近的頁、遠的頁釋放記憶體；縮放、拖放開檔、`#page=N` 跳頁；每頁文字放在 `data-text` 給 `content.js` |
| `vendor/pdfjs/` | Mozilla PDF.js 6.5.438 legacy 版（Apache-2.0，含 CMap、標準字型、免 wasm 的影像解碼器），來源與更新方式見該資料夾的 README |
| `sidepanel.*` | 「查詢」與「閱讀」兩個分頁、書本選擇、設定、問答列 |
| `library.*` | 書庫：地圖、查詢清單、回顧、練習、搜尋、匯出入 |
| `lib/store.js` | 所有儲存讀寫、v1 → v2 轉移、練習排程（Leitner 盒） |
| `lib/api.js` | 呼叫伺服器、逾時與取消、把錯誤翻成一句可行動的話 |
| `lib/recap.js` | 回顧的呈現（面板與書庫共用） |
| `lib/ui.js` | DOM 小工具；所有文字都以文字節點插入 |
| `ui.css` | 設計 token、亮／暗主題、元件 |

### 訊息

| 方向 | 類型 | 內容 |
| --- | --- | --- |
| 內容腳本 → 面板 | `hello` | 分頁載入時問：要不要回報選取、是不是正在閱讀的分頁；附上「是不是瀏覽器的 PDF 檢視器」，面板據此提示改用閱讀頁 |
| 內容腳本 → 面板 | `lookup` | 選取文字、所在句子、網址、頁碼標籤 |
| 內容腳本 → 面板 | `page` | 一頁的文字（最多 8000 字元）、頁碼、網址 |
| 面板 → 內容腳本 | `mode` / `reading` | 開關查詢與閱讀模式 |
| 背景 → 內容腳本 | `get-selection` | 右鍵或快捷鍵時取目前選取 |

面板只理會同一個視窗的分頁，所以兩個視窗各開一個面板也不會互搶。

### 儲存（`chrome.storage.local`，schema v2）

```
books          [{ id, title, author, createdAt, updatedAt }]
currentBookId  id | null              null = 不存
lookups        [{ id, bookId, type, text, headline, body, examples, related, ipa, more, context, url, pageLabel, language, createdAt }]
sessions       [{ id, bookId, title, url, startedAt, endedAt, pages: [{ key, label, url, skip, gist, points, terms, question }],
                  lookupIds, recap: { title, overview, takeaways, questions }, recall: { text, covered, missed, tip } }]
reviews        { [itemKey]: { box, due, last } }
settings       { language, autoLookup, focusMinutes, theme, serverUrl }
```

進行中的閱讀存在 `chrome.storage.session`（只在記憶體），面板關掉再開可以接著讀；結束時只存每頁筆記，不存全文。

## 伺服器（`server/`）

| 端點 | 輸入 | 輸出 |
| --- | --- | --- |
| `GET /api/health` | — | 供應商、模型、設定問題 |
| `POST /api/explain` | 文字、前後文、語言 | 類型、一句話意思、說明、例句、近義 |
| `POST /api/expand` | 文字、類型、前後文 | 更深入的說明 |
| `POST /api/ask` | 問題、最近查過的內容 | 回答 |
| `POST /api/digest` | 一頁文字、頁碼 | 是否略過（封面、版權頁）、一行重點、最多 3 個要點與名詞、一題回想題 |
| `POST /api/recap` | 各頁筆記、查過的字 | 標題、總結、最多 4 個值得記的點、最多 3 題自我測驗 |
| `POST /api/recall` | 讀者寫的回想、各頁筆記 | 記得的、漏掉的、一句建議 |

- `tasks.js`：每個任務的提示詞、JSON schema、驗證；模型回壞格式時退回安全的預設值並標 `_degraded`。
- `llm/providers.js`：OpenAI、OpenAI 相容、Anthropic、Gemini 四種介面同一個 `complete()`。
  - 重試只在這一層：最多 3 次、指數退避加抖動、尊重 `Retry-After`。401／404 和額度用完這類注定失敗的不重試。
  - 回答被 token 上限截斷時直接報錯（`llm_truncated`），不給空白卡片。
  - OpenAI 推理型模型送 `reasoning_effort`；模型不接受某個選用參數時，自動拿掉重送，之後不再送。
  - 每次呼叫回報 token 用量；面板取消時一路取消到供應商；供應商錯誤訊息裡的金鑰會先遮掉。
- `scripts/set-key.ps1`：用 `Read-Host -AsSecureString` 存金鑰到 `.env`，畫面不顯示。`scripts/check.js`（`npm run check`）：設定 → 免費的模型清單 → 一次小請求。
- `server.js`：只聽 `127.0.0.1`、檢查來源、每分鐘呼叫上限、300 筆快取、記錄不含內容的一行日誌（含 token 用量）。

## 安全

網頁內容、模型輸出、匯入的備份都當成不可信的資料：

| 威脅 | 擋法 |
| --- | --- |
| 網頁塞 HTML／腳本到面板 | 全部以文字節點插入，沒有 `innerHTML`；擴充頁的 CSP 只允許自己的腳本，圖片只允許本身與 `data:` |
| 網頁用腳本偽造選取、狂打查詢 | 只認真的輸入（`isTrusted`）；面板只收前景分頁、自動說明開著時的選取，每分鐘最多 20 次 |
| 閱讀中點到別的網站（例如信箱） | 閱讀綁定開始時的分頁與網站（origin），別的網站的頁面不擷取 |
| 假頁面一次冒出幾百「頁」 | 每輪最多 4 頁、每次閱讀最多 200 頁、同時最多 2 個摘要請求；摘要完就丟掉全文 |
| 惡意備份檔 | 匯入時逐欄驗證：id 格式、類型白名單、字串長度、連結只留 http／https |
| 其他網站或區網用伺服器花額度 | 只聽 `127.0.0.1`；檢查 Origin（可用 `ALLOWED_ORIGINS` 限定只有這個擴充）與 Host；每分鐘呼叫上限 |
| 一個怪請求讓伺服器當掉 | 所有例外都接住回 500；沒有 Origin 的 OPTIONS 也正常回應 |
| 惡意 PDF | PDF.js 只畫頁面與文字層，不跑 PDF 裡的腳本、不畫表單與連結層；擴充頁的 CSP 不允許 eval 與 wasm。`reader.html` 不在 `web_accessible_resources`，網頁無法自己打開它去抓別的網址 |

## 閱讀模式的呈現：為什麼不再畫心智圖

v1 每頁畫一張 Mermaid 心智圖，再把所有頁的圖合成一張大圖。問題：

1. **看懂圖 ≠ 記得內容。** 漂亮的圖讓人覺得「懂了」（流暢感錯覺），但讀完沒有任何回想動作，幾天後留下的很少。
2. **在窄的側邊面板裡看不清**；而且每頁的圖節點都叫 A、B、C，v1 把各頁的圖直接接成一張，節點互相覆蓋，圖會亂。
3. **Mermaid 是從 CDN 載入的遠端程式**，MV3 不允許擴充功能執行遠端程式；把模型輸出直接畫成圖也有注入風險。

v2 的順序改成「先回想，再對照」，也照作者自己複習筆記的格式（每章一句話 + 回想題，整本書才有地圖）：

1. **讀的時候**：每頁一行筆記，即時出現在時間軸上。
2. **讀完先回想**：寫一兩句記得的內容（可略過）。
3. **回顧**：先看「你記得的／漏掉的」，再看總結、值得記的點、自我測驗題（點開才看答案）、逐頁筆記。
4. **書庫的地圖**：整本書每次閱讀、每頁一行，依時間排列；地圖只在整本書的層級出現。
5. **練習**：查過的字與回想題混在一起，按 1 → 3 → 7 → 14 → 30 天回來。

## 驗收

`node tools/e2e/run.mjs` 用 Chrome 122 headless 載入擴充功能，對 `tools/e2e/fixture.html`（照 archive.org BookReader 的 DOM 結構做的假書頁）和腳本當場產生的 3 頁 PDF 跑 46 項檢查（含上面的安全規則），並存 24 張截圖。真的 Chrome 側邊面板不能用程式打開，所以測試把面板頁開成同一視窗的第二個分頁。
