<script>
  /**
   * 以圖搜尋的結果面板：從右側滑出，左邊是那張圖（可以調整要找的範圍），右邊是結果。
   * 上傳、偵測物件、找相似商品都由背景頁做（libs/imageSearch.js），這裡只管畫面。
   */
  import { tick } from "svelte"
  import { post, send } from "@/prototype/Sender/content"
  import { ga, shortcutTitle } from "../../util"
  import useI18n from "../../hook/useI18n"
  import useImagePath from "../../hook/useImagePath"
  import { isCheaperThanCurrent, toPrice } from "../mlt/cheapest"
  import { announceOpen, listenPanel } from "../../panelBus"
  import PriceHistory from "./PriceHistory.svelte"
  import HistoryIcon from "./HistoryIcon.svelte"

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
  // 這張圖記過結果了沒：panel_results 每張圖只記一次（才能跟開啟次數比），之後換範圍的記 range_results
  let resultsSent = false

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
      title: ["imgs_title"], open_on_biggo: ["imgs_open_on_biggo"], close: ["close"], key_esc: ["key_esc"],
      which: ["imgs_which"], drag_hint: ["imgs_drag_hint"], whole: ["imgs_whole"], object: ["imgs_object", ["%s"]],
      current: ["imgs_current"], searching: ["imgs_searching"], found: ["imgs_found", ["%s"]],
      sort_similar: ["imgs_sort_similar"], sort_price: ["imgs_sort_price"], cheaper: ["mlt_cheaper"],
      empty_title: ["imgs_empty_title"], empty_desc: ["imgs_empty_desc"], try_whole: ["imgs_try_whole"],
      error_title: ["imgs_error_title"], error_desc: ["imgs_error_desc"], fail_title: ["imgs_fail_title"],
      retry: ["imgs_retry"], see_all: ["imgs_see_all", ["%s"]], report: ["imgs_report"],
      history: ["imgs_history"], history_loading: ["imgs_history_loading"], history_error: ["imgs_history_error"],
      history_view: ["imgs_history_view"],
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
        closeByUser()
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

  // 使用者自己關的（關閉鈕、Esc）。別的面板打開時自動讓位的不記。label 是關的時候看到什麼，loading 就是沒等到結果
  function closeByUser() {
    ga("image_search", "close", phase)
    close()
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
    resultsSent = false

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
      ga("image_search", resultsSent ? "range_error" : "panel_error", "search")
      return
    }

    items = result.list
    total = result.total
    phase = items.length > 0 ? "results" : "empty"
    ga("image_search", resultsSent ? "range_results" : "panel_results", items.length > 0 ? "found" : "empty")
    resultsSent = true
  }

  function pickWhole() {
    if (!size.width) return
    selected = "all"
    crop = { x: 0, y: 0, w: size.width, h: size.height }
    ga("image_search", "range", "whole")
    search()
  }

  function pickBox(index) {
    selected = index
    crop = { ...boxes[index] }
    ga("image_search", "range", "object")
    search()
  }

  function setSort(value) {
    if (sort === value) return
    sort = value
    ga("image_search", "sort", value)
  }

  function retry() {
    ga("image_search", "retry", phase)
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
      ga("image_search", "range", "custom")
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
        <a class="open-link" href={uploaded.moreUrl} target="_blank" rel="noopener" onclick={() => ga("image_search", "open_biggo", "head")}>{text.open_on_biggo}</a>
      {/if}
      <button type="button" class="close" aria-label={text.close} aria-keyshortcuts="Escape" title={shortcutTitle(text.close, text.key_esc)} onclick={closeByUser}>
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
              <button type="button" class:on={sort === "similar"} aria-pressed={sort === "similar"} onclick={() => setSort("similar")}>{text.sort_similar}</button>
              <button type="button" class:on={sort === "price"} aria-pressed={sort === "price"} onclick={() => setSort("price")}>{text.sort_price}</button>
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
                  <HistoryIcon trend={item.trend} />
                </button>
                </div>
              {/each}
            </div>
            {#if uploaded && total > items.length}
              <a class="see-all" href={uploaded.moreUrl} target="_blank" rel="noopener" onclick={() => ga("image_search", "open_biggo", "see_all")}>{text.see_all?.replace("%s", total)}</a>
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
              <a class="secondary" href={uploaded.moreUrl} target="_blank" rel="noopener" onclick={() => ga("image_search", "open_biggo", "empty")}>{text.open_on_biggo}</a>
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
