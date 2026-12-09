<script module>
  // 上次選的期間：同一頁再開別件商品時沿用。預設跟 BigGo 網站的歷史價格視窗一樣是最近半年
  let rememberedDays = 180
</script>

<script>
  /**
   * 以圖搜尋結果的歷史價格：點卡片圖片左下的按鈕開，蓋在面板上。
   * 版面跟 BigGo 網站的歷史價格視窗一樣：左半是規格和期間的選單、走勢圖、最高最低價，右半是價格變動的明細。
   * 資料由背景頁查（libs/imageSearch.js 的 history），一次拿兩年，切換期間只在這裡篩。
   * 多規格商品（不同顏色、容量…各有各的價格）預設看以圖搜尋對到的那個規格，可以切換，每個規格查一次。
   */
  import { onMount, tick, untrack } from "svelte"
  import { post } from "@/prototype/Sender/content"
  import useImagePath from "../../hook/useImagePath"
  import HistorySelect from "./HistorySelect.svelte"
  import { toPrice } from "../mlt/cheapest"

  // 沒有回覆（內容腳本失效、背景頁卡住）時 post 不會結束：逾時當成失敗，畫面才能顯示錯誤讓使用者重試
  const TIMEOUT_MS = 15000

  /**
   * request 是跟內容腳本要資料的訊息：以圖搜尋是 image_search_history，一鍵比價是 compare_history。
   * 兩邊的內容腳本都只查自己列出來的商品
   * @type {{item: object, text: object, onclose: () => void, request?: string}}
   */
  let { item, text, onclose, request = "image_search_history" } = $props()

  // 「查看商品」的網址：比價面板的搜尋結果是服務回的，跟列表一樣只放行 http(s)；不是就不顯示那顆按鈕
  let viewUrl = $derived.by(() => {
    try {
      const url = new URL(item?.url || "", location.href)
      return item?.url && (url.protocol === "https:" || url.protocol === "http:") ? url.href : ""
    } catch (e) {
      return ""
    }
  })

  const DAY = 86400000
  // 跟 BigGo 網站一樣的四個期間
  const RANGES = [
    { days: 90, key: "history_90d" },
    { days: 180, key: "history_180d" },
    { days: 365, key: "history_1y" },
    { days: 730, key: "history_2y" },
  ]
  // 圖表四周留的空間：上面放最高那條刻度的字，下面放日期
  const PAD = { top: 30, right: 8, bottom: 26, left: 8 }

  // loading｜ready｜error
  let phase = $state("loading")
  let data = $state(null)
  let days = $state(rememberedDays)
  let dialogEl = $state(null)
  let watermark = $state("")
  // 規格：specs 是這件商品的規格清單（不是多規格商品就是空的），spec 是現在看的那個（空字串是整件商品）
  let specs = $state([])
  // 這個元件每開一次視窗就重新建立，item 不會換，所以只取一開始的值
  let spec = $state(untrack(() => item.spec) || "")
  // 已經有圖表、正在換規格：圖表留著，上面蓋一層讀取中
  let switching = $state(false)
  // 查過的規格不用再查
  const loaded = new Map()
  let rangeSelect = $state(null)
  let specSelect = $state(null)
  // 圖表實際的大小（跟著版面變），照這個大小畫，字才不會被縮放
  let plotEl = $state(null)
  let plotW = $state(0)
  let plotH = $state(0)
  // 滑鼠指到的是第幾個點；-1 是沒有
  let hover = $state(-1)
  // 開啟當下的時間；整個視窗都用這個當「現在」
  const now = Date.now()

  const numberFormat = new Intl.NumberFormat("en-US")
  const monthFormat = new Intl.DateTimeFormat(undefined, { month: "short" })
  function money(n) {
    return `${data?.symbol || item.symbol || ""}${numberFormat.format(n)}`
  }

  function pad2(n) {
    return String(n).padStart(2, "0")
  }

  function dateTime(ms) {
    const d = new Date(ms)
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  }

  // 現價：歷史資料有就用它的；沒有的話，看的是搜尋結果那個規格時用結果上的價格。
  // 多規格商品沒拿到規格的價格時，item.price 是整件商品的，不能當成這個規格的，所以用 specPrice
  // 換到別的規格時，用規格清單上那個規格的價格
  let current = $derived(data?.current || (spec === (item.spec || "") && toPrice(item.spec ? item.specPrice : item.price)) || specs.find(s => s.id === spec)?.price || 0)
  // 有價格紀錄可以畫（讀取失敗、這個規格沒有紀錄時是 false）
  let hasChart = $derived(phase === "ready" && data?.points.length > 0)

  /**
   * 這段期間的價格：每個點的價格維持到下一個點，所以期間開始前的最後一點也算（時間拉到期間起點），
   * 最後補一個「現在」的點
   */
  let series = $derived.by(() => {
    const points = data?.points || []
    if (!points.length) return []
    const since = now - days * DAY
    const inRange = points.filter(p => p.x >= since && p.x <= now)
    const before = points.filter(p => p.x < since).pop()
    // 這兩個補上去的點不是真的紀錄：起點記下那個價格實際是什麼時候開始的（at），最後一點標成「現在」，滑過去時才不會顯示不存在的時間
    const list = before ? [{ x: since, y: before.y, at: before.x }, ...inRange] : inRange
    if (!list.length) return []
    if (current > 0) list.push({ x: now, y: current, isNow: true })
    return list
  })

  // 價格有變的紀錄，新的在上面；第一筆跟更早的比
  let changes = $derived.by(() => {
    const points = data?.points || []
    const since = now - days * DAY
    const rows = []
    points.forEach((p, i) => {
      if (p.x < since || p.x > now) return
      const prev = points[i - 1]
      if (prev && prev.y === p.y) return
      rows.push({ x: p.x, y: p.y, diff: prev ? p.y - prev.y : 0 })
    })
    return rows.reverse()
  })

  let high = $derived(series.length ? Math.max(...series.map(p => p.y)) : 0)
  let low = $derived(series.length ? Math.min(...series.map(p => p.y)) : 0)
  // 「現在」那一列跟最近一次紀錄比。最近一次紀錄可能在這段期間之前，所以不能只看清單裡的列
  let currentDiff = $derived.by(() => {
    const last = (data?.points || []).filter(p => p.x <= now).pop()
    return last && current > 0 ? current - last.y : 0
  })

  /** 漂亮的刻度間距（1、2、5 乘上 10 的次方） */
  function niceStep(span, count) {
    const raw = span / count
    const mag = 10 ** Math.floor(Math.log10(raw))
    const unit = raw / mag
    return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * mag
  }

  /**
   * 日期刻度：看圖上實際畫了多長的時間，不是看選的期間（剛上架的商品選兩年也只有幾天的資料）。
   * 超過一個半月標月份，更短的標日期；跨到一年以上時月份會重複，所以加上年份
   * @returns {{x: number, label: string}[]}
   */
  function dateTicks(x0, x1, width) {
    const span = x1 - x0
    const ticks = []
    if (span > 45 * DAY) {
      const withYear = span > 330 * DAY
      const d = new Date(x0)
      d.setDate(1)
      d.setHours(0, 0, 0, 0)
      d.setMonth(d.getMonth() + 1)
      for (; d.getTime() <= x1; d.setMonth(d.getMonth() + 1)) {
        ticks.push({ x: d.getTime(), label: withYear ? `${d.getFullYear()}/${d.getMonth() + 1}` : monthFormat.format(d) })
      }
      return thin(ticks, Math.floor(width / (withYear ? 80 : 40)))
    }
    const d = new Date(x0)
    d.setHours(0, 0, 0, 0)
    d.setDate(d.getDate() + 1)
    for (; d.getTime() <= x1; d.setDate(d.getDate() + 1)) {
      ticks.push({ x: d.getTime(), label: `${d.getMonth() + 1}/${d.getDate()}` })
    }
    // 第一筆紀錄就在今天：沒有跨過任何一天，至少標出今天
    if (!ticks.length) {
      const today = new Date(x1)
      ticks.push({ x: x1, label: `${today.getMonth() + 1}/${today.getDate()}` })
    }
    return thin(ticks, Math.floor(width / 48))
  }

  /** 刻度太多放不下時每隔幾個留一個，最新的那個一定留 */
  function thin(ticks, max) {
    const every = Math.ceil(ticks.length / Math.max(max, 1))
    return every <= 1 ? ticks : ticks.filter((_, i) => (ticks.length - 1 - i) % every === 0)
  }

  let chart = $derived.by(() => {
    if (series.length < 2 || !plotW || !plotH) return null
    const span = high - low
    const step = niceStep(span > 0 ? span : Math.max(high * 0.1, 1), 3)
    const yMin = Math.max(0, Math.floor(low / step) * step - (span > 0 ? 0 : step))
    const yMax = Math.ceil(high / step) * step + (span > 0 ? 0 : step)
    const bottom = plotH - PAD.bottom
    const sy = y => PAD.top + (yMax - y) / Math.max(yMax - yMin, step) * (bottom - PAD.top)
    // 有小數的價格（例如美金）刻度可能是 0.2、0.5：標籤保留到刻度的位數，不能一律四捨五入成整數
    const decimals = step < 1 ? Math.ceil(-Math.log10(step)) : 0
    const yTicks = []
    for (let i = 0; yMin + i * step <= yMax + step / 2; i++) {
      const v = +(yMin + i * step).toFixed(decimals)
      yTicks.push({ y: sy(v), label: money(v) })
    }
    const x0 = series[0].x
    const x1 = now
    const right = plotW - PAD.right
    const sx = x => PAD.left + (x - x0) / Math.max(x1 - x0, 1) * (right - PAD.left)
    const points = series.map(p => ({ ...p, px: sx(p.x), py: sy(p.y) }))

    // 階梯線：價格維持到下一個點才變
    let line = `M${points[0].px},${points[0].py}`
    for (let i = 1; i < points.length; i++) {
      line += `H${points[i].px}V${points[i].py}`
    }
    // 線底下的漸層用一塊有背景的 div 裁成階梯形，不用 SVG 的 url(#id)：這個面板會出現在別人的網站上，
    // 網站有 <base> 時有的瀏覽器會把 url(#id) 當成別的網址而畫不出來
    const corners = [`${points[0].px}px ${bottom}px`, `${points[0].px}px ${points[0].py}px`]
    for (let i = 1; i < points.length; i++) {
      corners.push(`${points[i].px}px ${points[i - 1].py}px`, `${points[i].px}px ${points[i].py}px`)
    }
    corners.push(`${points[points.length - 1].px}px ${bottom}px`)
    const area = `polygon(${corners.join(",")})`

    const xTicks = dateTicks(x0, x1, right - PAD.left).map(t => {
      const px = sx(t.x)
      // 靠邊的字往裡面對齊，不要超出圖表
      return { px, label: t.label, anchor: px < 24 ? "start" : px > plotW - 24 ? "end" : "middle" }
    })
    return { line, area, points, yTicks, xTicks, bottom, right }
  })

  let hovered = $derived(chart && hover >= 0 ? chart.points[hover] || null : null)

  // 指到圖表上：找橫向最近的那個點
  function onPlotMove(e) {
    if (!chart || !plotEl) return
    const px = e.clientX - plotEl.getBoundingClientRect().left
    let best = -1
    let distance = Infinity
    chart.points.forEach((p, i) => {
      const d = Math.abs(p.px - px)
      if (d < distance) {
        distance = d
        best = i
      }
    })
    hover = best
  }

  function selectDays(value) {
    days = rememberedDays = value
    hover = -1
  }

  /**
   * 關掉開著的選單（期間、規格），焦點回到它的按鈕。面板的 Esc 會先呼叫這個：選單開著時只關選單
   * @returns {boolean} 原本有沒有選單開著
   */
  export function closeMenu() {
    return !!(rangeSelect?.close() || specSelect?.close())
  }

  let destroyed = false

  // 每次查詢加一：換規格換得很快時，前一個還沒回來的結果作廢
  let loadId = 0

  /** 讀取 target 這個規格（空字串是整件商品）的歷史價格 */
  async function load(target = spec) {
    const id = ++loadId
    spec = target
    hover = -1
    if (loaded.has(target)) {
      data = loaded.get(target)
      phase = "ready"
      switching = false
      return
    }
    if (data) {
      switching = true
    } else {
      phase = "loading"
      // 讀取失敗後換規格或重試：剛才按的按鈕會跟著那一塊一起消失，先把焦點放回視窗，不然會掉到網頁上
      dialogEl?.focus()
    }
    // 每個 post 的回覆 key 都帶自己的 hash（Bridge.js 的 wrapData），不會收到別件商品的回覆
    const result = await Promise.race([
      post(request, { nindex: item.nindex, id: item.id, spec: target || undefined }),
      new Promise(resolve => setTimeout(() => resolve(null), TIMEOUT_MS)),
    ])
    if (destroyed || id !== loadId) return
    switching = false
    if (!result) {
      // 換規格失敗時規格選單還在，可以重試或選回查過的規格
      data = null
      phase = "error"
      return
    }
    if (result.specs?.length) specs = result.specs
    loaded.set(target, result)
    data = result
    phase = "ready"
  }

  function onKeydown(e) {
    // Esc 由面板處理（它在 document 的 capture 階段先收到，視窗開著時只關視窗）
    // 焦點留在視窗裡
    if (e.key === "Tab" && dialogEl) {
      const focusables = [...dialogEl.querySelectorAll("a[href], button")]
      if (!focusables.length) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = dialogEl.getRootNode().activeElement
      if (e.shiftKey && (active === first || active === dialogEl)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && active === last) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  /**
   * 開在某個規格時，規格清單要另外查整件商品才有。跟那個規格的價格分開查、互不等待：
   * 清單慢或查不到都不影響圖表，只是選單晚一點出現或沒有選單（這時只標出規格名稱）
   */
  async function loadSpecs() {
    const product = await post(request, { nindex: item.nindex, id: item.id })
    if (!destroyed && product?.specs?.length) specs = product.specs
  }

  onMount(() => {
    load()
    if (spec) loadSpecs()
    useImagePath("images/pricehistory_watermark.png").then(url => { if (!destroyed) watermark = url })
    tick().then(() => dialogEl?.focus())
    return () => { destroyed = true }
  })
</script>

{#snippet message()}
  {#if phase === "error"}
    <div class="history-message" role="alert">
      <div>{text.history_error}</div>
      <button type="button" class="history-retry" onclick={() => load()}>{text.retry}</button>
    </div>
  {:else}
    <div class="history-message muted">{text.history_empty}</div>
  {/if}
{/snippet}

{#snippet diffCell(diff)}
  <span class="diff {diff > 0 ? 'up' : diff < 0 ? 'down' : ''}">
    {#if diff > 0}
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 10.5L12 3m0 0l7.5 7.5M12 3v18"></path></svg>
      <span class="sr-only">↑</span>{numberFormat.format(diff)}
    {:else if diff < 0}
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M19.5 13.5L12 21m0 0l-7.5-7.5M12 21V3"></path></svg>
      <span class="sr-only">↓</span>{numberFormat.format(-diff)}
    {:else}
      <span class="no-arrow"></span>—
    {/if}
  </span>
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="history-backdrop" onclick={e => { if (e.target === e.currentTarget) onclose() }}>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="history"
    role="dialog"
    aria-modal="true"
    aria-label={text.history}
    tabindex="-1"
    bind:this={dialogEl}
    onkeydown={onKeydown}
  >
    <div class="history-head">
      {#if item.store.image}
        <img class="history-store" src={item.store.image} alt="" onerror={e => e.currentTarget.style.display = "none"}>
      {/if}
      {#if item.store.name}<span class="history-store-name">{item.store.name}</span>{/if}
      <span class="history-title" title={item.title}>{item.title}</span>
      <!-- 跟面板右上角同一個關閉圖示 -->
      <button type="button" class="history-close" aria-label={text.close} title={text.close} onclick={onclose}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l10 10M14 4L4 14"></path></svg>
      </button>
    </div>

    <div class="history-body">
      {#if phase === "loading"}
        <div class="history-message muted" role="status">{text.history_loading}</div>
      {:else if !hasChart && specs.length < 2}
        {@render message()}
      {:else}
        <!-- 有規格可以選的時候，讀取失敗或這個規格沒有紀錄也要留著規格選單，才能換到別的規格 -->
        <div class="history-chart" class:solo={!hasChart}>
          <div class="history-filter">
            <!-- 規格有兩個以上才有得選 -->
            {#if specs.length > 1}
              <HistorySelect
                bind:this={specSelect}
                kind="box"
                label={text.history_spec}
                placeholder={(item.spec && item.specName) || text.history_spec}
                options={specs.map(s => ({ value: s.id, label: s.name || s.id, note: s.price > 0 ? money(s.price) : "" }))}
                value={spec}
                onselect={load}
              />
            {:else if item.spec && item.specName}
              <!-- 規格清單沒拿到（或只有一個）：至少標出這是哪個規格的價格 -->
              <span class="spec-name" title={item.specName}>{item.specName}</span>
            {/if}
            {#if hasChart}
              <HistorySelect
                bind:this={rangeSelect}
                label={text.history_range}
                options={RANGES.map(r => ({ value: r.days, label: text[r.key] }))}
                value={days}
                onselect={selectDays}
              />
            {/if}
          </div>

          {#if !hasChart}
            {@render message()}
          {:else}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="history-plot"
              bind:this={plotEl}
              bind:clientWidth={plotW}
              bind:clientHeight={plotH}
              onpointermove={onPlotMove}
              onpointerdown={onPlotMove}
              onpointerleave={() => hover = -1}
            >
              {#if chart}
                {#if watermark}<img class="watermark" src={watermark} alt="">{/if}
                <div class="area" style="height:{chart.bottom}px;clip-path:{chart.area}"></div>
                <svg width={plotW} height={plotH} role="img" aria-label={text.history}>
                  {#each chart.yTicks as t}
                    <line class="grid-line" x1="0" x2={plotW} y1={t.y} y2={t.y}></line>
                  {/each}
                  {#if hovered}
                    <line class="hover-line" x1={hovered.px} x2={hovered.px} y1={PAD.top - 20} y2={chart.bottom}></line>
                  {/if}
                  <path class="line" d={chart.line}></path>
                  <!-- 價格刻度畫在圖表裡面、格線上方，圖才能用到整個寬度 -->
                  {#each chart.yTicks as t}
                    <text class="axis" x="10" y={t.y - 6}>{t.label}</text>
                  {/each}
                  {#each chart.xTicks as t}
                    <line class="tick" x1={t.px} x2={t.px} y1={chart.bottom} y2={chart.bottom + 5}></line>
                    <text class="axis" x={t.px} y={plotH - 6} text-anchor={t.anchor}>{t.label}</text>
                  {/each}
                  {#if hovered}
                    <circle class="hover-halo" cx={hovered.px} cy={hovered.py} r="12.5"></circle>
                    <circle class="hover-dot" cx={hovered.px} cy={hovered.py} r="5"></circle>
                  {/if}
                </svg>
                {#if hovered}
                  <!-- 點在左半邊時提示放右邊，反過來放左邊，才不會超出圖表 -->
                  <div
                    class="tip {hovered.px < plotW / 2 ? 'at-right' : 'at-left'}"
                    style="left:{hovered.px}px;top:{Math.min(Math.max(hovered.py, 28), plotH - 28)}px"
                  >
                    <div class="tip-price">{money(hovered.y)}</div>
                    <div class="tip-date">{hovered.isNow ? text.history_now : dateTime(hovered.at ?? hovered.x)}</div>
                  </div>
                {/if}
              {:else if series.length < 2}
                <div class="history-message muted">{text.history_no_change}</div>
              {/if}
            </div>

            <div class="history-stats">
              <div class="stat">
                <div class="stat-label">{text.history_high}</div>
                <div class="stat-value up">{money(high)}</div>
              </div>
              <div class="stat-separator"></div>
              <div class="stat">
                <div class="stat-label">{text.history_low}</div>
                <div class="stat-value down">{money(low)}</div>
              </div>
            </div>
          {/if}
        </div>

        {#if hasChart}
          <ol class="history-list">
            {#if current > 0}
              <li>
                <span class="when">{text.history_now}</span>
                <span class="price">{money(current)}</span>
                {@render diffCell(currentDiff)}
              </li>
            {/if}
            {#each changes as row}
              <li>
                <span class="when">{dateTime(row.x)}</span>
                <span class="price">{money(row.y)}</span>
                {@render diffCell(row.diff)}
              </li>
            {/each}
          </ol>
        {/if}
        {#if switching}
          <div class="history-mask" role="status" aria-label={text.history_loading}><span class="spinner"></span></div>
        {/if}
      {/if}
    </div>

    <div class="history-foot">
      {#if viewUrl}<a class="primary" href={viewUrl} target="_blank" rel="noopener">{text.history_view}</a>{/if}
      <button type="button" class="secondary" onclick={onclose}>{text.close}</button>
    </div>
  </div>
</div>
