# AGENTS.md

給在這個 repo 工作的程式代理（AI coding agent）看的注意事項。一般的開發說明在
[`CONTRIBUTING.md`](./CONTRIBUTING.md)（程式風格、commit、PR 流程）和
[`docs/DEVELOPMENT.md`](./docs/DEVELOPMENT.md)（建置、環境變數、專案結構），這裡不重複，只寫容易踩到的地方。

## 這是公開的 repo

- **不要 commit 機密**：token、API secret、`.env` 的內容、測試用的金鑰都不行。
  使用者給的 token 只能拿來測試，不要寫進任何會被追蹤的檔案。
- **不要寫內部網址**：公司內部、測試環境的 host 不能出現在程式碼、文件、`.env.example`、commit 訊息和 PR 裡。
  要接測試環境時，用環境變數在 build 時給，網址留在本機。
- **不要寫個人資料**：email、姓名等。
- commit 前掃一次 diff，看有沒有 JWT（`eyJ` 開頭）、金鑰、內部網址。
- commit 訊息和 PR **不加 AI 的署名**（`Co-Authored-By`、`Generated with` 之類）。`.claude/settings.json` 已經關掉 Claude Code 的署名。
- 子目錄裡的 `CLAUDE.md` 是外掛工具自動產生的，已經在 `.gitignore`，不要加進 repo。

## 語言與格式

- 程式碼註解、文件、PR 說明用**繁體中文**。
- commit 訊息用**英文**的 Conventional Commits（`fix:`、`feat:`、`chore:`、`build:`、`style:`、`docs:`），
  第一行是祈使句，body 說明改了什麼、為什麼。
- PR 說明分〈變更內容與原因〉和〈驗證〉兩段。驗證要寫實際做了什麼（單元測試幾項、哪個瀏覽器、哪些網站），
  沒測到的也要寫出來。
- 只在使用者要求時才 commit、push、開 PR。

## 執行環境

外掛有三個執行環境，訊息格式見 [`docs/workflow-content-message.md`](./docs/workflow-content-message.md)。新增或修改訊息時要一起更新這份文件。

- **背景程式**：Chrome 是 MV3 的 service worker，Firefox、Safari 是 MV2 的背景頁。
  - service worker 隨時會被關掉（大約 30 秒沒有事件或擴充功能 API 呼叫），全域變數不能當成會一直在。
  - 事件（`chrome.runtime.onMessage`、`contextMenus.onClicked`、`alarms.onAlarm`、`push` 等）要在**最外層、同步**註冊，
    不能等任何 `await` 之後才掛，不然喚醒背景程式的那個事件會漏掉。
  - 單一請求超過 5 分鐘會被中止。
- **content script**：`content.bundle` 在每個頁面跑（`<all_urls>`），只在最上層的 frame，iframe 裡的事件它收不到。
  BigGo 自己的網站另有一支 `biggo.internal.listener`，會跑在所有 frame。
- **注入頁面的前端（Svelte）**：content script 用 `<script>` 把 `frontend.bundle` 注入頁面，兩邊用 `window.postMessage` 溝通。

### 頁面上的腳本不可信

前端程式跑在網頁自己的環境裡，**網頁上的任何腳本都能送出一模一樣的 postMessage**。所以 content script 收到前端的訊息時：

- 只做跟「目前這一頁」有關的事，不讓訊息指定要查哪件商品、打哪個網址。網址一律在背景程式或 content script 自己算。
- 會花錢、花額度或打 LLM 的請求要限流（同時只跑一個、兩次之間隔一段時間）。
- 開登入視窗、要權限這類動作，要確認真的是使用者操作（`event.isTrusted`），或伺服器真的要求過。
- 欄位都要檢查型別和長度，網址只放行 `https:`（或 `http:`）。

## 瀏覽器差異

- **Safari 的 i18n 代入很挑**：訊息裡的 `$1`、`$2` 前面要是空白（或在開頭），兩個之間至少隔三個字，不然不會代入，
  還會吃掉前一個字。例如「拿掉「$1」」、「（$1）」都會壞。值要緊貼括號、引號時，訊息直接寫 `{1}`，由呼叫端自己代入。
  前例見 commit `62d1e30`、`c88d5b0`。
- **Safari 背景請求不帶 `SameSite=Lax` 的 cookie**：用主站登入打 API 時，從 cookie API 讀出 JWT，放在 `Authorization: Bearer`
  （見 `libs/siteAuth.js`），不要靠瀏覽器自己帶 cookie。
- **Firefox、Safari 是 MV2**：`build.js` 會把版本號換成 `2.x`（`3.2.14` → `2.5.14`）。
- **選用權限**：`notifications` 是 `optional_permissions`（目前只有 Chrome 版有）。不要改成必要權限：
  新增必要權限會讓已安裝的使用者被停用，直到他們同意。`chrome.permissions.request` 要在使用者點擊後馬上呼叫，中間不能先 `await` 別的。

## 版本號

- 外掛的版本在 `package.json`。下 `v*` tag 會觸發 `.github/workflows/release.yml`，tag 要跟 `package.json` 的 version 一樣。
- Safari app 的版本在 `native/safari/…/project.pbxproj`（`MARKETING_VERSION`、`CURRENT_PROJECT_VERSION`），
  由維護者自己改。**沒被要求就不要動 Safari 的版本**。

## 建置與測試

- 正式版：`npm run build`（Chrome）、`npm run build:v2`（Firefox）、`npm run build:safari`。輸出在 `dist/`（已經 gitignore）。
- 單元測試：`node --test tests/*.test.js`。`package.json` 沒有 `test` 腳本。
  要載入用到 `@shared` 等別名的模組時，比照 `tests/accountToken.test.js` 用 Vite 的 `ssrLoadModule`，並自己做假的 `chrome` 物件。
- 改了 `dist/` 之後，要到 `chrome://extensions` 重新載入外掛，**再重新整理要測的分頁**。
  已經開著的分頁還是舊的 content script，而且已經跟背景程式斷線，很多功能會走退路（例如以圖搜尋改開新分頁），看起來像壞掉。
- `.env` 裡有正式的 GA 設定。自動化測試要 build 一份沒有 GA 的（`GA_API_SECRET= GA_MEASUREMENT_ID= npm run build`），
  不然測試事件會記到正式的 GA。
- 瀏覽器自動化（例如 Playwright）：
  - 正式版 Google Chrome 從 137 版起不吃 `--load-extension`。要嘛用 Chromium，要嘛開 `--enable-unsafe-extension-debugging`，
    再用 DevTools Protocol 的 `Extensions.loadUnpacked` 載入。
  - Playwright 的 headless shell 載外掛時，service worker 可能起不來，用完整的 Chromium（`channel: "chromium"`）。
  - 要測真的網站時，可以用 Playwright 的 route 把那個網域的網址導到本機的測試頁，不要對真的網站送假資料。
- 不能測的（例如需要真的登入、真的原生右鍵選單）就照實寫在 PR 的〈驗證〉裡，請維護者手動測。

## 各功能的眉角

- **站台識別**：一律用 nindex（`{region}_{type}_{name}`）。`getNindexRegion` 認不得的 nindex 會當成 `us`。
  泰國的 nindex 開頭是 `thai`，`getNindexRegion` 回的也是 `thai`，跟其他地方用的地區代碼 `th` 不一樣，處理地區的程式兩個都要認得。
- **地區網域**：`core/shared/region.js` 的 `getRegionDomain`。有些地區的網站會轉址，或已經不能用。
  要確認時用 `curl -sI` 實際打一次，不要只看其他專案裡的對照表，那些可能過時。
- **以圖搜尋的右鍵換圖**（`content/imageMarker.js`）：
  - 右鍵點到疊在商品圖上的優惠標籤、外框時，改搜底下的商品圖。規則跟「找相似」按鈕共用（`isCandidate`、`productImage`）。
  - 只在認得的電商頁換圖，一般網站上點哪張就搜哪張。
  - 各網站的特例（蝦皮的 `custom-overlay`、樂天的放大鏡、momo／家樂福的裝飾圖）改了要兩個功能一起測。
- **降價通知**（`libs/priceWatch.js`、`core/shared/priceWatch.js`）：
  - 清單和門檻只存在使用者的瀏覽器，最多 20 件，背景每 3 小時查一次價。
  - 同一次降價只通知一次，價格回到門檻以上才會重新通知（`applyPrice`）。
  - 查價打歷史價格 API v2，帶使用者的 BigGo 登入（`Sync.getPriceHistory`），沒登入查不到。背景自己定時送的請求不能開分頁換新登入（`interactive: false`）。
- **歷史價格**：舊的 `product_price_history.php` 會拔掉，一律打 v2（`libs/sync.js` 的 `PRICE_HISTORY_PATH`）。
  v2 每個請求都要證明不是機器人：網頁（商品頁的 drag.php、以圖搜尋和一鍵比價的 `/price_history/panel`）自己做機器人驗證，
  外掛的背景程式改帶使用者的登入，所以背景查得到的只有登入的使用者。以圖搜尋、一鍵比價的歷史價格視窗只畫外框，中間嵌 `/price_history/panel`
  （`content/historyPanel.js` 組網址）。這個 iframe 是注入頁面的前端建的，Chrome 也會套用商品頁的 CSP，所以每個瀏覽器都先嵌外掛的中轉頁
  `pages/price_history/relay.html?page=panel`（vite 建置，網域照 `PRICE_HISTORY_DOMAIN`）。商品頁的把手不等價格歷史，查不到就顯示持平。
- **使用者看得到的文字**：一律走 i18n，`biggo/_locales/` 有 15 個語系，新增的 key 每個語系都要加。
  拿掉功能時，用不到的 key 也一起刪。
