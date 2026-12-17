<script>
  /**
   * 一鍵比價面板（AI 比價助理）：從右側滑出。
   *
   * 左邊是跟 AI 的對話：外掛幫使用者發起這一次比價，AI 回「辨識完成」和幾組 preset（點了切換右邊的列表）。
   * 最下面的輸入框是 AI 助理（公司的 sparrowhawk）：使用者對結果有疑問時繼續問，每則都帶著右邊當下的列表。
   * 回覆是串流（內容腳本 → 背景頁，格式見 libs/compareChat.js），回覆裡的 item: 連結可以指回右邊列表的某一筆；
   * AI 重新搜尋的結果（products 事件）在回覆裡變成一張跟 preset 一樣的卡片，點了右邊列表就切到這一組。
   * 這一組的條件列一樣能用：本來只有搜尋的關鍵字，就把關鍵字當成一個 chip；改過可以還原成 AI 原本搜到的。
   * 認不出商品地區的話輸入框停用（內容腳本說了算，見 libs/compareChat.js 的 chatUrl）。
   * 右邊是選中那一組的各家價格；第一列固定是使用者正在看的這一件，當作基準價格。
   * 列表上面的條件列顯示這一組用的條件（規格、價格區間），使用者可以拿掉，或打字加條件（例如「排除福利品」），
   * 送出後服務照新條件重搜這一組（POST {COMPARE_API}/refine）。按 × 還原成 AI 原本的條件，不用再打服務。
   *
   * preset 由後端給（格式見 libs/comparePresets.js），這裡只管畫面。整包算完要四、五秒，所以後端分段回傳，面板先顯示能顯示的：
   *   1. 相似商品裡標成同款的（約 0.3 秒）先當列表顯示，標明是初步結果：這個同款旗標沒有 AI 判斷過的準
   *   2. AI 分好組（約 3 秒）：左邊先列出各組的名稱，標「比對中」。列表不換，免得沒判斷過的配件出現又消失
   *   3. 一組判斷完就能看那一組；全部結束後以整包的結果為準
   * 還有組在比對的時候不能調整條件、問 AI（整包的結果回來會蓋掉）。AI 的差異說明、規格不同、標籤、庫存
   * 這些欄位後端有給才顯示，沒給就不畫（篩選也是：資料裡有缺貨或不相關的商品才出現對應的篩選）。
   *
   * 搜尋模式（popup 的搜尋框打開的，open 收到 search 沒有 product）：右邊是 BigGo 一般搜尋的結果（POST {COMPARE_API}/search），
   * 不打 LLM。往下捲自動載入下一頁，排序和價格範圍交給服務重搜（從第 1 頁開始）。沒有基準價格、條件列和回報問題；
   * AI 助理一樣能問，情境帶的是右邊正在看的列表：搜尋結果，或 AI 那一組（chatContext）。關鍵字和地區由內容腳本記著，
   * 面板只能選頁數、排序和價格範圍；AI 那一組的關鍵字內容腳本只收 AI 在這一頁搜過的。
   * AI 重新搜尋的那一組（search: true）不用 AI 回的那幾筆，點開時拿 AI 搜尋用的關鍵字、排序和價格範圍照一般搜尋重搜
   * （loadAiSearch），跟搜尋結果一樣用 SearchItem 畫、往下捲載下一頁，排序和價格範圍也能再改；
   * 載入的狀態、條件和結果記在那一組自己身上。
   */
  import { isSupportedNindex } from "@shared/regionDomain"
  import { tick, untrack } from "svelte"
  import { post, send } from "@/prototype/Sender/content"
  import { ga, shortcutTitle } from "../../util"
  import useI18n from "../../hook/useI18n"
  import useImagePath from "../../hook/useImagePath"
  import { toPrice } from "../mlt/cheapest"
  import { announceOpen, listenPanel, listenRetry, listenDeliver } from "../../panelBus"
  import { parseMarkdown } from "./chatMarkdown"
  import PriceHistory from "../imageSearch/PriceHistory.svelte"
  import SearchItem from "./SearchItem.svelte"
  import { itemKey, MAX_MESSAGE } from "@/libs/compareChat"
  import { searchPrices, searchQuery, SEARCH_MAX_PAGE } from "@/libs/comparePresets"

  const PANEL = "compare"
  // 等後端回應的上限。post() 本身不會逾時（原因見 mlt/MoreLikeThis.svelte 的 LOAD_TIMEOUT_MS）
  const LOAD_TIMEOUT_MS = 15000
  // AI 助理：內容腳本多久沒回「收到了」就當成失敗（post() 本身不會逾時）
  const CHAT_ACK_TIMEOUT_MS = 5000
  // 點了回覆裡的商品連結，右邊那一列亮多久
  const HIGHLIGHT_MS = 2200
  // 調整條件最多等多久（服務要重搜、重新判斷，跟第一次一樣）
  const REFINE_TIMEOUT_MS = 15000
  // 使用者打的條件最多幾個字（內容腳本也會再截一次）
  const MAX_INSTRUCTION = 100
  // 條件列最多幾個 chip
  const MAX_CONDITIONS = 6
  // 後端標籤的顏色：good 是價格好（90 天最低），promo 是贈品、優惠，info 是到貨、出貨，其他一律灰色
  const TAG_TONES = ["good", "promo", "info", "muted"]
  const MAX_TAGS = 3
  // 沒有商店圖示時的字母徽章，照商店名稱固定挑一個顏色（compare.css 的 tone-0 ~ tone-5）
  const BADGE_TONES = 6
  // 搜尋模式：內容腳本還在跑上一個請求（例如剛換了排序）時隔多久再要一次
  const BUSY_RETRY_MS = 400
  // 搜尋模式：濾掉廣告、下架商品後，一頁可能一筆都不剩（hasMore 還是 true）。連續幾頁沒有新商品就不自動往下載，改成按鈕
  const EMPTY_PAGES = 3
  // 列表底部離看得到的範圍多近就開始載下一頁
  const PRELOAD_PX = 400
  const SEARCH_SORTS = ["relevance", "price_asc", "price_desc"]

  let isOpen = $state(false)
  // product：這一頁的商品（價格歷史面板的「一鍵比價」）｜search：popup 的搜尋框
  let mode = $state("product")
  // loading｜results｜empty｜error｜login
  let phase = $state("loading")
  let presets = $state([])
  let activeIndex = $state(0)
  let current = $state(null)
  let moreUrl = $state("")
  // 分段回傳：整包的結果回來之前為 true
  let streaming = $state(false)
  // 已有能看的分組，但串流中斷。保留列表，重開或按重試時重新取得完整結果。
  let partial = $state(false)
  // 相似商品裡標成同款的那幾筆：AI 判斷完第一組之前先當列表顯示
  let preview = $state([])
  // AI 分好、還在逐筆比對的組（{id, label, desc}）：左邊先列出來，不能點
  let planned = $state([])
  // 這次比價的請求代號（服務回的 requestId），回報問題時帶上，後端對得到 log。
  // 條件重搜回來的代號記在那一組自己身上（requestId 欄位），不蓋掉這個：其他組還是這次比價的（requestOf）
  let requestId = ""
  // 頁面自己標的商品名稱（og:title）。後端沒認出這件商品時拿來顯示
  let pageTitle = $state("")
  // 目前這一頁的商店（內容腳本從 sites 資料查的）
  let store = $state({ name: "", image: "" })
  // default：照後端給的順序｜price：價格低到高。換分頁時保留使用者選的排序和篩選
  let sort = $state("default")
  let hideOutOfStock = $state(true)
  let hideUnrelated = $state(true)
  // 條件列：使用者正在打的字、正在重搜哪一組、這次調整失敗的訊息
  let refineText = $state("")
  let refiningId = $state("")
  let refineError = $state("")
  // 條件重搜被要求登入（401）：這一次的條件 {key, remove, instruction}，登入完成後還停在同一組就再送一次
  let refineLogin = $state(null)
  // 每一組 AI 原本給的樣子（按 × 還原用），和哪幾組被使用者調整過
  let original = {}
  let modified = $state({})
  // AI 助理：build 時有沒有設定、輸入框的字、對話、sparrowhawk 的 session、正在跑的這一輪、送不出去的原因
  let chatAvailable = $state(false)
  let chatText = $state("")
  // {id, role: "user"|"assistant", text, status: thinking|searching|compressing|streaming|done|error, error, sets}
  // sets 是這則回覆裡 AI 重新搜尋的結果（aiSets 的位置）
  let messages = $state([])
  // AI 重新搜尋的結果，每次搜尋一組（格式跟 preset 一樣，多了 ai: true）。右邊選中的是 AI 的哪一組；-1 表示選的是 preset
  // 用條件列改過的那一組多了 modified: true 和 base（AI 原本搜到的，還原用）。
  // 搜尋模式的那幾組（aiSearchSet）：items 是拿關鍵字重搜的結果，aiItems 是 AI 回的那幾筆（回覆裡的商品連結對得到），
  // 另外記 status（""：還沒搜｜loading｜results｜empty｜error｜login）和往下載的狀態（page、hasMore、total、loadingMore、moreError）
  let aiSets = $state([])
  let activeAi = $state(-1)
  let sessionId = ""
  let chatTurn = $state("")
  // {kind: login|busy|budget|failed}
  let chatError = $state(null)
  let chatScrollEl = $state(null)
  // 從回覆裡的連結指過去、正在亮的那一列（data-key）
  let highlightKey = $state("")
  let highlightTimer = null
  let text = $state({})
  let logo = $state("")
  let panelEl = $state(null)
  let scrollEl = $state(null)
  let tabsEl = $state(null)

  /** @type {{nindex: string, id: string}|null} */
  let product = null
  let textLoaded = false
  // 每次重新載入加一，讓上一次還沒回來的請求作廢
  let runId = 0
  // 每次調整條件加一，同上
  let refineRun = 0
  // 這次比價的代號：分段回傳中途的事件只認帶著它的
  let loadTurn = ""
  // AI 分組的順序（id）：判斷完的組照這個順序排
  let planOrder = []
  // 這次比價第一次有東西可看是在哪個階段（GA 只記一次）
  let firstShown = ""

  // 搜尋模式：這次搜尋（{query, region}，內容腳本送來的）、載入的商品（跨頁用 nindex＋id 去重）、
  // 載到第幾頁、還有沒有下一頁、上游的總數（估計值）、上游改搜的建議字
  let searchInfo = $state(null)
  let searchItems = $state.raw([])
  let seen = new Set()
  let searchPage = 0
  let hasMore = $state(false)
  let loadingMore = $state(false)
  // 往下捲載入下一頁沒成功：failed｜login｜stalled（連續幾頁沒有新商品，改成按鈕）
  let moreError = $state("")
  let emptyStreak = 0
  let total = $state(null)
  let suggestedQuery = $state("")
  // 排序（SEARCH_SORTS）和價格範圍（{minPrice?, maxPrice?}，searchPrices 整理過的）由服務重搜；輸入框的字另外記
  let searchSort = $state("relevance")
  let searchFilter = $state({})
  // 最近一次搜尋是不是換排序、價格範圍（對話留著）；重試時照用（retry）
  let searchKeptChat = false
  let priceMinText = $state("")
  let priceMaxText = $state("")
  // 關鍵字輸入框：預設是目前的關鍵字，使用者可以改搜別的（submitQuery）
  let queryText = $state("")
  let queryInputEl = $state(null)
  // 歷史價格視窗（跟以圖搜尋同一個元件）：看的是哪一筆、從哪個按鈕開的（關掉時焦點放回去）
  let historyItem = $state(null)
  let historyOpener = null
  let historyView = $state(null)
  // 每次往下載一頁加一，換搜尋、換排序時讓還沒回來的那一頁作廢
  let moreRun = 0
  let sentinelEl = $state(null)

  // 搜尋模式右邊的列表也當成一組（search: true），排序、篩選、捲動都照一組的方式畫
  let searchSet = $derived(mode === "search" && searchInfo
    ? { id: "search", search: true, label: searchInfo.query, query: searchInfo.query, items: searchItems }
    : null)
  let active = $derived(activeAi >= 0 ? aiSets[activeAi] || null : searchSet || presets[activeIndex] || null)
  // 右邊看的是搜尋模式 AI 那一組（拿關鍵字重搜的）：列表的載入狀態看它自己的 status，不看 phase（那是搜尋結果的）
  let aiSearching = $derived(!!(active?.ai && active.search))
  let listPhase = $derived(aiSearching ? active.status || "loading" : phase)
  // 往下載的狀態：搜尋結果記在這裡的變數，AI 那一組記在自己身上
  let listMore = $derived(aiSearching ? active : { loadingMore, moreError, hasMore, total })
  let model = $derived(plain(current?.model))
  let spec = $derived(plain(current?.spec))
  // 後端給的商品名稱比較乾淨（頁面的 og:title 常常帶著「- 商店名稱」）；還沒回來或沒給時先用頁面的
  let nowTitle = $derived(plain(current?.title) || pageTitle)
  let baseline = $derived(toPrice(current?.price) > 0 ? toPrice(current.price) : 0)
  let hasStockInfo = $derived(presets.some(preset => preset.items.some(item => item.inStock === false)))
  let hasUnrelated = $derived(presets.some(preset => preset.items.some(item => item.match === "unrelated")))
  let shown = $derived.by(() => {
    const items = active ? visible(active.items) : []
    // 搜尋結果是服務排好的（而且只載了一部分），不在這裡重排
    if (sort !== "price" || active?.search) return items
    return [...items].sort((a, b) => priceOrInf(a) - priceOrInf(b))
  })
  let headMoreUrl = $derived(safeUrl(active?.moreUrl) || (active?.ai ? "" : moreUrl))
  let conditions = $derived(active ? setConditions(active) : [])
  // 搜尋模式的關鍵字輸入框：看的是搜尋結果時才有（AI 重新搜尋的那幾組照舊在這裡排序）
  let searchControls = $derived(mode === "search" && activeAi < 0 && phase !== "login")
  // 搜尋模式的排序和價格範圍：看的是搜尋結果，或 AI 那一組（拿關鍵字重搜的，預設是 AI 搜的時候用的）。沒搜到也要能改價格範圍
  let listControls = $derived(searchControls || aiSearching)
  let listSort = $derived(aiSearching ? active.sort : searchSort)
  let listFilter = $derived(aiSearching ? active.filter : searchFilter)
  let refining = $derived(!!refiningId)
  // 有比價結果（或確定找不到）才能問：AI 要看著右邊的列表回答
  let chatEnabled = $derived(chatAvailable && !streaming && (phase === "results" || phase === "empty"))
  // 右邊顯示列表：有比價結果時，或選了 AI 的一組（比價找不到東西，AI 重新搜尋到了也要能看）。
  // 搜尋模式 AI 那一組要等它重搜有結果
  let showList = $derived(!!active && (aiSearching ? active.status === "results" : phase === "results" || !!active.ai))
  // 認出了這件商品（有 current），可是一組都沒有：服務會把目前這件從結果拿掉（finishItems），只找到它自己時每一組都是空的。
  // 這時右邊只列出正在看的這一件，左邊說可能是獨家商品，不寫「找不到」。服務自己回的 502（認不出商品）沒有 current，照舊是找不到
  let onlySelf = $derived(mode === "product" && phase === "empty" && !!current && activeAi < 0)
  let hasPriceFilter = $derived(!!(listFilter.minPrice || listFilter.maxPrice))

  const numberFormat = new Intl.NumberFormat("en-US")
  const centsFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  /** 金額的數字：整數照原樣（1,290），有小數的（美金、新幣這些有分的幣別）固定兩位：19.90、0.50，不寫成 19.9、0.5 */
  function amountText(n) {
    return Number.isInteger(n) ? numberFormat.format(n) : centsFormat.format(n)
  }
  function price(value) {
    const n = toPrice(value)
    return Number.isFinite(n) ? amountText(n) : ""
  }

  function priceOrInf(item) {
    const n = toPrice(item.price)
    return n > 0 ? n : Infinity
  }

  function plain(value) {
    return typeof value === "string" ? value.trim() : ""
  }

  // 翻譯裡的 $1、$2 先換成 {1}、{2} 拿回來，用的時候再填（useI18n 的快取不分參數）。
  // Safari 只在 $N 前面是空白時才代入，括號、引號緊貼著值的訊息直接寫 {1}（見 tests/locales.test.js）
  function fill(template, ...values) {
    return (template || "").replace(/\{(\d)\}/g, (_, i) => values[i - 1] ?? "")
  }

  // 網址來自後端（LLM 整理的結果），只讓 http(s) 的連結出現在 href、src 裡
  function safeUrl(value) {
    if (typeof value !== "string" || !value) return ""
    try {
      const url = new URL(value, location.href)
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : ""
    } catch (e) {
      return ""
    }
  }

  /** 套用篩選：只篩後端有標的商品，沒標的一律留著 */
  function visible(items) {
    return items.filter(item =>
      !(hasStockInfo && hideOutOfStock && item.inStock === false) &&
      !(hasUnrelated && hideUnrelated && item.match === "unrelated"))
  }

  /** 這一組最便宜的價格（左邊卡片的「$X 起」） */
  function fromPrice(preset) {
    let best = null
    for (const item of visible(preset.items)) {
      const n = toPrice(item.price)
      if (n > 0 && (!best || n < best.n)) best = { n, symbol: item.symbol || "" }
    }
    return best && `${best.symbol}${amountText(best.n)}`
  }

  /** 跟目前這件比貴多少、便宜多少。幣別不同或沒有價格就不比 */
  function diffText(item) {
    if (!baseline) return null
    if (item.symbol && current?.symbol && item.symbol !== current.symbol) return null
    const n = toPrice(item.price)
    if (!(n > 0)) return null
    // 用「分」來算：不能四捨五入到整數（有分的幣別差 $0.50 會變成同價），也避開小數相減的誤差（20.49 - 19.99）
    const cents = Math.round(n * 100) - Math.round(baseline * 100)
    const abs = Math.abs(cents) / 100
    const amount = `${item.symbol || current?.symbol || ""}${amountText(abs)}`
    if (cents > 0) return { cls: "pricier", text: fill(text.pricier, amount) }
    if (cents < 0) return { cls: "cheaper", text: fill(text.cheaper_by, amount) }
    return { cls: "", text: text.same_price }
  }

  /** 價格區間的文字（條件列的 chip）。只有下限或只有上限時寫「以上／以下」 */
  function priceRange(preset) {
    const min = toPrice(preset.minPrice) > 0 ? toPrice(preset.minPrice) : 0
    const max = toPrice(preset.maxPrice) > 0 ? toPrice(preset.maxPrice) : 0
    const symbol = plain(current?.symbol) || plain(preset.items.find(item => plain(item.symbol))?.symbol)
    const money = n => `${symbol}${amountText(n)}`
    if (min && max) return `${money(min)}–${money(max)}`
    if (min) return fill(text.price_min, money(min))
    if (max) return fill(text.price_max, money(max))
    return ""
  }

  /** 條件列的 chip：服務給的條件（規格之類）加上價格區間。價格區間的 id 固定是 price */
  function conditionChips(preset) {
    const out = []
    for (const c of Array.isArray(preset.conditions) ? preset.conditions : []) {
      const id = plain(c?.id)
      const label = plain(c?.text)
      if (label && /^[a-z0-9_]{1,40}$/.test(id) && id !== "price" && !out.some(x => x.id === id)) {
        out.push({ id, text: label })
      }
    }
    // 價格區間先留位置再截其他條件：重搜時價格條件照樣會送，chip 被截掉的話使用者看不到也拿不掉
    const range = priceRange(preset)
    const chips = out.slice(0, range ? MAX_CONDITIONS - 1 : MAX_CONDITIONS)
    if (range) chips.push({ id: "price", text: range })
    return chips
  }

  /**
   * 條件列的 chip。AI 重新搜尋的那一組本來只有關鍵字：沒有其他條件時把關鍵字當成一個 chip，
   * 它的叉叉是「不看這一組」（closeAiSet），不是拿掉條件重搜
   */
  function setConditions(preset) {
    // 搜尋模式沒有商品，服務不能照條件重搜：AI 那一組只列關鍵字，叉叉是切回搜尋結果。
    // AI 沒給關鍵字的那一組（直接列它回的那幾筆）寫這一組的名稱：搜尋模式只有這個叉叉回得去搜尋結果
    if (mode === "search") {
      return preset.ai ? [{ id: "query", text: plain(preset.query) || preset.label, closesSet: true }] : []
    }
    const chips = conditionChips(preset)
    const query = plain(preset.query)
    if (preset.ai && chips.length === 0 && query) return [{ id: "query", text: query, closesSet: true }]
    return chips
  }

  /** 這一組對應的請求代號：用條件列重搜過的是重搜回來的，其他（包括 AI 重新搜尋的）是這次比價的 */
  function requestOf(preset) {
    return (preset && typeof preset.requestId === "string" && preset.requestId) || requestId
  }

  /** 條件列重搜中的是哪一組（preset 和 AI 的那幾組 id 可能撞到，分開記） */
  function refineKey(preset) {
    return preset ? `${preset.ai ? "ai" : "preset"}:${preset.id}` : ""
  }

  /** 這一組用條件列改過了嗎（左邊的 preset 記在 modified，AI 的那幾組記在自己身上） */
  function isModified(preset) {
    return !!preset && (preset.ai ? !!preset.modified : !!modified[preset.id])
  }

  function tagsOf(item) {
    const out = []
    for (const tag of Array.isArray(item.tags) ? item.tags : []) {
      const value = plain(typeof tag === "string" ? tag : tag?.text)
      if (value && out.length < MAX_TAGS) {
        out.push({ text: value, tone: TAG_TONES.includes(tag?.tone) ? tag.tone : "muted" })
      }
    }
    const cashback = plain(item.cashback?.rate_desc)
    if (cashback) out.push({ text: cashback, tone: "cashback" })
    return out
  }

  // 拉丁字母開頭取前兩個英數字（momo → mo、PChome → PC），其他文字取第一個字（蝦皮 → 蝦）
  function badgeText(name) {
    const s = plain(name)
    if (!s) return "?"
    if (/^[A-Za-z0-9]/.test(s)) return s.replace(/[^A-Za-z0-9]/g, "").slice(0, 2)
    return Array.from(s)[0]
  }

  function badgeTone(name) {
    let h = 0
    for (const ch of plain(name)) h = (h * 31 + ch.codePointAt(0)) >>> 0
    return h % BADGE_TONES
  }

  async function loadText() {
    textLoaded = true
    const keys = {
      assistant: ["compare_assistant"], presets: ["compare_presets"], close: ["close"],
      key_esc: ["key_esc"], key_enter: ["key_enter"],
      open_on_biggo: ["imgs_open_on_biggo"],
      from_store: ["compare_from_store", ["{1}"]], from_page: ["compare_from_page"],
      identifying: ["compare_identifying"], identified: ["compare_identified"],
      intro_this: ["compare_intro_this"], intro_spec: ["compare_intro_spec"],
      intro_sets: ["compare_intro_sets", ["{1}"]], intro_plain: ["compare_intro_plain", ["{1}"]],
      from_price: ["compare_from_price", ["{1}"]], count: ["compare_count", ["{1}"]],
      results: ["compare_results"], searching: ["compare_searching"], searching_desc: ["compare_searching_desc"],
      preview_note: ["compare_preview_note"], judging: ["compare_judging"], partial: ["compare_partial"],
      sort_default: ["compare_sort_default"], sort_price: ["imgs_sort_price"],
      presets_note: ["compare_presets_note"],
      refine_label: ["compare_refine_label"], refine_placeholder: ["compare_refine_placeholder"],
      refine_remove: ["compare_refine_remove"], refine_reset: ["compare_refine_reset"], refine_submit: ["compare_refine_submit"],
      refine_failed: ["compare_refine_failed"], refine_empty: ["compare_refine_empty"], refine_invalid: ["compare_refine_invalid"],
      price_min: ["compare_price_min", ["{1}"]], price_max: ["compare_price_max", ["{1}"]],
      report_short: ["compare_report_short"],
      hide_oos: ["compare_hide_oos"], hide_unrelated: ["compare_hide_unrelated"], filtered_empty: ["compare_filtered_empty"],
      viewing: ["compare_viewing"], baseline: ["compare_baseline"],
      pricier: ["compare_pricier", ["{1}"]], cheaper_by: ["compare_cheaper_by", ["{1}"]], same_price: ["compare_same_price"],
      this_page: ["compare_this_page"], go_store: ["compare_go_store"],
      ask_more: ["compare_ask_more"], ask_soon: ["compare_ask_soon"], send: ["compare_send"],
      empty_title: ["compare_empty_title"], empty_desc: ["compare_empty_desc"],
      exclusive: ["compare_exclusive"],
      failed: ["compare_failed"], fail_title: ["imgs_fail_title"], retry: ["imgs_retry"],
      login_status: ["compare_login_status"], login_title: ["compare_login_title"], login_btn: ["price_watch_login_btn"],
      report: ["compare_report"],
      chat_thinking: ["compare_chat_thinking"], chat_searching: ["compare_chat_searching"], chat_compressing: ["compare_chat_compressing"],
      chat_failed: ["compare_chat_failed"], chat_interrupted: ["compare_chat_interrupted"], chat_busy: ["compare_chat_busy"],
      chat_budget: ["compare_chat_budget"], chat_login: ["compare_chat_login"],
      chat_set: ["compare_chat_set"], chat_disclaimer: ["compare_chat_disclaimer"],
      search_source: ["compare_search_source"], search_loading: ["compare_search_loading"], search_done: ["compare_search_done"],
      search_intro: ["compare_search_intro"], search_suggested: ["compare_search_suggested"], search_results: ["compare_search_results"],
      search_total: ["compare_search_total"], search_empty_title: ["compare_search_empty_title"], search_empty_desc: ["compare_search_empty_desc"],
      search_more_failed: ["compare_search_more_failed"], search_load_more: ["compare_search_load_more"], search_end: ["compare_search_end"],
      sort_price_desc: ["compare_sort_price_desc"], price_label: ["compare_search_price_label"],
      price_min_input: ["compare_search_price_min"], price_max_input: ["compare_search_price_max"],
      price_apply: ["compare_search_price_apply"], price_clear: ["compare_search_price_clear"],
      query: ["compare_search_query"], query_submit: ["compare_search_query_submit"], query_clear: ["compare_search_query_clear"],
      go_product: ["compare_search_go_product"],
      diff_up: ["compare_search_price_up", ["{1}"]], diff_down: ["compare_search_price_down", ["{1}"]], diff_stable: ["compare_search_price_stable"],
      // 歷史價格視窗用以圖搜尋的字串（PriceHistory.svelte；history_spec 是搜尋結果的規格選單）
      history: ["imgs_history"], history_loading: ["imgs_history_loading"], history_error: ["imgs_history_error"],
      history_spec: ["imgs_history_spec"], history_view: ["imgs_history_view"],
    }
    const entries = await Promise.all(Object.entries(keys).map(async ([name, args]) => [name, await useI18n(...args)]))
    text = Object.fromEntries(entries)
    logo = await useImagePath("images/btn_biggo_icon@2x.png")
  }

  function onKeydown(e) {
    if (e.key === "Escape") {
      e.stopPropagation()
      // 這裡在 document 的 capture 階段，比歷史價格視窗先收到：視窗開著就只關視窗，視窗裡的選單（規格、期間）開著就只關選單
      if (historyItem) {
        e.preventDefault()
        if (!historyView?.closeMenu()) closeHistory()
      } else if (closeSpecMenu?.()) {
        // 搜尋結果的規格選單開著：只關選單
        e.preventDefault()
      } else {
        closeByUser()
      }
    }
  }

  // 搜尋結果最後打開的規格選單（SearchItem 交過來的關選單函式，選單已經關了就回 false）
  let closeSpecMenu = null

  function openHistory(e, item) {
    historyOpener = e.currentTarget
    historyItem = item
    ga("price_compare", "history_open", item.nindex)
  }

  function closeHistory() {
    historyItem = null
    historyOpener?.focus()
    historyOpener = null
  }

  /**
   * 開面板並載入 preset（或搜尋結果）。同一件商品、同一個搜尋已經在載入或已經有結果時不重來。
   * @param {{product?: {nindex: string, id: string}, search?: {query: string, region: string}, page?: {title?: string}, store?: {name?: string, image?: string}, chat?: boolean}} param
   */
  export async function open(param) {
    // 內容腳本轉來的面板上換關鍵字（compare_search_query）：面板開著才換。網頁上的腳本也能送那則訊息，
    // 關掉之後不能讓它把面板打開、搶走焦點
    if (param.update && !isOpen) return
    const nextSearch = param.search ? cleanSearch(param.search) : null
    if (param.search && !nextSearch) return
    chatAvailable = !!param.chat
    const key = nextSearch ? searchKey(nextSearch) : productKey(param.product)
    const same = !!key && key === sessionKey()
    if (!same) {
      historyItem = null
      historyOpener = null
    }
    // 關鍵字輸入框放回這次的關鍵字（使用者打到一半關掉面板、從 popup 再開一次，以這次的為準）
    if (nextSearch) queryText = nextSearch.query
    // 同一件商品：比完的直接顯示（包括使用者調整過的條件），還在比的等它回來（關掉面板不會取消）；出錯、要登入的重來
    if (!(same && !partial && (phase === "results" || phase === "empty" || phase === "loading"))) {
      if (!same) saveCache()
      if (nextSearch) {
        mode = "search"
        searchInfo = nextSearch
        // 新的搜尋從預設的排序、沒有價格範圍開始（快取裡有的話 restoreCache 會放回使用者當時選的）
        if (!same) {
          searchSort = "relevance"
          searchFilter = {}
          priceMinText = ""
          priceMaxText = ""
        }
        product = null
        pageTitle = ""
        store = { name: "", image: "" }
      } else {
        mode = "product"
        searchInfo = null
        product = param.product
        pageTitle = plain(param.page?.title)
        store = { name: plain(param.store?.name), image: safeUrl(param.store?.image) }
      }
      if (!same && restoreCache(key)) {
        ga("price_compare", "panel_cached", "")
      } else {
        load()
      }
    }

    if (!isOpen) {
      isOpen = true
      document.addEventListener("keydown", onKeydown, true)
      // 以圖搜尋面板也貼右邊，同時開會疊在一起
      announceOpen(PANEL)
    }
    if (!textLoaded) {
      loadText()
    }

    await tick()
    // 焦點移進面板：接下來按 Tab 會從面板裡開始，Esc 也收得到
    panelEl?.focus()
  }

  // 使用者自己關的（關閉鈕、「就是這一頁」、Esc）。換商品、別的面板打開時自動關的不記。
  // label 是關的時候看到什麼，loading 就是沒等到結果
  function closeByUser() {
    ga("price_compare", "close", phase)
    close()
  }

  // 關掉不取消還在跑的比價或調整：結果回來就留著，再打開同一件商品直接顯示
  function close() {
    isOpen = false
    historyItem = null
    historyOpener = null
    document.removeEventListener("keydown", onKeydown, true)
  }

  // 比過的商品記在這一頁的變數裡（頁面重新整理才清掉）：關掉再開、SPA 換到別的商品再回來，都不用再打服務。
  // 記的是面板當時的樣子，包括使用者調整過的條件和選的那一組
  const CACHE_LIMIT = 10
  const cache = new Map()

  function productKey(p) {
    return p && p.nindex && p.id ? `${p.nindex}\n${p.id}` : ""
  }

  function searchKey(s) {
    return s && s.query && s.region ? `search\n${s.region}\n${s.query}` : ""
  }

  /** 面板現在顯示的是哪一件商品、哪一個搜尋（快取的 key） */
  function sessionKey() {
    return mode === "search" ? searchKey(searchInfo) : productKey(product)
  }

  /** 內容腳本送來的搜尋：只用來顯示和當快取的 key，請求時內容腳本用它自己記的 */
  function cleanSearch(value) {
    const query = plain(value?.query).slice(0, 400)
    const region = plain(value?.region).slice(0, 8)
    return query && region ? { query, region } : null
  }

  /** 換商品（或換搜尋）之前記下目前這件。只記比完的（有結果或確定沒有）；出錯、要登入、還在比的下次重來 */
  function saveCache() {
    const key = sessionKey()
    if (!key || streaming || partial || (phase !== "results" && phase !== "empty")) return
    cache.delete(key)
    // 還在回的這一輪換商品時會被內容腳本停掉，記成「中斷了」
    const chat = $state.snapshot(messages).map(m => m.id === chatTurn && m.status !== "done" ? { ...m, status: "error", error: "interrupted" } : m)
    const searchState = mode === "search"
      ? { searchItems, searchPage, hasMore, total, suggestedQuery, searchSort, searchFilter: $state.snapshot(searchFilter) }
      : null
    cache.set(key, { ...$state.snapshot({ phase, presets, activeIndex, current, moreUrl, requestId, original, modified, aiSets, activeAi }), messages: chat, sessionId, searchState })
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value)
  }

  function restoreCache(key) {
    const saved = cache.get(key)
    if (!saved) return false
    // 別的商品還在跑的比價、調整，回來也不要蓋掉
    runId++
    refineRun++
    endStream()
    phase = saved.phase
    presets = saved.presets
    activeIndex = saved.activeIndex
    current = saved.current
    moreUrl = saved.moreUrl
    requestId = saved.requestId
    original = saved.original
    modified = saved.modified
    refineText = ""
    refiningId = ""
    clearRefineMsg()
    resetSearch(saved.searchState)
    resetChat(saved.messages, saved.sessionId, saved.aiSets, saved.activeAi)
    return true
  }

  /** 搜尋模式的列表狀態：換搜尋、重搜時清空，從快取回來時放回去。正在載的下一頁作廢 */
  function resetSearch(saved) {
    moreRun++
    searchItems = saved ? saved.searchItems : []
    seen = new Set(searchItems.map(item => itemKey(item.nindex, String(item.id))))
    searchPage = saved ? saved.searchPage : 0
    hasMore = saved ? saved.hasMore : false
    total = saved ? saved.total : null
    suggestedQuery = saved ? saved.suggestedQuery : ""
    loadingMore = false
    moreError = ""
    emptyStreak = 0
    if (saved) {
      searchSort = saved.searchSort
      searchFilter = saved.searchFilter
      priceMinText = saved.searchFilter.minPrice ? String(saved.searchFilter.minPrice) : ""
      priceMaxText = saved.searchFilter.maxPrice ? String(saved.searchFilter.maxPrice) : ""
    }
  }

  listenPanel(PANEL, () => {
    if (isOpen) close()
  })

  // 使用者在登入視窗登入完成：停在「需要登入」的話直接重新比價；AI 助理說要登入的提示也拿掉（再送一次就好）；
  // 條件重搜要登入的，還停在同一組就把那次的條件再送一次
  listenRetry(PANEL, () => {
    if (chatError?.kind === "login") chatError = null
    if (isOpen && refineLogin) {
      const pending = refineLogin
      refineLogin = null
      if (refineKey(active) === pending.key) refine(pending)
    }
    if (isOpen && phase === "login") retry()
    if (isOpen && moreError === "login") {
      moreError = ""
      loadSearchMore()
    }
    // 搜尋模式 AI 那一組（拿關鍵字重搜）要登入的，看著的那一組重搜或接著往下載
    if (isOpen && aiSearching) {
      const set = active
      if (set.status === "login") loadAiSearch(set)
      else if (set.moreError === "login") {
        set.moreError = ""
        loadAiMore(set)
      }
    }
  })

  listenDeliver(PANEL, data => data && data.presets === true ? onPresetsEvent(data) : onChatEvent(data))

  function endStream() {
    streaming = false
    partial = false
    loadTurn = ""
    preview = []
    planned = []
    planOrder = []
  }

  /** 重新載入：商品模式重新比價，搜尋模式重新搜尋（從第 1 頁開始，對話也清掉） */
  function load() {
    return mode === "search" ? loadSearch() : loadPresets()
  }

  /**
   * 「再試一次」、登入後重試：照失敗的那一次重來。搜尋模式是換排序、價格範圍失敗的話，對話和 AI 搜到的那幾組留著，
   * 不然重試會把使用者跟 AI 的對話清掉（出錯時也不會存快取，清掉就回不來）
   */
  function retry() {
    return mode === "search" ? loadSearch({ keepChat: searchKeptChat }) : loadPresets()
  }

  // 使用者按的「再試一次」（登入完成自動重來的不記）。label 是重試哪一份：product、search、assistant，往下載的是 more
  function retryByUser() {
    ga("price_compare", "retry", aiSearching ? "assistant" : mode)
    if (aiSearching) loadAiSearch(active)
    else retry()
  }

  async function loadPresets() {
    const run = ++runId
    // 從搜尋模式切過來：還在載的搜尋下一頁作廢（不然回來時會接到列表、把搜尋的 requestId 當成這次比價的）。
    // 搜尋的結果在切換前已經存進快取（open 的 saveCache）
    resetSearch(null)
    phase = "loading"
    presets = []
    activeIndex = 0
    current = null
    moreUrl = ""
    requestId = ""
    refineRun++
    refineText = ""
    refiningId = ""
    clearRefineMsg()
    original = {}
    modified = {}
    resetChat([], "")
    endStream()
    const turn = newTurn()
    loadTurn = turn
    streaming = true
    firstShown = ""

    let timer
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), LOAD_TIMEOUT_MS) })
    // 回來的是整包的結果；中途的事件（onPresetsEvent）另外從 panelBus 來
    const data = await Promise.race([post("compare_presets", { turn }), timeout])
    clearTimeout(timer)
    if (run !== runId) return

    // 已經有判斷完的組在畫面上（使用者可能正在看）：切到哪一組要留著；整包的結果沒回來也留著這幾組
    const shownId = phase === "results" ? presets[activeIndex]?.id || "" : ""
    endStream()
    if (data && typeof data.requestId === "string" && data.requestId) requestId = data.requestId
    if (data && data.login) {
      presets = []
      phase = "login"
      ga("price_compare", "panel_login", "")
      return
    }
    // 服務自己回的 502：認不出這件商品、什麼都找不到，重試也一樣，當成沒結果。閘道回的 502 走下面的錯誤，給重試
    if (data && data.error && data.empty) {
      presets = []
      phase = "empty"
      ga("price_compare", "panel_results", "empty")
      return
    }
    if (!data || data.error) {
      if (shownId) {
        partial = true
        ga("price_compare", "panel_results", "partial")
        return
      }
      phase = "error"
      ga("price_compare", "panel_error", "")
      return
    }

    // 沒有名稱或沒有商品的組不列（後端是 LLM 產生的，不保證每一組都有東西）
    presets = (Array.isArray(data.presets) ? data.presets : []).map(cleanPreset).filter(Boolean)
    original = Object.fromEntries(presets.map(preset => [preset.id, preset]))
    activeIndex = Math.max(0, presets.findIndex(preset => preset.id === shownId))
    current = data.current && typeof data.current === "object" ? data.current : null
    moreUrl = safeUrl(data.moreUrl)
    phase = presets.length > 0 ? "results" : "empty"
    ga("price_compare", "panel_results", presets.length > 0 ? String(presets.length) : "empty")
  }

  /** 第一次有東西可看：preview 是相似商品的初步結果，preset 是 AI 判斷完的第一組 */
  function markFirst(stage) {
    if (firstShown) return
    firstShown = stage
    ga("price_compare", "panel_first", stage)
  }

  /** 一組可以看了（判斷完，或本來就不用判斷）：照 AI 分組的順序放進左邊，使用者正在看的那一組不動 */
  function addReady(preset) {
    const shownId = phase === "results" ? presets[activeIndex]?.id || "" : ""
    const rank = id => {
      const i = planOrder.indexOf(id)
      return i < 0 ? planOrder.length : i
    }
    const next = [...$state.snapshot(presets).filter(p => p.id !== preset.id), preset].sort((a, b) => rank(a.id) - rank(b.id))
    presets = next
    original = { ...original, [preset.id]: preset }
    activeIndex = Math.max(0, next.findIndex(p => p.id === shownId))
    if (phase === "loading") {
      phase = "results"
      preview = []
      markFirst("preset")
      if (scrollEl) scrollEl.scrollTop = 0
    }
  }

  /**
   * 分段回傳中途的事件（內容腳本從 panelBus 轉來，格式見 libs/comparePresets.js）。
   * 頁面上的腳本也能送，所以只認這次比價的代號和商品，每個欄位都檢查；最後一律以整包的結果為準（load）
   */
  function onPresetsEvent(data) {
    const event = data && data.event
    if (!streaming || !loadTurn || data.turn !== loadTurn || productKey(data.product) !== productKey(product)) return
    if (!event || typeof event !== "object" || typeof event.type !== "string") return
    // 回報問題要帶的代號：整包的結果回來之前就可能回報
    if (!requestId && typeof event.requestId === "string" && /^[0-9a-f]{8,64}$/.test(event.requestId)) requestId = event.requestId
    const list = Array.isArray(event.presets) ? event.presets : []
    switch (event.type) {
      case "start": {
        if (phase !== "loading" || planned.length > 0) return
        if (event.current && typeof event.current === "object") current = event.current
        const same = list.map(cleanPreset).filter(Boolean)[0]
        preview = same ? same.items : []
        if (preview.length > 0) markFirst("preview")
        break
      }
      case "presets": {
        if (event.current && typeof event.current === "object") current = event.current
        moreUrl = safeUrl(event.moreUrl)
        const named = list.filter(p => p && typeof p.id === "string" && p.id && plain(p.label))
        const pending = (Array.isArray(event.pending) ? event.pending : []).filter(id => typeof id === "string")
        planOrder = named.map(p => p.id)
        planned = named.filter(p => pending.includes(p.id)).map(p => ({ id: p.id, label: plain(p.label), desc: plain(p.desc) }))
        // 不用判斷的組現在就能看
        for (const p of named) {
          const ready = pending.includes(p.id) ? null : cleanPreset(p)
          if (ready) addReady(ready)
        }
        break
      }
      case "preset": {
        const id = typeof event.id === "string" ? event.id : ""
        if (!id || !planned.some(p => p.id === id)) return
        planned = planned.filter(p => p.id !== id)
        // null 是這一組拿掉了（判斷後一筆都不剩）
        const next = cleanPreset(event.preset)
        if (next && next.id === id) addReady(next)
        break
      }
    }
  }

  /** 服務給的一組：沒有 id、名稱或商品的不要 */
  function cleanPreset(preset) {
    if (!preset || typeof preset.id !== "string" || !preset.id || typeof preset.label !== "string" || !preset.label || !Array.isArray(preset.items)) {
      return null
    }
    const items = preset.items.filter(item => isSupportedNindex(item?.nindex))
    return items.length > 0 ? { ...preset, items } : null
  }

  /**
   * 搜尋模式：要第 page 頁（目前的排序、價格範圍）。內容腳本同一個搜尋同時只跑一頁，
   * 上一個還沒回來（剛換了排序）會回 busy，等一下再要；整個最多等 LOAD_TIMEOUT_MS。
   * 給了 set 是 AI 那一組：搜它的關鍵字（內容腳本只收 AI 搜過的）、它的排序和價格範圍。
   * stale 回 true 表示這次已經被取代（又換了排序、價格範圍、關鍵字）：不再重送，回 null。
   * 不停的話，連換幾次條件會有好幾個舊的迴圈一直重送，跟最新的那次搶同一條限流，多打沒用的搜尋，最新的還可能等到逾時
   */
  async function fetchSearch(page, set = null, stale = () => false) {
    const message = $state.snapshot(set ? { page, sort: set.sort, ...set.filter, query: set.query } : { page, sort: searchSort, ...searchFilter })
    const deadline = Date.now() + LOAD_TIMEOUT_MS
    for (;;) {
      let timer
      const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now())) })
      const data = await Promise.race([post("compare_search", message).catch(() => null), timeout])
      clearTimeout(timer)
      if (!(data && data.busy) || Date.now() + BUSY_RETRY_MS >= deadline) return data
      await new Promise(resolve => setTimeout(resolve, BUSY_RETRY_MS))
      if (stale()) return null
    }
  }

  /**
   * 主搜尋收到的是不是別的關鍵字的結果。主搜尋不帶關鍵字，內容腳本用它當下記的；剛換關鍵字（popup 或面板上改搜）時，
   * 舊關鍵字要的那一頁可能拿到新關鍵字的結果，面板還沒換過來就會接到舊的列表後面。這種的丟掉，換過來之後會重搜
   */
  function forOtherQuery(data) {
    return !!(data?.search && searchInfo && data.search.query !== searchInfo.query)
  }

  /** 服務回的一頁裡還沒列過的商品：跨頁可能重複（上游同分的順序會變），用 nindex＋id 去重，列了的記進 keys */
  function freshItems(data, keys) {
    const fresh = []
    for (const item of Array.isArray(data.items) ? data.items : []) {
      if (!item || typeof item !== "object" || !plain(item.title) || !plain(item.nindex) || item.id == null) continue
      const key = itemKey(item.nindex, String(item.id))
      if (keys.has(key)) continue
      keys.add(key)
      fresh.push(item)
    }
    return fresh
  }

  /** 服務回的一頁接到列表後面。回這一頁加了幾筆 */
  function addPage(data, page) {
    if (!requestId && typeof data.requestId === "string") requestId = data.requestId
    const fresh = freshItems(data, seen)
    if (fresh.length) searchItems = [...searchItems, ...fresh]
    searchPage = page
    hasMore = data.hasMore === true && page < SEARCH_MAX_PAGE
    if (page === 1) {
      total = Number.isInteger(data.total) && data.total >= 0 ? data.total : null
      suggestedQuery = plain(data.suggestedQuery).slice(0, 200)
      moreUrl = safeUrl(data.moreUrl)
    }
    return fresh.length
  }

  /**
   * 搜尋模式：從第 1 頁開始搜。keepChat 是換排序、價格範圍：對話和 AI 搜到的那幾組留著；
   * 不然是新的搜尋（或重試），全部清掉。第 1 頁濾完一筆都不剩但還有下一頁時，接著要（最多 EMPTY_PAGES 頁）
   */
  async function loadSearch({ keepChat = false } = {}) {
    const run = ++runId
    endStream()
    searchKeptChat = keepChat
    phase = "loading"
    presets = []
    activeIndex = 0
    current = null
    moreUrl = ""
    requestId = ""
    refineRun++
    refineText = ""
    refiningId = ""
    clearRefineMsg()
    original = {}
    modified = {}
    resetSearch(null)
    if (!keepChat) resetChat([], "")
    if (scrollEl) scrollEl.scrollTop = 0

    let data = null
    for (let tries = 0; tries < EMPTY_PAGES; tries++) {
      data = await fetchSearch(searchPage + 1, null, () => run !== runId)
      if (run !== runId) return
      // 換關鍵字的通知通常緊接著到、會重搜；萬一沒到（面板那時關著），停在出錯，再打開或按重試會重來，不會一直轉圈
      if (forOtherQuery(data)) {
        phase = "error"
        return
      }
      if (!data || data.error) break
      addPage(data, searchPage + 1)
      if (searchItems.length || !hasMore) break
    }

    if (data && data.login) {
      phase = "login"
      ga("price_compare", "search_login", "")
      return
    }
    if (!data || data.error) {
      phase = "error"
      ga("price_compare", "search_error", data && data.status ? String(data.status) : "")
      return
    }
    phase = searchItems.length ? "results" : "empty"
    ga("price_compare", "search_results", searchItems.length ? String(searchItems.length) : "empty")
    if (phase === "results") checkMore()
  }

  /** 往下捲到底：右邊這份列表（搜尋結果，或 AI 那一組）載下一頁 */
  function loadMore() {
    return aiSearching ? loadAiMore(active) : loadSearchMore()
  }

  /** 搜尋結果載下一頁。一次只載一頁；出錯、要登入、連續幾頁沒有新商品就停，等使用者按 */
  async function loadSearchMore() {
    if (mode !== "search" || phase !== "results" || !hasMore || loadingMore || moreError) return
    const run = ++moreRun
    const page = searchPage + 1
    loadingMore = true
    const data = await fetchSearch(page, null, () => run !== moreRun)
    if (run !== moreRun) return
    loadingMore = false
    if (forOtherQuery(data)) return
    if (data && data.login) {
      moreError = "login"
      ga("price_compare", "search_more", "login")
      return
    }
    if (!data || data.error) {
      moreError = "failed"
      ga("price_compare", "search_more", "error")
      return
    }
    const added = addPage(data, page)
    ga("price_compare", "search_more", String(page))
    emptyStreak = added ? 0 : emptyStreak + 1
    if (emptyStreak >= EMPTY_PAGES && hasMore) {
      moreError = "stalled"
      return
    }
    checkMore()
  }

  /** 按了「再試一次」「載入更多」 */
  function retryMore() {
    ga("price_compare", "retry", "more")
    if (aiSearching) {
      active.moreError = ""
      active.emptyStreak = 0
    } else {
      moreError = ""
      emptyStreak = 0
    }
    loadMore()
  }

  /**
   * 搜尋模式 AI 那一組的初始狀態：還沒搜（點開才搜）。AI 回的那幾筆留在 aiItems，回覆裡的商品連結對得到。
   * 排序和價格範圍（sort、filter）預設是 AI 搜的時候用的（products 事件的 sort、min_price、max_price），使用者可以再改
   */
  function aiSearchSet(id, query, aiItems, sort, filter) {
    return {
      id, ai: true, search: true, label: text.chat_set, desc: query, query, items: [], aiItems, sort, filter,
      status: "", page: 0, hasMore: false, total: null, moreUrl: "", loadingMore: false, moreError: "", emptyStreak: 0, requestId: "",
    }
  }

  // 正在重搜的 AI 那一組（key 是那一組的 proxy）：同一組重複點、商品連結等它搜完，都拿同一個 Promise
  const aiLoads = new WeakMap()
  // 每一組第幾次重搜：換了排序、價格範圍重搜時，上一次還沒回來的（第 1 頁或往下載的）作廢
  const aiRuns = new WeakMap()

  /**
   * 搜尋模式 AI 那一組：拿 AI 搜尋用的關鍵字照一般搜尋重搜第 1 頁（濾完一筆都不剩但還有下一頁時接著要，最多 EMPTY_PAGES 頁）。
   * 搜過的（有結果、確定沒有）不再搜；出錯、要登入的再點一次重搜。切走也照樣搜完，結果記在那一組身上
   */
  function loadAiSearch(set) {
    if (!set?.search || set.status === "results" || set.status === "empty") return Promise.resolve()
    return aiLoads.get(set) || reloadAiSearch(set)
  }

  /** AI 那一組從第 1 頁重搜（換了排序、價格範圍）：還在跑的上一次作廢 */
  function reloadAiSearch(set) {
    const run = (aiRuns.get(set) || 0) + 1
    aiRuns.set(set, run)
    if (active === set && scrollEl) scrollEl.scrollTop = 0
    const promise = searchAiSet(set, run).finally(() => {
      if (aiLoads.get(set) === promise) aiLoads.delete(set)
    })
    aiLoads.set(set, promise)
    return promise
  }

  async function searchAiSet(set, run) {
    set.status = "loading"
    set.items = []
    set.page = 0
    set.hasMore = false
    set.total = null
    set.moreUrl = ""
    set.loadingMore = false
    set.moreError = ""
    set.emptyStreak = 0
    set.requestId = ""
    let data = null
    for (let tries = 0; tries < EMPTY_PAGES; tries++) {
      data = await fetchSearch(set.page + 1, set, () => aiRuns.get(set) !== run)
      if (aiRuns.get(set) !== run) return
      if (!data || data.error) break
      addAiPage(set, data, set.page + 1)
      if (set.items.length || !set.hasMore) break
    }
    if (data && data.login) {
      set.status = "login"
      ga("price_compare", "assistant_search", "login")
      return
    }
    if (!data || data.error) {
      set.status = "error"
      ga("price_compare", "assistant_search", "error")
      return
    }
    set.status = set.items.length ? "results" : "empty"
    ga("price_compare", "assistant_search", set.items.length ? String(set.items.length) : "empty")
    if (active === set && set.status === "results") checkMore()
  }

  /** AI 那一組：服務回的一頁接到它的列表後面。回這一頁加了幾筆 */
  function addAiPage(set, data, page) {
    // 這一組自己這次搜尋的請求代號（回報問題、AI 助理的情境用），不是主搜尋的
    if (!set.requestId && typeof data.requestId === "string") set.requestId = data.requestId
    const fresh = freshItems(data, new Set(set.items.map(item => itemKey(item.nindex, String(item.id)))))
    if (fresh.length) set.items = [...set.items, ...fresh]
    set.page = page
    set.hasMore = data.hasMore === true && page < SEARCH_MAX_PAGE
    if (page === 1) {
      set.total = Number.isInteger(data.total) && data.total >= 0 ? data.total : null
      set.moreUrl = safeUrl(data.moreUrl)
    }
    return fresh.length
  }

  /** AI 那一組載下一頁：跟搜尋結果一樣一次一頁，出錯、要登入、連續幾頁沒有新商品就停，等使用者按 */
  async function loadAiMore(set) {
    if (!set?.search || set.status !== "results" || !set.hasMore || set.loadingMore || set.moreError) return
    const page = set.page + 1
    const run = aiRuns.get(set)
    set.loadingMore = true
    const data = await fetchSearch(page, set, () => aiRuns.get(set) !== run)
    if (aiRuns.get(set) !== run) return
    set.loadingMore = false
    if (data && data.login) {
      set.moreError = "login"
      ga("price_compare", "assistant_search_more", "login")
      return
    }
    if (!data || data.error) {
      set.moreError = "failed"
      ga("price_compare", "assistant_search_more", "error")
      return
    }
    const added = addAiPage(set, data, page)
    ga("price_compare", "assistant_search_more", String(page))
    set.emptyStreak = added ? 0 : set.emptyStreak + 1
    if (set.emptyStreak >= EMPTY_PAGES && set.hasMore) {
      set.moreError = "stalled"
      return
    }
    if (active === set) checkMore()
  }

  /**
   * 載完一頁之後列表底部還在看得到的範圍裡（這一頁沒幾筆、視窗很高）：IntersectionObserver 不會再通知，自己接著載
   */
  async function checkMore() {
    await tick()
    if (!sentinelEl || !scrollEl) return
    const bottom = scrollEl.getBoundingClientRect().bottom + PRELOAD_PX
    if (sentinelEl.getBoundingClientRect().top <= bottom) loadMore()
  }

  // 列表底部的標記捲進來就載下一頁（root 是右邊列表自己的捲動區）。切到 AI 那一組時標記不在，回來重新觀察
  $effect(() => {
    const el = sentinelEl
    const root = scrollEl
    if (!el || !root || typeof IntersectionObserver !== "function") return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadMore()
    }, { root, rootMargin: `0px 0px ${PRELOAD_PX}px 0px` })
    observer.observe(el)
    return () => observer.disconnect()
  })

  // 右邊換了一份列表（搜尋結果 ↔ AI 那一組、換了搜尋）：
  // - 價格範圍的輸入框是共用的，換成那一份的條件（打到一半沒套用的字不留）
  // - 底部的標記是同一個，一直在看得到的範圍裡的話 IntersectionObserver 不會再通知，自己檢查一次（checkMore 先等畫面更新）
  // AI 那一組用它的 proxy 認（不同次搜尋的 AI 那一組 id 會重複），搜尋結果用快取的 key
  let listToken = null
  $effect(() => {
    const token = aiSearching ? active : active?.search ? `search\n${sessionKey()}` : null
    if (token && token !== listToken) {
      untrack(() => {
        priceMinText = listFilter.minPrice ? String(listFilter.minPrice) : ""
        priceMaxText = listFilter.maxPrice ? String(listFilter.maxPrice) : ""
      })
      checkMore()
    }
    listToken = token
  })

  /** 換排序：右邊這份列表（搜尋結果，或 AI 那一組）從第 1 頁重搜 */
  function setSearchSort(value) {
    if (listSort === value || !SEARCH_SORTS.includes(value)) return
    if (aiSearching) {
      active.sort = value
      ga("price_compare", "assistant_search_sort", value)
      reloadAiSearch(active)
      return
    }
    searchSort = value
    ga("price_compare", "search_sort", value)
    loadSearch({ keepChat: true })
  }

  /** 價格輸入框的字：去掉千分位逗號；空的、不是數字的當成沒設 */
  function priceInput(value) {
    const s = String(value ?? "").replace(/[,\s]/g, "")
    const n = s ? Number(s) : 0
    return Number.isFinite(n) ? n : 0
  }

  /** 套用價格範圍：整理過（對調、兩位小數）放回輸入框，跟現在的一樣就不重搜 */
  function applyPrices(e) {
    e.preventDefault()
    const next = searchPrices(priceInput(priceMinText), priceInput(priceMaxText))
    priceMinText = next.minPrice ? String(next.minPrice) : ""
    priceMaxText = next.maxPrice ? String(next.maxPrice) : ""
    if (next.minPrice === listFilter.minPrice && next.maxPrice === listFilter.maxPrice) return
    setListFilter(next)
  }

  /** 價格範圍改了：右邊這份列表（搜尋結果，或 AI 那一組）從第 1 頁重搜 */
  function setListFilter(next) {
    const label = next.minPrice || next.maxPrice ? "set" : "clear"
    if (aiSearching) {
      active.filter = next
      ga("price_compare", "assistant_search_price", label)
      reloadAiSearch(active)
      return
    }
    searchFilter = next
    ga("price_compare", "search_price", label)
    loadSearch({ keepChat: true })
  }

  /**
   * 用輸入框的關鍵字重新搜尋。關鍵字要交給內容腳本記下來（翻頁、AI 助理都只能用它記的），
   * 它再跟 popup 開的時候一樣叫面板開這個搜尋（open：存快取、從預設排序和第 1 頁開始）。跟現在的一樣就不重搜
   */
  function submitQuery(e) {
    e.preventDefault()
    const query = searchQuery(queryText)
    queryText = query || searchInfo?.query || ""
    if (!query || query === searchInfo?.query) return
    ga("price_compare", "search_query", "")
    send("compare_search_query", { query })
  }

  function clearQuery() {
    queryText = ""
    queryInputEl?.focus()
  }

  function clearPrices() {
    priceMinText = ""
    priceMaxText = ""
    if (!hasPriceFilter) return
    setListFilter({})
  }

  /**
   * 照條件列重搜目前這一組。拿掉的 chip（remove）和打的字（instruction）一起送；
   * 失敗時保留原本的結果，在條件列下面說一聲
   */
  async function refine({ remove = [], instruction = "" }) {
    const preset = active
    const index = activeIndex
    const aiIndex = activeAi
    if (!preset || refiningId) return
    const run = ++refineRun
    const loadRun = runId
    refiningId = refineKey(preset)
    clearRefineMsg()
    ga("price_compare", "refine", remove.length ? `remove:${remove.join(",")}` : "text")

    let timer
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), REFINE_TIMEOUT_MS) })
    // 送出去之前轉成一般物件：$state 的 proxy 過不了 postMessage（structured clone 會丟錯，訊息根本送不出去）
    const message = $state.snapshot({
      requestId: requestOf(preset),
      preset: { id: preset.id, label: preset.label, desc: preset.desc, query: preset.query, minPrice: preset.minPrice, maxPrice: preset.maxPrice, conditions: preset.conditions },
      remove,
      instruction,
    })
    const data = await Promise.race([post("compare_refine", message).catch(() => null), timeout])
    clearTimeout(timer)
    // 等的時候面板關了、重新載入了，或又送了一次
    if (run !== refineRun || loadRun !== runId) return
    refiningId = ""

    if (data && data.login) {
      // 只是這一次重搜要登入：不切成整個面板的登入畫面（對話、AI 那幾組、改過的條件都會不見，登入後還要整個重比），
      // 在條件列下面請使用者登入，登入完成再送一次
      refineLogin = { key: refineKey(preset), remove, instruction }
      ga("price_compare", "refine_result", "login")
      return
    }
    const next = data && !data.error ? cleanPreset(data.preset) : null
    if (!next) {
      // 服務回的 502 或成功但一筆都沒有：照這些條件找不到。422：打的字不是這一組能用的條件（例如「改看 iPhone」），
      // 重試也一樣，請使用者換個說法。其他是服務出錯（包括閘道回的 502）
      const result = data && data.status === 422 ? "invalid" : data && (data.empty || !data.error) ? "empty" : "error"
      refineError = { invalid: text.refine_invalid, empty: text.refine_empty, error: text.refine_failed }[result]
      ga("price_compare", "refine_result", result)
      return
    }
    const nextRequest = typeof data.requestId === "string" && data.requestId ? data.requestId : requestOf(preset)
    if (preset.ai) {
      // AI 的那一組：名稱不變，卡片上的說明換成新的關鍵字；第一次改的時候把 AI 原本搜到的留起來還原用
      const base = preset.base || $state.snapshot(preset)
      aiSets[aiIndex] = { ...next, id: preset.id, ai: true, label: preset.label, desc: plain(next.query) || preset.desc, base, modified: true, requestId: nextRequest }
    } else {
      // id 沿用原本的：左邊卡片、還原、回報都靠它
      presets[index] = { ...next, id: preset.id, requestId: nextRequest }
      modified = { ...modified, [preset.id]: true }
    }
    refineText = ""
    if (scrollEl) scrollEl.scrollTop = 0
    ga("price_compare", "refine_result", String(next.items.length))
  }

  function clearRefineMsg() {
    refineError = ""
    refineLogin = null
  }

  function removeCondition(id) {
    refine({ remove: [id], instruction: refineText.trim().slice(0, MAX_INSTRUCTION) })
  }

  function submitRefine(e) {
    e.preventDefault()
    const instruction = refineText.trim().slice(0, MAX_INSTRUCTION)
    if (instruction) refine({ instruction })
  }

  /** 還原成 AI 原本給的這一組（還在第一次的回應、或 AI 搜尋的結果裡，不用再打服務） */
  function resetRefine() {
    const preset = active
    refineText = ""
    clearRefineMsg()
    if (!isModified(preset)) return
    if (preset.ai) {
      if (!preset.base) return
      refineRun++
      refiningId = ""
      aiSets[activeAi] = $state.snapshot(preset.base)
    } else {
      if (!original[preset.id]) return
      refineRun++
      refiningId = ""
      presets[activeIndex] = original[preset.id]
      modified = { ...modified, [preset.id]: false }
    }
    ga("price_compare", "refine_reset", preset.id)
  }

  // 網站自己的快捷鍵（例如按 / 跳到網站的搜尋框）不要搶走打字。Esc 在 document 的捕捉階段已經處理了
  function keepKeys(e) {
    e.stopPropagation()
  }

  function resetChat(list, session, sets, activeSet) {
    messages = list || []
    sessionId = session || ""
    // 從快取放回來的：存的時候還在重搜、往下載的那幾組（AI 搜尋模式的）已經沒人接結果，當成還沒搜、沒在載
    aiSets = (sets || []).map(set => set.search ? { ...set, status: set.status === "loading" ? "" : set.status, loadingMore: false } : set)
    activeAi = Number.isInteger(activeSet) && activeSet < aiSets.length ? activeSet : -1
    chatTurn = ""
    chatError = null
    chatText = ""
    if (aiSets[activeAi]?.search) loadAiSearch(aiSets[activeAi])
  }

  /** 這一輪的代號：內容腳本只收 [a-z0-9]{6,32} */
  function newTurn() {
    return (Math.random().toString(36).slice(2, 10) + Date.now().toString(36)).replace(/[^a-z0-9]/g, "").slice(0, 32)
  }

  /**
   * 送給 AI 的畫面狀態：目前這件和右邊正在看的這一組（套用篩選、排序之後的樣子）。內容腳本會再整理、限制長度。
   * 搜尋模式一樣帶右邊正在看的：列表的前 20 筆（照服務排的順序）和排序、價格範圍。平常是搜尋結果，關鍵字和地區內容腳本自己填；
   * 在看 AI 那一組時是那一組的，拿 AI 的關鍵字重搜的多帶它的關鍵字（內容腳本只收 AI 在這一頁搜過的，searchTarget）
   */
  function chatContext() {
    const slim = item => ({
      nindex: item.nindex, id: item.id, title: item.title, price: item.price, symbol: item.symbol,
      store: { name: plain(item.store?.name) }, match: item.match, note: item.note, cashback: item.cashback || undefined,
    })
    if (mode === "search") {
      // AI 那一組：拿 AI 的關鍵字重搜的（search），或 AI 沒給關鍵字、直接列它回的那幾筆的（沒有排序、價格範圍，請求代號跟商品模式一樣用這次的）
      const set = active?.ai ? active : null
      const filter = set ? set.filter || {} : searchFilter
      return {
        request_id: (set?.search ? set.requestId : requestId) || undefined,
        search: {
          query: set?.search ? set.query : undefined,
          sort: set ? set.sort : searchSort,
          min_price: filter.minPrice,
          max_price: filter.maxPrice,
          total: (set ? set.total : total) ?? undefined,
          items: (set ? set.items : searchItems).slice(0, 20).map(slim),
        },
      }
    }
    const context = {}
    const request = requestOf(showList ? active : null)
    if (request) context.request_id = request
    context.current = current
      ? { title: plain(current.title) || pageTitle, price: current.price, symbol: current.symbol, model: current.model, spec: current.spec }
      : { title: pageTitle }
    if (showList) {
      context.preset = {
        id: active.id, label: active.label, desc: active.desc, query: active.query,
        min_price: active.minPrice, max_price: active.maxPrice, conditions: active.conditions,
        items: shown.slice(0, 20).map(slim),
      }
    }
    return context
  }

  async function scrollChat(force = false) {
    const el = chatScrollEl
    const near = el && el.scrollHeight - el.scrollTop - el.clientHeight < 80
    await tick()
    if (chatScrollEl && (force || near)) chatScrollEl.scrollTop = chatScrollEl.scrollHeight
  }

  async function sendChat(e) {
    e.preventDefault()
    const message = chatText.trim().slice(0, MAX_MESSAGE)
    if (!message || chatTurn || !chatEnabled) return
    const turn = newTurn()
    chatError = null
    messages.push({ id: `${turn}-q`, role: "user", text: message })
    messages.push({ id: turn, role: "assistant", text: "", status: "thinking", error: "", sets: [] })
    chatText = ""
    chatTurn = turn
    ga("price_compare", "chat_send", sessionId ? "follow" : "first")
    scrollChat(true)

    const body = $state.snapshot({ turn, message, session_id: sessionId || undefined, context: chatContext() })
    let timer
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), CHAT_ACK_TIMEOUT_MS) })
    const ack = await Promise.race([post("compare_chat", body).catch(() => null), timeout])
    clearTimeout(timer)
    if (chatTurn !== turn) return
    if (!ack || !ack.ok) failTurn(turn, ack && ack.error === "busy" ? "busy" : "failed")
  }

  /** 沒送出去、或還沒開始回就被拒絕：拿掉這一輪，字放回輸入框，在輸入框上面說原因 */
  function failTurn(turn, kind) {
    const asked = messages.find(m => m.id === `${turn}-q`)
    messages = messages.filter(m => m.id !== turn && m.id !== `${turn}-q`)
    if (asked && !chatText) chatText = asked.text
    chatTurn = ""
    chatError = { kind }
    ga("price_compare", "chat_error", kind)
  }

  function chatErrorText(kind) {
    if (kind === "login") return text.chat_login
    if (kind === "busy") return text.chat_busy
    if (kind === "budget") return text.chat_budget
    return text.chat_failed
  }

  /** 開串流之前就被 sparrowhawk 拒絕 */
  function httpErrorKind(event) {
    if (event.status === 401) return "login"
    if (event.status === 429) return event.error === "token_budget_exhausted" ? "budget" : "busy"
    return "failed"
  }

  /**
   * 內容腳本轉來的事件（panelBus）。頁面上的腳本也能送，所以只認目前這一輪、每個欄位都檢查。
   * timeout（sparrowhawk 撞到時間上限）不用處理：後面會接著一段逾時通知文字（delta）和 done
   */
  function onChatEvent(data) {
    const turn = data && data.turn
    const event = data && data.event
    if (!turn || turn !== chatTurn || !event || typeof event.type !== "string") return
    const msg = messages.find(m => m.id === turn)
    if (!msg) return
    switch (event.type) {
      case "start":
        if (typeof event.session_id === "string" && /^[0-9a-zA-Z-]{8,64}$/.test(event.session_id)) sessionId = event.session_id
        break
      case "delta":
        if (typeof event.content === "string") {
          msg.text += event.content
          msg.status = "streaming"
        }
        break
      case "tool_calls":
        msg.status = "searching"
        break
      case "tool_result":
        if (msg.status === "searching") msg.status = msg.text ? "streaming" : "thinking"
        break
      case "compressing":
        msg.status = "compressing"
        break
      case "products":
        addProducts(msg, event)
        break
      case "done":
        msg.status = "done"
        chatTurn = ""
        ga("price_compare", "chat_done", msg.sets.length ? "products" : "text")
        break
      case "error":
        msg.status = "error"
        msg.error = event.error === "interrupted" ? "interrupted" : "failed"
        chatTurn = ""
        ga("price_compare", "chat_error", msg.error)
        break
      case "no_login":
        failTurn(turn, "login")
        break
      case "http_error":
        failTurn(turn, httpErrorKind(event))
        break
    }
    scrollChat()
  }

  /**
   * AI 重新搜尋的結果變成一組（跟 preset 一樣畫在右邊）。商品格式跟比價的一樣（url 是帶 purl 的導購連結）。
   * 搜尋模式改拿 AI 搜尋用的關鍵字照一般搜尋重搜（aiSearchSet，點開才搜）；沒給關鍵字的才直接列 AI 回的那幾筆。
   * 比價（搜尋）什麼都沒找到時右邊是空的，直接切過去；有結果時等使用者點卡片
   */
  function addProducts(msg, event) {
    const items = (Array.isArray(event.items) ? event.items : [])
      .filter(item => isSupportedNindex(item?.nindex) && plain(item.title))
      .slice(0, 20)
    if (!items.length) return
    const id = `ai_${aiSets.length + 1}`
    const aiQuery = mode === "search" ? searchQuery(event.query) : ""
    // 跟 searchQuery 一樣照字（code point）算，不從 emoji 這類字中間切開
    const query = Array.from(plain(event.query)).slice(0, 200).join("")
    // AI 搜的時候用的排序和價格範圍（sparrowhawk 沒給就是相關度、不限價格），整理成搜尋服務收的（searchPrices）
    const sort = SEARCH_SORTS.includes(event.sort) ? event.sort : "relevance"
    aiSets.push(aiQuery
      ? aiSearchSet(id, aiQuery, items, sort, searchPrices(event.min_price, event.max_price))
      : { id, ai: true, label: text.chat_set, desc: query, query, items })
    const index = aiSets.length - 1
    msg.sets.push(index)
    if (phase === "empty" && activeAi < 0) selectAi(index)
  }

  /** 回覆裡的 item: 連結指的是哪一筆：目前這件、比價的某一組、搜尋結果、還是 AI 重新搜尋的某一組（後搜的優先） */
  function resolveItem(nindex, id) {
    if (product && nindex === product.nindex && id === String(product.id)) return { where: "current" }
    const match = i => i.nindex === nindex && String(i.id) === id
    if (mode === "search") {
      const item = searchItems.find(match)
      if (item) return { where: "search", item }
    }
    for (let index = aiSets.length - 1; index >= 0; index--) {
      // 搜尋模式 AI 那一組：重搜的結果裡沒有（或還沒搜）就看 AI 回的那幾筆，點了切過去（重搜裡有的話再捲過去）
      const item = aiSets[index].items.find(match) || aiSets[index].aiItems?.find(match)
      if (item) return { where: "set", index, item }
    }
    for (const [index, preset] of presets.entries()) {
      const item = preset.items.find(match)
      if (item) return { where: "list", index, item }
    }
    return null
  }

  /** 右邊列表捲到那一列、亮一下。被篩選藏起來的先把篩選關掉 */
  async function showInList(found, nindex, id) {
    ga("price_compare", "assistant_item_link", found.where)
    // 搜尋模式 AI 那一組還沒重搜的，等它搜完再找那一列
    if (found.where === "set") await selectAi(found.index)
    if (found.where === "list") select(found.index)
    if (found.where === "search") activeAi = -1
    if (found.item) {
      if (found.item.match === "unrelated") hideUnrelated = false
      if (found.item.inStock === false) hideOutOfStock = false
    }
    const key = found.where === "current" ? "current" : itemKey(nindex, id)
    await tick()
    const row = scrollEl?.querySelector(`[data-key="${CSS.escape(key)}"]`)
    row?.scrollIntoView({ block: "center", behavior: "smooth" })
    highlightKey = key
    clearTimeout(highlightTimer)
    highlightTimer = setTimeout(() => { highlightKey = "" }, HIGHLIGHT_MS)
  }

  function select(index) {
    if (index === activeIndex && activeAi < 0) return
    activeIndex = index
    activeAi = -1
    refineText = ""
    clearRefineMsg()
    ga("price_compare", "tab", presets[index]?.id || "")
    // 換一組就從頭看起
    if (scrollEl) scrollEl.scrollTop = 0
  }

  /** AI 搜尋那一組的關鍵字 chip 按了叉叉：右邊切回原本選的比價組。聊天裡那張卡片還在，點了可以再看 */
  async function closeAiSet() {
    if (activeAi < 0 || refiningId) return
    ga("price_compare", "assistant_set_close", aiSets[activeAi]?.id || "")
    activeAi = -1
    refineText = ""
    clearRefineMsg()
    if (scrollEl) scrollEl.scrollTop = 0
    // 叉叉跟著 chip 一起消失，焦點移到切回去的那一組的分頁（比價沒有結果時沒有分頁，就留在面板上）
    await tick()
    const tab = phase === "results" ? tabsEl?.querySelectorAll("[role=tab]")[activeIndex] : null
    ;(tab || panelEl)?.focus()
  }

  /**
   * 右邊切到 AI 重新搜尋的某一組。搜尋模式的那幾組還沒重搜（或上次失敗）的順便搜，回傳搜完的 Promise
   */
  function selectAi(index) {
    const set = aiSets[index]
    if (!set) return Promise.resolve()
    if (index !== activeAi) {
      activeAi = index
      refineText = ""
      clearRefineMsg()
      ga("price_compare", "assistant_set", set.id)
      if (scrollEl) scrollEl.scrollTop = 0
    }
    return set.search ? loadAiSearch(set) : Promise.resolve()
  }

  function setSort(value) {
    if (sort === value) return
    sort = value
    ga("price_compare", "sort", value)
  }

  // 分頁的鍵盤操作：上下（窄畫面是左右）換分頁，Home／End 到頭尾。選到就直接顯示，不用再按 Enter
  function tabKeydown(e) {
    const last = presets.length - 1
    let next = null
    switch (e.key) {
      case "ArrowDown":
      case "ArrowRight":
        next = activeIndex >= last ? 0 : activeIndex + 1
        break
      case "ArrowUp":
      case "ArrowLeft":
        next = activeIndex <= 0 ? last : activeIndex - 1
        break
      case "Home":
        next = 0
        break
      case "End":
        next = last
        break
    }
    if (next === null) return
    e.preventDefault()
    select(next)
    tabsEl?.querySelectorAll("[role=tab]")[next]?.focus()
  }

  function openItem(item) {
    // 只記點了哪個店家和哪一組，不送網址（導購網址裡有商品 id）。
    // AI 重新搜尋的那幾組分開記：導購的 clicklog 都是 f=extension，比價和 AI 的點擊只能靠這裡分。
    // 搜尋模式 AI 那一組雖然是搜尋結果，也算 AI 的
    if (active?.ai) {
      ga("price_compare", "assistant_click", item.nindex || "")
      ga("price_compare", "assistant_click_from", "set")
      return
    }
    if (active?.search) {
      ga("price_compare", "search_click", item.nindex || "")
      return
    }
    ga("price_compare", "result_click", item.nindex || "")
    ga("price_compare", "result_preset", phase === "loading" ? "preview" : active?.id || "")
  }

  function login() {
    ga("price_compare", "login", "")
    send("compare_login")
  }

  function reportIssue() {
    ga("price_compare", "report", active?.id || "")
    send("open_report", {
      feature: "price_compare",
      nindex: product?.nindex,
      product_id: product?.id,
      request_id: requestOf(showList ? active : null),
      // AI 重新搜尋的那幾組是面板自己編的 id（ai_1…），後端的 log 裡沒有，不送
      preset_id: phase === "results" && activeAi < 0 ? active?.id : "",
    })
  }
</script>

{#snippet icon(name, size = 14)}
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
    {#if name === "spark"}
      <path d="M8 1.5c.4 3.2 1.3 4.1 4.5 4.5-3.2.4-4.1 1.3-4.5 4.5-.4-3.2-1.3-4.1-4.5-4.5C6.7 5.6 7.6 4.7 8 1.5zM12.5 10.5c.2 1.4.6 1.8 2 2-1.4.2-1.8.6-2 2-.2-1.4-.6-1.8-2-2 1.4-.2 1.8-.6 2-2z"></path>
    {:else if name === "check"}
      <path d="M3 8.5l3.2 3L13 4.5"></path>
    {:else if name === "chevron"}
      <path d="M6 3.5L10.5 8 6 12.5"></path>
    {:else if name === "bolt"}
      <path d="M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z"></path>
    {:else if name === "send"}
      <path d="M8 13V3M3.5 7.5L8 3l4.5 4.5"></path>
    {:else if name === "close"}
      <path d="M3.5 3.5l9 9M12.5 3.5l-9 9"></path>
    {:else if name === "warn"}
      <path d="M8 2L15 14H1z"></path><path d="M8 6.5v3.5M8 12v.2"></path>
    {:else if name === "search"}
      <circle cx="7" cy="7" r="4.5"></circle><path d="M10.5 10.5L14 14"></path>
    {:else if name === "filter"}
      <path d="M2.5 4h11M4.5 8h7M6.5 12h3"></path>
    {:else if name === "user"}
      <circle cx="8" cy="5.5" r="3"></circle><path d="M2.5 14.5c.8-2.8 3-4 5.5-4s4.7 1.2 5.5 4"></path>
    {/if}
  </svg>
{/snippet}

<!-- AI 回覆的 markdown（chatMarkdown.js 解析好的結構，不用 {@html}）。inline 寫成一行：標籤之間的換行會變成空白 -->
{#snippet markdown(source)}
  <div class="md">
    {#each parseMarkdown(source) as block}
      {#if block.type === "p"}
        <p>{#each block.lines as line, i}{#if i > 0}<br>{/if}{@render inline(line)}{/each}</p>
      {:else if block.type === "ul"}
        <ul>{#each block.items as item}<li>{@render inline(item)}</li>{/each}</ul>
      {:else}
        <ol start={block.start}>{#each block.items as item}<li>{@render inline(item)}</li>{/each}</ol>
      {/if}
    {/each}
  </div>
{/snippet}

{#snippet inline(nodes)}{#each nodes as node}{#if node.type === "strong"}<strong>{@render inline(node.children)}</strong>{:else if node.type === "code"}<code>{node.text}</code>{:else if node.type === "url"}<a href={node.href} target="_blank" rel="noopener">{node.text}</a>{:else if node.type === "item"}{@const found = resolveItem(node.nindex, node.id)}{#if found}<button type="button" class="item-link" onclick={() => showInList(found, node.nindex, node.id)}>{node.text}</button>{:else}{node.text}{/if}{:else}{node.text}{/if}{/each}{/snippet}

<!-- 使用者正在看的這一件（current）：列表的第一列，當作基準價格 -->
{#snippet currentRow()}
  <li class="row current" class:flash={highlightKey === "current"} data-key="current">
    {@render badge(store.name, store.image)}
    <span class="row-main">
      <span class="row-head">
        {#if store.name}<span class="store">{store.name}</span>{/if}
        <span class="tag muted">{text.viewing}</span>
        {#each tagsOf(current) as tag}<span class="tag {tag.tone}" title={tag.text}>{tag.text}</span>{/each}
      </span>
      {#if nowTitle}<span class="row-title" title={nowTitle}>{nowTitle}</span>{/if}
      {#if plain(current.note)}<span class="note">{@render icon("spark", 12)}<span>{plain(current.note)}</span></span>{/if}
    </span>
    {#if baseline}
      <span class="row-price">
        <span class="amount">{current.symbol}{price(current.price)}</span>
        <span class="diff">{text.baseline}</span>
      </span>
    {/if}
    <button type="button" class="go" onclick={closeByUser}>{text.this_page}</button>
  </li>
{/snippet}

{#snippet badge(name, image)}
  <span class="badge tone-{badgeTone(name)}" aria-hidden="true">
    {badgeText(name)}
    {#if image}<img src={image} alt="" loading="lazy" onerror={e => e.currentTarget.style.display = "none"}>{/if}
  </span>
{/snippet}

{#snippet pendingCards()}
  {#if planned.length > 0}
    <div class="presets pending-list">
      {#each planned as p (p.id)}
        <div class="preset pending" aria-busy="true">
          <span class="preset-main">
            <span class="preset-top"><span class="preset-label" title={p.label}>{p.label}</span></span>
            <span class="preset-sub">
              {#if p.desc}<span class="preset-desc" title={p.desc}>{p.desc}</span><span aria-hidden="true">·</span>{/if}
              <span class="preset-count">{text.judging}</span>
            </span>
          </span>
          <span class="preset-mark"><span class="spinner"></span></span>
        </div>
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet itemRow(item)}
  {@const diff = diffText(item)}
  {@const ranged = toPrice(item.priceRange?.max) > toPrice(item.price)}
  {@const href = safeUrl(item.url)}
  {@const note = plain(item.note)}
  {@const key = itemKey(item.nindex, String(item.id))}
  <li data-key={key}>
    <a class="row" class:variant={item.match === "variant"} class:flash={highlightKey === key} href={href || null} target="_blank" rel="noopener" onclick={() => openItem(item)}>
      {@render badge(item.store?.name, safeUrl(item.store?.image))}
      <span class="row-main">
        <span class="row-head">
          {#if plain(item.store?.name)}<span class="store">{item.store.name}</span>{/if}
          {#each tagsOf(item) as tag}<span class="tag {tag.tone}" title={tag.text}>{tag.text}</span>{/each}
        </span>
        <span class="row-title" title={item.title}>{item.title}</span>
        {#if note}<span class="note">{@render icon("spark", 12)}<span>{note}</span></span>{/if}
      </span>
      <span class="row-price">
        <span class="amount">{ranged ? fill(text.from_price, `${item.symbol || ""}${price(item.price)}`) : `${item.symbol || ""}${price(item.price)}`}</span>
        {#if diff}<span class="diff {diff.cls}">{diff.text}</span>{/if}
      </span>
      <span class="go">{text.go_store}</span>
    </a>
  </li>
{/snippet}

{#if isOpen}
  <div class="panel" role="dialog" aria-label={text.assistant} tabindex="-1" bind:this={panelEl}>
    <div class="head">
      {#if logo}<img class="logo" src={logo} alt="">{/if}
      <div class="title">{text.assistant}</div>
      <div class="head-actions">
        {#if headMoreUrl}
          <a class="open-link" href={headMoreUrl} target="_blank" rel="noopener" onclick={() => ga("price_compare", "open_biggo", active?.id || "")}>{text.open_on_biggo}</a>
        {/if}
        <button type="button" class="close" aria-label={text.close} aria-keyshortcuts="Escape" title={shortcutTitle(text.close, text.key_esc)} onclick={closeByUser}>{@render icon("close", 18)}</button>
      </div>
    </div>

    <div class="body">
      <!-- 左邊：跟 AI 的對話 -->
      <div class="chat">
        <div class="chat-scroll" bind:this={chatScrollEl}>
          <div class="source">
            {#if mode === "search"}
              {@render icon("search", 12)}
              <span>{fill(text.search_source, searchInfo?.query)}</span>
            {:else}
              {@render icon("bolt", 12)}
              <span>{store.name ? fill(text.from_store, store.name) : text.from_page}</span>
            {/if}
          </div>

          <div class="msg">
            <div class="avatar">{@render icon("spark", 14)}</div>
            <div class="bubble" aria-live="polite">
              {#if mode === "search" && phase === "loading"}
                <div class="status"><span class="spinner"></span>{text.search_loading}</div>
              {:else if mode === "search" && phase === "results"}
                <div class="status ok">{@render icon("check", 12)}{text.search_done}</div>
                {#if suggestedQuery}<p class="intro">{fill(text.search_suggested, searchInfo?.query, suggestedQuery)}</p>{/if}
                <p class="intro">{text.search_intro}</p>
              {:else if mode === "search" && phase === "empty"}
                <div class="status">{@render icon("search", 12)}{text.search_empty_title}</div>
              {:else if phase === "loading"}
                {#if planned.length > 0}
                  <!-- AI 分好組了，還在逐筆比對：先列出各組的名稱 -->
                  <div class="status"><span class="spinner"></span>{text.searching_desc}</div>
                  {@render pendingCards()}
                {:else}
                  <div class="status"><span class="spinner"></span>{text.identifying}</div>
                  <div class="presets" aria-hidden="true">
                    {#each Array(3) as _}<div class="skeleton preset-skeleton"></div>{/each}
                  </div>
                {/if}
              {:else if phase === "results"}
                <div class="status ok">{@render icon("check", 12)}{text.identified}</div>
                <p class="intro">
                  {#if model}
                    {text.intro_this}<strong>{model}</strong>{#if spec}{fill(text.intro_spec, spec)}{/if}{fill(text.intro_sets, presets.length)}
                  {:else}
                    {fill(text.intro_plain, presets.length)}
                  {/if}
                </p>
                <div class="presets" role="tablist" aria-orientation="vertical" aria-label={text.presets} bind:this={tabsEl}>
                  {#each presets as preset, index}
                    {@const from = fromPrice(preset)}
                    <button
                      type="button"
                      role="tab"
                      id="biggo-compare-tab-{index}"
                      class="preset"
                      class:on={index === activeIndex && activeAi < 0}
                      aria-selected={index === activeIndex && activeAi < 0}
                      aria-controls="biggo-compare-tabpanel"
                      tabindex={index === activeIndex ? 0 : -1}
                      onclick={() => select(index)}
                      onkeydown={tabKeydown}
                    >
                      <span class="preset-main">
                        <span class="preset-top">
                          <span class="preset-label" title={preset.label}>{preset.label}</span>
                          {#if from}<span class="preset-price">{fill(text.from_price, from)}</span>{/if}
                        </span>
                        <span class="preset-sub">
                          {#if plain(preset.desc)}<span class="preset-desc" title={preset.desc}>{preset.desc}</span><span aria-hidden="true">·</span>{/if}
                          <span class="preset-count">{fill(text.count, visible(preset.items).length)}</span>
                        </span>
                      </span>
                      <span class="preset-mark">{@render icon(index === activeIndex && activeAi < 0 ? "check" : "chevron", 14)}</span>
                    </button>
                  {/each}
                </div>
                {@render pendingCards()}
                <p class="presets-note">{text.presets_note}</p>
              {:else if phase === "login"}
                <div class="status warn">{@render icon("user", 12)}{text.login_status}</div>
              {:else if onlySelf}
                <div class="status ok">{@render icon("check", 12)}{text.identified}</div>
                <p class="intro">{text.exclusive}</p>
              {:else if phase === "empty"}
                <div class="status">{@render icon("search", 12)}{text.empty_title}</div>
              {:else}
                <div class="status warn">{@render icon("warn", 12)}{text.failed}</div>
              {/if}
            </div>
          </div>

          {#each messages as m (m.id)}
            {#if m.role === "user"}
              <div class="msg mine"><div class="bubble mine-bubble">{m.text}</div></div>
            {:else}
              <div class="msg reply">
                <div class="avatar">{@render icon("spark", 14)}</div>
                <div class="bubble answer" aria-busy={m.status !== "done" && m.status !== "error"}>
                  {#if m.text}{@render markdown(m.text)}{/if}
                  {#if m.status === "thinking" || m.status === "searching" || m.status === "compressing"}
                    <div class="status" role="status">
                      <span class="spinner"></span>{m.status === "searching" ? text.chat_searching : m.status === "compressing" ? text.chat_compressing : text.chat_thinking}
                    </div>
                  {/if}
                  {#each m.sets as setIndex}
                    {@const set = aiSets[setIndex]}
                    {#if set}
                      <!-- 搜尋模式的那一組列的是重搜的結果（照相關度，只載了一部分）：不寫最低價，筆數寫搜尋的總數（搜過才有） -->
                      {@const from = set.search ? "" : fromPrice(set)}
                      {@const count = set.search ? (set.total !== null ? fill(text.search_total, numberFormat.format(set.total)) : "") : fill(text.count, visible(set.items).length)}
                      <!-- AI 重新搜尋的結果：跟上面的 preset 一樣，點了右邊列表切過去 -->
                      <button type="button" class="preset ai-set" class:on={activeAi === setIndex} aria-pressed={activeAi === setIndex} onclick={() => selectAi(setIndex)}>
                        <span class="preset-main">
                          <span class="preset-top">
                            <span class="preset-label" title={set.label}>{set.label}</span>
                            {#if from}<span class="preset-price">{fill(text.from_price, from)}</span>{/if}
                          </span>
                          <span class="preset-sub">
                            {#if set.desc}<span class="preset-desc" title={set.desc}>{set.desc}</span>{#if count}<span aria-hidden="true">·</span>{/if}{/if}
                            {#if count}<span class="preset-count">{count}</span>{/if}
                          </span>
                        </span>
                        <span class="preset-mark">{@render icon(activeAi === setIndex ? "check" : "chevron", 14)}</span>
                      </button>
                    {/if}
                  {/each}
                  {#if m.status === "error"}
                    <div class="status warn">{@render icon("warn", 12)}{m.error === "interrupted" ? text.chat_interrupted : text.chat_failed}</div>
                  {/if}
                </div>
              </div>
            {/if}
          {/each}
        </div>

        <!-- AI 助理（sparrowhawk）。認不出商品地區就停用；要有比價結果才能問 -->
        {#if chatError}
          <div class="chat-error" role="alert">
            {@render icon(chatError.kind === "login" ? "user" : "warn", 12)}
            <span>{chatErrorText(chatError.kind)}</span>
            {#if chatError.kind === "login"}<button type="button" class="chat-login" onclick={login}>{text.login_btn}</button>{/if}
          </div>
        {/if}
        <form class="composer" onsubmit={sendChat} onkeydown={keepKeys} onkeyup={keepKeys} onkeypress={keepKeys}>
          <div class="composer-box" title={chatAvailable ? null : text.ask_soon}>
            <input
              type="text"
              maxlength={MAX_MESSAGE}
              disabled={!chatEnabled}
              aria-label={chatAvailable ? text.ask_more : text.ask_soon}
              placeholder={chatAvailable ? text.ask_more : text.ask_soon}
              bind:value={chatText}
            >
            <button type="submit" class="send" disabled={!chatEnabled || !!chatTurn || !chatText.trim()} aria-label={text.send} title={chatEnabled ? shortcutTitle(text.send, text.key_enter) : null}>{@render icon("send", 16)}</button>
          </div>
          {#if chatAvailable}<p class="chat-disclaimer">{text.chat_disclaimer}</p>{/if}
        </form>
      </div>

      <!-- 右邊：比價結果 -->
      <div class="main">
        <div class="main-head">
          <div class="main-title-row">
            <div class="main-title">
              <div class="main-h">{mode === "search" ? text.search_results : text.results}</div>
              {#if phase === "loading" && mode !== "search"}
                <div class="main-sub">{preview.length > 0 ? text.preview_note : text.searching_desc}</div>
              {/if}
            </div>
            {#if listPhase === "loading" || streaming || refining}
              <div class="pill" role="status"><span class="spinner"></span>{text.searching}</div>
            {/if}
            {#if showList && !active.search}
              <div class="seg" role="group">
                <button type="button" class:on={sort === "default"} aria-pressed={sort === "default"} onclick={() => setSort("default")}>{text.sort_default}</button>
                <button type="button" class:on={sort === "price"} aria-pressed={sort === "price"} onclick={() => setSort("price")}>{text.sort_price}</button>
              </div>
            {:else if listControls}
              <!-- 搜尋結果（或 AI 那一組）的排序：服務重搜，從第 1 頁開始 -->
              <div class="seg" role="group">
                {#each [["relevance", text.sort_default], ["price_asc", text.sort_price], ["price_desc", text.sort_price_desc]] as [value, label]}
                  <button type="button" class:on={listSort === value} aria-pressed={listSort === value} onclick={() => setSearchSort(value)}>{label}</button>
                {/each}
              </div>
            {/if}
          </div>
          {#if partial}
            <div class="refine-msg refine-login" role="alert">
              <span>{text.partial}</span>
              <button type="button" class="chat-login" onclick={retryByUser}>{text.retry}</button>
            </div>
          {/if}
          {#if mode === "search" && active?.ai}
            <!-- 搜尋模式的 AI 那一組：關鍵字是 AI 的、不能改，叉叉切回搜尋結果。重搜還沒好（載入中、出錯）也要能切回去。
                 排序和價格範圍在下面，預設是 AI 搜的時候用的 -->
            <div class="refine">
              <span class="refine-icon">{@render icon("search", 16)}</span>
              {#each conditions as condition (condition.id)}
                <span class="cond">
                  <span class="cond-text" title={condition.text}>{condition.text}</span>
                  <button type="button" class="cond-remove" aria-label={fill(text.refine_remove, condition.text)} title={fill(text.refine_remove, condition.text)} onclick={closeAiSet}>{@render icon("close", 10)}</button>
                </span>
              {/each}
            </div>
          {:else if searchControls}
            <!-- 搜尋模式的關鍵字：預設是目前的關鍵字，改了送出就改搜這個（submitQuery） -->
            <form class="refine" role="search" aria-label={text.query} onsubmit={submitQuery} onkeydown={keepKeys} onkeyup={keepKeys} onkeypress={keepKeys}>
              <span class="refine-icon">{@render icon("search", 16)}</span>
              <input type="text" enterkeyhint="search" maxlength="400" placeholder={text.query} aria-label={text.query} bind:value={queryText} bind:this={queryInputEl}>
              <button type="button" class="refine-reset" disabled={!queryText} aria-label={text.query_clear} title={text.query_clear} onclick={clearQuery}>{@render icon("close", 12)}</button>
              <button type="submit" class="refine-submit" disabled={!queryText.trim()} aria-label={text.query_submit} title={shortcutTitle(text.query_submit, text.key_enter)}>{@render icon("send", 16)}</button>
            </form>
          {/if}
          {#if showList && mode !== "search"}
            <!-- 條件列：這一組用的條件，可以拿掉或加條件重搜。AI 重新搜尋的那幾組沒有條件時顯示搜尋的關鍵字 -->
            <form class="refine" class:busy={refining || streaming} aria-label={text.refine_label} onsubmit={submitRefine} onkeydown={keepKeys} onkeyup={keepKeys} onkeypress={keepKeys}>
              <span class="refine-icon">{@render icon("filter", 16)}</span>
              {#each conditions as condition (condition.id)}
                <span class="cond">
                  <span class="cond-text" title={condition.text}>{condition.text}</span>
                  <button type="button" class="cond-remove" disabled={refining || streaming} aria-label={fill(text.refine_remove, condition.text)} title={fill(text.refine_remove, condition.text)} onclick={() => condition.closesSet ? closeAiSet() : removeCondition(condition.id)}>{@render icon("close", 10)}</button>
                </span>
              {/each}
              <input
                type="text"
                maxlength={MAX_INSTRUCTION}
                disabled={refining || streaming}
                placeholder={text.refine_placeholder}
                aria-label={text.refine_placeholder}
                bind:value={refineText}
              >
              <button type="button" class="refine-reset" disabled={refining || streaming || (!refineText && !isModified(active))} aria-label={text.refine_reset} title={text.refine_reset} onclick={resetRefine}>{@render icon("close", 12)}</button>
              <button type="submit" class="refine-submit" disabled={refining || streaming || !refineText.trim()} aria-label={text.refine_submit} title={shortcutTitle(text.refine_submit, text.key_enter)}>{@render icon("send", 16)}</button>
            </form>
            {#if refineLogin}
              <div class="refine-msg refine-login" role="alert">
                <span>{text.login_status}</span>
                <button type="button" class="chat-login" onclick={login}>{text.login_btn}</button>
              </div>
            {:else if refineError}<div class="refine-msg" role="alert">{refineError}</div>{/if}
          {/if}
          {#if showList || listControls}
            <div class="filters-row">
              <!-- 列表有幾筆：篩選之後的，跟左邊卡片上的數字一樣（目前這件不算）。搜尋結果寫上游的總數（估計值） -->
              {#if showList}
                <span class="list-count">{active.search && listMore.total !== null ? fill(text.search_total, numberFormat.format(listMore.total)) : fill(text.count, shown.length)}</span>
              {/if}
              <div class="filters">
                {#if listControls}
                  <!-- 搜尋結果（或 AI 那一組）的價格範圍：服務重搜，從第 1 頁開始。沒搜到（沒有列表）也要能改 -->
                  <form class="price-filter" aria-label={text.price_label} onsubmit={applyPrices} onkeydown={keepKeys} onkeyup={keepKeys} onkeypress={keepKeys}>
                    <input type="text" inputmode="decimal" maxlength="12" placeholder={text.price_min_input} aria-label={text.price_min_input} bind:value={priceMinText}>
                    <span class="price-sep" aria-hidden="true">–</span>
                    <input type="text" inputmode="decimal" maxlength="12" placeholder={text.price_max_input} aria-label={text.price_max_input} bind:value={priceMaxText}>
                    <button type="button" class="price-clear" disabled={!hasPriceFilter && !priceMinText && !priceMaxText} aria-label={text.price_clear} title={text.price_clear} onclick={clearPrices}>{@render icon("close", 10)}</button>
                    <button type="submit" class="price-apply" aria-label={text.price_apply} title={text.price_apply}>{@render icon("send", 14)}</button>
                  </form>
                {/if}
                {#if hasStockInfo}
                  <button type="button" class="filter" class:on={hideOutOfStock} aria-pressed={hideOutOfStock}
                    onclick={() => { hideOutOfStock = !hideOutOfStock; ga("price_compare", "filter_oos", hideOutOfStock ? "on" : "off") }}>
                    {@render icon("check", 12)}{text.hide_oos}
                  </button>
                {/if}
                {#if hasUnrelated}
                  <button type="button" class="filter" class:on={hideUnrelated} aria-pressed={hideUnrelated}
                    onclick={() => { hideUnrelated = !hideUnrelated; ga("price_compare", "filter_unrelated", hideUnrelated ? "on" : "off") }}>
                    {@render icon("check", 12)}{text.hide_unrelated}
                  </button>
                {/if}
              </div>
              {#if mode !== "search"}<button type="button" class="report-top" onclick={reportIssue}>{text.report_short}</button>{/if}
            </div>
          {/if}
        </div>

        <div class="list-scroll" bind:this={scrollEl}>
          {#if (listPhase === "loading" && preview.length === 0) || (showList && refiningId === refineKey(active))}
            <div class="rows" aria-hidden="true">
              {#each Array(4) as _}
                <div class="row row-skeleton">
                  <span class="skeleton sk-badge"></span>
                  <span class="row-main"><span class="skeleton sk-line short"></span><span class="skeleton sk-line"></span><span class="skeleton sk-line mid"></span></span>
                  <span class="skeleton sk-price"></span>
                </div>
              {/each}
            </div>
          {:else if phase === "loading"}
            <!-- 初步結果：相似商品裡標成同款的。AI 判斷完第一組就換掉 -->
            <ul class="rows preview" aria-label={text.preview_note}>
              {#if current}{@render currentRow()}{/if}
              {#each preview as item}{@render itemRow(item)}{/each}
            </ul>
          {:else if showList}
            <div role={active.search ? "region" : "tabpanel"} id="biggo-compare-tabpanel" aria-labelledby={active.ai || active.search ? null : `biggo-compare-tab-${activeIndex}`} aria-label={active.ai || active.search ? active.label : null}>
              <ul class="rows">
                {#if current}{@render currentRow()}{/if}
                {#each shown as item}
                  {#if active.search}
                    {@const key = itemKey(item.nindex, String(item.id))}
                    <!-- 換成別件商品時重建卡片，避免沿用舊規格 -->
                    {#key key}
                      <SearchItem {item} {text} flash={highlightKey === key} {fill} {safeUrl}
                        money={(symbol, value) => `${symbol}${price(value)}`}
                        onopen={openItem} onhistory={openHistory} onmenu={close => closeSpecMenu = close} />
                    {/key}
                  {:else}
                    {@render itemRow(item)}
                  {/if}
                {/each}
              </ul>
              {#if shown.length === 0 && !active.search}
                <div class="filtered-empty muted">{text.filtered_empty}</div>
              {/if}
              {#if active.search}
                <!-- 捲到這裡（IntersectionObserver）就載下一頁 -->
                <div class="more" bind:this={sentinelEl}>
                  {#if listMore.loadingMore}
                    <div class="status" role="status"><span class="spinner"></span>{text.searching}</div>
                  {:else if listMore.moreError === "login"}
                    <div class="more-msg" role="alert">
                      <span>{text.login_status}</span>
                      <button type="button" class="chat-login" onclick={login}>{text.login_btn}</button>
                    </div>
                  {:else if listMore.moreError === "failed"}
                    <div class="more-msg" role="alert">
                      <span>{text.search_more_failed}</span>
                      <button type="button" class="chat-login" onclick={retryMore}>{text.retry}</button>
                    </div>
                  {:else if listMore.moreError === "stalled"}
                    <button type="button" class="secondary" onclick={retryMore}>{text.search_load_more}</button>
                  {:else if !listMore.hasMore}
                    <span class="muted">{text.search_end}</span>
                  {/if}
                </div>
              {/if}
            </div>
          {:else if listPhase === "login"}
            <div class="state-message">
              {@render icon("user", 40)}
              <div class="message-title">{text.login_title}</div>
              <button type="button" class="primary" onclick={login}>{text.login_btn}</button>
            </div>
          {:else if onlySelf}
            <!-- 只找到正在看的這一件：只列出它（說明在左邊的對話） -->
            <ul class="rows">{@render currentRow()}</ul>
          {:else if listPhase === "empty"}
            <!-- 「在 BigGo 上看」：看的是搜尋模式 AI 那一組時是它的關鍵字的（headMoreUrl） -->
            <div class="state-message">
              {@render icon("search", 40)}
              <div class="message-title">{mode === "search" ? text.search_empty_title : text.empty_title}</div>
              <div class="muted">{mode === "search" ? text.search_empty_desc : text.empty_desc}</div>
              {#if headMoreUrl}
                <a class="secondary" href={headMoreUrl} target="_blank" rel="noopener" onclick={() => ga("price_compare", "open_biggo", "empty")}>{text.open_on_biggo}</a>
              {/if}
              {#if mode !== "search"}<button type="button" class="report-link" onclick={reportIssue}>{text.report}</button>{/if}
            </div>
          {:else}
            <div class="state-message" role="alert">
              <span class="warn-icon">{@render icon("warn", 40)}</span>
              <div class="message-title">{text.fail_title}</div>
              <button type="button" class="primary" onclick={retryByUser}>{text.retry}</button>
            </div>
          {/if}
        </div>
      </div>
    </div>
    {#if historyItem}
      <PriceHistory bind:this={historyView} item={historyItem} {text} request="compare_history_url" event="price_compare" onclose={closeHistory} />
    {/if}
  </div>
{/if}
