import ListenInternal from "@/iframe/biggo.internal.bundle"
import { getParameter } from "./util/util"
import { isSafari, getSitesLang, arrayBufferToBase64, imageSearchMimeType, IMAGE_SEARCH_MAX_BYTES } from "@/util.shared"
import clientHandle, { POPUP_FEATURES } from "@/client/handle"
import msg from "@/content/messenger"
import Receiver from "@/prototype/Receiver/index"
import PopupReceiver from "@/prototype/Receiver/popup"
import { isLogin as isUserLogin } from "@shared/user"
import { isActivity, isCashbackRegion } from "@shared/cashback"
import { getSiteList } from "@shared/sites"
import { getRegion, getRegionDomain } from "@shared/region"
import { searchQuery } from "@/libs/comparePresets"

// 遠端頁面晚一點才開始載（見 Tab.init），連線先建起來，不要連這段時間也浪費掉
const preconnect = document.createElement("link")
preconnect.rel = "preconnect"
preconnect.href = `https://${process.env.POPUP_DOMAIN}`
document.head.appendChild(preconnect)

// load 事件之後隔多久才開始載遠端頁面（見 Tab.init）
const REMOTE_START_DELAY_MS = 50
// 「載入中」最多顯示多久；遠端頁面載不出來時不要一直轉
const LOADING_HINT_MAX_MS = 15000

/**
 * 首頁與帳號頁各用一個 iframe，載過就留著。
 * 以前只有一個 iframe，每按一次底下的圖示就整頁重新載入，來回切換每次都要等伺服器；
 * 現在從另一頁切回來只是換顯示哪一個，不會重新載入。已經在這一頁又按一次，才回到這一頁的起點。
 */
class Tab {
  constructor(lang) {
    this.frames = {
      home: document.getElementById("content"),
      account: document.getElementById("content-account"),
    }
    this.main = this.frames.home.closest(".main")
    // started：開始載過遠端頁面了；ready：第一次載完了（用來決定要不要顯示「載入中」）
    this.started = {home: false, account: false}
    this.ready = {home: false, account: false}
    this.current = "home"
    this.lang = lang || ""

    for(const name in this.frames) {
      this.frames[name].addEventListener("load", () => {
        if(this.started[name]) {
          this.ready[name] = true
          this.updateLoading()
        }
      })
    }
  }

  get windows() {
    return Object.values(this.frames).map(dom => dom.contentWindow)
  }

  url(page) {
    return `https://${process.env.POPUP_DOMAIN}/popmenu/${page}.php?lang=${this.lang}&browser=${process.env.BROWSER}`
  }

  /**
   * 首頁用新版的 /popup/home_v2：「回報問題」在頁面的 header（送 open_report），所以底下的導覽列沒有那顆按鈕。
   * 新頁不問 compare_search、compare_product 這些功能開關，直接用那些訊息；舊版外掛照舊開 /popmenu/home.php
   */
  homeUrl() {
    return `https://${process.env.POPUP_DOMAIN}/popup/home_v2?lang=${this.lang}&browser=${process.env.BROWSER}`
  }

  updateLoading() {
    this.main.toggleAttribute("data-loading", !this.ready[this.current])
  }

  show(name) {
    this.current = name
    for(const key in this.frames) {
      this.frames[key].toggleAttribute("data-active", key === name)
    }
    this.updateLoading()
  }

  load(name, url) {
    this.started[name] = true
    this.frames[name].src = url
    setTimeout(() => {
      this.ready[name] = true
      this.updateLoading()
    }, LOADING_HINT_MAX_MS)
  }

  /**
   * @param {"home"|"account"} name
   * @param {string} url 這一頁的起點
   */
  open(name, url) {
    const wasCurrent = this.current === name
    this.show(name)

    if(!this.started[name]) {
      this.load(name, url)
    } else if(wasCurrent) {
      this.frames[name].contentWindow.postMessage({type: "navigation", path: url}, "*")
    }
    this.callback()
  }

  storeUrl(nindex) {
    return `https://${process.env.POPUP_DOMAIN}/popmenu/store.php?nindex=${encodeURIComponent(nindex)}&src=extension_router&lang=${this.lang}&browser=${process.env.BROWSER}`
  }

  /**
   * 有返現的賣場先開那個賣場的商店頁（回饋說明與啟用），其他網頁開首頁（以圖搜尋）。
   * 商店頁一樣放在首頁的框裡，按底下的首頁圖示就回到首頁。
   * @param {Promise<string>} cashbackStore 有返現時是 nindex，沒有是空字串（見 getCashbackStore）
   */
  init(cashbackStore = Promise.resolve("")) {
    this.show("home")
    // 瀏覽器要等這一頁（含裡面的 iframe）載入告一段落，才把 popup 的框顯示出來。
    // 在 load 事件裡直接換 iframe 的網址，「載入中」的狀態就不會結束：使用者按了圖示，要等遠端頁面整個載完才看得到框。
    // 所以晚一點點再開始載，讓框先出現
    setTimeout(async () => {
      const nindex = await cashbackStore.catch(() => "")
      // 這段時間內使用者已經按了底下的圖示的話，那邊會自己載
      if(!this.started.home) {
        this.load("home", nindex ? this.storeUrl(nindex) : this.homeUrl())
      }
      this.callback()
    }, REMOTE_START_DELAY_MS)
  }

  index() {
    this.open("home", this.homeUrl())
  }

  search() {
    // 搜尋頁借首頁那個框；一律重新導過去
    this.show("home")
    if(this.started.home) {
      this.frames.home.contentWindow.postMessage({type: "navigation", path: this.url("search")}, "*")
    } else {
      this.load("home", this.url("search"))
    }
    this.callback()
  }

  async account() {
    const isLogin = await isUserLogin()
    this.open("account", this.url(isLogin ? "account" : "login"))
  }

  callback() {}
}

function ga(label, action, desc = "") {
  msg.send("util", "ga", {label, action, desc})
}

/**
 * 這個賣場要不要開商店頁：有返現，而且所在地區支援返現或這個分頁已經啟用返現。
 * 跟工具列圖示的判斷一樣（libs/popup.js 的 setPopupMenu）：閃黃燈或紫色的開商店頁，綠色、灰色的開首頁。
 * 任何一步失敗都當作沒有返現，開首頁。
 * @returns {Promise<string>} 要開商店頁時回 nindex，否則回空字串
 */
async function getCashbackStore(nindex, tabId) {
  if(!nindex || !`${nindex}`.includes("_")) {
    return ""
  }

  try {
    const site = (await getSiteList())?.[nindex]
    const hasCashback = !!(site && site.item && site.detail && site.detail.desc)
    if(!hasCashback) {
      return ""
    }
    return isCashbackRegion(await getRegion()) || await isActivity(nindex, tabId) ? nindex : ""
  } catch(e) {
    return ""
  }
}

class Navbar {
  constructor() {
    this.list = document.querySelectorAll("[data-nav]")
    this.nav = {}
  }

  set(key, cb) {
    this.nav[key] = cb
  }

  clear() {
    this.list.forEach(dom => dom.removeAttribute("active"))
  }

  active(dom) {
    dom.setAttribute("active", "")
  }

  bind() {
    this.list.forEach(dom => {
      dom.addEventListener("click", e => {
        const name = dom.dataset.nav
        const callback = this.nav[name]
        ga("popup", "tab", name)

        this.clear()
        this.active(dom)

        if(callback && typeof callback === "function") {
          callback()
        }
      })
    })
  }

  to(key) {
    const dom = document.querySelector(`[data-nav="${key}"]`)
    if(dom) {
      this.active(dom)
      if(this.nav[key] && typeof this.nav[key] === "function") {
        this.nav[key]()
      }
    }
  }
}

function listenBackground() {
  const rev = Receiver.getReceiver(PopupReceiver)
  rev.listen()

  if(isSafari()) {
    rev.onMessage("tab_changed", () => {
      document.removeEventListener("visibilitychange", checkPage)
      document.addEventListener("visibilitychange", checkPage)
    })

    rev.onMessage("cashback_changed", async (info) => {
      const {tabId} = getParameter()
      if(+tabId !== +info.tabId) {
        return
      }

      window.location.reload()
    })
  }

  rev.onMessage("login", () => {
    window.location.reload()
  })

  rev.onMessage("logout", () => {
    window.location.reload()
  })
}

const {tabId, purl, nindex, itemId, cbi} = getParameter()
async function checkPage() {
  const tab = await msg.post("util", "get_current_tab")
  const pageNindex = await msg.post("util", "get_nindex_from_url", tab.url)
  const url = new URL(location.href)

  const reload = (href) => {
    window.location.replace(href)
    window.location.reload()
  }

  if(!tabId && !purl && !pageNindex) {
    if(purl && decodeURIComponent(purl) !== tab.url) {
      url.hash = `#nindex=&tabId=&purl=${encodeURIComponent(tab.url)}&cbi=0&itemId=`
      reload(url.href)
    }

    return
  }

  const isAct = await isActivity(nindex, tabId) ? 1 : 0
  const needReload = +tabId !== +tab.id
    || decodeURIComponent(purl) !== tab.url
    || isAct != cbi

  url.hash = `#nindex=${pageNindex||""}&tabId=${tab.id}&purl=${encodeURIComponent(tab.url)}&cbi=${isAct}&itemId=${itemId||""}`
  needReload && reload(url.href)
}

function closePopup() {
  window.open('', '_parent', '')
  window.close()
  msg.send("pop", "close")
}

// 等分頁回覆「面板開好了」最多多久（內容腳本要等前端程式回應，最多 500ms，再加上查地區、查商店資料）
const OPEN_SEARCH_TIMEOUT_MS = 3000
// 等分頁回覆「這一頁有沒有商品」最多多久：popup 的框只等 1.5 秒，要在那之前回
const HAS_PRODUCT_TIMEOUT_MS = 1000

/** popup 是在哪個分頁上開的（目前視窗的使用中分頁） */
function activeTab() {
  return new Promise(resolve => {
    chrome.tabs.query({active: true, currentWindow: true}, tabs => resolve(tabs && tabs[0]))
  })
}

/**
 * 問目前分頁最上層的內容腳本（content.bundle.js 的 runtime.onMessage）。
 * 新分頁、chrome:// 頁這些內容腳本跑不進去的頁面，內容腳本還沒載入（擴充功能剛更新、分頁還沒重新整理），或逾時都回 null
 * @returns {Promise<any>}
 */
async function askTab(message, timeout) {
  const tab = await activeTab()
  if(!tab || typeof tab.id !== "number" || tab.id < 0) {
    return null
  }
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), timeout)
    chrome.tabs.sendMessage(tab.id, message, {frameId: 0}, res => {
      void chrome.runtime.lastError
      clearTimeout(timer)
      resolve(res || null)
    })
  })
}

/**
 * 首頁的搜尋框（has_feature 的 compare_search）：在目前分頁打開一鍵比價面板直接搜尋（content/comparePanel.js 的 openSearch）。
 * 開不了就照舊開 BigGo 搜尋頁：新分頁、chrome:// 頁、線上應用程式商店這些內容腳本跑不進去的頁面，
 * 內容腳本還沒載入（擴充功能剛更新、分頁還沒重新整理），或網站的 CSP 擋掉前端程式
 * @param {string} query searchQuery 整理過的關鍵字
 */
async function openCompareSearch(query) {
  const res = await askTab({type: "open_compare_search", data: {query}}, OPEN_SEARCH_TIMEOUT_MS)
  const ok = !!(res && res.ok)
  ga("popup", "compare_search", ok ? "panel" : "biggo")
  if(ok) {
    closePopup()
    return
  }
  const region = await getRegion()
  msg.send("util", "new_tab", {url: `https://${getRegionDomain(region)}/s/${encodeURIComponent(query)}/`})
  // 新分頁打開後 Chrome 會自己關掉 popup；Safari 不會，這裡自己關
  setTimeout(closePopup, 100)
}

/**
 * 「一鍵搜尋當頁商品」（has_feature 的 compare_product）：在目前分頁打開這件商品的一鍵比價面板（content/comparePanel.js 的 open）。
 * 內容腳本有回就關 popup：面板開好了，或網站的 CSP 擋掉前端程式時內容腳本已經自己改開 BigGo 搜尋（新分頁）。
 * 沒回（內容腳本跟背景頁斷線）就留著 popup
 */
async function openCompareProduct() {
  const res = await askTab({type: "open_compare_product"}, OPEN_SEARCH_TIMEOUT_MS)
  ga("popup", "compare_product", res ? (res.ok ? "panel" : "fallback") : "no_reply")
  if(res) {
    closePopup()
  }
}

/** 收藏清單開不了時改開的帳號頁（設定頁 Favorites 原本的行為） */
const FAVORITES_FALLBACK_URL = `https://${process.env.ACCOUNT_DOMAIN}/api/extension_redirect.php?r=userinfo`

/**
 * 設定頁的 Favorites（has_feature 的 favorites_panel）：在目前分頁的右上角打開「我的收藏」清單（content/favoritesPanel.js）。
 * 開不了就照舊開帳號頁：新分頁、chrome:// 頁、線上應用程式商店這些內容腳本跑不進去的頁面，
 * 或內容腳本還沒載入（擴充功能剛更新、分頁還沒重新整理）
 */
async function openFavoritesPanel() {
  const res = await askTab({type: "open_favorites_panel"}, OPEN_SEARCH_TIMEOUT_MS)
  const ok = !!(res && res.ok)
  ga("popup", "favorites_panel", ok ? "panel" : "tab")
  if(ok) {
    closePopup()
    return
  }
  msg.send("util", "new_tab", {url: FAVORITES_FALLBACK_URL})
  // 新分頁打開後 Chrome 會自己關掉 popup；Safari 不會，這裡自己關
  setTimeout(closePopup, 100)
}

/**
 * 首頁以圖搜尋送來的圖片（選檔、貼上的檔案是 ArrayBuffer，貼上的網址是字串）換成以圖搜尋面板收的 src：
 * 網址照用，檔案內容轉成 data URL（面板要拿它顯示圖片）。格式不對或太大回空字串
 * @param {unknown} image
 * @returns {string}
 */
function imageSearchSrc(image) {
  if(typeof image === "string") {
    if(/^https?:\/\//i.test(image)) {
      return image
    }
    // base64 每 3 個位元組變 4 個字
    const ok = /^data:image\/(png|jpeg|webp);base64,/i.test(image) && image.length <= IMAGE_SEARCH_MAX_BYTES / 3 * 4 + 64
    return ok ? image : ""
  }
  if(Object.prototype.toString.call(image) !== "[object ArrayBuffer]") {
    return ""
  }
  const type = imageSearchMimeType(image)
  if(!type || image.byteLength > IMAGE_SEARCH_MAX_BYTES) {
    return ""
  }
  return `data:${type};base64,${arrayBufferToBase64(image)}`
}

/**
 * 首頁的以圖搜尋（選檔或貼上）：在目前分頁打開以圖搜尋面板（跟右鍵選單同一條路，content.bundle.js 的 open_image_search）。
 * 開不了（新分頁、chrome:// 頁這些內容腳本跑不進去的頁面、內容腳本還沒載入、網站的 CSP 擋掉前端程式）
 * 就照舊上傳後開 BigGo 的結果頁
 * @param {string} src imageSearchSrc 換過的
 * @returns {Promise<string>} 開了面板回 "panel"；開結果頁回上傳的 key，上傳失敗回空字串（首頁會顯示圖片不能用）
 */
async function openImageSearch(src) {
  const res = await askTab({type: "open_image_search", data: {src}}, OPEN_SEARCH_TIMEOUT_MS)
  const ok = !!(res && res.ok)
  ga("image_search", "popup_upload", ok ? "panel" : "tab")
  if(ok) {
    return "panel"
  }
  return await msg.post("pop", "upload_image", src) || ""
}

window.addEventListener("load", async (e) => {
  listenBackground()

  if(isSafari()) {
    // 監聽cashback變化
    // safari需要檢查頁面跟現在的頁面是否match
    await checkPage()
    // 隱藏X按鈕
    document.getElementById("close").style.display = "none"
  }

  // 在支援的購物網站上開的（網址帶 nindex）還是其他網頁
  ga("popup", "open", nindex && `${nindex}`.includes("_") ? "store_site" : "other")

  const lang = getSitesLang()
  const tab = new Tab(lang)
  const navbar = new Navbar
  navbar.bind()

  navbar.set("home", tab.index.bind(tab))
  navbar.set("search", tab.search.bind(tab))
  navbar.set("account", tab.account.bind(tab))

  // 先開始查，跟 popup 的框出現同時進行（見 Tab.init）
  tab.init(getCashbackStore(nindex, tabId))

  // 兩個框都可能送訊息來，回覆要送回發問的那一個
  const iframeWindows = tab.windows
  const handleList = clientHandle()
  for (const method in handleList) {
    ListenInternal(method, handleList[method], iframeWindows)
  }

  // 商店頁（/popmenu/store.php）沒登入時按「啟用回饋」會送 swtich-tab，切到帳號頁
  ListenInternal("swtich-tab", tab => {
    navbar.clear()
    navbar.to(tab)
  })

  ListenInternal("close", closePopup)
  // 「回報問題」在首頁（home_v2）的 header 和帳號頁：框送 open_report，背景頁開表單（目前在看的賣場由背景頁自己查，見 reportEntry.js）。
  // Safari 上框裡的頁面直接送來這裡；新分頁打開後 Chrome、Firefox 會自己關掉 popup，Safari 不會，這裡自己關。
  // Chrome、Firefox 是框裡的 content script 直接送給背景頁（client/handle.js），不經過這裡
  ListenInternal("open_report", ({feature, nindex, product_id} = {}, _reply, source) => {
    if(!iframeWindows.includes(source)) {
      return
    }
    msg.send("util", "open_report", {feature, nindex, product_id})
    setTimeout(closePopup, 100)
  })
  // feature flag：Safari 上框裡的頁面直接問這裡（Chrome、Firefox 是框裡的 content script 自己回，見 client/handle.js）。
  // clientHandle 的版本只在 popup 的框裡才說支援 POPUP_FEATURES，跑在 popup 頁本身會回 false，所以這裡蓋掉：
  // 這兩個框問的，下面的 open_compare_search、open_compare_product、open_favorites_panel 一定接得到，回 true；其他照 clientHandle 的
  ListenInternal("has_feature", (f, reply, source) => {
    if(POPUP_FEATURES.includes(f) && iframeWindows.includes(source)) {
      reply(true)
      return
    }
    handleList.has_feature(f, reply)
  }, iframeWindows)
  // 只收 popup 自己這兩個框送的：Safari 上框裡的頁面直接送來；Chrome、Firefox 是框裡的 content script 轉來（client/handle.js），
  // 來源一樣是框的視窗。這裡蓋掉上面 clientHandle 註冊的同名 handler（那個只負責轉送）
  let searching = false
  ListenInternal("open_compare_search", async (data, _reply, source) => {
    const query = searchQuery(data && data.query)
    if(!iframeWindows.includes(source) || !query || searching) {
      return
    }
    searching = true
    try {
      await openCompareSearch(query)
    } finally {
      searching = false
    }
  })
  // 「一鍵搜尋當頁商品」：一樣只收這兩個框送的。框只在回 true 時顯示按鈕；回覆送回發問的框
  ListenInternal("has_current_product", async (_data, reply, source) => {
    if(!iframeWindows.includes(source)) {
      return
    }
    const res = await askTab({type: "has_current_product"}, HAS_PRODUCT_TIMEOUT_MS)
    reply(!!(res && res.ok))
  }, iframeWindows)
  let openingProduct = false
  ListenInternal("open_compare_product", async (_data, _reply, source) => {
    if(!iframeWindows.includes(source) || openingProduct) {
      return
    }
    openingProduct = true
    try {
      await openCompareProduct()
    } finally {
      openingProduct = false
    }
  })
  // 設定頁的 Favorites：一樣只收這兩個框送的。開的過程中再送來的不理
  let openingFavorites = false
  ListenInternal("open_favorites_panel", async (_data, _reply, source) => {
    if(!iframeWindows.includes(source) || openingFavorites) {
      return
    }
    openingFavorites = true
    try {
      await openFavoritesPanel()
    } finally {
      openingFavorites = false
    }
  })
  // 首頁的以圖搜尋：一樣只收這兩個框送的（Chrome、Firefox 由框裡的 content script 轉來，見 client/handle.js）。
  // 回覆送回發問的框；上傳中再送來的不理（框裡等同一個回覆）
  let imageSearching = false
  ListenInternal("upload_image", async (image, reply, source) => {
    if(!iframeWindows.includes(source) || imageSearching) {
      return
    }
    const src = imageSearchSrc(image)
    if(!src) {
      reply("")
      return
    }
    imageSearching = true
    let result = ""
    try {
      result = await openImageSearch(src)
    } catch(e) {
      console.error(e)
    } finally {
      imageSearching = false
    }
    reply(result)
    // 面板開在分頁上了，popup 擋在前面，關掉（開結果頁的話 Chrome 會自己關 popup）
    if(result === "panel") {
      closePopup()
    }
  }, iframeWindows)
  document.getElementById("close").addEventListener("click", closePopup)
})
