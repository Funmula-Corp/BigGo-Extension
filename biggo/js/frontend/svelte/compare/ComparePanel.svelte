<script>
  /**
   * 一鍵比價面板（AI 比價助理）：從右側滑出。
   *
   * 左邊是跟 AI 的對話：外掛幫使用者發起這一次比價，AI 回「辨識完成」和幾組 preset（點了切換右邊的列表）。
   * 最下面的輸入框之後要轉接公司原本的 LLM 服務（使用者對結果不滿意、想繼續問的時候才轉過去），還沒接，先停用（CHAT_READY）。
   * 右邊是選中那一組的各家價格；第一列固定是使用者正在看的這一件，當作基準價格。
   * 列表上面的條件列顯示這一組用的條件（規格、價格區間），使用者可以拿掉，或打字加條件（例如「排除福利品」），
   * 送出後服務照新條件重搜這一組（POST {COMPARE_API}/refine）。按 × 還原成 AI 原本的條件，不用再打服務。
   *
   * preset 由後端一次整包給（格式見 libs/comparePresets.js），這裡只管畫面。AI 的差異說明、規格不同、標籤、庫存
   * 這些欄位後端有給才顯示，沒給就不畫（篩選也是：資料裡有缺貨或不相關的商品才出現對應的篩選）。
   */
  import { tick } from "svelte"
  import { post, send } from "@/prototype/Sender/content"
  import { ga } from "../../util"
  import useI18n from "../../hook/useI18n"
  import useImagePath from "../../hook/useImagePath"
  import { toPrice } from "../mlt/cheapest"
  import { announceOpen, listenPanel, listenRetry } from "../../panelBus"

  const PANEL = "compare"
  // 等後端回應的上限。post() 本身不會逾時（原因見 mlt/MoreLikeThis.svelte 的 LOAD_TIMEOUT_MS）
  const LOAD_TIMEOUT_MS = 15000
  // 左下角的輸入框：之後轉接公司的 LLM 服務，接好之前停用
  const CHAT_READY = false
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

  let isOpen = $state(false)
  // loading｜results｜empty｜error｜login
  let phase = $state("loading")
  let presets = $state([])
  let activeIndex = $state(0)
  let current = $state(null)
  let moreUrl = $state("")
  // 這次比價的請求代號（服務回的 requestId），回報問題時帶上，後端對得到 log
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
  // 每一組 AI 原本給的樣子（按 × 還原用），和哪幾組被使用者調整過
  let original = {}
  let modified = $state({})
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

  let active = $derived(presets[activeIndex] || null)
  let model = $derived(plain(current?.model))
  let spec = $derived(plain(current?.spec))
  // 後端給的商品名稱比較乾淨（頁面的 og:title 常常帶著「- 商店名稱」）；還沒回來或沒給時先用頁面的
  let nowTitle = $derived(plain(current?.title) || pageTitle)
  let baseline = $derived(toPrice(current?.price) > 0 ? toPrice(current.price) : 0)
  let hasStockInfo = $derived(presets.some(preset => preset.items.some(item => item.inStock === false)))
  let hasUnrelated = $derived(presets.some(preset => preset.items.some(item => item.match === "unrelated")))
  let shown = $derived.by(() => {
    const items = active ? visible(active.items) : []
    if (sort !== "price") return items
    return [...items].sort((a, b) => priceOrInf(a) - priceOrInf(b))
  })
  let headMoreUrl = $derived(safeUrl(active?.moreUrl) || moreUrl)
  let conditions = $derived(active ? conditionChips(active) : [])
  let refining = $derived(!!refiningId)

  const numberFormat = new Intl.NumberFormat("en-US")
  function price(value) {
    const n = toPrice(value)
    return Number.isFinite(n) ? numberFormat.format(n) : ""
  }

  function priceOrInf(item) {
    const n = toPrice(item.price)
    return n > 0 ? n : Infinity
  }

  function plain(value) {
    return typeof value === "string" ? value.trim() : ""
  }

  // 翻譯裡的 $1、$2 先換成 {1}、{2} 拿回來，用的時候再填（useI18n 的快取不分參數）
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
    return best && `${best.symbol}${numberFormat.format(best.n)}`
  }

  /** 跟目前這件比貴多少、便宜多少。幣別不同或沒有價格就不比 */
  function diffText(item) {
    if (!baseline) return null
    if (item.symbol && current?.symbol && item.symbol !== current.symbol) return null
    const n = toPrice(item.price)
    if (!(n > 0)) return null
    const d = Math.round(n - baseline)
    const amount = `${item.symbol || current?.symbol || ""}${numberFormat.format(Math.abs(d))}`
    if (d > 0) return { cls: "pricier", text: fill(text.pricier, amount) }
    if (d < 0) return { cls: "cheaper", text: fill(text.cheaper_by, amount) }
    return { cls: "", text: text.same_price }
  }

  /** 價格區間的文字（條件列的 chip）。只有下限或只有上限時寫「以上／以下」 */
  function priceRange(preset) {
    const min = toPrice(preset.minPrice) > 0 ? toPrice(preset.minPrice) : 0
    const max = toPrice(preset.maxPrice) > 0 ? toPrice(preset.maxPrice) : 0
    const symbol = plain(current?.symbol) || plain(preset.items.find(item => plain(item.symbol))?.symbol)
    const money = n => `${symbol}${numberFormat.format(n)}`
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
    const range = priceRange(preset)
    if (range) out.push({ id: "price", text: range })
    return out.slice(0, MAX_CONDITIONS)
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
      open_on_biggo: ["imgs_open_on_biggo"],
      from_store: ["compare_from_store", ["{1}"]], from_page: ["compare_from_page"],
      identifying: ["compare_identifying"], identified: ["compare_identified"],
      intro_this: ["compare_intro_this"], intro_spec: ["compare_intro_spec", ["{1}"]],
      intro_sets: ["compare_intro_sets", ["{1}"]], intro_plain: ["compare_intro_plain", ["{1}"]],
      from_price: ["compare_from_price", ["{1}"]], count: ["compare_count", ["{1}"]],
      results: ["compare_results"], searching: ["compare_searching"], searching_desc: ["compare_searching_desc"],
      sort_default: ["compare_sort_default"], sort_price: ["imgs_sort_price"],
      presets_note: ["compare_presets_note"],
      refine_label: ["compare_refine_label"], refine_placeholder: ["compare_refine_placeholder"],
      refine_remove: ["compare_refine_remove", ["{1}"]], refine_reset: ["compare_refine_reset"], refine_submit: ["compare_refine_submit"],
      refine_failed: ["compare_refine_failed"], refine_empty: ["compare_refine_empty"], refine_invalid: ["compare_refine_invalid"],
      price_min: ["compare_price_min", ["{1}"]], price_max: ["compare_price_max", ["{1}"]],
      report_short: ["compare_report_short"],
      hide_oos: ["compare_hide_oos"], hide_unrelated: ["compare_hide_unrelated"], filtered_empty: ["compare_filtered_empty"],
      viewing: ["compare_viewing"], baseline: ["compare_baseline"],
      pricier: ["compare_pricier", ["{1}"]], cheaper_by: ["compare_cheaper_by", ["{1}"]], same_price: ["compare_same_price"],
      this_page: ["compare_this_page"], go_store: ["compare_go_store"],
      ask: ["compare_ask"], ask_more: ["compare_ask_more"], ask_soon: ["compare_ask_soon"], send: ["compare_send"],
      empty_title: ["compare_empty_title"], empty_desc: ["compare_empty_desc"],
      failed: ["compare_failed"], fail_title: ["imgs_fail_title"], retry: ["imgs_retry"],
      login_status: ["compare_login_status"], login_title: ["compare_login_title"], login_btn: ["price_watch_login_btn"],
      report: ["compare_report"],
    }
    const entries = await Promise.all(Object.entries(keys).map(async ([name, args]) => [name, await useI18n(...args)]))
    text = Object.fromEntries(entries)
    logo = await useImagePath("images/btn_biggo_icon@2x.png")
  }

  function onKeydown(e) {
    if (e.key === "Escape") {
      e.stopPropagation()
      close()
    }
  }

  /**
   * 開面板並載入 preset。同一件商品已經在載入或已經有結果時不重來。
   * @param {{product: {nindex: string, id: string}, page?: {title?: string}, store?: {name?: string, image?: string}}} param
   */
  export async function open(param) {
    const next = param.product
    const key = productKey(next)
    const same = !!key && key === productKey(product)
    // 同一件商品：比完的直接顯示（包括使用者調整過的條件），還在比的等它回來（關掉面板不會取消）；出錯、要登入的重來
    if (!(same && (phase === "results" || phase === "empty" || phase === "loading"))) {
      if (!same) saveCache()
      product = next
      pageTitle = plain(param.page?.title)
      store = { name: plain(param.store?.name), image: safeUrl(param.store?.image) }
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

  // 關掉不取消還在跑的比價或調整：結果回來就留著，再打開同一件商品直接顯示
  function close() {
    isOpen = false
    document.removeEventListener("keydown", onKeydown, true)
  }

  // 比過的商品記在這一頁的變數裡（頁面重新整理才清掉）：關掉再開、SPA 換到別的商品再回來，都不用再打服務。
  // 記的是面板當時的樣子，包括使用者調整過的條件和選的那一組
  const CACHE_LIMIT = 10
  const cache = new Map()

  function productKey(p) {
    return p && p.nindex && p.id ? `${p.nindex}\n${p.id}` : ""
  }

  /** 換商品之前記下目前這件。只記比完的（有結果或確定沒有）；出錯、要登入、還在比的下次重來 */
  function saveCache() {
    const key = productKey(product)
    if (!key || (phase !== "results" && phase !== "empty")) return
    cache.delete(key)
    cache.set(key, $state.snapshot({ phase, presets, activeIndex, current, moreUrl, requestId, original, modified }))
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value)
  }

  function restoreCache(key) {
    const saved = cache.get(key)
    if (!saved) return false
    // 別的商品還在跑的比價、調整，回來也不要蓋掉
    runId++
    refineRun++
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
    refineError = ""
    return true
  }

  listenPanel(PANEL, () => {
    if (isOpen) close()
  })

  // 使用者在登入視窗登入完成：停在「需要登入」的話直接重新比價
  listenRetry(PANEL, () => {
    if (isOpen && phase === "login") load()
  })

  async function load() {
    const run = ++runId
    phase = "loading"
    presets = []
    activeIndex = 0
    current = null
    moreUrl = ""
    requestId = ""
    refineRun++
    refineText = ""
    refiningId = ""
    refineError = ""
    original = {}
    modified = {}

    let timer
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), LOAD_TIMEOUT_MS) })
    const data = await Promise.race([post("compare_presets"), timeout])
    clearTimeout(timer)
    if (run !== runId) return

    requestId = data && typeof data.requestId === "string" ? data.requestId : ""
    if (data && data.login) {
      phase = "login"
      ga("price_compare", "panel_login", "")
      return
    }
    // 502：服務認不出這件商品、什麼都找不到，重試也一樣，當成沒結果
    if (data && data.error && data.status === 502) {
      phase = "empty"
      ga("price_compare", "panel_results", "empty")
      return
    }
    if (!data || data.error) {
      phase = "error"
      ga("price_compare", "panel_error", "")
      return
    }

    // 沒有名稱或沒有商品的組不列（後端是 LLM 產生的，不保證每一組都有東西）
    presets = (Array.isArray(data.presets) ? data.presets : []).map(cleanPreset).filter(Boolean)
    original = Object.fromEntries(presets.map(preset => [preset.id, preset]))
    current = data.current && typeof data.current === "object" ? data.current : null
    moreUrl = safeUrl(data.moreUrl)
    phase = presets.length > 0 ? "results" : "empty"
    ga("price_compare", "panel_results", presets.length > 0 ? String(presets.length) : "empty")
  }

  /** 服務給的一組：沒有 id、名稱或商品的不要 */
  function cleanPreset(preset) {
    if (!preset || typeof preset.id !== "string" || !preset.id || typeof preset.label !== "string" || !preset.label || !Array.isArray(preset.items)) {
      return null
    }
    const items = preset.items.filter(item => item && typeof item === "object")
    return items.length > 0 ? { ...preset, items } : null
  }

  /**
   * 照條件列重搜目前這一組。拿掉的 chip（remove）和打的字（instruction）一起送；
   * 失敗時保留原本的結果，在條件列下面說一聲
   */
  async function refine({ remove = [], instruction = "" }) {
    const preset = active
    const index = activeIndex
    if (!preset || refiningId) return
    const run = ++refineRun
    const loadRun = runId
    refiningId = preset.id
    refineError = ""
    ga("price_compare", "refine", remove.length ? `remove:${remove.join(",")}` : "text")

    let timer
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), REFINE_TIMEOUT_MS) })
    // 送出去之前轉成一般物件：$state 的 proxy 過不了 postMessage（structured clone 會丟錯，訊息根本送不出去）
    const message = $state.snapshot({
      requestId,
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
      phase = "login"
      return
    }
    const next = data && !data.error ? cleanPreset(data.preset) : null
    if (!next) {
      // 502 或成功但一筆都沒有：照這些條件找不到。422：打的字不是這一組能用的條件（例如「改看 iPhone」），
      // 重試也一樣，請使用者換個說法。其他是服務出錯
      const result = data && data.status === 422 ? "invalid" : data && (data.status === 502 || !data.error) ? "empty" : "error"
      refineError = { invalid: text.refine_invalid, empty: text.refine_empty, error: text.refine_failed }[result]
      ga("price_compare", "refine_result", result)
      return
    }
    if (typeof data.requestId === "string") requestId = data.requestId
    // id 沿用原本的：左邊卡片、還原、回報都靠它
    presets[index] = { ...next, id: preset.id }
    modified = { ...modified, [preset.id]: true }
    refineText = ""
    if (scrollEl) scrollEl.scrollTop = 0
    ga("price_compare", "refine_result", String(next.items.length))
  }

  function removeCondition(id) {
    refine({ remove: [id], instruction: refineText.trim().slice(0, MAX_INSTRUCTION) })
  }

  function submitRefine(e) {
    e.preventDefault()
    const instruction = refineText.trim().slice(0, MAX_INSTRUCTION)
    if (instruction) refine({ instruction })
  }

  /** 還原成 AI 原本給的這一組（還在第一次的回應裡，不用再打服務） */
  function resetRefine() {
    const preset = active
    refineText = ""
    refineError = ""
    if (!preset || !modified[preset.id] || !original[preset.id]) return
    refineRun++
    refiningId = ""
    presets[activeIndex] = original[preset.id]
    modified = { ...modified, [preset.id]: false }
    ga("price_compare", "refine_reset", preset.id)
  }

  // 網站自己的快捷鍵（例如按 / 跳到網站的搜尋框）不要搶走打字。Esc 在 document 的捕捉階段已經處理了
  function keepKeys(e) {
    e.stopPropagation()
  }

  function select(index) {
    if (index === activeIndex) return
    activeIndex = index
    refineText = ""
    refineError = ""
    ga("price_compare", "tab", presets[index]?.id || "")
    // 換一組就從頭看起
    if (scrollEl) scrollEl.scrollTop = 0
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
    // 只記點了哪個店家和哪一組，不送網址（導購網址裡有商品 id）
    ga("price_compare", "result_click", item.nindex || "")
    ga("price_compare", "result_preset", active?.id || "")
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
      request_id: requestId,
      preset_id: phase === "results" ? active?.id : "",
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

{#snippet badge(name, image)}
  <span class="badge tone-{badgeTone(name)}" aria-hidden="true">
    {badgeText(name)}
    {#if image}<img src={image} alt="" loading="lazy" onerror={e => e.currentTarget.style.display = "none"}>{/if}
  </span>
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
        <button type="button" class="close" aria-label={text.close} title={text.close} onclick={close}>{@render icon("close", 18)}</button>
      </div>
    </div>

    <div class="body">
      <!-- 左邊：跟 AI 的對話 -->
      <div class="chat">
        <div class="chat-scroll">
          <div class="source">
            {@render icon("bolt", 12)}
            <span>{store.name ? fill(text.from_store, store.name) : text.from_page}</span>
          </div>

          <div class="msg">
            <div class="avatar">{@render icon("spark", 14)}</div>
            <div class="bubble" aria-live="polite">
              {#if phase === "loading"}
                <div class="status"><span class="spinner"></span>{text.identifying}</div>
                <div class="presets" aria-hidden="true">
                  {#each Array(3) as _}<div class="skeleton preset-skeleton"></div>{/each}
                </div>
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
                      class:on={index === activeIndex}
                      aria-selected={index === activeIndex}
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
                      <span class="preset-mark">{@render icon(index === activeIndex ? "check" : "chevron", 14)}</span>
                    </button>
                  {/each}
                </div>
                <p class="presets-note">{text.presets_note}</p>
              {:else if phase === "login"}
                <div class="status warn">{@render icon("user", 12)}{text.login_status}</div>
              {:else if phase === "empty"}
                <div class="status">{@render icon("search", 12)}{text.empty_title}</div>
              {:else}
                <div class="status warn">{@render icon("warn", 12)}{text.failed}</div>
              {/if}
            </div>
          </div>
        </div>

        <!-- 之後轉接公司的 LLM 服務；接好之前停用（CHAT_READY） -->
        <form class="composer" onsubmit={e => e.preventDefault()}>
          <div class="composer-box" title={CHAT_READY ? null : text.ask_soon}>
            <input
              type="text"
              disabled={!CHAT_READY}
              aria-label={CHAT_READY ? text.ask : text.ask_soon}
              placeholder={!CHAT_READY ? text.ask_soon : phase === "results" ? text.ask_more : text.ask}
            >
            <button type="submit" class="send" disabled={!CHAT_READY} aria-label={text.send}>{@render icon("send", 16)}</button>
          </div>
        </form>
      </div>

      <!-- 右邊：比價結果 -->
      <div class="main">
        <div class="main-head">
          <div class="main-title-row">
            <div class="main-title">
              <div class="main-h">{text.results}</div>
              {#if phase === "loading"}
                <div class="main-sub">{text.searching_desc}</div>
              {/if}
            </div>
            {#if phase === "loading" || refining}
              <div class="pill" role="status"><span class="spinner"></span>{text.searching}</div>
            {/if}
            {#if phase === "results"}
              <div class="seg" role="group">
                <button type="button" class:on={sort === "default"} aria-pressed={sort === "default"} onclick={() => setSort("default")}>{text.sort_default}</button>
                <button type="button" class:on={sort === "price"} aria-pressed={sort === "price"} onclick={() => setSort("price")}>{text.sort_price}</button>
              </div>
            {/if}
          </div>
          {#if phase === "results" && active}
            <!-- 條件列：這一組用的條件，可以拿掉或加條件重搜 -->
            <form class="refine" class:busy={refining} aria-label={text.refine_label} onsubmit={submitRefine} onkeydown={keepKeys} onkeyup={keepKeys} onkeypress={keepKeys}>
              <span class="refine-icon">{@render icon("filter", 16)}</span>
              {#each conditions as condition (condition.id)}
                <span class="cond">
                  <span class="cond-text" title={condition.text}>{condition.text}</span>
                  <button type="button" class="cond-remove" disabled={refining} aria-label={fill(text.refine_remove, condition.text)} title={fill(text.refine_remove, condition.text)} onclick={() => removeCondition(condition.id)}>{@render icon("close", 10)}</button>
                </span>
              {/each}
              <input
                type="text"
                maxlength={MAX_INSTRUCTION}
                disabled={refining}
                placeholder={text.refine_placeholder}
                aria-label={text.refine_placeholder}
                bind:value={refineText}
              >
              <button type="button" class="refine-reset" disabled={refining || (!refineText && !modified[active.id])} aria-label={text.refine_reset} title={text.refine_reset} onclick={resetRefine}>{@render icon("close", 12)}</button>
              <button type="submit" class="refine-submit" disabled={refining || !refineText.trim()} aria-label={text.refine_submit} title={text.refine_submit}>{@render icon("send", 16)}</button>
            </form>
            {#if refineError}<div class="refine-msg" role="alert">{refineError}</div>{/if}
            <div class="filters-row">
              <div class="filters">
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
              <button type="button" class="report-top" onclick={reportIssue}>{text.report_short}</button>
            </div>
          {/if}
        </div>

        <div class="list-scroll" bind:this={scrollEl}>
          {#if phase === "loading" || (phase === "results" && refiningId === active?.id)}
            <div class="rows" aria-hidden="true">
              {#each Array(4) as _}
                <div class="row row-skeleton">
                  <span class="skeleton sk-badge"></span>
                  <span class="row-main"><span class="skeleton sk-line short"></span><span class="skeleton sk-line"></span><span class="skeleton sk-line mid"></span></span>
                  <span class="skeleton sk-price"></span>
                </div>
              {/each}
            </div>
          {:else if phase === "results" && active}
            <div role="tabpanel" id="biggo-compare-tabpanel" aria-labelledby="biggo-compare-tab-{activeIndex}">
              <ul class="rows">
                {#if current}
                  <!-- 使用者正在看的這一件：基準價格 -->
                  <li class="row current">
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
                    <button type="button" class="go" onclick={close}>{text.this_page}</button>
                  </li>
                {/if}
                {#each shown as item}
                  {@const diff = diffText(item)}
                  {@const href = safeUrl(item.url)}
                  {@const note = plain(item.note)}
                  <li>
                    <a class="row" class:variant={item.match === "variant"} href={href || null} target="_blank" rel="noopener" onclick={() => openItem(item)}>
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
                        <span class="amount">{item.symbol}{price(item.price)}</span>
                        {#if diff}<span class="diff {diff.cls}">{diff.text}</span>{/if}
                      </span>
                      <span class="go">{text.go_store}</span>
                    </a>
                  </li>
                {/each}
              </ul>
              {#if shown.length === 0}
                <div class="filtered-empty muted">{text.filtered_empty}</div>
              {/if}
            </div>
          {:else if phase === "login"}
            <div class="state-message">
              {@render icon("user", 40)}
              <div class="message-title">{text.login_title}</div>
              <button type="button" class="primary" onclick={login}>{text.login_btn}</button>
            </div>
          {:else if phase === "empty"}
            <div class="state-message">
              {@render icon("search", 40)}
              <div class="message-title">{text.empty_title}</div>
              <div class="muted">{text.empty_desc}</div>
              {#if moreUrl}
                <a class="secondary" href={moreUrl} target="_blank" rel="noopener">{text.open_on_biggo}</a>
              {/if}
              <button type="button" class="report-link" onclick={reportIssue}>{text.report}</button>
            </div>
          {:else}
            <div class="state-message" role="alert">
              <span class="warn-icon">{@render icon("warn", 40)}</span>
              <div class="message-title">{text.fail_title}</div>
              <button type="button" class="primary" onclick={load}>{text.retry}</button>
            </div>
          {/if}
        </div>
      </div>
    </div>
  </div>
{/if}
