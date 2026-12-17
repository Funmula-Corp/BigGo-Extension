<script>
  /**
   * 一鍵比價面板搜尋模式（popup 的搜尋框打開的）的一筆搜尋結果。比價（商品模式）的列表另外畫，這裡是 BigGo 網站
   * 搜尋列表的簡化版（biggo-spa 的 ProductItemListPC）。左邊是商品圖片，右邊三排：
   *   第一排：粗體的商品名稱，獨佔一整排
   *   第二排：價格，有返現的標在價格右邊，多規格商品的規格選單再接在後面
   *   第三排：電商圖示和名稱；右邊是歷史價格按鈕（寫出漲價、降價多少）、前往商品
   * 欄位都來自搜尋服務（/api/llm/compare/search）；historyId、priceDiff、multiple、specs 是後來加的，沒有時退回只顯示基本的。
   */
  import { untrack } from "svelte"
  import { post } from "@/prototype/Sender/content"
  import { ga } from "../../util"
  import { isSpecOf } from "@/util.shared"
  import { itemKey } from "@/libs/compareChat"
  import HistoryIcon from "../imageSearch/HistoryIcon.svelte"
  import HistorySelect from "../imageSearch/HistorySelect.svelte"
  import { toPrice } from "../mlt/cheapest"

  // 規格清單跟歷史價格同一個來源（查整件商品時附上的 multiple_product），沒有回覆時當成查不到
  const SPEC_TIMEOUT_MS = 15000
  // momo 的漲價紀錄不準（BigGo 網站也不顯示），只寫「歷史價格」
  const NO_UP_STORES = ["tw_pec_momoshop"]

  /**
   * @type {{
   *   item: any, text: Record<string, string>, flash?: boolean,
   *   money: (symbol: string, value: any) => string, fill: (template: string, ...values: any[]) => string, safeUrl: (value: any) => string,
   *   onopen: (item: any) => void, onhistory: (e: Event, item: any) => void, onmenu?: (close: () => boolean) => void,
   * }}
   * onopen：點了商品或前往商品（記 GA）；onhistory：開歷史價格視窗，item 帶著選的規格；
   * onmenu：規格選單打開時把關選單的函式交給面板，按 Esc 先關選單
   */
  let { item, text, flash = false, money, fill, safeUrl, onopen, onhistory, onmenu } = $props()

  // 跟面板的列表一樣用 itemKey（回覆裡的商品連結靠 data-key 找到這一列、捲過去）
  const key = untrack(() => itemKey(item.nindex, String(item.id)))
  let href = $derived(safeUrl(item.url))
  let image = $derived(safeUrl(item.image))
  let storeImage = $derived(safeUrl(item.store?.image))
  let storeName = $derived(typeof item.store?.name === "string" ? item.store.name.trim() : "")
  let cashback = $derived.by(() => {
    const rate = item.cashback?.rate_desc || (item.store?.is_cashback && item.store?.rate_desc)
    return typeof rate === "string" ? rate.trim() : ""
  })
  // 多規格：服務給了預設規格（multiple）或規格價有高低差（priceRange）
  let ranged = $derived(toPrice(item.priceRange?.max) > toPrice(item.price))
  let isMulti = $derived(!!item.multiple || ranged)
  let priceText = $derived.by(() => {
    const amount = money(item.symbol || "", item.price)
    return ranged ? fill(text.from_price, amount) : amount
  })

  // 規格：預設是服務給的那個（historyId 要是這件商品底下的規格）。清單用服務給的 specs，沒給（例如上游還不支援）就點開選單時才查
  let specs = $state(untrack(() => (Array.isArray(item.specs) ? item.specs : [])
    .map(s => ({ id: s?.historyId, name: typeof s?.title === "string" ? s.title.trim() : "", price: toPrice(s?.price) || 0 }))
    .filter(s => typeof s.id === "string" && isSpecOf(s.id, item.nindex, String(item.id)))))
  let specsLoaded = untrack(() => specs.length > 0)
  let selected = $state(untrack(() => {
    const id = typeof item.historyId === "string" && isSpecOf(item.historyId, item.nindex, String(item.id)) ? item.historyId : ""
    const name = typeof item.multiple?.title === "string" ? item.multiple.title.trim() : ""
    return id ? { id, name, price: toPrice(item.multiple?.price) || 0 } : null
  }))
  let selectRef = $state(null)
  let specOptions = $derived(specs.map(s => ({ value: s.id, label: s.name || s.id, note: s.price > 0 ? money(item.symbol || "", s.price) : "" })))
  // 按鈕上跟 BigGo 網站一樣寫規格名稱和價格；還沒選、服務也沒給預設規格時寫「規格」
  let specDisplay = $derived(selected
    ? [selected.name, selected.price > 0 ? money(item.symbol || "", selected.price) : ""].filter(Boolean).join(" ")
    : "")

  async function loadSpecs() {
    onmenu?.(() => selectRef?.close() || false)
    if (specsLoaded) return
    const result = await Promise.race([
      post("compare_history", { nindex: item.nindex, id: String(item.id) }).catch(() => null),
      new Promise(resolve => setTimeout(() => resolve(null), SPEC_TIMEOUT_MS)),
    ])
    const list = Array.isArray(result?.specs) ? result.specs : []
    if (list.length) {
      specs = list
      specsLoaded = true
    }
  }

  function chooseSpec(id) {
    const spec = specs.find(s => s.id === id)
    if (spec && spec.id !== selected?.id) ga("price_compare", "spec", item.nindex)
    if (spec) selected = { id: spec.id, name: spec.name, price: spec.price }
  }

  // 歷史價格按鈕上的字，規則跟 BigGo 網站一樣：多規格商品（漲跌是哪個規格的不一定）、momo 漲價、沒有資料時只寫「歷史價格」
  let history = $derived.by(() => {
    const diff = typeof item.priceDiff === "number" && Number.isFinite(item.priceDiff) ? item.priceDiff : null
    if (diff === null || isMulti || (diff > 0 && NO_UP_STORES.includes(item.nindex))) return { trend: "", label: text.history }
    if (diff > 0) return { trend: "up", label: fill(text.diff_up, money(item.symbol || "", diff)) }
    if (diff < 0) return { trend: "down", label: fill(text.diff_down, money(item.symbol || "", -diff)) }
    return { trend: "", label: text.diff_stable }
  })

  function openHistory(e) {
    onhistory(e, selected
      ? { ...item, spec: selected.id, specName: selected.name, specPrice: selected.price }
      : { ...item, spec: "", specName: "", specPrice: 0 })
  }
</script>

<li class="sitem" class:flash data-key={key}>
  <!-- 圖片和名稱都連到商品；圖片那個不進 Tab 順序，免得同一個連結按兩次 -->
  <a class="sitem-img" href={href || null} target="_blank" rel="noopener" tabindex="-1" aria-hidden="true" onclick={() => onopen(item)}>
    {#if image}<img src={image} alt="" loading="lazy" onerror={e => e.currentTarget.style.visibility = "hidden"}>{/if}
  </a>
  <div class="sitem-body">
    <a class="sitem-title" href={href || null} target="_blank" rel="noopener" title={item.title} onclick={() => onopen(item)}>{item.title}</a>
    <div class="sitem-row">
      <div class="sitem-price">
        <span class="sitem-amount">{priceText}</span>
        {#if cashback}<span class="sitem-cashback">{cashback}</span>{/if}
      </div>
      {#if isMulti}
        <div class="spec-select">
          <HistorySelect bind:this={selectRef} kind="box" options={specOptions} value={selected?.id ?? ""} label={text.history_spec}
            placeholder={text.history_spec} display={specDisplay} onselect={chooseSpec} onopen={loadSpecs} />
        </div>
      {/if}
    </div>
    <div class="sitem-row sitem-foot">
      <div class="sitem-store">
        {#if storeName}
          {#if storeImage}<img src={storeImage} alt="" loading="lazy" onerror={e => e.currentTarget.style.display = "none"}>{/if}
          <span>{storeName}</span>
        {/if}
      </div>
      <div class="sitem-actions">
        <button type="button" class="sitem-history" title={text.history} onclick={openHistory}>
          <HistoryIcon trend={history.trend} />
          <span>{history.label}</span>
        </button>
        <a class="sitem-go" href={href || null} target="_blank" rel="noopener" onclick={() => onopen(item)}>{text.go_product}</a>
      </div>
    </div>
  </div>
</li>
