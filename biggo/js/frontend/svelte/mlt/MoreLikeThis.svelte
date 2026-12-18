<script>
  import { isSupportedNindex } from "@shared/regionDomain"
  import { getNindexRegion, chunk, isSafari as checkIsSafari } from "@/util.shared"
  import { send, post } from "@/prototype/Sender/content"
  import { ga } from "../../util"
  import { MLT_FOLD_CLOSE } from "@shared/status"
  import { getFilePath } from "../../util"
  import useTranslate from "./useTranslate"
  import Item from "./Item.svelte"
  import { SHOW_SAME_BADGE, itemKey, pickCheapestKey, promoteCheaperSame, countsAsCheaper } from "./cheapest"
  import { onMount, tick } from "svelte"

  let { nindex, id } = $props()

  let region = $state("us")
  let isClose = $state(false)
  let mlt = $state([])
  let current = $state(null)
  let page = $state(1)
  let pageItemCount = 5
  let lock = $state(false)
  // 跟後端要資料失敗（網路、伺服器錯誤）。跟「真的沒有類似商品」分開，失敗時點一下可以重試
  let loadError = $state(false)
  let loading = $state(false)
  let show = $state(false)
  let cheapestImg = $state("https://extension.biggo.com/images/extension/ic_cheapest_en@2x.png")
  let scrolling = $state(false)
  let scrollDirection = $state("none")
  // 翻頁動畫期間不接受下一次翻頁。原本 0.5 秒，連翻幾頁會覺得卡；跟 mlt.css 的 transition 一起改
  let scrollAnimationTime = 330
  let formatter = $state(null)
  let translate = $state({ text: {}, img: [] })
  let isShowReview = $state(false)
  let isSafariFlag = $state(false)
  let isSafariHover = $state(false)
  // 「⋯」選單，以及選了「在這個網站不要顯示」之後那一行可以復原的提示
  let menuOpen = $state(false)
  let hiddenNotice = $state(false)
  let siteName = $state("")
  let hiddenTimer = null
  const HIDDEN_NOTICE_MS = 8000
  // 等後端回應的上限。post() 本身不會逾時：背景頁的請求 10 分鐘才放棄，擴充功能更新後訊息也可能
  // 永遠沒有回應，以圖搜尋面板同時打 get_mlt 還會蓋掉這邊的回應 callback。超過就當成失敗，讓使用者重試
  const LOAD_TIMEOUT_MS = 15000

  let group = $derived(chunk(mlt, pageItemCount))
  let totalPage = $derived(Math.ceil(mlt.length / pageItemCount) || 1)
  // 哪一筆貼「最低價」圖示。目前關閉（SHOW_SAME_BADGE，原因見 ./cheapest.js），所以永遠是 null
  let cheapestKey = $derived(SHOW_SAME_BADGE ? pickCheapestKey(mlt, current) : null)
  // 收合時的提示，不用等滑鼠移上去就顯示：還在載入、失敗、沒結果時要說清楚，不然會以為外掛壞了。
  // 有類似商品時不顯示（不列總筆數、更便宜的筆數），只留按鈕
  let tipText = $derived.by(() => {
    const t = translate.text || {}
    if (loading) return t.mlt_loading || ""
    if (loadError) return t.mlt_load_failed || ""
    if (mlt.length > 0) return ""
    return t.no_mlt_result || ""
  })
  // 收合按鈕給螢幕閱讀器念的說明：跟畫面上的提示同一句
  let triggerLabel = $derived(tipText ? `BigGo ${tipText}` : "BigGo")

  let turnPageItem = $derived.by(() => {
    if (scrollDirection === "right") {
      return [
        ...group[page - 1],
        ...(group[page] || [])
      ]
    }
    if (scrollDirection === "left") {
      return [
        ...(group[page - 2] || []),
        ...group[page - 1]
      ]
    }
    return group[page - 1]
  })

  let pageItem = $derived(scrollDirection !== "none" ? turnPageItem : group[page - 1])

  function priceFormat(num) {
    return formatter && formatter.format(+num) || 0
  }

  /* ---------- 鍵盤操作 ----------
   * 這些可點的東西原本都是 <div onclick>，Tab 到不了、螢幕閱讀器也不知道是按鈕。
   * 版面是照 div 寫的，所以不換標籤，改成補 role／tabindex，並讓 Enter 和空白鍵等同點擊。
   */
  function keyClick(e) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault()
      e.currentTarget.click()
    }
  }

  // 只有鍵盤操作才搬焦點（鍵盤觸發的 click，detail 是 0）；滑鼠點的不要多出一個焦點框
  async function focusAfter(e, selector) {
    if (!e || e.detail !== 0) return
    const root = e.currentTarget?.getRootNode?.()
    await tick()
    root?.querySelector(selector)?.focus()
  }

  function close(e) {
    isClose = true
    send("set_mlt_close")
    // 面板收掉了，焦點放回收合按鈕，不然鍵盤使用者會掉回頁面開頭
    focusAfter(e, ".trigger [role=button]")
  }

  function open(e) {
    if (loadError) {
      retry(e)
      return
    }
    if (!lock) {
      isClose = false
      send("set_mlt_open")
      focusAfter(e, ".items [role=link]")
    }
  }

  function closeMenu() {
    menuOpen = false
    document.removeEventListener("click", closeMenu)
  }

  function toggleMenu(e) {
    // 不要讓這一下點擊冒到 document（會馬上把選單關掉），也不要觸發收合按鈕的展開
    e.stopPropagation()
    if (menuOpen) {
      closeMenu()
      return
    }
    menuOpen = true
    ga("more_like_this", "menu_open")
    document.addEventListener("click", closeMenu)
    focusAfter(e, ".more-menu button")
  }

  // 選單裡：Esc 關閉並回到「⋯」，上下鍵在項目間移動
  function menuKeydown(e) {
    const items = [...e.currentTarget.querySelectorAll("button")]
    const index = items.indexOf(e.target.getRootNode().activeElement)
    if (e.key === "Escape") {
      e.preventDefault()
      const btn = e.currentTarget.parentNode.querySelector(".more-btn")
      closeMenu()
      btn?.focus()
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault()
      const next = (index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length
      items[next]?.focus()
    }
  }

  function menuCollapse(e) {
    e.stopPropagation()
    closeMenu()
    close()
  }

  function openSettings(e) {
    e.stopPropagation()
    // 從「⋯」選單，或選了「在這個網站不要顯示」之後那一行提示的「管理」
    ga("more_like_this", "settings", hiddenNotice ? "hidden_notice" : "menu")
    closeMenu()
    send("to_setting_page", "feature-setting")
  }

  function reportIssue(e, feature) {
    e.stopPropagation()
    closeMenu()
    send("open_report", { feature, nindex, product_id: id })
  }

  async function hideOnThisSite(e) {
    e.stopPropagation()
    closeMenu()
    await post("hide_mlt_site", nindex)
    const sites = await post("get_sites_list")
    siteName = sites?.[nindex]?.item?.name || window.location.hostname
    hiddenNotice = true
    // 提示留幾秒讓人可以復原，之後整個元件收掉；下次進這個網站就不會再建立
    hiddenTimer = setTimeout(() => {
      hiddenNotice = false
      show = false
    }, HIDDEN_NOTICE_MS)
  }

  async function undoHide() {
    clearTimeout(hiddenTimer)
    await post("show_mlt_site", nindex)
    hiddenNotice = false
  }

  async function getData() {
    let timer
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), LOAD_TIMEOUT_MS) })
    const data = await Promise.race([post("get_mlt", { nindex, id }), timeout])
    clearTimeout(timer)
    return {
      // 背景頁請求失敗會回 { error: true }；舊的背景頁失敗時不回應，收到的是 undefined
      error: !data || !!data.error,
      items: data?.found && Array.isArray(data.more) ? data.more.filter(item => isSupportedNindex(item?.nindex)) : [],
      // 目前商品（後端 opt=current 才有）；沒有類似商品時也可能有值
      current: data && data.current || null,
    }
  }

  function openPage(item) {
    window.open(item.url)
    // 點了比目前便宜的：BigGo 剛幫上忙，之後可以邀請評分（規則在 core/shared/reviewPrompt.js）
    if (countsAsCheaper(item, current)) {
      send("review_moment", "mlt_cheaper_click")
    }
    // 只記點了哪個店家，不送網址：導購網址裡有商品 id（比照 product_page 等事件不送商品 id 的做法）
    ga("more_like_this", "open_url", item.nindex || "")
  }

  function nextPage() {
    // scrollDirection 也要看：scrolling 要等 100ms 後才變 true，這段空檔內的第二下點擊會讓頁碼多加一次，
    // 翻到不存在的頁（卡片全部消失）
    if (scrolling || scrollDirection !== "none" || page >= totalPage) return
    ga("more_like_this", "page", "next")
    scrollDirection = "right"
    setTimeout(() => {
      scrolling = true
      setTimeout(() => {
        page++
        scrolling = false
        scrollDirection = "none"
      }, scrollAnimationTime)
    }, 100)
  }

  function preventPage() {
    if (scrolling || scrollDirection !== "none" || page <= 1) return
    ga("more_like_this", "page", "prev")
    scrollDirection = "left"
    setTimeout(() => {
      scrolling = true
      setTimeout(() => {
        page--
        scrolling = false
        scrollDirection = "none"
      }, scrollAnimationTime)
    }, 100)
  }

  async function getCheapestImg() {
    const lang = await post("get_ui_lang")
    let img = "ic_cheapest_en@2x.png"
    switch (lang) {
      case "zh_TW":
      case "zh_HK":
        img = "ic_cheapest@2x.png"
        break
      case "th_TH":
        img = "ic_cheapest_thai@2x.png"
    }
    return getFilePath(`images/${img}`)
  }

  async function isFold() {
    return (await post("get_mlt_fold")) === MLT_FOLD_CLOSE
  }

  // 「之後再說」：安靜一陣子，不是永遠不問
  function skipReview() {
    isShowReview = false
    send("review_action", "snooze")
    ga("rateus_buttom", "skip")
  }

  // 「去評分」：外掛無法知道有沒有真的留下評價，按了就當作評過，不再問
  function goReview() {
    isShowReview = false
    send("review_action", "rate")
    window.open("https://extension.biggo.com/r/review.php")
    ga("rateus_buttom", "click")
  }

  // 邀請真的出現在畫面上（面板展開著）才算問過一次
  let reviewImpressionSent = false
  $effect(() => {
    if (show && isShowReview && !isClose && !hiddenNotice && !reviewImpressionSent) {
      reviewImpressionSent = true
      send("review_action", "impression")
    }
  })

  // 取資料。沒有結果或失敗時鎖住、收合；有結果就解鎖
  async function load() {
    const data = await getData()
    // 便宜的同款提到最前面，其餘維持後端的順序（更便宜的非同款一樣有參考價值，不往後擠）
    mlt = promoteCheaperSame(data.items, data.current)
    current = data.current
    page = 1
    loadError = data.error && mlt.length === 0
    lock = mlt.length === 0
    ga("more_like_this", "results", loadError ? "error" : lock ? "empty" : "found")
    if (lock) {
      isClose = true
    }
  }

  // 失敗後使用者點了提示或按鈕：再要一次，有結果就直接展開（使用者就是想看，跟點按鈕展開走同一條路）
  async function retry(e) {
    if (loading) return
    ga("more_like_this", "retry")
    // await 之後事件的 currentTarget 會變成 null，焦點要搬到哪裡要先記下來（只有鍵盤操作才搬，同 focusAfter）
    const root = e && e.detail === 0 ? e.currentTarget?.getRootNode?.() : null
    loading = true
    loadError = false
    try {
      await load()
    } finally {
      loading = false
    }
    // 又失敗就停在重試提示，等使用者再點；不要在這裡呼叫 open()，它看到 loadError 會再重試、變成迴圈
    if (lock) return
    isClose = false
    send("set_mlt_open")
    if (root) {
      await tick()
      root.querySelector(".items [role=link]")?.focus()
    }
  }

  function safariLeaveHover() {
    if (!isSafariFlag) return
    setTimeout(() => {
      isSafariHover = false
      setTimeout(() => {
        isSafariHover = true
        setTimeout(() => {
          isSafariHover = false
        }, 20)
      }, 50)
    }, 50)
  }

  onMount(async () => {
    let nindexRegion = getNindexRegion(nindex)
    nindexRegion = nindexRegion === "thai" ? "th" : nindexRegion
    formatter = new Intl.NumberFormat([nindexRegion, "us"])
    region = nindexRegion

    await load()

    cheapestImg = await getCheapestImg()

    if (await isFold()) {
      isClose = true
    }

    translate = await useTranslate()

    show = true
    send("mlt_ready")

    isSafariFlag = checkIsSafari()
    // Safari 的擴充功能跟著 App 上架，App Store 審查準則 5.6.1 不允許自訂的評價提示，所以 Safari 不顯示
    isShowReview = !isSafariFlag && !!(await post("review_should_show"))
  })
</script>

{#snippet moreMenu(withCollapse)}
  <div class="more-menu" role="menu" tabindex="-1" onkeydown={menuKeydown}>
    {#if withCollapse}
      <button type="button" role="menuitem" onclick={menuCollapse}>{translate.text?.menu_collapse}</button>
    {/if}
    <button type="button" role="menuitem" onclick={hideOnThisSite}>{translate.text?.menu_hide_site}</button>
    <button type="button" role="menuitem" onclick={openSettings}>{translate.text?.menu_settings}</button>
    <button type="button" role="menuitem" onclick={e => reportIssue(e, "mlt")}>{translate.text?.report_issue}</button>
  </div>
{/snippet}

{#if show}
  {#if hiddenNotice}
      <div class="hidden-notice" role="status">
        <span>{translate.text?.site_hidden?.replace("%s", siteName)}</span>
        <button type="button" class="undo" onclick={undoHide}>{translate.text?.undo}</button>
        <button type="button" class="manage" onclick={openSettings}>{translate.text?.manage}</button>
      </div>
  {:else if isClose}
      <div class="trigger" class:menu-open={menuOpen}>
        <button type="button" class="more-btn" aria-label={translate.text?.more_options} title={translate.text?.more_options} aria-haspopup="menu" aria-expanded={menuOpen} onclick={toggleMenu}>⋯</button>
        {#if menuOpen}{@render moreMenu(false)}{/if}
        <img onclick={open} onkeydown={keyClick} role="button" tabindex="0" aria-label={triggerLabel} src={translate.img?.trigger} height="42" alt="" class:dim={lock && !loadError && !loading}>
        <!-- 提示一直顯示，點它跟點按鈕一樣（展開，失敗時重試）。沒有類似商品時點了沒反應，所以不給手指游標 -->
        {#if tipText}
          <div class="tip show" class:empty={lock && !loadError} onclick={open}>
            {tipText}
          </div>
        {/if}
      </div>
    {:else}
      <div class="mlt-wrap" style={isSafariHover ? "display: inline-flex" : ""}>
        <div class="menu">
          <img src={translate.img?.logo} id="biggo-img" style="height: 22px" alt="">
          <div style="margin-top: 4px; margin-bottom: 8px; font-size: 12px;">
            <div>{translate.text?.x_items?.replace("%s", mlt.length)}</div>
            <div>{page}/{totalPage}</div>
          </div>
          <div class="close-hint" role="button" tabindex="0" onclick={close} onkeydown={keyClick}>
            <div class="arrow arrow-left"></div>
            <span style="margin-left:6px" class="close-hint">{translate.text?.close}</span>
          </div>
        </div>
        <div class="items" data-page={page} data-scrolling={scrolling ? 1 : 0} data-sd={scrollDirection} onmouseleave={safariLeaveHover}>
          {#if pageItem}
            {#each pageItem as item (item)}
              <Item {item} {region} {cheapestImg} isCheapest={itemKey(item) === cheapestKey} isCheaper={countsAsCheaper(item, current)} cheaperText={translate.text?.cheaper} onopen={openPage} />
            {/each}
          {/if}
          <div class="bloom">&nbsp;</div>
        </div>

        <div class="last-block" style="position: relative;">
          {#if page < totalPage && isShowReview}
            <div onclick={nextPage} onkeydown={keyClick} role="button" tabindex="0" aria-label={translate.text?.next_page} class="nav" style="left: -10px"><div class="arrow arrow-right"></div></div>
          {/if}

          {#if isShowReview}
            <div class="review">
              <div>{translate.text?.review_do_you_like}</div>
              <!-- 不預先畫五顆星、不要求好評：各商店的政策不允許引導評分。
                   評分和回報問題兩個入口一直並排，不先問「喜不喜歡」再決定給哪一個 -->
              <div><button type="button" class="review-report" onclick={e => reportIssue(e, "review")}>{translate.text?.review_report}</button></div>
              <div class="review-btn-wrap">
                <div class="review-btn" role="button" tabindex="0" style="margin-right: 8px" onclick={() => skipReview()} onkeydown={keyClick}>{translate.text?.review_skip}</div>
                <div class="review-btn" role="button" tabindex="0" onclick={goReview} onkeydown={keyClick}>{translate.text?.review_rate}</div>
              </div>
            </div>
          {/if}
        </div>

        <div class="close-btn" role="button" tabindex="0" aria-label={translate.text?.close} onclick={close} onkeydown={keyClick}></div>
        <button type="button" class="more-btn" aria-label={translate.text?.more_options} title={translate.text?.more_options} aria-haspopup="menu" aria-expanded={menuOpen} onclick={toggleMenu}>⋯</button>
        {#if menuOpen}{@render moreMenu(true)}{/if}
        {#if page > 1}
          <div onclick={preventPage} onkeydown={keyClick} role="button" tabindex="0" aria-label={translate.text?.prev_page} class="nav" style="left: 63px"><div class="arrow arrow-left"></div></div>
        {/if}
        {#if page < totalPage && !isShowReview}
          <div onclick={nextPage} onkeydown={keyClick} role="button" tabindex="0" aria-label={translate.text?.next_page} class="nav" style="right: 22px"><div class="arrow arrow-right"></div></div>
        {/if}
      </div>
  {/if}
{/if}
