<script>
  /**
   * 歷史價格視窗裡的下拉選單（期間、規格），樣子跟 BigGo 網站的一樣：一顆按鈕，點了往下開選單，目前選的打勾。
   * Esc 由面板統一處理（它在 document 的 capture 階段先收到），所以這裡不接 Esc，只提供 close() 給外面呼叫。
   */
  import { tick } from "svelte"

  /**
   * @type {{
   *   options: {value: any, label: string, note?: string}[],
   *   value: any,
   *   label: string,
   *   placeholder?: string,
   *   kind?: "chip"|"box",
   *   onselect: (value: any) => void,
   *   onopen?: () => Promise<void>|void,
   *   display?: string,
   * }}
   * label 是給螢幕報讀的名稱；placeholder 是目前的值不在選項裡時按鈕上顯示的字；
   * kind 是外觀：chip 是期間用的小按鈕（選單靠右），box 是規格用的有框按鈕（選單靠左、可以捲）；
   * onopen 在打開選單之前呼叫，選項要用到才查的話在這裡查（一鍵比價搜尋結果的規格選單），查完還是沒有選項就不打開；
   * display 是按鈕上固定顯示的字（例如規格名稱加價格），沒給就顯示選中的選項
   */
  let { options, value, label, placeholder = "", kind = "chip", onselect, onopen, display = "" } = $props()

  let open = $state(false)
  let loading = $state(false)
  let rootEl = $state(null)
  let buttonEl = $state(null)

  let shown = $derived(display || options.find(o => o.value === value)?.label || placeholder)

  function items() {
    return [...rootEl?.querySelectorAll("[role=menuitemradio]") || []]
  }

  async function show() {
    if (onopen) {
      if (loading) return
      loading = true
      try {
        await onopen()
      } finally {
        loading = false
      }
      await tick()
      if (!options.length) return
    }
    open = true
    await tick()
    const list = items()
    ;(list.find(el => el.getAttribute("aria-checked") === "true") || list[0])?.focus()
  }

  /**
   * 收起選單，焦點回到按鈕
   * @returns {boolean} 選單原本有沒有開著
   */
  export function close() {
    if (!open) return false
    open = false
    buttonEl?.focus()
    return true
  }

  function choose(next) {
    close()
    if (next !== value) onselect(next)
  }

  function onMenuKeydown(e) {
    const list = items()
    const index = list.indexOf(rootEl.getRootNode().activeElement)
    let next = -1
    if (e.key === "ArrowDown") next = (index + 1) % list.length
    else if (e.key === "ArrowUp") next = (index - 1 + list.length) % list.length
    else if (e.key === "Home") next = 0
    else if (e.key === "End") next = list.length - 1
    if (next >= 0) {
      e.preventDefault()
      list[next].focus()
    }
  }

  // 焦點離開選單（按 Tab、點別的地方）就收起來，這時不把焦點搶回按鈕。
  // 切到別的視窗也會收到 focusout，但那不算離開：收起來的話拿著焦點的選項會被移除，回來時焦點就掉到網頁上了
  function onFocusout(e) {
    if (open && document.hasFocus() && !rootEl.contains(e.relatedTarget)) {
      open = false
    }
  }
</script>

<div class="select {kind}" bind:this={rootEl} onfocusout={onFocusout}>
  <!-- 按下按鈕時也不要讓焦點先動：選單開著時焦點在選項上，Safari 點按鈕不給焦點，會先觸發 focusout 收起選單、click 又把它打開 -->
  <button
    type="button"
    class="select-btn"
    aria-haspopup="menu"
    aria-expanded={open}
    aria-busy={loading}
    aria-label="{label} {shown}"
    title={kind === "box" ? shown : undefined}
    bind:this={buttonEl}
    onmousedown={e => e.preventDefault()}
    onclick={() => open ? close() : show()}
    onkeydown={e => { if (e.key === "ArrowDown" && !open) { e.preventDefault(); show() } }}
  >
    <span class="select-label">{shown}</span>
    <svg class="chevron" class:open aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19.5 8.25l-7.5 7.5-7.5-7.5"></path></svg>
  </button>
  {#if open}
    <!-- 按下選項時不要讓焦點先跑掉（Safari 點按鈕不會給焦點，選單會在 click 之前就被收起來）。
         選項用方向鍵移動、不吃 Tab，所以按 Tab 會直接離開選單 -->
    <div class="select-menu" role="menu" tabindex="-1" aria-label={label} onkeydown={onMenuKeydown} onmousedown={e => e.preventDefault()}>
      {#each options as option}
        <button type="button" role="menuitemradio" tabindex="-1" aria-checked={option.value === value} onclick={() => choose(option.value)}>
          <span class="option-label">{option.label}</span>
          {#if option.note}<span class="option-note">{option.note}</span>{/if}
          {#if kind === "chip" && option.value === value}
            <svg class="check" aria-hidden="true" width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4.67 10.424l4.374 4.748 8.478-7.678"></path></svg>
          {/if}
        </button>
      {/each}
    </div>
  {/if}
</div>
