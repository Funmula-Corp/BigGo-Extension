<script>
  /**
   * 以圖搜尋的結果面板：從右側滑出，左邊是那張圖（可以調整要找的範圍），右邊是結果。
   * 上傳、偵測物件、找相似商品都由背景頁做（libs/imageSearch.js），這裡只管畫面。
   */
  import { tick } from "svelte"
  import { post, send } from "@/prototype/Sender/content"
  import { ga } from "../../util"
  import useI18n from "../../hook/useI18n"
  import useImagePath from "../../hook/useImagePath"
  import { isCheaperThanCurrent, toPrice } from "../mlt/cheapest"
  import { announceOpen, listenPanel } from "../../panelBus"
  import PriceHistory from "./PriceHistory.svelte"

  // 左邊那張圖的顯示區是正方形，圖片等比例縮進去
  const STAGE = 260
  const MAX_BOXES = 4

  let isOpen = $state(false)
  // loading｜results｜empty｜error-image（圖片讀不到或上傳失敗）｜error-search（查詢失敗）
  let phase = $state("loading")
  let src = $state("")
  let shownSrc = $state("")
  let uploaded = $state(null)
  let size = $state({ width: 0, height: 0 })
  let boxes = $state([])
  // 目前要找的範圍，單位是圖片的像素
  let crop = $state(null)
  // "all"、偵測到的第幾個物件，或 "custom"（使用者自己拖的）
  let selected = $state("all")
  let items = $state([])
  let total = $state(0)
  let sort = $state("similar")
  let current = $state(null)
  let text = $state({})
  let logo = $state("")
  let panelEl = $state(null)
  // 正在看歷史價格的那一筆；關掉時焦點回到它的按鈕
  let historyItem = $state(null)
  let historyOpener = null
  let historyView = $state(null)

  let product = null
  let textLoaded = false
  // 換一張圖時加一，讓上一張圖還沒回來的請求作廢；searchId 則是同一張圖裡換範圍
  let runId = 0
  let searchId = 0

  let scale = $derived(size.width && size.height ? Math.min(STAGE / size.width, STAGE / size.height) : 0)
  let sorted = $derived(
    sort === "price"
      ? [...items].sort((a, b) => (toPrice(a.price) || Infinity) - (toPrice(b.price) || Infinity))
      : items
  )

  const numberFormat = new Intl.NumberFormat("en-US")
  function price(value) {
    const n = toPrice(value)
    return Number.isFinite(n) ? numberFormat.format(n) : ""
  }

  function reportIssue() {
    ga("image_search", "report")
    send("open_report", { feature: "image_search", nindex: product?.nindex, product_id: product?.id })
  }

  function clamp(n, min, max) {
    return Math.min(Math.max(n, min), max)
  }

  async function loadText() {
    textLoaded = true
    const keys = {
      title: ["imgs_title"], open_on_biggo: ["imgs_open_on_biggo"], close: ["close"],
      which: ["imgs_which"], drag_hint: ["imgs_drag_hint"], whole: ["imgs_whole"], object: ["imgs_object", ["%s"]],
      current: ["imgs_current"], searching: ["imgs_searching"], found: ["imgs_found", ["%s"]],
      sort_similar: ["imgs_sort_similar"], sort_price: ["imgs_sort_price"], cheaper: ["mlt_cheaper"],
      empty_title: ["imgs_empty_title"], empty_desc: ["imgs_empty_desc"], try_whole: ["imgs_try_whole"],
      error_title: ["imgs_error_title"], error_desc: ["imgs_error_desc"], fail_title: ["imgs_fail_title"],
      retry: ["imgs_retry"], see_all: ["imgs_see_all", ["%s"]], report: ["imgs_report"],
      history: ["imgs_history"], history_loading: ["imgs_history_loading"], history_error: ["imgs_history_error"],
      history_empty: ["imgs_history_empty"], history_no_change: ["imgs_history_no_change"], history_range: ["imgs_history_range"],
      history_spec: ["imgs_history_spec"], history_90d: ["imgs_history_90d"], history_180d: ["imgs_history_180d"],
      history_1y: ["imgs_history_1y"], history_2y: ["imgs_history_2y"], history_high: ["imgs_history_high"],
      history_low: ["imgs_history_low"], history_now: ["imgs_history_now"], history_view: ["imgs_history_view"],
    }
    const entries = await Promise.all(Object.entries(keys).map(async ([name, args]) => [name, await useI18n(...args)]))
    text = Object.fromEntries(entries)
    logo = await useImagePath("images/btn_biggo_icon@2x.png")
  }

  function onKeydown(e) {
    if (e.key === "Escape") {
      e.stopPropagation()
      // 這裡在 document 的 capture 階段，比歷史價格視窗先收到：視窗開著就只關視窗，
      // 視窗裡的選單（規格、期間）開著就只關選單
      if (historyItem) {
        e.preventDefault()
        if (!historyView?.closeMenu()) closeHistory()
      } else {
        close()
      }
    }
  }

  /**
   * 開面板並搜尋這張圖。同一張圖已經在搜尋或已經有結果時不重來。
   * @param {{src: string, product?: {nindex: string, id: string}|null}} param
   */
  export async function open(param) {
    if (isOpen && param.src === src && !phase.startsWith("error")) {
      return
    }

    src = param.src
    shownSrc = param.src
    product = param.product || null

    if (!isOpen) {
      isOpen = true
      document.addEventListener("keydown", onKeydown, true)
      // 一鍵比價面板也貼右邊，同時開會疊在一起
      announceOpen("image_search")
    }
    if (!textLoaded) {
      loadText()
    }

    start()
    await tick()
    // 焦點移進面板：接下來按 Tab 會從面板裡開始，Esc 也收得到
    panelEl?.focus()
  }

  function openHistory(e, item) {
    historyOpener = e.currentTarget
    historyItem = item
    ga("image_search", "history_open", item.nindex)
  }

  function closeHistory() {
    historyItem = null
    historyOpener?.focus()
    historyOpener = null
  }

  function close() {
    isOpen = false
    historyItem = null
    historyOpener = null
    runId++
    document.removeEventListener("keydown", onKeydown, true)
    stopDrag()
  }

  listenPanel("image_search", () => {
    if (isOpen) close()
  })

  // 背景頁量不到尺寸時（少數格式），用頁面上載入的圖來量
  function naturalSize(url) {
    return new Promise(resolve => {
      const img = new Image()
      const timer = setTimeout(() => resolve({ width: 0, height: 0 }), 4000)
      img.onload = () => { clearTimeout(timer); resolve({ width: img.naturalWidth, height: img.naturalHeight }) }
      img.onerror = () => { clearTimeout(timer); resolve({ width: 0, height: 0 }) }
      img.src = url
    })
  }

  async function start() {
    const run = ++runId
    phase = "loading"
    uploaded = null
    size = { width: 0, height: 0 }
    boxes = []
    crop = null
    selected = "all"
    items = []
    total = 0
    sort = "similar"
    current = null
    historyItem = null

    const result = await post("image_search_start", src)
    if (run !== runId) return
    if (!result || !result.key) {
      phase = "error-image"
      ga("image_search", "panel_error", "upload")
      return
    }

    let { width, height } = result
    if (!width || !height) {
      ({ width, height } = await naturalSize(result.url || src))
      if (run !== runId) return
    }
    if (!width || !height) {
      phase = "error-image"
      ga("image_search", "panel_error", "size")
      return
    }

    uploaded = result
    size = { width, height }
    crop = { x: 0, y: 0, w: width, h: height }

    // 這兩件事不擋搜尋：偵測圖裡的物件、拿目前商品的價格（標「更便宜」用）
    post("image_search_boxes", result.url).then(list => {
      if (run !== runId || !Array.isArray(list)) return
      boxes = list
        .map(([x, y, w, h]) => {
          const left = clamp(x, 0, width - 1), top = clamp(y, 0, height - 1)
          return { x: left, y: top, w: clamp(w, 1, width - left), h: clamp(h, 1, height - top) }
        })
        .slice(0, MAX_BOXES)
    })
    if (product) {
      post("get_mlt", product).then(data => {
        if (run === runId) current = data && data.current || null
      })
    }

    search()
  }

  async function search() {
    if (!uploaded || !crop) return
    const run = runId
    const id = ++searchId
    phase = "loading"

    const result = await post("image_search_similar", {
      key: uploaded.key,
      xywh: [crop.x, crop.y, crop.w, crop.h],
      region: uploaded.region,
      exclude: product,
    })
    if (run !== runId || id !== searchId) return

    if (!result) {
      phase = "error-search"
      ga("image_search", "panel_error", "search")
      return
    }

    items = result.list
    total = result.total
    phase = items.length > 0 ? "results" : "empty"
    ga("image_search", "panel_results", items.length > 0 ? "found" : "empty")
  }

  function pickWhole() {
    if (!size.width) return
    selected = "all"
    crop = { x: 0, y: 0, w: size.width, h: size.height }
    search()
  }

  function pickBox(index) {
    selected = index
    crop = { ...boxes[index] }
    search()
  }

  function retry() {
    if (phase === "error-search" && uploaded) {
      search()
    } else {
      start()
    }
  }

  // 圖片在這個網站顯示不出來（CSP、防盜連）時，改用上傳後的那一份
  function onImageError() {
    shownSrc = uploaded && uploaded.url && shownSrc !== uploaded.url ? uploaded.url : ""
  }

  /* ---------- 拖曳調整範圍 ---------- */
  let drag = null

  function startDrag(e, mode) {
    if (!crop || !scale) return
    e.preventDefault()
    e.stopPropagation()
    drag = { mode, x: e.clientX, y: e.clientY, from: { ...crop }, moved: false }
    window.addEventListener("pointermove", moveDrag)
    window.addEventListener("pointerup", endDrag)
    window.addEventListener("pointercancel", endDrag)
  }

  function moveDrag(e) {
    if (!drag) return
    const dx = (e.clientX - drag.x) / scale
    const dy = (e.clientY - drag.y) / scale
    const from = drag.from
    // 框不能小到看不見
    const min = Math.max(8, Math.min(size.width, size.height) * 0.08)

    if (drag.mode === "move") {
      crop = {
        x: clamp(from.x + dx, 0, size.width - from.w),
        y: clamp(from.y + dy, 0, size.height - from.h),
        w: from.w,
        h: from.h,
      }
    } else {
      let left = from.x, top = from.y, right = from.x + from.w, bottom = from.y + from.h
      if (drag.mode.includes("w")) left = clamp(from.x + dx, 0, right - min)
      if (drag.mode.includes("e")) right = clamp(right + dx, left + min, size.width)
      if (drag.mode.includes("n")) top = clamp(from.y + dy, 0, bottom - min)
      if (drag.mode.includes("s")) bottom = clamp(bottom + dy, top + min, size.height)
      crop = { x: left, y: top, w: right - left, h: bottom - top }
    }
    drag.moved = true
  }

  function stopDrag() {
    drag = null
    window.removeEventListener("pointermove", moveDrag)
    window.removeEventListener("pointerup", endDrag)
    window.removeEventListener("pointercancel", endDrag)
  }

  function endDrag() {
    const moved = drag && drag.moved
    stopDrag()
    if (moved) {
      selected = "custom"
      search()
    }
  }
</script>

{#if isOpen}
  <div class="panel" role="dialog" aria-label={text.title} tabindex="-1" bind:this={panelEl}>
    <div class="head">
      {#if logo}<img class="logo" src={logo} alt="">{/if}
      <div class="title">{text.title}</div>
      {#if uploaded}
        <a class="open-link" href={uploaded.moreUrl} target="_blank" rel="noopener">{text.open_on_biggo}</a>
      {/if}
      <button type="button" class="close" aria-label={text.close} title={text.close} onclick={close}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l10 10M14 4L4 14"></path></svg>
      </button>
    </div>

    <div class="body">
      <div class="side">
        <div class="stage">
          <div class="pic" style={scale ? `width:${size.width * scale}px;height:${size.height * scale}px` : ""}>
            {#if shownSrc}
              <img src={shownSrc} alt="" draggable="false" onerror={onImageError}>
            {/if}
            {#if crop && scale}
              <div
                class="crop"
                style="left:{crop.x * scale}px;top:{crop.y * scale}px;width:{crop.w * scale}px;height:{crop.h * scale}px"
                onpointerdown={e => startDrag(e, "move")}
              >
                {#each ["nw", "ne", "sw", "se"] as corner}
                  <span class="handle {corner}" onpointerdown={e => startDrag(e, corner)}></span>
                {/each}
              </div>
            {/if}
          </div>
        </div>

        {#if crop}
          <div class="pick">
            <div class="pick-title">{text.which}</div>
            <div class="hint">{text.drag_hint}</div>
            <div class="chips" role="group" aria-label={text.which}>
              <button type="button" class:on={selected === "all"} aria-pressed={selected === "all"} onclick={pickWhole}>{text.whole}</button>
              {#each boxes as _, index}
                <button type="button" class:on={selected === index} aria-pressed={selected === index} onclick={() => pickBox(index)}>
                  {text.object?.replace("%s", index + 1)}
                </button>
              {/each}
            </div>
          </div>
        {/if}

        {#if current && toPrice(current.price) > 0}
          <div class="current">
            <div class="current-label">{text.current}</div>
            <div class="current-price">{current.symbol}{price(current.price)}</div>
          </div>
        {/if}
      </div>

      <div class="main">
        {#if phase === "loading"}
          <div class="state-loading" role="status">
            <div class="muted">{text.searching}</div>
            <div class="grid" aria-hidden="true">
              {#each Array(6) as _}<div class="skeleton"></div>{/each}
            </div>
          </div>
        {:else if phase === "results"}
          <div class="toolbar">
            <div class="muted">{text.found?.replace("%s", total)}</div>
            <div class="seg" role="group">
              <button type="button" class:on={sort === "similar"} aria-pressed={sort === "similar"} onclick={() => sort = "similar"}>{text.sort_similar}</button>
              <button type="button" class:on={sort === "price"} aria-pressed={sort === "price"} onclick={() => sort = "price"}>{text.sort_price}</button>
            </div>
          </div>
          <div class="scroll">
            <div class="grid">
              {#each sorted as item (item.nindex + "\n" + item.id)}
                <div class="card-wrap">
                <a class="card" href={item.url} target="_blank" rel="noopener" onclick={() => ga("image_search", "result_click", item.nindex)}>
                  <div class="card-img">
                    {#if item.image}
                      <img src={item.image} alt="" loading="lazy" onerror={e => e.currentTarget.style.visibility = "hidden"}>
                    {/if}
                  </div>
                  <div class="card-title">{item.title}</div>
                  <div class="card-price">
                    <span class="amount">{item.symbol}{price(item.price)}</span>
                    {#if isCheaperThanCurrent(item, current)}
                      <span class="cheaper">{text.cheaper}</span>
                    {/if}
                  </div>
                  <div class="card-store">
                    {#if item.store.image}
                      <img src={item.store.image} alt="" onerror={e => e.currentTarget.style.display = "none"}>
                    {/if}
                    <span>{item.store.name}</span>
                  </div>
                </a>
                <!-- 卡片本身是連結，按鈕不能放在連結裡面，所以疊在圖片左下角 -->
                <button type="button" class="history-btn" aria-label={text.history} title={text.history} onclick={e => openHistory(e, item)}>
                  <!-- 跟 BigGo 網站的歷史價格按鈕同一組圖示：上次變動是漲、跌，或持平 -->
                  <svg aria-hidden="true" width="22" height="22" viewBox="0 0 22 22" fill="none">
                    {#if item.trend === "up"}
                      <path fill="#E51045" fill-rule="evenodd" clip-rule="evenodd" d="M14.7942 2.28571C14.8716 2.09887 15.0539 1.97705 15.2561 1.97705H20.5001C20.7762 1.97705 21.0001 2.20091 21.0001 2.47705V7.72095C21.0001 7.92318 20.8783 8.10549 20.6915 8.18289C20.5046 8.26028 20.2896 8.2175 20.1466 8.0745L18.2124 6.14042L8.89481 15.3174C8.51053 15.6959 7.89534 15.7014 7.50432 15.3299L5.27406 13.211L2.55936 15.5408L1.25684 14.0231L4.65686 11.1051C5.04612 10.771 5.62502 10.7857 5.9969 11.139L8.18059 13.2137L16.7982 4.72618L14.9026 2.83061C14.7596 2.68761 14.7168 2.47255 14.7942 2.28571Z"></path>
                      <path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M8 3V2H6V3H4C3.20431 3 2.44126 3.31613 1.87868 3.87871C1.31608 4.44131 1 5.20434 1 6V17C1 17.7957 1.31608 18.5587 1.87868 19.1213C2.44126 19.6839 3.20431 20 4 20H18C18.7957 20 19.5587 19.6839 20.1213 19.1213C20.6839 18.5587 21 17.7957 21 17V12C20.7398 12 20.4841 11.8984 20.2929 11.7071L19 10.4142V17C19 17.2652 18.8947 17.5195 18.7071 17.7071C18.5195 17.8946 18.2652 18 18 18H4C3.73482 18 3.48045 17.8946 3.29289 17.7071C3.10535 17.5195 3 17.2652 3 17V6C3 5.7348 3.10535 5.48047 3.29289 5.29292C3.48045 5.10536 3.73482 5 4 5H6V6H8V5H13.5858L12.2929 3.70711C12.1016 3.51586 12 3.26017 12 3H8Z"></path>
                    {:else if item.trend === "down"}
                      <path fill="#32AA23" fill-rule="evenodd" clip-rule="evenodd" d="M8.19296 7.38306H2V9.38306H7.7832L16.798 18.2618L14.9004 20.1594C14.7574 20.3024 14.7147 20.5175 14.792 20.7043C14.8694 20.8911 15.0518 21.013 15.254 21.013H20.5C20.7761 21.013 21 20.7891 21 20.513V15.267C21 15.0648 20.8782 14.8824 20.6913 14.805C20.5045 14.7277 20.2894 14.7704 20.1464 14.9134L18.2123 16.8476L8.89467 7.67059C8.70759 7.48634 8.45554 7.38306 8.19296 7.38306Z"></path>
                      <path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M8 2V3H14V2H16V3H18C18.7955 3 19.5586 3.31589 20.1213 3.87859C20.684 4.44123 21 5.2044 21 6V11C20.7398 11 20.4841 11.1016 20.2929 11.2929L19 12.5858V6C19 5.73473 18.8946 5.4803 18.7071 5.2928C18.5197 5.10535 18.2653 5 18 5H16V5.999H14V5H8V5.999H6V5H4C3.73466 5 3.48034 5.10535 3.29289 5.2928C3.10539 5.4803 3 5.73473 3 6V17C3 17.2652 3.10535 17.5195 3.29289 17.7071C3.48045 17.8946 3.73482 18 4 18H13.5858L12.2929 19.2929C12.1016 19.4841 12 19.7398 12 20H4C3.20431 20 2.44126 19.6839 1.87868 19.1213C1.31608 18.5587 1 17.7957 1 17V6C1 5.2044 1.31603 4.44123 1.87868 3.87859C2.44137 3.31589 3.20447 3 4 3H6V2H8ZM15.5 18.9142L15.4142 19H15.5V18.9142Z"></path>
                    {:else}
                      <path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M8 3V2H6V3H4C2.34315 3 1 4.34315 1 6V12.021V17C1 18.6569 2.34315 20 4 20H18C19.6569 20 21 18.6569 21 17V6C21 4.34315 19.6569 3 18 3H15.958V2H13.958V3H8ZM3 13.021H12.534C13.0863 13.021 13.534 12.5733 13.534 12.021C13.534 11.4687 13.0863 11.021 12.534 11.021H3V6C3 5.44772 3.44772 5 4 5H6V5.999H8V5H13.958V5.999H15.958V5H18C18.5523 5 19 5.44772 19 6V17C19 17.5523 18.5523 18 18 18H4C3.44772 18 3 17.5523 3 17V13.021Z"></path>
                      <path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M15.0312 12.021C15.0312 11.4687 15.479 11.021 16.0312 11.021H16.2673C16.8195 11.021 17.2673 11.4687 17.2673 12.021C17.2673 12.5733 16.8195 13.021 16.2673 13.021H16.0312C15.479 13.021 15.0312 12.5733 15.0312 12.021Z"></path>
                    {/if}
                  </svg>
                </button>
                </div>
              {/each}
            </div>
            {#if uploaded && total > items.length}
              <a class="see-all" href={uploaded.moreUrl} target="_blank" rel="noopener">{text.see_all?.replace("%s", total)}</a>
            {/if}
            <button type="button" class="report-link" onclick={reportIssue}>{text.report}</button>
          </div>
        {:else if phase === "empty"}
          <div class="state-message">
            <svg aria-hidden="true" width="44" height="44" viewBox="0 0 44 44" fill="none" stroke="#8a9799" stroke-width="2.4" stroke-linecap="round"><circle cx="19" cy="19" r="12"></circle><path d="M28 28l10 10M14 19h10"></path></svg>
            <div class="message-title">{text.empty_title}</div>
            <div class="muted">{text.empty_desc}</div>
            {#if selected !== "all"}
              <button type="button" class="primary" onclick={pickWhole}>{text.try_whole}</button>
            {/if}
            {#if uploaded}
              <a class="secondary" href={uploaded.moreUrl} target="_blank" rel="noopener">{text.open_on_biggo}</a>
            {/if}
            <button type="button" class="report-link" onclick={reportIssue}>{text.report}</button>
          </div>
        {:else}
          <div class="state-message" role="alert">
            <svg aria-hidden="true" width="44" height="44" viewBox="0 0 44 44" fill="none" stroke="#b4541a" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M22 6L40 37H4z"></path><path d="M22 18v9M22 31.5v.5"></path></svg>
            {#if phase === "error-image"}
              <div class="message-title">{text.error_title}</div>
              <div class="muted">{text.error_desc}</div>
            {:else}
              <div class="message-title">{text.fail_title}</div>
            {/if}
            <button type="button" class="primary" onclick={retry}>{text.retry}</button>
          </div>
        {/if}
      </div>
    </div>
    {#if historyItem}
      <PriceHistory bind:this={historyView} item={historyItem} {text} onclose={closeHistory} />
    {/if}
  </div>
{/if}
