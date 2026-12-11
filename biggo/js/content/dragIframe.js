import { getTemplateDom, injectStyle, getPriceHistory, emailLogin, closePageFeature, ga } from "./util"
import { getPageImage, i18n, getNindexISO, getSitesLang, isSafari } from "../util.shared"
import addInternalListener from "../iframe/biggo.internal.bundle"
import msg from "./messenger"
import buildAlert from "./dragIframeAlert"
import EventBus from "./EventBus"
import { getConfig } from "@shared/config"
import { isLogin } from "@core/shared/user"
import { getDragPricehistoryDays, setDragPricehistoryDays } from "@shared/status"
import createPriceWatchBar from "./priceWatchBar"
import comparePanel from "./comparePanel"

// hover之後要跳出視窗的時間
export const HOVER_TIME = 500
// hover離開之後的倒數時間
export const HOVER_LEAVE_TIME = 1500

// 可拖曳的邊界上下最大值
export const DRAG_MAX_HEIGHT = 30
// 把手底下要留的距離（把手本身約 52px 高，再留 30px）
const HANDLE_BOTTOM_SPACE = 30 + 52

/**
 * 把手的 top 限制在畫面內。
 * 以前下限是載入當下的視窗高度算好的固定值，存下來的位置也沒有檢查，視窗變矮（或換到比較矮的螢幕）之後把手會跑到畫面外。
 * 視窗矮到上下限顛倒時，以上限為準（寧可貼著上緣，不要跑出底部）
 * @param {number} top 想要的位置
 * @param {number} minTop 上緣（一般是 DRAG_MAX_HEIGHT；有回饋提醒時會往下讓）
 * @param {number} viewHeight 視窗高度
 * @returns {number}
 */
export function clampHandleTop(top, minTop, viewHeight) {
  const maxTop = viewHeight - HANDLE_BOTTOM_SPACE
  return Math.max(Math.min(top, maxTop), Math.min(minTop, Math.max(maxTop, DRAG_MAX_HEIGHT)))
}
// 預設最高高度
let DEFAULT_POSITION_MAX_HEIGHT = 30
const ROOT_DOM_ID = "_biggo_float_ph_wrap"

let isSubscribe = false
const SUBSCRIBE_BAR_ID = "_biggo_float_drag_subscribe"

// 用來控制一開始的視窗是否要一直開著的flag
let stillOpen = false

// 15sec setTimeout obj
let timeout15Obj = null
// blur setTimeout obj
let timeoutBlur = null
let timeoutLoaded = null

let cacheObj = null
// 每次 build、remove 都加一：SPA 換頁後，上一個商品還沒回來的歷史價格不能寫到新的把手上
let buildSeq = 0
// 進行中的歷史價格查詢 {buildId, promise}：同一個商品同時只查一次
let historyLoad = null
// 價格判讀上一次記到 GA 的結論，避免判讀卡重畫時重複記
let lastVerdictTone = ""

/** 監聽模組事件 */
EventBus.listen("drag_ph_set_max_height", height => {
  if(height) {
    DEFAULT_POSITION_MAX_HEIGHT = +height
  }
})

const anime = (() => {
  const clear = () => {
    const dom = document.getElementById("_biggo_diff_price")
    if(!dom || !dom.dataset) {
      return
    }

    for (const key in dom.dataset) {
      dom.removeAttribute(`data-${key}`)
    }
  }

  return {
    get time() {
      return document.documentElement.style.getPropertyValue("--biggo-loading-duration")
    },
    set time(ms) {
      document.documentElement.style.setProperty("--biggo-loading-duration", `${ms/1000}s`)
    },
    get width() {
      return document.documentElement.style.getPropertyValue("--biggo-loading-width")
    },
    set width(px) {
      document.documentElement.style.setProperty("--biggo-loading-width", `${px}px`)
    },
    clear,
    loadingImg() {
      document.getElementById("_biggo_drag_loading_img").style.display = null
      document.getElementById("_biggo_diff_img").style.display = "none"
    },
    loadedImg() {
      document.getElementById("_biggo_drag_loading_img").style.display = "none"
      document.getElementById("_biggo_diff_img").style.display = null
    },
    loading() {
      clear()
      document.getElementById("_biggo_diff_price").dataset.loading = true
    },
    loaded() {
      clear()
      document.getElementById("_biggo_diff_price").dataset.loaded = true
    },
    open() {
      clear()
      document.getElementById("_biggo_diff_price").dataset.open = true
    },
    close() {
      document.getElementById("_biggo_diff_price").removeAttribute("data-open")
    }
  }
})()

/**
 * 處理拖曳的類別
 */
class Drag {
  constructor() {
    this.originY = null

    this.isDragin = false
    this.isHover = false
    this.isClick = false
    this.clickFlag = false

    this.dragEnties = null
    this.hoverEnties = null
    this.clickEnties = null

    this.dom = null
    // 使用者拖到（或存下來）的位置；視窗變矮時把手會被推上來，變回來時回到這個位置
    this.preferredTop = null

    this.onHover = () => {}
    this.onBlur = () => {}
    this.onDrag = () => {}
    this.onClick = () => {}

    this.fnCloseDrag = this.getCloseDragFunction()
    this.fnOnDrag = this.getOnDragFunction()
  }

  /**
   * 掛載到dom
   * @param {HTMLElement} dom
   */
  mount(dom) {
    this.dom = dom
    this.bindEvent()
  }

  /**
   * 開始監聽事件
   */
  bindEvent() {
    this.dom.addEventListener("mouseleave", e => {
      this.isHover = false

      if(this.hoverEnties) {
        clearTimeout(this.hoverEnties)
      }

      if(this.isDraging || this.isClick) {
        return
      }

      clearTimeout(timeoutBlur)
      timeoutBlur = setTimeout(() => {
        this.onBlur()
      }, 200)
    })

    this.dom.addEventListener("mouseenter", e => {
      this.isHover = true

      if(this.isDraging) {
        return
      }

      this.onHover()
    })

    this.dom.addEventListener("mousedown", e => {
      // 只理會左鍵
      if(e.button !== 0) {
        return
      }
      // 馬上擋掉預設行為，不然按住拖的時候會選取頁面文字（Safari 特別明顯）。
      // 以前是 80ms 後真的開始拖才擋，那時候選取已經開始了
      e.preventDefault()
      // handle click
      this.isClick = true
      // 0.5s detect time for click event
      this.clickEnties = setTimeout(() => this.isClick = false, 500)

      this.dragEnties = setTimeout(() => {
        this.dragMouseDown(e)
      }, 80)

      if(this.hoverEnties) {
        clearTimeout(this.hoverEnties)
      }
    })

    this.dom.addEventListener("mouseup", e => {
      if(this.isClick) {
        this.onClick()
      }

      this.dragEnties && clearTimeout(this.dragEnties)
    })

    // 在 80ms 內移出把手才放開：mouseup 不會發生在把手上，計時器照樣會開始拖曳，
    // 之後就再也等不到放開，把手黏在滑鼠上。所以在整頁聽放開
    // （頁面換商品時把手會整個重建，舊的這些監聽看到把手已經不在頁面上就不做事）
    document.addEventListener("mouseup", () => {
      this.dragEnties && clearTimeout(this.dragEnties)
    }, true)

    // 拖曳中切走視窗（或在視窗外放開）也要結束
    window.addEventListener("blur", () => {
      if(this.isDraging) {
        this.closeDragElement()
      }
    })

    window.addEventListener("resize", () => {
      if(!this.isDraging && this.dom.isConnected) {
        this.placeAt(this.preferredTop ?? this.dom.offsetTop)
      }
    })
  }

  /**
   * 把手放到某個位置（會限制在畫面內）
   * @param {number} top
   * @param {number} minTop
   */
  placeAt(top, minTop = DRAG_MAX_HEIGHT) {
    this.dom.style.top = `${clampHandleTop(top, minTop, window.innerHeight)}px`
  }

  dragMouseDown(e) {
    e = e || window.event
    e.preventDefault()
    // get the mouse cursor position at startup:
    this.originY = e.clientY

    document.addEventListener("mouseup", this.fnCloseDrag)
    document.addEventListener("mousemove", this.fnOnDrag)

    this.dom.dataset.biggoDrag = 1
    this.isDraging = true

    this.onDrag()
  }

  elementDrag(e) {
    e = e || window.event
    // 滑鼠鍵已經放開，但放開的事件沒傳到這一頁（例如在跨網域的 iframe 上或視窗外放開）
    if(e.buttons === 0) {
      return this.closeDragElement()
    }
    e.preventDefault()
    // calculate the new cursor position:
    const newY = this.originY - e.clientY
    const top = this.dom.offsetTop - newY
    this.originY = e.clientY

    // set the element's new position:
    this.dom.style.top = `${clampHandleTop(top, DRAG_MAX_HEIGHT, window.innerHeight)}px`
  }

  closeDragElement() {
    if(!this.isDraging) {
      return
    }
    this.dom.removeAttribute("data-biggo-drag")

    document.removeEventListener("mouseup", this.fnCloseDrag)
    document.removeEventListener("mousemove", this.fnOnDrag)

    this.isDraging = false

    if(this.isHover) {
      this.onHover()
    }

    this.preferredTop = this.dom.offsetTop
    msg.send("config", "set_drag_config", {
      position: this.dom.offsetTop
    })
  }

  getCloseDragFunction() {
    return e => {
      this.closeDragElement(e)
    }
  }

  getOnDragFunction() {
    return e => {
      this.elementDrag(e)
    }
  }
}

/**
 * iframe物件 負責建構跟顯示
 */
class Iframe {
  /**
   * @constructor
   * @param {string} nindex
   * @param {string} pid
   * @param {number?} defPrice
   */
  constructor(nindex, pid, oid, defPrice=0, currency="") {
    this.iframeId = "_biggo_drag_iframe"

    this.wrap = null
    this.iframe = null
    this.init(nindex, pid, oid, defPrice, currency)

    this.isHover = false

    this.bindEvent()

    this.onBlur = () => {}
    this.onHover = () => {}
    // 底部那一列按了「一鍵比價」（processDragIframe 會換掉）
    this.onCompare = () => {}
  }

  async init(nindex, pid, oid, defPrice, currency) {
    this.nindex = nindex
    this.oid = oid
    this.pid = pid
    this.requestedPid = pid
    this.wrap = this.getIframeWrap()
    this.iframe = await this.getIframe(nindex, pid, oid, defPrice, currency)
    this.wrap.append(this.iframe)
    // 底部原本是「加入收藏」，改成「降價通知我」（設定通知時會一併加入收藏）。
    // 把手不等歷史價格就建了，按下去時現價可能還沒查到：先查一次（loadData；interactive 是使用者真的按的）
    const buildId = buildSeq
    this.wrap.append(this.createWatchBar(pid, () => watchData(defPrice, currency),
      interactive => loadHistory(buildId, nindex, pid, defPrice, interactive)))
  }

  createWatchBar(pid, getData, loadData = null) {
    return createPriceWatchBar({
      id: SUBSCRIBE_BAR_ID, nindex: this.nindex, pid, oid: this.oid, getData, loadData,
      onSubscribed: () => setSubscribe(true),
      // 一鍵比價只在認得出商品的頁面才有（content.bundle.js 的 comparePanel.setProduct）
      onCompare: comparePanel.hasProduct() ? () => this.onCompare() : null,
    })
  }

  /**
   * 面板裡換了規格：降價通知是以規格為單位，底部那一列要換成新規格的商品編號與現價。
   * 價格自己重抓，不直接用面板送來的數字。
   * @param {string} pid 新規格的商品編號（含規格）
   */
  async switchModel(pid) {
    if(!this.wrap) {
      return
    }

    // 以最後一次要求的規格為準：快速切換 A→B→A 時，比較晚回來的 B 不能蓋掉 A；B、C 的回應順序顛倒時也一樣
    this.requestedPid = pid
    if(pid === this.pid) {
      return
    }

    let history = await getHistoryInfo(this.nindex, pid, 90)
    if(this.requestedPid !== pid) {
      return
    }

    // 查不到（沒登入、登入過期，v2 要登入）也要換成新規格，降價通知才不會設在舊的規格上。
    // 現價等按下去時再查（watchData 給 null，不能退回 cacheObj：那是原本那個規格的）
    this.pid = pid
    const load = async interactive => {
      if(history) {
        return
      }
      const data = await getHistoryInfo(this.nindex, pid, 90, interactive)
      if(data && this.pid === pid) {
        history = data
      }
    }
    const old = this.wrap.querySelector(`#${SUBSCRIBE_BAR_ID}`)
    const bar = this.createWatchBar(pid, () => watchData(0, "", history || null), load)
    old ? old.replaceWith(bar) : this.wrap.append(bar)
    // 收藏是整件商品（oid）的，換規格不影響；新的那一列要補上已收藏的標記
    setSubscribe(isSubscribe)
  }

  bindEvent() {
    this.wrap.addEventListener("mouseenter", e => {
      this.isHover = true
      this.onHover()
    })

    this.wrap.addEventListener("mouseleave", e => {
      this.isHover = false
      clearTimeout(timeoutBlur)
      timeoutBlur = setTimeout(() => {
        this.onBlur()
      }, 200)
    })
  }

  getIframeWrap() {
    const div = document.createElement("div")
    div.style.position = "fixed"
    div.style.right = "25px"
    div.style.display = "none"
    div.style.height = `${IFRAME_MAX_HEIGHT + BAR_HEIGHT}px`
    div.style.width = "290px"
    div.style.zIndex = "2147483647"
    div.style.boxShadow = "0 6px 28px 0 rgba(0, 41, 83, 0.25)"
    div.style.overflow = "hidden"
    div.style.backgroundColor = "#fff"
    div.style.borderRadius = "10px"
    div.style.flexDirection = "column"
    div.id = this.iframeId + "-wrap"
    return div
  }

  async getIframe(nindex, pid, oid, defPrice, currency) {
    const days = await getDragPricehistoryDays()
    const lang = getSitesLang()
    // oid 是不含規格的商品編號：有規格的商品，面板頁面用它查出全部規格，顯示規格選單
    const model = oid && oid !== pid ? `&oid=${encodeURIComponent(oid)}` : ""
    const query = `?i=${nindex}&id=${pid}&lang=${lang}${defPrice?"&currency="+currency:""}${defPrice?"&price="+defPrice:""}&days=${days}&v=2${model}`
    const iframe = document.createElement("iframe")
    // Safari 會對這個 iframe 套用商品頁的 CSP（Yahoo、酷澎的 frame-src 不含 extension.biggo.com，面板會空白），
    // 所以先嵌外掛自己的中轉頁，再由它嵌遠端面板（見 pages/price_history/relay.js）。
    // 注意 Safari 不讓內容腳本讀外掛頁面 iframe 的 src（會拿到 webkit-masked-url://hidden/），參數要另外存，不要從 src 讀回來
    iframe.src = isSafari()
      ? chrome.runtime.getURL(`pages/price_history/relay.html${query}`)
      : `https://${process.env.PRICE_HISTORY_DOMAIN}/price_history/drag.php${query}`
    iframe.frameBorder = "0"
    iframe.id = this.iframeId
    iframe.style.height = `${IFRAME_MAX_HEIGHT}px`
    iframe.style.width = "290px"
    iframe.style.overflow = "hidden"
    iframe.scrolling = "no"
    iframe.style.borderRadius = "10px 10px 0 0"

    iframe.addEventListener("mouseover", () => {
      // 如果一開始是15sec的狀態 那就一併去除狀態
      if(timeout15Obj) {
        clearTimeout(timeout15Obj)
        timeout15Obj = null
        stillOpen = false
      }

      anime.open()
    })

    return iframe
  }

  isIframeExists() {
    return !!document.getElementById(this.iframeId)
  }

  isShow() {
    return this.wrap.style.display !== "none"
  }

  /**
   * 顯示iframe
   * @param {{top: number, height: number}} layout 見 layoutPanel
   */
  show({top, height}) {
    // 每次滑到把手都會呼叫；從收起來變成打開才記一次
    if(!this.isIframeExists() || this.wrap.style.display === "none") {
      ga("price_history", "open", this.nindex || "")
    }
    this.wrap.style.display = "flex"
    this.wrap.style.top = `${top}px`
    this.wrap.style.height = `${height + BAR_HEIGHT}px`
    if(this.iframe) {
      this.iframe.style.height = `${height}px`
    }

    if(!this.isIframeExists()) {
      document.body.append(this.wrap)
    }
  }

  /**
   * 隱藏iframe
   */
  hide() {
    this.wrap.style.display = "none"
    stillOpen = false
  }
}

/**
 * 降價通知要用的數字：現價、幣別符號、90 天最低價，history 是不是來自歷史價格。
 * 已登入時背景查到的 90 天價格歷史（cacheObj，見 loadHistory）；還沒查到、或沒有歷史的商品只有規格清單上的價格（沒有規格清單是 0）。
 */
function watchData(defPrice, currency, history = cacheObj) {
  const data = history
  if(!data || !(+data.current_price > 0)) {
    return {price: +defPrice || 0, symbol: currency || "", low: 0, history: false}
  }

  const since = Date.now() - 90 * 86400000
  const points = Array.isArray(data.price_history) ? data.price_history : []
  // 每個點的價格維持到下一個點，所以 90 天以前的最後一點也算在這 90 天內
  const inRange = points.filter((p, i) => +p.y > 0 && (p.x >= since || !points[i + 1] || points[i + 1].x > since)).map(p => +p.y)
  return {
    price: +data.current_price,
    symbol: data.symbol || "",
    low: Math.min(+data.current_price, ...inRange),
    history: true,
  }
}

const VERDICT_TONES = ["good", "warn", "neutral"]
/** 判讀卡（遠端頁面算的）把結論的短版送出來，顯示在收合的把手上 */
function showVerdict(verdict) {
  const dom = document.getElementById("_biggo_verdict_text")
  if(!dom) {
    return
  }

  // 繁中最長 10 個字（「比平常便宜 99%」），英文最長 13 個字（"At 90-day low"）；再長的交給樣式用刪節號收掉
  const short = verdict && typeof verdict.short === "string" ? verdict.short.trim().slice(0, 24) : ""
  dom.textContent = short
  dom.dataset.tone = short && VERDICT_TONES.includes(verdict.tone) ? verdict.tone : ""
  dom.style.display = short ? "" : "none"
}

let subTipInstance = null
async function subscribe(nindex, id) {
  if(!(await isLogin())) {
    emailLogin()
    return
  }

  msg.send("api", "subscribe", {nindex, id, type: !isSubscribe})
  ga("price_history", isSubscribe ? "favorite_remove" : "favorite_add", nindex)
  setSubscribe(!isSubscribe)

  if(!isSubscribe) {
    document.querySelector(".___biggo_sub_tip").style.transform = "translateX(0)"
    subTipInstance = setTimeout(() => {
      document.querySelector(".___biggo_sub_tip").style.transform = "translateX(100%)"
    }, 2000)
  } else {
    document.querySelector(".___biggo_sub_tip").style.transform = "translateX(100%)"
    clearTimeout(subTipInstance)
  }
}

async function setSubscribe(type) {
  if(!(await isLogin())) {
    return
  }

  const bar = document.getElementById(SUBSCRIBE_BAR_ID)
  const barText = document.getElementById("__biggo_ph_subscribe_bar_text")
  const drag = document.getElementById("_biggo_drag_sub_wrap")

  if(drag) {
    drag.dataset.sub = !type ? 0 : 1
  }

  if(bar) {
    bar.dataset.sub = !type ? 0 : 1
  }

  if(barText) {
    barText.innerText = !type ? i18n("price_history_add_to_fav") : i18n("price_history_favorited")
  }

  isSubscribe = type
}

/**
 * 判斷 API 回來的值是不是一筆歷史價格資料
 * 查無資料時值是空陣列，整包失敗時是 {result: false}，兩者都不算
 * @param {any} value
 * @returns {boolean}
 */
function isHistoryDoc(value) {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/**
 * 把手上的價格漲跌（現價跟上一次變動前比）。只有沒有規格清單的商品（defPrice 是 0）才顯示；
 * 多規格商品、還沒查到歷史價格時是持平，不寫金額
 * @param {Object|null} data 歷史價格（getHistoryInfo 的結果）
 * @param {string} nindex
 * @param {number} defPrice 規格清單上的價格；0 表示沒有規格清單
 */
function showPriceDiff(data, nindex, defPrice) {
  const img = document.getElementById("_biggo_diff_img")
  const text = document.getElementById("_biggo_diff_price_text")
  if(!img || !text) {
    return
  }

  let diffImg = getPageImage("ic_price-history_price-stable.svg")
  let localeDiffPrice = ""
  const points = data && Array.isArray(data.price_history) ? data.price_history : []
  if(defPrice === 0 && data && !data.multiple_product && points.length > 0) {
    const price = +data.current_price
    const lastPrice = points.length < 2 ? price : +points[points.length-2].y
    const diff = price - lastPrice
    if(Number.isFinite(diff) && diff !== 0) {
      diffImg = getPageImage(diff < 0 ? "ic_price-history_price-down.svg" : "ic_price-history_price-up.svg")
      localeDiffPrice = `${data.symbol || ""}${Math.abs(diff).toLocaleString(getNindexISO(nindex))}`
    }
  }

  img.src = diffImg
  text.textContent = localeDiffPrice
}

/**
 * 已登入時在背景查 90 天的歷史價格（v2 要登入，見 libs/sync.js；沒登入或查不到時什麼都不做，把手維持持平）。
 * 拿到後補上把手的漲跌、降價通知那一列的現價和 90 天最低價（cacheObj）。同一個商品同時只查一次，查不到的下次再查
 * @param {number} buildId 發起時的 buildSeq；換過商品就作廢
 * @param {boolean} [interactive] 使用者按了才查的（降價通知那一列）：登入過期時可以開分頁換新（Safari）。
 *   正在查的那一次是自動的、而且沒查到，就再查一次
 * @returns {Promise<void>}
 */
function loadHistory(buildId, nindex, pid, defPrice, interactive = false) {
  if(buildId !== buildSeq) {
    return Promise.resolve()
  }
  if(historyLoad && historyLoad.buildId === buildId) {
    if(!interactive || historyLoad.interactive) {
      return historyLoad.promise
    }
    return historyLoad.promise.then(() => {
      if(!cacheObj && buildId === buildSeq) {
        return loadHistory(buildId, nindex, pid, defPrice, true)
      }
    })
  }

  const promise = getHistoryInfo(nindex, pid, 90, interactive).then(history => {
    if(buildId !== buildSeq) {
      return
    }
    if(!history) {
      historyLoad = null
      return
    }

    cacheObj = history
    showPriceDiff(history, nindex, defPrice)
    // 金額變了，把手的寬度跟著變：讀取動畫用的寬度重量一次（processDragIframe 第一次量）
    setTimeout(() => {
      const dom = document.getElementById("_biggo_diff_price")
      if(dom && buildId === buildSeq) {
        anime.width = dom.clientWidth
      }
    }, 100)
  }, () => {
    if(historyLoad && historyLoad.buildId === buildId) {
      historyLoad = null
    }
  })
  historyLoad = {buildId, promise, interactive}
  return promise
}

/**
 * 從server拿歷史價格資料
 * @param {string} nindex
 * @param {string} pid
 * @param {number} day
 * @param {boolean} [interactive] 使用者操作觸發的：登入過期時可以開分頁換新（見 libs/siteAuth.js）
 * @returns {Object|false} 找不到資料時回 false
 */
async function getHistoryInfo(nindex, pid, day, interactive = false) {
  const item = `${nindex}-${pid}`
  const data = await getPriceHistory(item, day, interactive)

  if(!data) {
    return false
  }

  if(isHistoryDoc(data[item])) {
    return data[item]
  }

  // data 是以 doc id 為 key 的物件（查無資料時值為空陣列，或整包回 {result: false}），
  // 直接 for...of 會丟 TypeError: data is not iterable，要走 Object.values 取值。
  for (const _item of Object.values(data)) {
    if(isHistoryDoc(_item)) {
      return _item
    }
  }

  return false
}

/**
 * 計算顯示的視窗應該要在上面還是在下面
 * @param {number} offsetTop
 * @returns {number}
 */
// 面板（iframe）的高度：預設 520，螢幕矮時縮小，最矮 400（以前固定的高度）
const IFRAME_MAX_HEIGHT = 520
const IFRAME_MIN_HEIGHT = 400
// 底部「降價通知我」那一列
const BAR_HEIGHT = 38
// 面板開在把手下方時，面板頂端離把手頂端的距離；開在上方時面板底端離把手頂端的距離
const GAP_BELOW = 60
const GAP_ABOVE = 7
// 面板離畫面上下緣至少留多少
const VIEW_MARGIN = 8

/**
 * 面板放哪裡、多高。照舊：把手在畫面上半部就往下開、下半部往上開；
 * 那一邊連最矮的高度都放不下、另一邊放得下時才換邊。高度在 400～520 之間取放得下的最大值；
 * 真的放不下（畫面比面板還矮）就用最矮的高度，貼齊畫面邊緣。
 * 以前固定往下 +60、往上 -445（438 + 7），也不看畫面高度，把手拖到下面時面板會跑出畫面。
 * @param {number} handleTop 把手頂端離畫面頂端的距離
 * @param {number} viewHeight 可視高度
 * @returns {{top: number, height: number}} height 是 iframe 的高度，不含底部那一列
 */
export function layoutPanel(handleTop, viewHeight) {
  const space = {
    below: viewHeight - VIEW_MARGIN - (handleTop + GAP_BELOW) - BAR_HEIGHT,
    above: handleTop - GAP_ABOVE - VIEW_MARGIN - BAR_HEIGHT,
  }
  let side = viewHeight / 2 > handleTop ? "below" : "above"
  const other = side === "below" ? "above" : "below"
  if(space[side] < IFRAME_MIN_HEIGHT && space[other] >= IFRAME_MIN_HEIGHT) {
    side = other
  }

  const height = Math.max(IFRAME_MIN_HEIGHT, Math.min(IFRAME_MAX_HEIGHT, Math.floor(space[side])))
  const total = height + BAR_HEIGHT
  const top = side === "below" ? handleTop + GAP_BELOW : handleTop - GAP_ABOVE - total
  const maxTop = Math.max(VIEW_MARGIN, viewHeight - VIEW_MARGIN - total)
  return {top: Math.round(Math.min(Math.max(top, VIEW_MARGIN), maxTop)), height}
}

function calcIframeHeight(offsetTop) {
  return layoutPanel(offsetTop, window.innerHeight)
}

/**
 * on hover handle
 * @param {Iframe} iframeObj
 * @param {Drag} dragObj
 */
function onHover(iframeObj, dragObj) {
  const offsetTop = dragObj.dom.offsetTop
  if(offsetTop) {
    iframeObj.show(calcIframeHeight(offsetTop))
    anime.open()
    anime.time = HOVER_LEAVE_TIME
  }

  clearTimeout(timeoutLoaded)
  clearTimeout(timeoutBlur)
}

// 面板設定選單的「關閉歷史價格」：拿掉面板，並把功能關掉（有登入時同步到帳號）
function destroyDrag() {
  remove()
  closePageFeature("priceHistory")
}

/**
 * on blur handle
 * @param {Iframe} iframeObj
 * @param {Drag} dragObj
 * @returns {Function}
 */
function onBlur(iframeObj, dragObj) {
  return () => {
    anime.loadedImg()

    if(stillOpen) {
      return
    }

    if(iframeObj.isShow() && !iframeObj.isHover && !dragObj.isHover) {
      anime.loading()
    }

    clearTimeout(timeoutLoaded)
    timeoutLoaded = setTimeout(() => {
      if(!iframeObj.isHover && !dragObj.isHover) {
        iframeObj.hide()
        anime.loaded()
      }
    }, HOVER_LEAVE_TIME)
  }
}

/**
 * on drag hadnle
 * @param {Iframe} iframeObj
 * @param {Drag} dragObj
 * @returns {Function}
 */
function onDrag(iframeObj, dragObj) {
  return () => {
    iframeObj.hide()
    anime.clear()
  }
}

/**
 * 監聽傳出來的事件
 * @param {Iframe} iframeObj
 */
function bindInternalEvent(iframeObj) {
  // 監聽關閉事件。只收這個面板送的：以圖搜尋、一鍵比價的歷史價格視窗（/price_history/panel）按 Esc 也送 close
  addInternalListener("close", (_, __, source) => {
    if(!iframeObj.iframe || source !== iframeObj.iframe.contentWindow) {
      return
    }
    ga("price_history", "close", iframeObj.nindex || "")
    iframeObj.hide()
    anime.clear()
  })

  // 面板設定選單（drag.php 的 #option-config）：drag.esm.js 用 BigGo.sendParent(data-config 的值) 送來，
  // 訊息名稱是變數，搜字串找不到，但這四個都還在用
  // 監聽關閉整個功能
  addInternalListener("destory-drag", async () => {
    ga("price_history", "mode", "destory-drag")
    const _isLogin = await isLogin()
    if(!_isLogin) {
      return buildAlert({onSubmit: destroyDrag})
    }

    destroyDrag()
  })

  // 監聽設定預設放大
  addInternalListener("def-full", () => {
    ga("price_history", "mode", "def-full")
    msg.send("config", "set_drag_config", {
      default: "def-full"
    })
  })

  // 監聽設定預設縮小
  addInternalListener("def-min", () => {
    ga("price_history", "mode", "def-min")
    msg.send("config", "set_drag_config", {
      default: "def-min"
    })
  })

  // 監聽設定顯示15秒後關閉
  addInternalListener("15sec", () => {
    ga("price_history", "mode", "15sec")
    msg.send("config", "set_drag_config", {
      default: "15sec"
    })
  })

  // 監聽使前端可以拿到快取的price history資料
  addInternalListener("get-cache-pricehistory", (_, reply) => {
    reply(cacheObj)
  })

  // 設定預設天數
  addInternalListener("set-def-days", days => {
    ga("price_history", "days", `${+days}`)
    setDragPricehistoryDays(+days)
  })

  // 價格判讀卡的結論（短版），顯示在收合的把手上
  addInternalListener("price-verdict", verdict => {
    showVerdict(verdict)
    // 判讀卡每次重畫都會送；同一個結論只記一次（label 是 good／warn／neutral，沒有結論的不記）
    const tone = verdict && typeof verdict.short === "string" && verdict.short.trim() ? `${verdict.tone}` : ""
    if(tone && tone !== lastVerdictTone) {
      lastVerdictTone = tone
      ga("price_history", "verdict", tone)
    }
  })

  // 面板 header 的收藏按鈕（drag.php 的 #favorite）收藏或取消成功：同步把手上的收藏標記。
  // 收藏是整件商品的，換過規格也一樣比 oid。頁面上的腳本也能送同樣格式的訊息，所以只聽自己這個 iframe 送的
  // （Safari 經過 pages/price_history/relay.html 轉送，來源一樣是這個 iframe 的視窗）
  addInternalListener("favorite-changed", (data, _, source) => {
    if(!iframeObj.iframe || source !== iframeObj.iframe.contentWindow) {
      return
    }
    const oid = data && data.oid
    if(typeof oid !== "string" || !iframeObj.oid || oid !== iframeObj.oid) {
      return
    }
    setSubscribe(!!data.subscribed)
  })

  // 面板裡的規格選單換了規格。只接受同一件商品底下的規格
  addInternalListener("price-model", model => {
    const id = model && typeof model.id === "string" ? model.id : ""
    if(!iframeObj.oid || !id.startsWith(`${iframeObj.oid}-`) || id.length > 300) {
      return
    }

    ga("price_history", "model_switch", iframeObj.nindex || "")
    iframeObj.switchModel(id).catch(console.error)
  })
}

async function getModleList(nindex, id) {
  return msg.post("api", "get_product_model_list", {nindex, id})
}

/**
 * 主要處理程序
 * @param {Object} data
 * @param {string} nindex
 * @param {string} pid
 * @param {number} defPrice
 * @param {Object} config
 * @returns {Promise}
 */
async function processDragIframe(data, nindex, pid, oid, defPrice, currency, config) {
  // 取得包裝iframe的dom
  const dom = document.getElementById(ROOT_DOM_ID)

  // 建構需要的物件
  const dragObj = new Drag
  dragObj.mount(dom)

  // 設定最後一次的高度（限制在畫面內；有回饋提醒時不要高過提醒）
  if(config.position) {
    dragObj.preferredTop = Math.max(+config.position, DEFAULT_POSITION_MAX_HEIGHT)
    dragObj.placeAt(dragObj.preferredTop, DEFAULT_POSITION_MAX_HEIGHT)
  } else {
    dragObj.placeAt(dom.offsetTop)
  }
  setSubscribe(isSubscribe)

  const dragSubscribeBtn = document.getElementById("_biggo_drag_sub_wrap")
  dragSubscribeBtn.addEventListener("mousedown", e => {
    e.preventDefault()
    e.stopPropagation()
  })
  dragSubscribeBtn.addEventListener("click", e => {
    e.preventDefault()
    e.stopPropagation()
    subscribe(nindex, oid)
  })

  const iframeObj = new Iframe(nindex, pid, oid, defPrice, currency)

  // 綁定callback
  iframeObj.onBlur = dragObj.onBlur = onBlur(iframeObj, dragObj)
  iframeObj.onHover = () => {
    anime.time = HOVER_LEAVE_TIME
    anime.open()
    clearTimeout(timeoutLoaded)
    clearTimeout(timeoutBlur)
  }
  dragObj.onHover = () => {
    anime.open()
    if(!iframeObj.isShow()) {
      anime.loadingImg()
    }
    dragObj.hoverEnties = setTimeout(() => {
      anime.loadedImg()
      onHover(iframeObj, dragObj)
    }, HOVER_TIME)
  }
  dragObj.onClick = () => {
    anime.open()
    anime.loadedImg()
    // 同一個實作 所以先用跟hover一樣的handle
    onHover(iframeObj, dragObj)
  }
  dragObj.onDrag = onDrag(iframeObj, dragObj)
  iframeObj.onCompare = () => {
    clearTimeout(dragObj.hoverEnties)
    clearTimeout(timeout15Obj)
    // 比價面板從右邊整個滑出來，歷史價格面板先收掉，免得關掉比價後還掛在那邊
    iframeObj.hide()
    anime.clear()
    comparePanel.open()
  }
  // handle close event
  bindInternalEvent(iframeObj)

  // 先檢查上次有沒有設定
  const mode = config.default
  if(mode === "15sec" || mode === "def-full") {
    setTimeout(() => {
      iframeObj.show(calcIframeHeight(dragObj.dom.offsetTop))
      stillOpen = true
    }, 0)
  }

  // 價格漲跌：還沒查到歷史價格時是持平，查到後 loadHistory 會再畫一次
  showPriceDiff(data, nindex, defPrice)
  document.getElementById("_biggo_drag_loading_img").src = getPageImage("loading.svg")
  document.querySelector(".___biggo_sub_tip").textContent = i18n("price_history_sub_tip")

  setTimeout(() => {
    anime.width = document.getElementById("_biggo_diff_price").clientWidth
    if(mode === "15sec") {
      anime.time = 17000
      anime.loading()

      timeout15Obj = setTimeout(() => {
        anime.loaded()
        iframeObj.hide()
      }, 1000 * 15)
    }
  }, 100)
}

/**
 * 有規格的商品，面板一開始顯示哪個規格：最便宜的（同價取清單裡排前面的）。
 * 以前固定取清單最後一個，常常跟頁面上的價格差很多（例如頁面是 1 包 $23，面板是 36 包 $992）。
 * 沒有任何有效價格時退回最後一個（舊的行為）。
 * @param {Record<string, {price: number, currency: string}>} modelList
 * @returns {string}
 */
export function cheapestModelId(modelList) {
  const ids = Object.keys(modelList)
  let best = ""
  for(const id of ids) {
    const price = +(modelList[id] && modelList[id].price)
    if(price > 0 && (!best || price < +modelList[best].price)) {
      best = id
    }
  }

  return best || ids[ids.length - 1] || ""
}

/**
 * 建立整個功能
 * @param {string} nindex
 * @param {string} pid
 * @returns {Promise<boolean|null>}
 */
export async function build(nindex, pid) {
  const config = await getConfig()
  if(!config.pageFeature.priceHistory) {
    return false
  }

  /** @type {Record<string, {price: number, currency: string}>} */
  const modelList = await getModleList(nindex, pid)
  // 這兩個選項都是防止資料是空的
  let defPrice = 0
  let currency = ""
  const oid = pid

  if(typeof modelList === "object" && Object.keys(modelList).length > 0) {
    const modelId = cheapestModelId(modelList)
    pid = `${pid}-${modelId}`
    defPrice = +modelList[modelId].price
    currency = modelList[modelId].currency
  }

  // 不等歷史價格，把手先用持平建起來；面板（iframe）自己查資料。
  // 以前外掛自己查不到歷史價格（而且沒有規格清單）就不建把手。歷史價格改成要登入或在網頁裡解題（v2，見 libs/sync.js）之後，
  // 外掛只有登入時查得到，照舊的做法沒登入的人會整個看不到把手。
  // 已登入時另外在背景查（loadHistory），拿到後補上把手的漲跌、降價通知那一列的現價和 90 天最低價
  const buildId = ++buildSeq
  cacheObj = null
  historyLoad = null

  injectStyle("dragIframe.css")
  const dom = await getTemplateDom("drag_price_history.html")
  document.body.append(dom)

  const initSub = async () => setSubscribe(await msg.post("api", "is_subscribe", {nindex, id: oid}))
  if(await isLogin()) {
    loadHistory(buildId, nindex, pid, defPrice)
    await initSub()
  } else {
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      if(request.type === "login_success") {
        initSub()
        loadHistory(buildId, nindex, pid, defPrice)
      }
    })
  }

  return new Promise(resolve => {
    setTimeout(() => {
      // 歷史價格比這裡早回來的話（很少見）直接用
      resolve(processDragIframe(cacheObj, nindex, pid, oid, defPrice, currency, config.dragPriceHistory))
    }, 0)
  })
}

/**
 * 功能 rollback
 */
export async function remove() {
  // SPA 換頁會先 remove 再 build，不清掉的話下一個商品在 build 失敗時，
  // get-cache-pricehistory 會回上一個商品的歷史價格
  cacheObj = null
  // 上一個商品還沒回來的歷史價格作廢
  buildSeq++
  historyLoad = null

  const dom = document.getElementById(ROOT_DOM_ID)
  if(dom) {
    dom.remove()
  }

  const iframe = document.getElementById("_biggo_drag_iframe")
  if(iframe) {
    iframe.remove()
  }

  const iframeWrap = document.getElementById("_biggo_drag_iframe-wrap")
  if(iframeWrap) {
    iframeWrap.remove()
  }
}

export default {
  build,
  remove
}
