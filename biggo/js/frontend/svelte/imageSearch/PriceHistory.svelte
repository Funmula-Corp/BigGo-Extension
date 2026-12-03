<script module>
  import { post } from "@/prototype/Sender/content"

  const TIMEOUT_MS = 15000
  let queue = Promise.resolve()

  /**
   * 跟內容腳本要一件商品的歷史價格。
   * 同一種訊息同時只能有一個在等回覆（Sender/browser.js 的 post 用 `${type}_reply` 當 key，後來的會蓋掉前面的），
   * 所以一個接一個送：例如讀取中關掉視窗、馬上開另一件，不能拿到前一件的回覆。
   * 沒有回覆（內容腳本失效、背景頁卡住）時逾時回 null，畫面才能顯示錯誤讓使用者重試
   */
  function requestHistory(nindex, id) {
    const run = queue.then(() => Promise.race([
      post("image_search_history", { nindex, id }),
      new Promise(resolve => setTimeout(() => resolve(null), TIMEOUT_MS)),
    ]))
    queue = run.catch(() => null)
    return run
  }
</script>

<script>
  /**
   * 以圖搜尋結果的歷史價格：點卡片圖片左下的按鈕開，蓋在面板上。
   * 資料由背景頁查（libs/imageSearch.js 的 history），一次拿兩年，切換期間只在這裡篩。
   */
  import { onMount, tick } from "svelte"
  import { toPrice } from "../mlt/cheapest"

  /** @type {{item: object, text: object, onclose: () => void}} */
  let { item, text, onclose } = $props()

  const DAY = 86400000
  const RANGES = [
    { days: 30, key: "history_1m" },
    { days: 90, key: "history_3m" },
    { days: 180, key: "history_6m" },
    { days: 365, key: "history_1y" },
    { days: 730, key: "history_2y" },
  ]
  // 圖表的座標（viewBox），實際大小跟著版面縮放
  const W = 360
  const H = 180
  // 左邊留給價格刻度，寬度看標籤多長再算
  const PAD = { top: 10, right: 8, bottom: 24 }

  // loading｜ready｜error
  let phase = $state("loading")
  let data = $state(null)
  let days = $state(730)
  let dialogEl = $state(null)
  // 開啟當下的時間；整個視窗都用這個當「現在」
  const now = Date.now()

  const numberFormat = new Intl.NumberFormat("en-US")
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

  function axisDate(ms) {
    const d = new Date(ms)
    return days > 365 ? `${d.getFullYear()}/${d.getMonth() + 1}` : `${d.getMonth() + 1}/${d.getDate()}`
  }

  // 現價：歷史資料有就用它的，沒有就用搜尋結果上的
  let current = $derived(data?.current || toPrice(item.price) || 0)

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
    const list = before ? [{ x: since, y: before.y }, ...inRange] : inRange
    if (!list.length) return []
    if (current > 0) list.push({ x: now, y: current })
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
  // 「現在」那一列跟最近一次紀錄比
  let currentDiff = $derived(changes.length && current > 0 ? current - changes[0].y : 0)

  /** 漂亮的刻度間距（1、2、5 乘上 10 的次方） */
  function niceStep(span, count) {
    const raw = span / count
    const mag = 10 ** Math.floor(Math.log10(raw))
    const unit = raw / mag
    return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * mag
  }

  let chart = $derived.by(() => {
    if (series.length < 2) return null
    const span = high - low
    const step = niceStep(span > 0 ? span : Math.max(high * 0.1, 1), 3)
    const yMin = Math.max(0, Math.floor(low / step) * step - (span > 0 ? 0 : step))
    const yMax = Math.ceil(high / step) * step + (span > 0 ? 0 : step)
    const sy = y => PAD.top + (yMax - y) / Math.max(yMax - yMin, step) * (H - PAD.top - PAD.bottom)
    // 有小數的價格（例如美金）刻度可能是 0.2、0.5：標籤保留到刻度的位數，不能一律四捨五入成整數
    const decimals = step < 1 ? Math.ceil(-Math.log10(step)) : 0
    const yTicks = []
    for (let i = 0; yMin + i * step <= yMax + step / 2; i++) {
      const v = +(yMin + i * step).toFixed(decimals)
      yTicks.push({ y: sy(v), label: money(v) })
    }
    // 11px 的數字大約 6.5px 寬
    const left = Math.max(...yTicks.map(t => t.label.length)) * 6.5 + 10
    const x0 = series[0].x
    const x1 = now
    const sx = x => left + (x - x0) / Math.max(x1 - x0, 1) * (W - left - PAD.right)

    // 階梯線：價格維持到下一個點才變
    let line = `M${sx(series[0].x)},${sy(series[0].y)}`
    for (let i = 1; i < series.length; i++) {
      line += `H${sx(series[i].x)}V${sy(series[i].y)}`
    }
    const bottom = H - PAD.bottom
    const area = `${line}V${bottom}H${sx(series[0].x)}Z`

    const xTicks = [0, 1, 2, 3].map(i => {
      const x = x0 + (x1 - x0) * i / 3
      return { x: sx(x), label: axisDate(x), anchor: i === 0 ? "start" : i === 3 ? "end" : "middle" }
    })
    return { line, area, yTicks, xTicks, bottom, left }
  })

  let destroyed = false

  async function load() {
    phase = "loading"
    const result = await requestHistory(item.nindex, item.id)
    if (destroyed) return
    // 逾時之後才到的舊回覆可能被下一個請求收到：不是這一件的就當成失敗，讓使用者重試
    if (!result || result.key !== `${item.nindex}-${item.id}`) {
      phase = "error"
      return
    }
    data = result
    phase = "ready"
  }

  function onKeydown(e) {
    // Esc 由面板處理（它在 document 的 capture 階段先收到，視窗開著時只關視窗）
    // 焦點留在視窗裡
    if (e.key === "Tab" && dialogEl) {
      const focusables = [...dialogEl.querySelectorAll("a[href], button, select")]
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

  onMount(() => {
    load()
    tick().then(() => dialogEl?.focus())
    return () => { destroyed = true }
  })
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="history-backdrop" onclick={e => { if (e.target === e.currentTarget) onclose() }}>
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
    </div>

    <div class="history-body">
      {#if phase === "loading"}
        <div class="history-message muted" role="status">{text.history_loading}</div>
      {:else if phase === "error"}
        <div class="history-message" role="alert">
          <div>{text.history_error}</div>
          <button type="button" class="history-retry" onclick={load}>{text.retry}</button>
        </div>
      {:else if !data.points.length}
        <div class="history-message muted">{text.history_empty}</div>
      {:else}
        <div class="history-chart">
          <div class="history-range">
            <select aria-label={text.history_range} bind:value={days}>
              {#each RANGES as range}
                <option value={range.days}>{text[range.key]}</option>
              {/each}
            </select>
          </div>
          {#if chart}
            <svg viewBox="0 0 {W} {H}" role="img" aria-label={text.history}>
              {#each chart.yTicks as t}
                <line class="grid-line" x1={chart.left} x2={W - PAD.right} y1={t.y} y2={t.y}></line>
                <text class="axis" x={chart.left - 6} y={t.y + 4} text-anchor="end">{t.label}</text>
              {/each}
              {#each chart.xTicks as t}
                <text class="axis" x={t.x} y={H - 6} text-anchor={t.anchor}>{t.label}</text>
              {/each}
              <path class="area" d={chart.area}></path>
              <path class="line" d={chart.line}></path>
            </svg>
          {:else}
            <div class="history-message muted">{text.history_no_change}</div>
          {/if}
          <div class="history-stats">
            <div>
              <div class="stat-label">{text.history_high}</div>
              <div class="stat-value up">{money(high)}</div>
            </div>
            <div>
              <div class="stat-label">{text.history_low}</div>
              <div class="stat-value down">{money(low)}</div>
            </div>
          </div>
        </div>

        <ol class="history-list">
          {#if current > 0}
            <li>
              <span class="when">{text.history_now}</span>
              <span class="price">{money(current)}</span>
              <span class="diff {currentDiff > 0 ? 'up' : currentDiff < 0 ? 'down' : ''}">
                {#if currentDiff > 0}↑ {numberFormat.format(currentDiff)}{:else if currentDiff < 0}↓ {numberFormat.format(-currentDiff)}{:else}—{/if}
              </span>
            </li>
          {/if}
          {#each changes as row}
            <li>
              <span class="when">{dateTime(row.x)}</span>
              <span class="price">{money(row.y)}</span>
              <span class="diff {row.diff > 0 ? 'up' : row.diff < 0 ? 'down' : ''}">
                {#if row.diff > 0}↑ {numberFormat.format(row.diff)}{:else if row.diff < 0}↓ {numberFormat.format(-row.diff)}{:else}—{/if}
              </span>
            </li>
          {/each}
        </ol>
      {/if}
    </div>

    <div class="history-foot">
      <a class="primary" href={item.url} target="_blank" rel="noopener">{text.history_view}</a>
      <button type="button" class="secondary" onclick={onclose}>{text.close}</button>
    </div>
  </div>
</div>
