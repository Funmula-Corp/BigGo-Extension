<script>
  import { getNindexRegion, chunk, isSafari as checkIsSafari } from "@/util.shared"
  import { send, post } from "@/prototype/Sender/content"
  import { ga } from "../../util"
  import { MLT_FOLD_CLOSE } from "@shared/status"
  import { getFilePath } from "../../util"
  import useTranslate from "./useTranslate"
  import Item from "./Item.svelte"
  import { SHOW_SAME_BADGE, itemKey, pickCheapestKey, promoteCheaperSame, isCheaperThanCurrent } from "./cheapest"
  import { onMount } from "svelte"

  let { nindex, id } = $props()

  let region = $state("us")
  let isClose = $state(false)
  let mlt = $state([])
  let current = $state(null)
  let page = $state(1)
  let pageItemCount = 5
  let lock = $state(false)
  let show = $state(false)
  let cheapestImg = $state("https://extension.biggo.com/images/extension/ic_cheapest_en@2x.png")
  let scrolling = $state(false)
  let scrollDirection = $state("none")
  let scrollAnimationTime = 550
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

  let group = $derived(chunk(mlt, pageItemCount))
  let totalPage = $derived(Math.ceil(mlt.length / pageItemCount) || 1)
  // 哪一筆貼「最低價」圖示。目前關閉（SHOW_SAME_BADGE，原因見 ./cheapest.js），所以永遠是 null
  let cheapestKey = $derived(SHOW_SAME_BADGE ? pickCheapestKey(mlt, current) : null)
  // 有幾筆比目前商品便宜（只比價格）。收合時用它決定要不要主動顯示提示
  let cheaperCount = $derived(mlt.filter(item => isCheaperThanCurrent(item, current)).length)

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

  function close() {
    isClose = true
    send("set_mlt_close")
  }

  function open() {
    if (!lock) {
      isClose = false
      send("set_mlt_open")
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
    document.addEventListener("click", closeMenu)
  }

  function menuCollapse(e) {
    e.stopPropagation()
    closeMenu()
    close()
  }

  function openSettings(e) {
    e.stopPropagation()
    closeMenu()
    send("to_setting_page", "feature-setting")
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
    const data = await post("get_mlt", { nindex, id })
    return {
      items: data && data.found && data.more || [],
      // 目前商品（後端 opt=current 才有）；沒有類似商品時也可能有值
      current: data && data.current || null,
    }
  }

  function openPage(item) {
    window.open(item.url)
    // 只記點了哪個店家，不送網址：導購網址裡有商品 id（比照 product_page 等事件不送商品 id 的做法）
    ga("more_like_this", "open_url", item.nindex || "")
  }

  function nextPage() {
    if (scrolling || page >= totalPage) return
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
    if (scrolling || page === 1) return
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

  function skipReview(sendGA = true) {
    isShowReview = false
    send("hide_review")
    if (sendGA) {
      ga("rateus_buttom", "skip")
    }
  }

  function goReview() {
    skipReview(false)
    window.open("https://extension.biggo.com/r/review.php")
    ga("rateus_buttom", "click")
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

    const data = await getData()
    // 便宜的同款提到最前面，其餘維持後端的價格順序（更便宜的非同款一樣有參考價值，不往後擠）
    promoteCheaperSame(data.items, data.current).forEach(item => mlt.push(item))
    current = data.current

    cheapestImg = await getCheapestImg()

    if (mlt.length === 0) {
      lock = true
      isClose = true
    }

    if (await isFold()) {
      isClose = true
    }

    translate = await useTranslate()

    show = true
    send("mlt_ready")

    isSafariFlag = checkIsSafari()
    // Safari 的擴充功能跟著 App 上架，App Store 審查準則 5.6.1 不允許自訂的評價提示，所以 Safari 不顯示
    isShowReview = !isSafariFlag && !(await post("has_reviewed"))
  })
</script>

{#snippet moreMenu(withCollapse)}
  <div class="more-menu" role="menu">
    {#if withCollapse}
      <button type="button" role="menuitem" onclick={menuCollapse}>{translate.text?.menu_collapse}</button>
    {/if}
    <button type="button" role="menuitem" onclick={hideOnThisSite}>{translate.text?.menu_hide_site}</button>
    <button type="button" role="menuitem" onclick={openSettings}>{translate.text?.menu_settings}</button>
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
        <img onclick={open} src={translate.img?.trigger} height="42" alt="">
        {#if cheaperCount > 0 && translate.text?.x_cheaper}
          <!-- 有更便宜的才主動顯示（不用 hover），點它也能展開；沒有的時候維持原本 hover 才出現的總筆數 -->
          <div class="tip show cheaper" onclick={open}>
            {translate.text.x_cheaper.replace("%s", cheaperCount)}
          </div>
        {:else}
          <div class="tip">
            {mlt.length > 0 ? translate.text?.mlt_x_product_total?.replace("%s", mlt.length) : translate.text?.no_mlt_result}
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
          <div class="close-hint" onclick={close}>
            <div class="arrow arrow-left"></div>
            <span style="margin-left:6px" class="close-hint">{translate.text?.close}</span>
          </div>
        </div>
        <div class="items" data-page={page} data-scrolling={scrolling ? 1 : 0} data-sd={scrollDirection} onmouseleave={safariLeaveHover}>
          {#if pageItem}
            {#each pageItem as item (item)}
              <Item {item} {region} {cheapestImg} isCheapest={itemKey(item) === cheapestKey} isCheaper={isCheaperThanCurrent(item, current)} cheaperText={translate.text?.cheaper} onopen={openPage} />
            {/each}
          {/if}
          <div class="bloom">&nbsp;</div>
        </div>

        <div class="last-block" style="position: relative;">
          {#if page < totalPage && isShowReview}
            <div onclick={nextPage} class="nav" style="left: -10px"><div class="arrow arrow-right"></div></div>
          {/if}

          {#if isShowReview}
            <div class="review">
              <div>{translate.text?.review_do_you_like}</div>
              <!-- 不預先畫五顆星、不要求好評：各商店的政策不允許引導評分，文案只邀請評分或意見 -->
              <div>{translate.text?.review_feedback}</div>
              <div class="review-btn-wrap">
                <div class="review-btn" style="margin-right: 8px" onclick={() => skipReview()}>{translate.text?.review_skip}</div>
                <div class="review-btn" onclick={goReview}>{translate.text?.review_rate}</div>
              </div>
            </div>
          {/if}
        </div>

        <div class="close-btn" onclick={close}></div>
        <button type="button" class="more-btn" aria-label={translate.text?.more_options} title={translate.text?.more_options} aria-haspopup="menu" aria-expanded={menuOpen} onclick={toggleMenu}>⋯</button>
        {#if menuOpen}{@render moreMenu(true)}{/if}
        {#if page > 1}
          <div onclick={preventPage} class="nav" style="left: 63px"><div class="arrow arrow-left"></div></div>
        {/if}
        {#if page < totalPage && !isShowReview}
          <div onclick={nextPage} class="nav" style="right: 22px"><div class="arrow arrow-right"></div></div>
        {/if}
      </div>
  {/if}
{/if}
