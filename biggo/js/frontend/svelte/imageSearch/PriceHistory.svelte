<script module>
  // 上次選的期間：同一頁再開別件商品時沿用。預設跟 BigGo 網站的歷史價格視窗一樣是最近半年
  let rememberedDays = 180
</script>

<script>
  /**
   * 以圖搜尋、一鍵比價結果的歷史價格：點卡片圖片左下的按鈕開，蓋在面板上。
   * 外框（商店、標題、查看商品、關閉）在這裡畫；中間那塊（規格、期間、走勢圖、最高最低價、價格變動明細）
   * 嵌 extension.biggo.com 的 /price_history/panel。歷史價格的 API 要在網頁裡解題，查價、畫圖都在那一頁。
   * iframe 的網址跟內容腳本要（content/historyPanel.js），這裡不自己組；嵌的是外掛的中轉頁，由它嵌遠端頁面（避開商品頁的 CSP）。
   */
  import { onMount, tick } from "svelte"
  import { post } from "@/prototype/Sender/content"
  import { ga, shortcutTitle } from "../../util"
  import { toPrice } from "../mlt/cheapest"

  // 沒有回覆（內容腳本失效）時 post 不會結束：逾時當成失敗，畫面才能顯示錯誤讓使用者重試
  const TIMEOUT_MS = 15000
  // 面板頁面認得的期間（content/historyPanel.js 的 PANEL_DAYS）
  const DAYS = [90, 180, 365, 730]

  /**
   * request 是跟內容腳本要網址的訊息：以圖搜尋是 image_search_history_url，一鍵比價是 compare_history_url。
   * 兩邊的內容腳本都只給自己列出來的商品
   * event 是 GA 的事件名稱，分是從哪個面板開的
   * @type {{item: object, text: object, onclose: () => void, request?: string, event?: string}}
   */
  let { item, text, onclose, request = "image_search_history_url", event = "image_search" } = $props()

  // 「查看商品」的網址：比價面板的搜尋結果是服務回的，跟列表一樣只放行 http(s)；不是就不顯示那顆按鈕
  let viewUrl = $derived.by(() => {
    try {
      const url = new URL(item?.url || "", location.href)
      return item?.url && (url.protocol === "https:" || url.protocol === "http:") ? url.href : ""
    } catch (e) {
      return ""
    }
  })

  // loading｜ready｜error
  let phase = $state("loading")
  let src = $state("")
  let dialogEl = $state(null)
  let frameEl = $state(null)
  let destroyed = false

  /** 跟內容腳本要面板的網址 */
  async function load() {
    phase = "loading"
    // 按「重試」時那顆按鈕會被拿掉：先把焦點放回視窗，不然會掉到網頁上
    dialogEl?.focus()
    // 面板查不到紀錄時拿來當現價：看的是規格時用規格的價格（整件商品的價格不能當成那個規格的）
    const price = toPrice(item.spec ? item.specPrice : item.price) || 0
    const url = await Promise.race([
      post(request, { nindex: item.nindex, id: item.id, spec: item.spec || undefined, days: rememberedDays, price, currency: item.symbol || "" }),
      new Promise(resolve => setTimeout(() => resolve(null), TIMEOUT_MS)),
    ])
    if (destroyed) return
    if (typeof url !== "string" || !url) {
      phase = "error"
      ga(event, "history_error", item.nindex)
      dialogEl?.focus()
      return
    }
    src = url
    phase = "ready"
  }

  /**
   * 面板頁面送來的訊息（{source: "_biggo_", type, msg}）：close 是在 iframe 裡按了 Esc（焦點在 iframe 裡時面板收不到鍵盤事件），
   * set-days 是換了期間。只收自己這個 iframe 送的（中轉頁轉送的，來源一樣是這個 iframe 的視窗）
   */
  function onMessage(e) {
    if (!frameEl || e.source !== frameEl.contentWindow) return
    const data = e.data
    if (!data || typeof data !== "object" || data.source !== "_biggo_") return
    if (data.type === "close") {
      onclose()
    } else if (data.type === "set-days" && DAYS.includes(+data.msg)) {
      if (rememberedDays !== +data.msg) ga(event, "history_days", String(+data.msg))
      rememberedDays = +data.msg
    }
  }

  /**
   * 面板的 Esc 會先呼叫這個：選單開著時只關選單。選單都在 iframe 裡，由那一頁自己處理，所以這裡沒有東西要關
   * @returns {boolean} 原本有沒有選單開著
   */
  export function closeMenu() {
    return false
  }

  function onKeydown(e) {
    // Esc 由面板處理（它在 document 的 capture 階段先收到，視窗開著時只關視窗）
    // 焦點留在視窗裡：iframe 也算一站，Tab 進去之後由那一頁自己處理
    if (e.key === "Tab" && dialogEl) {
      const focusables = [...dialogEl.querySelectorAll("a[href], button, iframe")]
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
    window.addEventListener("message", onMessage)
    load()
    tick().then(() => dialogEl?.focus())
    return () => {
      destroyed = true
      window.removeEventListener("message", onMessage)
    }
  })
</script>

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
      <button type="button" class="history-close" aria-label={text.close} aria-keyshortcuts="Escape" title={shortcutTitle(text.close, text.key_esc)} onclick={onclose}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l10 10M14 4L4 14"></path></svg>
      </button>
    </div>
    <div class="history-body" class:framed={phase === "ready"}>
      {#if phase === "loading"}
        <div class="history-message muted" role="status">{text.history_loading}</div>
      {:else if phase === "error"}
        <div class="history-message" role="alert">
          <div>{text.history_error}</div>
          <button type="button" class="history-retry" onclick={() => load()}>{text.retry}</button>
        </div>
      {:else}
        <iframe class="history-frame" bind:this={frameEl} {src} title={text.history}></iframe>
      {/if}
    </div>
    <div class="history-foot">
      {#if viewUrl}<a class="primary" href={viewUrl} target="_blank" rel="noopener" onclick={() => ga(event, "history_view", item.nindex)}>{text.history_view}</a>{/if}
      <button type="button" class="secondary" aria-keyshortcuts="Escape" title={shortcutTitle(text.close, text.key_esc)} onclick={onclose}>{text.close}</button>
    </div>
  </div>
</div>
