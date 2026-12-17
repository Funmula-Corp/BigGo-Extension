import * as util from "./content/util"
import { getScriptDom } from "@/util.shared"
import * as googleSearchPage from "./content/searchIframe"
import mltIframe from "./content/mltIframe"
import dragIframe, { DRAG_MAX_HEIGHT } from "./content/dragIframe"
import idleCashback from "./content/idleCashback"
import imageMarker from "./content/imageMarker"
import comparePanel from "./content/comparePanel"
import favoritesPanel from "./content/favoritesPanel"
import * as SPA from "./content/historySPA"
import * as FrontendSender from "./prototype/Sender/frontend"
import ContentReceiver from "./prototype/Receiver/content"
import Receiver from "./prototype/Receiver/index"
import EventBus from "./content/EventBus"
import { isSupportedNindex } from "@shared/regionDomain"
import { isSupportSearchRegion, isSupportImageSearch, getRegion } from "@shared/region"
import { getConfig } from "@shared/config"
import { getSiteList } from "@shared/sites"
import { isPopped, setPopped, isMLTHiddenSite } from "@shared/status"
import { isLogin } from "@shared/user"
import { markActive as markReviewActive } from "@shared/reviewPrompt"
import { getQuery as getSearchEngineQuery } from "@shared/searchEngine"
import { isCashbackNindex as _isCashbackNindex, isActivity as isCashbackActivity } from "@shared/cashback"

function isGooglePage() {
  try {
    const url = new URL(window.location.href)
    return url.hostname.includes("google")
  } catch (e) { }

  return false
}

function isGoogleTextSearchPage() {
  try {
    const url = new URL(window.location.href)
    const udm = url.searchParams.get("udm")
    if (udm) {
      // udm 14 = web search
      return udm == "14"
    }
    const tabs = url.searchParams.get("tbm")
    return !tabs
  } catch(e) {}

  return false
}

/**
 * 處理奇特的nindex用的 有些可能是同一個站 但是不同nindex
 * @param {string} nindex
 * @returns {Promise<string>}
 */
async function checkNindex(nindex) {
  const result = await util.resolveTrueNindex(nindex)
  return result.nindex
}

/**
 * 處理一般的電商用的方法
 * @param {string} nindex
 * @returns {Promise<any>}
 */
async function handleNormalEC(nindex, isCurrent) {
  // 取得功能設定config
  const config = await getConfig()
  const featureConfig = config.pageFeature

  const site = (await getSiteList())[nindex] || {}
  // popup已經開過?
  const isStoreIframePopped = await isPopped(nindex)
  // 這頁是結帳完成頁面?
  const isCheckoutDonePage = site.item && site.item.checkout_done_url
    && util.isCheckoutPage(site.item.checkout_done_url, window.location.href)
  // 這電商有返現?
  const isCashbackNindex = await _isCashbackNindex(nindex)

  if(!isCurrent()) return

  // 結帳完成後將返現給清掉
  if(isCheckoutDonePage && isCashbackNindex) {
    await util.cancelCashback(nindex)
    if(!isCurrent()) return
    util.updateIcon(nindex, "biggo")
    util.ga("popup_checkoutpage", "popup", nindex)   // 名稱原本有「-」，GA4 一直把它丟掉
  }

  // 非商品頁 而且有返現要出電商資訊iframe
  if(isCashbackNindex && ((!isStoreIframePopped && !isCheckoutDonePage) || isCheckoutDonePage) && featureConfig.blockSetting) {
    const cashback = site.detail
    const isCashbackActive = await isCashbackActivity(nindex)
    const isUserLogin = await isLogin()
    if(!isCurrent()) return
    // 調整price history drag iframe高度
    EventBus.dispatch("drag_ph_set_max_height", 165)
    // 叫出返現popup
    setPopped(nindex)

    util.ga("popup_cashback_tip", "popup", nindex)   // 同上

    return FrontendSender.send("open_store_desc", {
      nindex, isCashbackActive, cashback, isCheckoutDonePage, site, isLogin: isUserLogin
    })
  }
}

// 換頁時立即作廢舊查詢，只延後新頁的建置。即使 A → B → A，第一次 A 的回覆也不能套用。
let pageRevision = 0
let rebuildTimer
function onPageChange() {
  const revision = ++pageRevision
  clearTimeout(rebuildTimer)
  rollbackPageFeature()
  rebuildTimer = setTimeout(() => {
    buildPageFeature(false).finally(() => {
      if(revision === pageRevision) comparePanel.settle()
    })
  }, 300)
}

/**
 * 依照頁面開始建構頁面上的功能
 * @param {boolean} isUpdateIcon 是否要更新extension icon 通常用在返現的網站上
 * @returns {Promise<any>}
 */
async function buildPageFeature(isUpdateIconAnimation=true) {
  const revision = pageRevision
  const isCurrent = () => revision === pageRevision
  // 右鍵以圖搜尋的換圖要等認出電商才開（下面 setNindex）
  imageMarker.setNindex(null)
  const currentUrl = window.location.href
  const searchEngineQuery = await getSearchEngineQuery("google", currentUrl)
  const config = await getConfig()
  const featureConfig = config.pageFeature

  // search engine query page
  if(searchEngineQuery && isGooglePage()) {
    // TODO need get google region and rollback geoip process
    const region = await getRegion()
    const isSupportRegion = isSupportSearchRegion(region)

    if(isSupportRegion && featureConfig.searchEngineSuggest && isGoogleTextSearchPage()) {
      googleSearchPage.build(searchEngineQuery)
    }

    return
  }

  // ec page
  let nindex = await util.getNindex(currentUrl)
  if(!isCurrent()) return
  if(nindex) {
    const isSyntheticNindex = nindex.length > 30
    const productId = await util.getProductId(currentUrl, nindex)
    if(!isCurrent()) return
    nindex = await checkNindex(nindex)
    if(!isCurrent()) return

    // set router watcher if store need to be watch
    if(SPA.list.includes(nindex)) {
      // 設定spa的路由觀察者
      SPA.set()
      // 第一次查站台期間，路由監聽器可能還沒裝好。
      if(currentUrl !== location.href) return onPageChange()
    }
    imageMarker.setNindex(nindex)

    // 電商共同的處理
    await handleNormalEC(nindex, isCurrent)
    if(!isCurrent()) return

    if(featureConfig.imageSearchPage && !isSyntheticNindex) {
      const region = await getRegion()
      if(!isCurrent()) return
      if (isSupportImageSearch(region)) {
        imageMarker.init(nindex)
      }
    }

    if(productId) {
      const union = await util.getUnionMap()
      if(!isCurrent()) return
      const product = await util.getProduct(union?.[nindex] || nindex, productId)
      if(!isCurrent()) return
      // product page
      if(product?.result) {
        if (product.nindex && !isSupportedNindex(product.nindex)) return
        nindex = product.nindex || nindex
        // 以圖搜尋面板用：結果裡不重複列出這一件，並拿它的價格標示「更便宜」
        imageMarker.setProduct(nindex, productId)
        // 價格歷史面板底部的「一鍵比價」用（dragIframe 建面板時會看有沒有商品）
        comparePanel.setProduct(nindex, productId)
        util.ga("product_page", nindex, "")
        // 評價邀請的門檻之一：有幾天實際看過商品頁
        markReviewActive()

        // 總開關開著，而且使用者沒有選「在這個網站不要顯示」
        const showSimilar = featureConfig.moreLikeThis && !(await isMLTHiddenSite(nindex))
        if(!isCurrent()) return
        if(showSimilar) {
          mltIframe.build(nindex, productId)
          util.ga("more_like_this_query", nindex, "")
        }

        if(featureConfig.priceHistory) {
          dragIframe.build(nindex, productId)
          util.ga("price_history_query", nindex, "")
        }
      }
    }

    // 是支援返現的網站?
    const isCashbackNindex = await _isCashbackNindex(nindex)
    // 已經開啟返現?
    const isActCashback = await isCashbackActivity(nindex)

    if(!isCurrent()) return

    // 已經開啟返現 要偵測返現session過期
    if(isActCashback && isCashbackNindex) {
      // set idle listener
      idleCashback.onPop(async () => {
        await util.cancelCashback(nindex)
        util.updateIcon(nindex, productId)
      })
      // tick() 要等 init() 載入站點與地區後再跑，否則 isExcept() 為 true，計時不會開始
      idleCashback.init(nindex).then(() => {
        if(!isCurrent()) return
        idleCashback.listen()
        idleCashback.tick()
      })
    }

    // 固定更新icon
    setTimeout(() => {
      if(!isCurrent()) return
      util.updateIcon(nindex, productId, {
        animation: isUpdateIconAnimation
      })
    }, 500)

    // 不支援的網站一律清掉返現狀態
    if(!isCashbackNindex) {
      await util.cancelCashback(nindex)
    }
  }
}

/**
 * 清除頁面上的功能
 */
function rollbackPageFeature() {
  [dragIframe, mltIframe].forEach(obj => obj.remove())
  imageMarker.remove()
  // 比價面板先不關：SPA 選規格、換圖片也會換網址，還是同一件商品就留著（AI 助理還在回的也不中斷）。
  // 新的網址認出別的商品（setProduct）或不是商品頁（settle）才關
  comparePanel.leave()
  // 重置 price history drag iframe高度
  EventBus.dispatch("drag_ph_set_max_height", DRAG_MAX_HEIGHT)
}

async function bindRuntimeListener() {
  chrome.runtime.onMessage.addListener(function(request, sender, sendResponse) {
    if(!request ||!request.type) {
      sendResponse(null)
      return false
    }

    // 右鍵選單「用 BigGo 以圖搜尋」、popup 首頁的以圖搜尋（選檔或貼上，src 是 data URL 或網址）：在這一頁開面板。
    // 回 ok 讓背景頁或 popup 知道不用另開分頁；
    // 右鍵點到的是蓋在商品圖上的標籤時換成商品圖，src 一起回，開不了面板時背景頁上傳這張
    if(request.type === "open_image_search") {
      const original = request.data && request.data.src
      const src = imageMarker.contextMenuSrc(original, request.data && request.data.frameId)
      imageMarker.openPanel(src).then(ok => sendResponse(src !== original ? { ok, src } : { ok }))
      return true
    }

    // popup 的搜尋框（popmenu.js）：在這個分頁開一鍵比價面板直接搜尋。回 {ok: false} 的話 popup 改開 BigGo 搜尋頁
    if(request.type === "open_compare_search") {
      comparePanel.openSearch(request.data && request.data.query)
        .then(ok => sendResponse({ ok }), () => sendResponse({ ok: false }))
      return true
    }

    // popup 的「一鍵搜尋當頁商品」（popmenu.js）：先問這一頁認不認得出商品（認得出 popup 才顯示按鈕），按了在這個分頁開比價面板。
    // open() 開不了面板（前端程式被 CSP 擋掉）時會自己改開 BigGo 搜尋這件商品，回 {ok: false}
    if(request.type === "has_current_product") {
      sendResponse({ ok: comparePanel.hasProduct() })
      return false
    }
    if(request.type === "open_compare_product") {
      comparePanel.open()
        .then(ok => sendResponse({ ok }), () => sendResponse({ ok: false }))
      return true
    }

    // popup 設定頁的 Favorites（popmenu.js）：在這個分頁的右上角開「我的收藏」清單。回 {ok: false} 的話 popup 改開帳號頁
    if(request.type === "open_favorites_panel") {
      let ok = false
      try {
        ok = favoritesPanel.open()
      } catch(e) {
        console.error(e)
      }
      sendResponse({ ok })
      return false
    }

    if(request.type === "store_detail") {
      const {name, image, descHTML} = request.data
      FrontendSender.send("open_store_detail", {name, image, descHTML})
    }

    if(request.type === "login_success") {
      onLoginSuccess(location.host.includes("biggo"))
    }

    // 登入同步完成（每個分頁都會收到，原本就登入、token 沒變的也有）：比價面板停在「需要登入」的話重新比價
    if(request.type === "login_synced") {
      comparePanel.loginDone()
    }

    sendResponse(null)
    return true
  })

  const isSupportRegion = isSupportSearchRegion(await getRegion())
  if(isSupportRegion) {
    // update select text
    document.addEventListener("selectionchange", function () {
      let selectionText = document.getSelection().toString()
      selectionText = selectionText ? selectionText.trim() : null
      util.updateSelectText(selectionText)
    }, false)
  }
}

function onLoginSuccess(inBigGo) {
  const dom = document.createElement("div")
  dom.style.padding = "16px 24px"
  dom.style.borderRadius = "5px"
  dom.style.backgroundColor = "rgba(36, 52, 63, 0.95)"
  dom.style.position = "fixed"
  dom.style.top = inBigGo ? "100px" : "16px"
  dom.style.left = "50%"
  dom.style.transform = "translate(-50%, 0)"
  dom.style.fontSize = "16px"
  dom.style.color = "white"
  dom.style.fontWeight = "bold"
  dom.style.minWidth = "350px"
  dom.style.zIndex = "99999999999999999999999"
  dom.textContent = chrome.i18n.getMessage("login_hint")

  document.body.append(dom)

  const close = () => dom.remove()
  setTimeout(close, 3000)
  dom.addEventListener("click", close)
}

async function onceTrigger(fn) {
  const triggerEntries = function() {
    if(!document.hidden) {
      fn()
      document.removeEventListener("visibilitychange", triggerEntries)
    }
  }

  !document.hidden ? fn() : document.addEventListener("visibilitychange", triggerEntries)
}

// 注入擴充自帶的 signed bundle（chrome.runtime URL），非遠端下載的程式碼
function injectFrontendScript() {
  return new Promise(resolve => {
    // set listener
    const rec = Receiver.getReceiver(ContentReceiver)

    rec.onMessage("ready", resolve)
    rec.listen()

    const script = getScriptDom("js/frontend.bundle.rollup.js")
    script.async = true
    document.body.appendChild(script)
    script.remove()

    // timeout
    setTimeout(resolve, 3000)
  })
}

function setInstalledCookie() {
  if (window.location.hostname && window.location.hostname.includes("biggo")) {
    document.cookie = `extension_installed=${Date.now()}`
  }
}

;(async () => {
  await injectFrontendScript()
  bindRuntimeListener()
  imageMarker.listenContextMenu()
  // 避免開一堆分頁 狂request
  onceTrigger(async () => {
    buildPageFeature()
  })

  SPA.listen(onPageChange)

  setInstalledCookie()
})()
