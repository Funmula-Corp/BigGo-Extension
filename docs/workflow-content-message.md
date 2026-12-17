# Content Script 與 Message Passing

Content script 負責偵測頁面類型（電商 / Google 搜尋 / 一般頁面），注入對應的 UI 元件，並透過 message passing 與 background script 和 frontend (Svelte) 通訊。

## 相關檔案

| 檔案 | 角色 |
|------|------|
| `biggo/js/content.bundle.js` | Content script 進入點，頁面偵測、功能注入 |
| `biggo/js/content.listener.js` | 處理 frontend → content 的訊息 |
| `biggo/js/background.listener.js` | 處理 content → background 的訊息 |
| `biggo/js/frontend.bundle.js` | Svelte 前端，動態注入 |
| `biggo/js/prototype/Bridge.js` | 訊息包裝/驗證協定 |
| `biggo/js/prototype/Sender/` | 各 context 的訊息發送器 |
| `biggo/js/prototype/Receiver/` | 各 context 的訊息接收器 |
| `biggo/js/content/messenger.js` | chrome.runtime.sendMessage 封裝 |

---

## 一、Content Script 初始化

```
content.bundle.js IIFE
  │
  ├─ injectFrontendScript()
  │    ├─ 建立 ContentReceiver singleton
  │    ├─ 註冊 "ready" handler
  │    ├─ 注入 <script src="frontend.bundle.rollup.js">
  │    └─ 等待 "ready" 訊息（最多 3 秒 timeout）
  │
  ├─ bindRuntimeListener()
  │    └─ chrome.runtime.onMessage.addListener()
  │         處理 background → content 訊息：
  │         ├─ open_compare_search → comparePanel.openSearch()（popup 的搜尋框，見「八、Popup 搜尋框」；回 {ok}）
  │         ├─ has_current_product → 回 {ok: comparePanel.hasProduct()}（popup 的「一鍵搜尋當頁商品」，見「九」）
  │         ├─ open_compare_product → comparePanel.open()（同上；回 {ok}）
  │         ├─ open_favorites_panel → favoritesPanel.open()（popup 設定頁的 Favorites，見「十一」；回 {ok}）
  │         ├─ store_detail → FrontendSender.send("open_store_detail")
  │         ├─ login_success → onLoginSuccess()（剛登入，只送使用中的分頁）
  │         └─ login_synced → comparePanel.loginDone()（登入同步完成，每個分頁都送；原本就登入、token 沒變的也有）
  │
  └─ onceTrigger(buildPageFeature)
       └─ 頁面可見後執行一次
```

---

## 二、頁面功能建置（buildPageFeature）

### 2.1 Google 搜尋頁面

```
getSearchEngineQuery("google", url) → 提取搜尋關鍵字
  │
  └─ 有關鍵字 && isGooglePage()
       ├─ isSupportSearchRegion(region) && pageFeature.searchEngineSuggest && isGoogleTextSearchPage()
       │    └─ googleSearchPage.build(query) → 在搜尋頁加上 BigGo 搜尋入口
       └─ return（Google 頁面不再跑電商流程）
```

### 2.2 電商頁面

```
getNindex(currentUrl)
  │
  ├─ 無 nindex → return（非電商）
  │
  └─ 有 nindex → handleNormalEC(nindex)
       │
       ├─ 結帳完成頁面偵測
       │    └─ isCheckoutPage(checkout_done_url) + isCashback
       │         → cancelCashback()
       │
       ├─ 返現商店資訊
       │    └─ isCashbackNindex → FrontendSender.send("open_store_desc")
       │
       └─ 商品頁面功能
            ├─ getProductId() → 取得商品 ID
            ├─ getProduct() → 驗證是否為商品頁
            ├─ comparePanel.setProduct() → 記下目前商品，價格歷史面板底部的「一鍵比價」用
            ├─ mltIframe.build() → FrontendSender.send("open_mlt")
            └─ dragIframe.build() → 建立價格歷史 iframe + 拖拽功能（面板底部只顯示「一鍵比價」）
```

---

## 三、Message Passing 架構

### 3.1 三層通訊

```
┌────────────┐     chrome.runtime      ┌────────────┐
│  Content   │ ◄──────────────────────► │ Background │
│  Script    │     sendMessage          │  Script    │
└─────┬──────┘                          └────────────┘
      │
      │ window.postMessage
      │ (Bridge protocol)
      ▼
┌────────────┐
│  Frontend  │
│  (Svelte)  │
└────────────┘
```

### 3.2 Bridge 協定

訊息結構：
```javascript
{
  source: "__biggo__",              // 驗證常數
  target: "content" | "frontend",  // 目標 receiver 名稱
  type: "action.uuid-hash",        // 動作名 + 唯一 hash
  hash: "uuid",                    // 唯一訊息 ID
  data: { ... }                    // 資料
}
```

### 3.3 Sender / Receiver 模式

| 類別 | 用途 | 通訊方式 |
|------|------|----------|
| `ContentSender` | Content → Frontend | window.postMessage |
| `FrontendSender` | Frontend → Content | window.postMessage |
| `messenger.send()` | Content → Background | chrome.runtime.sendMessage |
| `PopupSender` | Background → Popup | chrome.runtime.sendMessage |

**Request-Reply 模式（post）：**
```
sender.post(type, data)
  ├─ 註冊 receiver listener 等待 {type}_reply
  ├─ 發送訊息
  └─ return Promise → 收到 reply 時 resolve
```

---

## 四、Content → Background 訊息協定

透過 `messenger.js` 的 `send(name, type, msg)` 發送：

```javascript
chrome.runtime.sendMessage({ name, type, msg }, callback)
```

### 處理器對照（background.listener.js）

| name | type | 用途 |
|------|------|------|
| `get` | `domainId` | 查詢 URL 對應的 nindex |
| `get` | `tabId` | 取得目前 tab ID |
| `sync` | `sites` | 同步 sites 資料 |
| `sync` | `eclist` | 同步 ECList |
| `sync` | `region` | 同步地區，泰國回傳 `th`，未支援的地區回傳空字串 |
| `util` | `get_product` | 驗證商品頁面 |
| `util` | `get_price_history` | 取得價格歷史（`{item, days, interactive?}`；歷史價格 API v2，帶使用者的 BigGo 登入，沒登入、查不到都回 `null`）。`interactive: true` 只給使用者真的按了才查的（`event.isTrusted`）：登入過期時可以開分頁換新；其他的不開 |
| `api` | `get_product_model_list` | 取得商品規格，請求失敗回空物件 |
| `util` | `get_toolbar_pin_status` | 只接受頂層歡迎頁，查詢購物幫手圖示是否釘選在工具列 |
| `util` | `resolve_true_nindex` | 解析真實 nindex |
| `util` | `ga` | 發送 GA 事件 |
| `util` | `create_tab` | 開新分頁 |
| `api` | `get_mlt` | 取得 MLT 推薦 |
| `api` | `refine_compare_preset` | 一鍵比價面板的條件列：照使用者拿掉的條件和打的字重搜一組（`{COMPARE_API}/refine`） |
| port `compare_presets` | （`chrome.runtime.connect`） | 一鍵比價面板的搜尋 preset，分段回傳：送 `{nindex, id, page}`，背景頁打 `{COMPARE_API}/stream`（SSE），中途的事件送 `{event}`、最後送 `{result}`（`libs/comparePresets.js` 的 `streamComparePresets`；端點不存在或第一個事件前連線失敗時，改用 `COMPARE_API` 取得整包結果，沿用同一個取消訊號與 15 秒期限） |
| `api` | `search_compare` | 一鍵比價面板的搜尋模式：一般搜尋的某一頁（`{COMPARE_API}/search`，body 是 `searchRequest` 整理過的 `{q, region, page, sort, minPrice?, maxPrice?}`，背景頁補 `lang`） |
| port `compare_chat` | （`chrome.runtime.connect`） | 一鍵比價面板的 AI 助理：送一則訊息，背景頁用主站的 BG_AT 打 sparrowhawk，SSE 事件從 port 一個一個送回來（`libs/compareChatStream.js`；打哪個網址見 `libs/compareChat.js` 的 `chatUrl`，地區用 `context.current.nindex`，搜尋模式用 `context.search.region`） |
| `api` | `get_store_desc` | 取得商店描述 |
| `cashback` | `mark_activity` | 更新返現活動 timestamp |
| `cashback` | `cancel_cashback` | 取消返現 |
| `config` | `close_page_feature` | 關閉頁面功能（價格歷史面板的「關閉歷史價格」），有登入時同步到帳號 |
| `config` | `set_drag_config` | 儲存價格歷史面板的位置與預設顯示方式（`15sec`／`def-full`／`def-min`） |
| `config` | `set_config_from_server` | 設定頁（member/account）送來的整份設定，只把有變的開關記到 GA |
| `pop` | `update_icon` | 更新 icon |

### 歡迎頁的工具列釘選狀態

歡迎頁走 `iframe/biggo.internal.listener.js` 和 `client/handle.js` 的網站訊息通道。先監聽同一視窗、同一來源的 `message`，再送：

```js
window.postMessage({source: "_biggo_", type: "get_toolbar_pin_status"}, location.origin)
```

回覆為 `{type: "get_toolbar_pin_status_reply", msg: {isOnToolbar: true}}`。只有 `isOnToolbar === true` 才隱藏釘選提醒。
`false` 表示未釘選，`null` 表示瀏覽器不支援或查詢失敗。舊外掛不會回覆，逾時也沿用原本的顯示規則。

背景程式以瀏覽器提供的 `sender` 驗證來源，僅允許 `https://extension.biggo.com` 的頂層 `/welcome` 或 `/welcome.php`（可有尾斜線）。
可重複查詢，不需要 `is_install=true`，也不會消耗安裝轉換。支援 `onUserSettingsChanged` 的瀏覽器在釘選變更時，
背景程式會送 `{type: "toolbar_pin_changed", isOnToolbar}` 到歡迎頁的頂層 content script，再以同一回覆格式通知網頁。
網頁可持續監聽，並在重新取得焦點時補查，以涵蓋沒有變更事件的瀏覽器。

---

## 五、Frontend ↔ Content 訊息

### Content → Frontend（FrontendSender）

| type | 用途 |
|------|------|
| `open_mlt` | 開啟 MLT 推薦元件 |
| `open_store_desc` | 開啟商店資訊 |
| `open_store_detail` | 開啟商店詳情 |
| `is_ready` | 問前端程式是否已載入（以圖搜尋、一鍵比價面板，`FrontendSender.post`） |
| `open_compare` | 開一鍵比價面板（價格歷史面板底部的「一鍵比價」，`content/comparePanel.js`）。`{product, page, store, chat}`；搜尋模式是 `{search: {query, region}, chat}`，沒有 `product`；面板上換關鍵字多帶 `update: true`，面板關著就不理 |
| `close_compare` | 關一鍵比價面板（SPA 換商品時；搜尋模式不關） |
| `compare_login_done` | 登入同步完成（`login_synced`）：比價面板停在「需要登入」時重新比價；條件重搜要登入的，還停在同一組就再送一次 |
| `compare_presets_event` | 一鍵比價分段回傳中途的事件（`{turn, product, event}`：先給相似商品、再給分組、每組判斷完），內容腳本從 port 收到就轉給面板 |
| `compare_chat_event` | AI 助理這一輪的事件（`{turn, event}`），內容腳本從 port 收到就轉給面板 |

### Frontend → Content（content.listener.js）

| type | 用途 |
|------|------|
| `get_sites_list` | 取得 sites 資料 |
| `get_extension_url` | 取得 extension 資源 URL |
| `i18n` | 取得翻譯字串 |
| `biggo_r` | 導流到 BigGo |
| `get_mlt` | 取得 MLT 資料（轉發到 background） |
| `get_mlt_fold` | 取得 MLT 摺疊狀態 |
| `set_mlt_close` / `set_mlt_open` | 設定 MLT 摺疊 |
| `ga` | GA 事件 |
| `mlt_ready` | MLT 元件就緒 |
| `compare_presets` | 一鍵比價面板要 preset；只回目前這一頁的商品（`content/comparePanel.js`），搜尋模式時不回。同一件商品兩次之間至少隔 1.5 秒，太快的等到時間到再送。面板用 `turn` 辨識這次比價，完整結果由回覆取得，中途的事件另用 `compare_presets_event` 傳送。若已有可看的分組但串流中斷，保留部分結果並提供重試，不存入快取，重開面板會重新查詢 |
| `compare_refine` | 一鍵比價面板的條件列重搜一組；欄位先用 `refineRequest` 整理過、限制長度。節流同 `compare_presets`，搜尋模式時不回 |
| `compare_search` | 搜尋模式的面板要某一頁（`{page, sort, minPrice?, maxPrice?, query?}`）。關鍵字和地區用內容腳本記的（popup 送來的，或 `compare_search_query` 換過的），面板每次要頁都指定不了。面板在看 AI 那一組時帶 `query`：只收 AI 助理在這一頁搜過的關鍵字（內容腳本從 `compare_chat` 的 `products` 事件記下的，最近 200 個；`searchTarget`），別的回錯誤，地區不變。同一個搜尋同時只跑一頁（別的頁還在跑就回 `{error, busy}`，面板等一下再要；面板在等的期間又換了條件，舊的那次就不再要），兩次之間至少隔 0.5 秒。回覆帶 `search: {query}`，面板收到別的關鍵字的（剛換關鍵字時）就丟掉 |
| `compare_search_query` | 搜尋模式的面板上改搜別的關鍵字（`{query}`）。只在搜尋模式收，關鍵字用 `searchQuery` 整理，地區不變。內容腳本記下新的關鍵字（之後的 `compare_search`、`compare_chat` 只能用它），再送 `open_compare {search, update: true}` 叫面板換成這個搜尋。面板關著就不理：網頁上的腳本也能送這則訊息，不能讓它把使用者關掉的面板打開。翻頁的節流是每個關鍵字分開算的，所以換關鍵字另外限制：兩次之間至少隔 1 秒，太快的等到時間到，只換成最後一次的 |
| `compare_history` | 搜尋模式的面板點開某一筆的規格選單時拿規格清單（`{nindex, id, spec?}`）。只查 `compare_search` 回過的商品（內容腳本記最近 50000 筆，涵蓋面板快取的 10 次搜尋）；規格只收那件商品底下的。轉給背景頁的 `image_search_history`（歷史價格 API v2，要登入） |
| `compare_history_url` | 搜尋模式的面板看某一筆的歷史價格（`{nindex, id, spec?, days?, price?, currency?}`，跟以圖搜尋同一個視窗 `PriceHistory.svelte`）。商品、規格的檢查跟 `compare_history` 一樣；回 extension.biggo.com 歷史價格面板（`/price_history/panel`）的網址，由內容腳本組（`content/historyPanel.js`）。網址是外掛的中轉頁 `pages/price_history/relay.html?page=panel&…`，由它嵌遠端頁面：視窗的 iframe 是注入頁面的前端建的，每個瀏覽器都會套用商品頁的 CSP。檢查不過回 `null`。視窗嵌這個網址，資料由那一頁自己查。以圖搜尋用的是同一則的 `image_search_history_url`（只收以圖搜尋列過的結果）。那一頁用 `window.parent.postMessage` 送 `{source: "_biggo_", type}` 給視窗：`close`（iframe 裡按 Esc）、`set-days`（換了期間，視窗記住，下次開沿用），視窗只收自己那個 iframe 送的 |
| `compare_chat` | 一鍵比價面板問 AI 助理一則；欄位先用 `chatRequest` 整理過，商品和頁面網址用內容腳本自己的（搜尋模式用記下的關鍵字和地區，不帶頁面網址）。情境帶面板右邊正在看的那一組：搜尋模式在看 AI 那一組時，`context.search` 是那一組的列表、排序和價格範圍，`query` 帶那一組的關鍵字，跟 `compare_search` 一樣只收 AI 助理在這一頁搜過的（`searchTarget`），別的回 `{error: "invalid"}`。先回「收到了」，事件之後用 `compare_chat_event` 送 |
| `compare_login` | 比價服務或 AI 助理回 401 時面板上的「登入 BigGo」：開登入視窗（只在服務回過要登入之後，幾秒內只開一次，登入完成前最多開 3 次） |

---

## 六、Iframe 注入

### 價格歷史（dragIframe）

```
dragIframe.build(nindex, pid)
  │
  ├─ 檢查設定：config.pageFeature.priceHistory
  ├─ 取得商品型號列表：get_product_model_list
  ├─ 注入 CSS + HTML 模板（把手先用持平的圖示，不等價格歷史）
  ├─ 已登入時：取得價格歷史 get_price_history (90 天)，查到就換成漲、跌的圖示和金額；
  │    查不到照樣顯示。面板裡的資料由 drag.php 自己查，不靠這一步
  │
  ├─ 建立 iframe：
  │    src = API_DOMAIN/price_history/drag.php?i=${nindex}&id=${pid}&...
  │    id = "_biggo_drag_iframe"
  │
  └─ 綁定拖拽功能：
       ├─ Drag.bindEvent() → mouseenter / mouseleave / mousedown
       ├─ Drag.dragMouseDown() → 80ms hold 開始拖拽
       └─ Drag.closeDragElement() → 儲存位置到 config
```

### MLT 推薦（mltIframe）

```
mltIframe.build(nindex, id)
  └─ FrontendSender.send("open_mlt", {nindex, id})
       └─ Svelte 元件建立 <biggo-mlt> custom element
```

---

## 七、SPA 路由監聽

Content script 監聽 SPA 路由變化，重新執行頁面功能：

```
SPA.listen(callback)
  └─ pushState 成功或收到 popstate，保留網頁的 onpopstate
       └─ onPageChange()
            ├─ 立即清除舊商品及把手，舊查詢即使較晚回覆也不能更新目前商品
            └─ 最後一次換頁 300 毫秒後執行 buildPageFeature()，只由最新一次判斷是否關閉面板
```

---

## 八、Popup 搜尋框 → 一鍵比價面板（搜尋模式）

popup 首頁（extension.biggo.com 的 `popmenu/home.php`，放在 `pages/popmenu/popmenu.html` 的 iframe 裡）的搜尋框，
外掛支援時改在目前分頁打開一鍵比價面板直接搜尋，不另開 BigGo 搜尋頁。舊版外掛不認得，所以先問 feature flag。
新版外掛的首頁改開 `/popup/home_v2`（見「十」），那一頁不問 feature flag，直接送 `open_compare_search`。

```
home.php（iframe）
  ├─ has_feature("compare_search")（biggo.internal，client/handle.js；不在 popup 的框裡回 false，轉不出去。
  │    Safari 框裡的頁面直接問外層 popup，由 popmenu.js 回）
  │    └─ false 或逾時 → 照舊 new_tab BigGo 搜尋頁
  └─ open_compare_search {query}
       │    Chrome、Firefox：頁面送給自己的視窗，框裡的 biggo.internal.listener（client/handle.js）轉給外層 popup
       │    （window.parent.postMessage，targetOrigin 是外掛自己的 origin；不在框裡就不轉）
       │    Safari：頁面直接送給外層 popup
       └─ popmenu.js 的 ListenInternal（只收 popup 自己的 iframe 送的）→ openCompareSearch(query)
            ├─ chrome.tabs.sendMessage(使用中的分頁, {type: "open_compare_search", data: {query}}, {frameId: 0})
            │    └─ content.bundle.js → comparePanel.openSearch(query)
            │         ├─ 關鍵字用 searchQuery 整理（trim、200 個 code point、只有點的不收），地區用外掛設定的（getRegion）
            │         ├─ 問前端程式 is_ready（500ms）：CSP 擋掉前端程式這類開不了的回 {ok: false}
            │         ├─ 記下 mode = "search"、search = {query, region}
            │         └─ FrontendSender.send("open_compare", {search: {query, region}, chat})
            ├─ 回 {ok: true} → 關 popup
            └─ 沒回應（新分頁、chrome://、線上應用程式商店、內容腳本還沒載入）、{ok: false}、3 秒逾時
                 → new_tab https://{地區的 BigGo 網域}/s/{關鍵字}/，跟原本一樣
```

面板（`frontend/svelte/compare/ComparePanel.svelte`）的搜尋模式：

- 右邊是 `compare_search` 回來的搜尋結果，往下捲到底（IntersectionObserver）就要下一頁，跨頁用 nindex＋id 去重。
  一頁濾完可能一筆都不剩但 `hasMore` 還是 true，連續 3 頁沒有新商品就改成「載入更多」按鈕。
- 排序（relevance／price_asc／price_desc）和價格範圍交給服務重搜，從第 1 頁開始；對話留著。價格範圍在筆數那一列的右邊。
- 條件列的位置是關鍵字輸入框，預設是目前的關鍵字。改了送出就是 `compare_search_query`，等於開一個新的搜尋：
  排序、價格範圍回到預設（快取裡有這個搜尋就放回當時的），對話也重來。
- 每一筆是另外的元件（`SearchItem.svelte`，比價的列表不用它），樣子是 BigGo 網站搜尋列表的簡化版：
  左邊是商品圖片，右邊三排：粗體的名稱（獨佔一排）；價格（有返現的標在價格右邊）和規格選單（多規格商品，接在後面）；
  電商圖示和名稱，右邊是歷史價格按鈕、前往商品。
  - 歷史價格按鈕寫最近一次漲、跌多少（服務給的 `priceDiff`），規則跟網站一樣：多規格商品、momo 的漲價、沒有資料時只寫「歷史價格」。
    按了開以圖搜尋那個歷史價格視窗（`compare_history_url`），選了規格就直接看那個規格。
  - 規格選單預設是服務給的那個規格（`multiple`、`historyId`），清單用服務給的 `specs`。服務沒給（上游還不支援）時點開才查：
    `compare_history` 不帶 spec 查整件商品，回應裡的 `specs` 就是規格清單（跟歷史價格視窗的規格選單同一份）。
    選規格只換歷史價格要看的規格，價格、連結不變（跟網站一樣）。
  - 這些欄位服務沒給時不畫（沒有漲跌、規格選單只有點開才有內容）。
- 沒有基準價格、條件列、回報問題。AI 助理的情境帶 `search`（前 20 筆、排序、價格範圍、總數），不帶 `current`、`preset`、`page`。
- AI 重新搜尋的結果（`products` 事件）一樣在回覆裡變成一張卡片，但右邊不列 AI 回的那幾筆：點開時拿事件的 `query`
  照一般搜尋重搜（`compare_search` 帶 `query`），跟搜尋結果一樣用 `SearchItem` 畫、往下捲載下一頁。
  排序和價格範圍用事件的 `sort`、`min_price`、`max_price`（AI 那次搜尋用的；沒給就是相關度、不限價格），
  顯示在那一組的排序和價格範圍上，使用者改了就照新的條件從第 1 頁重搜那一組（還沒回來的上一次作廢）。
  第一次點開才搜，結果記在那一組身上（切回搜尋結果再點回來不用重搜）；卡片上的筆數是搜尋的總數，搜過才有。
  回覆裡指到 AI 那幾筆的商品連結照樣能點，切到那一組、等它搜完，重搜的結果裡有那一筆就捲過去。
  沒給 `query` 的才照舊列 AI 回的那幾筆。這一組的關鍵字不能改，條件列只有關鍵字，叉叉切回搜尋結果。
- 搜尋模式跟這一頁是什麼商品無關：SPA 換網址、換商品都不關面板。從價格歷史面板按「一鍵比價」會換回商品模式，
  搜尋結果記在面板的快取裡（key 是地區＋關鍵字），同一個搜尋再開一次直接顯示。

## 九、Popup「一鍵搜尋當頁商品」→ 一鍵比價面板（商品模式）

popup 在商品頁上多一顆按鈕：首頁（`popmenu/home.php`，新版外掛是 `/popup/home_v2`）在搜尋框正下面，有返現的商店頁（`popmenu/store.php`）在最下面。
home_v2 不問 `compare_product`，直接問 `has_current_product`。
按了在目前分頁打開這件商品的一鍵比價面板，跟價格歷史面板上的「一鍵比價」一樣。舊版外掛不認得，所以先問 feature flag；
框跟 popup 之間的轉送跟「八」一樣（Chrome、Firefox 由框裡的 `client/handle.js` 轉給外層，Safari 框裡的頁面直接送）。

```
home.php／store.php（iframe）
  ├─ has_feature("compare_product")（client/handle.js；不在 popup 的框裡回 false。Safari 由 popmenu.js 回）
  │    └─ false 或逾時 → 不顯示按鈕
  ├─ has_current_product（BigGo.post，要回覆）
  │    └─ popmenu.js 的 ListenInternal（只收 popup 自己的 iframe 送的）
  │         ├─ chrome.tabs.sendMessage(使用中的分頁, {type: "has_current_product"}, {frameId: 0})
  │         │    └─ content.bundle.js → {ok: comparePanel.hasProduct()}（認得出這一頁的商品）
  │         └─ 回覆 true／false 送回發問的框（{type: "has_current_product_reply", msg}）；
  │            分頁沒回（沒有內容腳本）或 1 秒逾時是 false。框只等 1.5 秒，沒回或不是 true 就不顯示按鈕
  └─ open_compare_product（BigGo.send，不用回覆）
       └─ popmenu.js 的 ListenInternal（只收 popup 自己的 iframe 送的，同時只跑一個）→ openCompareProduct()
            ├─ chrome.tabs.sendMessage(使用中的分頁, {type: "open_compare_product"}, {frameId: 0})
            │    └─ content.bundle.js → comparePanel.open()
            │         ├─ 開好面板回 {ok: true}
            │         └─ 前端程式被 CSP 擋掉：內容腳本自己開 BigGo 搜尋這件商品（新分頁），回 {ok: false}
            ├─ 有回就關 popup
            └─ 3 秒沒回（內容腳本跟背景頁斷線）→ popup 留著
```

比價本身（打 LLM）的節流跟價格歷史面板開的一樣：同一件商品已經在比或比好了，面板不會重來。

---

## 十、Popup 首頁 v2（`/popup/home_v2`）

新版外掛的 popup 首頁改開 `https://{POPUP_DOMAIN}/popup/home_v2?lang=…&browser=…`（`popmenu.js` 的 `Tab.homeUrl`），
舊版外掛照舊開 `popmenu/home.php`，畫面不變。有返現的賣場一樣先開商店頁（`popmenu/store.php`）。

- home_v2 只開給這一版以後的外掛，所以只問 `has_feature("report_issue")`，其他直接用：
  `open_compare_search {query}`、`has_current_product`、`open_compare_product`（見「八」「九」）、
  `upload_image`、`review_should_show`、`review_action`、`new_tab`（都在 `client/handle.js`）。
- 不送 `is_over_show_doc`、`show_doc`：那是舊首頁給不支援以圖搜尋的舊版外掛看的歡迎說明，外掛這邊只有這兩則訊息在用那個計數。
- 「回報問題」從 popup 底部的導覽列搬到 home_v2 的 header（帳號頁本來就有一列）。底部只剩首頁和帳號。

```
home_v2／account.php（iframe）的「回報問題」
  ├─ has_feature("report_issue") 是 false → new_tab /report?feature=popup
  └─ open_report {feature: "popup"}
       ├─ Chrome、Firefox：框裡的 content script（client/handle.js）→ 背景頁 util.open_report
       │    新分頁打開後瀏覽器會自己關掉 popup
       └─ Safari：框裡的頁面直接送給外層 → popmenu.js 的 ListenInternal（只收 popup 自己的 iframe 送的）
            → 背景頁 util.open_report，100ms 後自己關 popup
  背景頁（reportEntry.js 的 openReport）：popup 不是分頁，改用目前在看的分頁；
  feature 是 popup 又沒帶 nindex 時，照那個分頁的網址查賣場（getNindexFromURL），跟以前底部按鈕帶的一樣
```

以圖搜尋（選檔或貼上）跟右鍵選單一樣，在目前分頁開以圖搜尋面板，開不了才開 BigGo 的結果頁：

```
home_v2（iframe）的 upload_image（選檔、貼上的檔案是 ArrayBuffer，貼上的圖片網址是字串）
  │    Chrome、Firefox：框裡的 content script（client/handle.js）轉給外層 popup
  │    （只在 POPUP_DOMAIN 的 /popup/…、/popmenu/… 框裡轉；其他地方照舊直接找背景頁上傳、開結果頁）
  │    Safari：頁面直接送給外層 popup
  └─ popmenu.js 的 ListenInternal（只收 popup 自己的 iframe 送的；上傳中再送來的不理）
       ├─ imageSearchSrc：網址照用；檔案看檔頭（PNG／JPEG／WebP）轉成 data URL，最大 20MB。不收就回 ""（首頁顯示圖片不能用）
       ├─ chrome.tabs.sendMessage(使用中的分頁, {type: "open_image_search", data: {src}}, {frameId: 0})，最多等 3 秒
       │    └─ content.bundle.js → imageMarker.openPanel(src)（跟右鍵選單同一條路）
       │         └─ 面板開了：回覆 "panel" 給首頁，關掉 popup。上傳、搜尋都在面板裡做（image_search_start）
       └─ 沒回、回 {ok: false}（新分頁、chrome:// 頁、內容腳本還沒載入、CSP 擋掉前端程式）
            → 背景頁 pop.upload_image(src)：上傳後開結果頁，回 key（失敗回 ""）
  GA：image_search / popup_upload，desc 是 panel 或 tab
```

注意：圖片是放進目前這一頁的面板裡顯示的，那個網站的腳本也讀得到（右鍵選單搜的是網頁上本來就有的圖，popup 貼上的則是使用者自己的圖）。

---

## 十一、Popup 設定頁 Favorites → 我的收藏清單

popup 設定頁（`/popup/account`）的「Favorites」那一列，新版外掛改在目前分頁的右上角打開「我的收藏」清單，
舊版外掛照舊開帳號頁。框跟 popup 之間的轉送跟「八」一樣（Chrome、Firefox 由框裡的 `client/handle.js` 轉給外層，Safari 框裡的頁面直接送）。

```
account（iframe）的 Favorites
  ├─ has_feature("favorites_panel")（client/handle.js；不在 popup 的框裡回 false。Safari 由 popmenu.js 回）
  │    └─ false 或 500ms 沒回 → 頁面自己開帳號頁（舊的行為）
  └─ open_favorites_panel {}（BigGo.send，不用回覆）
       └─ popmenu.js 的 ListenInternal（只收 popup 自己的 iframe 送的，同時只跑一個）→ openFavoritesPanel()
            ├─ chrome.tabs.sendMessage(使用中的分頁, {type: "open_favorites_panel"}, {frameId: 0})，最多等 3 秒
            │    └─ content.bundle.js → favoritesPanel.open()：開好（或本來就開著）回 {ok: true}
            ├─ {ok: true} → 關 popup
            └─ 沒回、回 {ok: false}（新分頁、chrome:// 頁、內容腳本還沒載入）
                 → 新分頁開 https://{ACCOUNT_DOMAIN}/api/extension_redirect.php?r=userinfo，100ms 後自己關 popup（Safari 不會自己關）
  GA：popup / favorites_panel，desc 是 panel 或 tab
```

清單（`content/favoritesPanel.js`）：

- 外框是內容腳本建的（closed shadow DOM），固定在右上角，距邊 16px，寬 `min(400px, 視窗寬 - 32px)`，高 `min(640px, 視窗高 - 32px)`。
  點外框以外的地方，或焦點在面板外面時按 Esc，由外掛關掉。
- 裡面嵌外掛的中轉頁 `pages/price_history/relay.html?page=favorites&lang=…`，由它嵌 `https://{PRICE_HISTORY_DOMAIN}/favorites/panel?lang=…`。
  標題、關閉、搜尋、排序、清單、取消收藏、點商品開賣場都是那一頁自己畫、自己打 API。
- 那一頁用 `window.parent.postMessage` 送 `{source: "_biggo_", type, msg}`，中轉頁原樣轉給內容腳本。外掛只收自己那個 iframe 送的，不回訊息：

| type | msg | 外掛做的事 |
|------|-----|-----------|
| `ready` | — | 第一次畫好。拿掉外框的轉圈（沒送的話等 iframe 載完也會拿掉） |
| `close` | — | 按了關閉，或焦點在面板裡時按 Esc：關掉 |
| `email_login` | `{method: "login"}` | API 說沒登入：開登入頁（method 一律用 login，不照頁面給的） |
| `favorite-changed` | `{nindex, oid, subscribed}` | 在清單裡取消收藏：這一頁的把手剛好是同一件商品（nindex、oid 都一樣）就同步收藏標記（`dragIframe.syncFavorite`） |
| `open-price-history` | `{nindex, oid, title, price, symbol, currency, url, store: {name, image}}` | 按了商品的「歷史價格」：開歷史價格視窗（見下面） |

不用 `addInternalListener` 收：它一個名稱只能掛一個處理函式，`close`、`favorite-changed` 跟商品頁的價格歷史面板同名，會互相蓋掉。

歷史價格視窗跟以圖搜尋、一鍵比價的同一個樣子（`style/priceHistory.css` 的外框，中間嵌 `historyPanelUrl` 組的 `relay.html?page=panel`），
但由 `favoritesPanel.js` 畫在收藏清單的 closed shadow DOM 裡，不交給注入頁面的前端（`PriceHistory.svelte`）：收藏的商品是使用者的資料，不放進網頁環境。

- 商品先檢查一次（`historyItem`）：nindex、oid 是字串、長度有限；`url`、`store.image` 只放行 http(s)；price 不是數字就當成沒有。
  幣別給 `symbol`，沒有才給 `currency`（跟以圖搜尋、一鍵比價一樣給面板符號）。
- 視窗蓋住整個畫面（含清單），點背景、按關閉、按 Esc（焦點在視窗上時外掛收；在嵌的面板裡時由面板送 `close`）只關視窗，焦點回到清單。
- 嵌的面板送的 `set-days` 記下來，同一頁再開別件商品時沿用。

GA：`favorites_panel` / `open`；`favorites_panel` / `close`，desc 是 `button`（面板的關閉鈕或面板裡按 Esc）、`esc`、`outside`；
`favorites_panel` / `history_open`，desc 是 nindex。

