import ListenInternal from "@/iframe/biggo.internal.bundle"
import { getParameter } from "./util/util"
import { isSafari, getSitesLang } from "@/util.shared"
import clientHandle from "@/client/handle"
import msg from "@/content/messenger"
import Receiver from "@/prototype/Receiver/index"
import PopupReceiver from "@/prototype/Receiver/popup"
import { isLogin as isUserLogin } from "@shared/user"
import { isActivity } from "@shared/cashback"

// 遠端頁面晚一點才開始載（見 Tab.init），連線先建起來，不要連這段時間也浪費掉
const preconnect = document.createElement("link")
preconnect.rel = "preconnect"
preconnect.href = `https://${process.env.API_DOMAIN}`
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
    return `https://${process.env.API_DOMAIN}/popmenu/${page}.php?lang=${this.lang}&browser=${process.env.BROWSER}`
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

  init() {
    // 一律先開首頁（以圖搜尋）。以前在購物網站上會先開那個賣場的商店頁（回饋說明與啟用），
    // 2026-11-30 起改成首頁，商店頁整個放棄、標記移除；回饋還能從頁面上的商店說明與閒置提醒啟用
    const url = this.url("home")

    this.show("home")
    // 瀏覽器要等這一頁（含裡面的 iframe）載入告一段落，才把 popup 的框顯示出來。
    // 在 load 事件裡直接換 iframe 的網址，「載入中」的狀態就不會結束：使用者按了圖示，要等遠端頁面整個載完才看得到框。
    // 所以晚一點點再開始載，讓框先出現
    setTimeout(() => {
      // 這段時間內使用者已經按了底下的圖示的話，那邊會自己載
      if(!this.started.home) {
        this.load("home", url)
      }
      this.callback()
    }, REMOTE_START_DELAY_MS)
  }

  index() {
    this.open("home", this.url("home"))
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

  tab.init()

  // 兩個框都可能送訊息來，回覆要送回發問的那一個
  const iframeWindows = tab.windows
  const handleList = clientHandle()
  for (const method in handleList) {
    ListenInternal(method, handleList[method], iframeWindows)
  }

  // 【待移除】popup 的商店頁（extension.biggo.com /popmenu/store.php）2026-11-30 放棄，新版外掛不會再開它；只有商店頁會送 swtich-tab（沒登入時切到帳號頁）。確認後移除
  ListenInternal("swtich-tab", tab => {
    navbar.clear()
    navbar.to(tab)
  })

  const close = () => {
    window.open('', '_parent', '')
    window.close()
    msg.send("pop", "close")
  }
  ListenInternal("close", close)
  document.getElementById("close").addEventListener("click", close)
})
