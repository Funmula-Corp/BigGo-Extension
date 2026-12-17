/**
 * 「我的收藏」清單：popup 設定頁（/popup/account）的 Favorites 打開的面板。
 * popup 問目前分頁的內容腳本（popmenu.js 的 open_favorites_panel → content.bundle.js），在這一頁的右上角打開。
 *
 * 清單整個是 extension.biggo.com 的 /favorites/panel 畫的（標題、關閉、搜尋、排序、清單、取消收藏、點商品開賣場），
 * 外掛只放外框：固定在右上角，點面板外面或按 Esc（焦點在面板外面時）關掉。
 * 跟歷史價格視窗一樣先嵌外掛的中轉頁（pages/price_history/relay.html?page=favorites），由它嵌遠端的頁面，訊息原樣轉送。
 *
 * 頁面送給 window.parent 的訊息（{source: "_biggo_", type, msg}），外掛不回訊息給頁面：
 *   ready             第一次畫好（拿掉外框的轉圈）
 *   close             按了關閉，或焦點在面板裡時按 Esc
 *   email_login       API 說沒登入：開登入頁
 *   favorite-changed  {nindex, oid, subscribed} 在清單裡取消收藏：這一頁的把手剛好是那件商品的話，收藏標記跟著變
 *   open-price-history {nindex, oid, title, price, symbol, currency, url, store: {name, image}}
 *                     按了商品的「歷史價格」：開歷史價格視窗（見下面的 openHistory）
 *
 * 只收自己這個 iframe 送的訊息：頁面上的腳本也能送一樣格式的訊息。
 * 不用 addInternalListener：它一個名稱只能掛一個處理函式，close、favorite-changed 跟商品頁的價格歷史面板同名，會互相蓋掉
 *
 * 歷史價格視窗跟以圖搜尋、一鍵比價的是同一個樣子（style/priceHistory.css 的外框，中間嵌 historyPanelUrl 的 /price_history/panel），
 * 但不用注入頁面的前端（PriceHistory.svelte）畫：那樣使用者收藏的商品會交到網頁環境，網頁上的腳本看得到。
 * 這裡直接畫在收藏清單的 closed shadow DOM 裡，蓋住整個視窗；關掉之後回到清單
 */
import verify from "../client/verify"
import { getSitesLang, i18n } from "../util.shared"
import { ga, emailLogin } from "./util"
import { syncFavorite } from "./dragIframe"
import { historyPanelUrl, PANEL_DAYS } from "./historyPanel"

const HOST_TAG = "biggo-favorites-panel"
// 歷史價格視窗的外框樣式，跟以圖搜尋、一鍵比價共用。清單打開時就先載，按「歷史價格」時已經好了
const HISTORY_CSS = "style/priceHistory.css"
// 中轉頁的 iframe 載完（遠端頁面也載完才算）之前顯示轉圈；遠端頁面送 ready 就拿掉
const CSS = `
:host { all: initial; }
.box {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483647;
  box-sizing: border-box;
  width: min(400px, calc(100vw - 32px));
  height: min(640px, calc(100vh - 32px));
  overflow: hidden;
  border-radius: 12px;
  background: #fff;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.18), 0 2px 8px rgba(15, 23, 42, 0.08);
}
iframe { display: block; width: 100%; height: 100%; border: 0; }
.loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #fff;
}
.loading[hidden] { display: none; }
.spinner {
  width: 24px;
  height: 24px;
  border: 3px solid #d7e9e8;
  border-top-color: #00857f;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 2.4s; } }
/* 歷史價格視窗：priceHistory.css 的 .history-backdrop 是蓋滿父層的，這層蓋滿整個視窗。
   下面幾條是以圖搜尋、一鍵比價面板自己的 CSS 才有的通用設定；用 :where 壓低權重，不蓋過 priceHistory.css 的 class */
.history-layer { position: fixed; inset: 0; z-index: 2147483647; }
:where(.history-layer) * { box-sizing: border-box; }
:where(.history-layer) button { font: inherit; color: inherit; cursor: pointer; }
:where(.history-layer) a { text-decoration: none; }
:where(.history-layer) :is(button, a):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
`
// 跟 PriceHistory.svelte 右上角同一個關閉圖示
const CLOSE_ICON = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l10 10M14 4L4 14"></path></svg>`

/** @type {HTMLElement|null} */
let host = null
/** @type {HTMLIFrameElement|null} */
let frame = null
/** @type {HTMLElement|null} */
let loading = null
/** @type {ShadowRoot|null} */
let root = null
/** @type {HTMLElement|null} 歷史價格視窗（開著時） */
let historyLayer = null
/** @type {HTMLIFrameElement|null} */
let historyFrame = null
// 歷史價格上次選的期間：同一頁再開別件商品時沿用，預設跟 BigGo 網站一樣是半年
let historyDays = 180

/** 中轉頁的網址：只帶語系，其他什麼都不給遠端頁面 */
export function favoritesPanelUrl() {
  const params = new URLSearchParams({ page: "favorites", lang: getSitesLang() })
  return chrome.runtime.getURL(`pages/price_history/relay.html?${params}`)
}

/**
 * 在這一頁打開收藏清單。已經開著就不再開一個
 * @returns {boolean} 開了（或本來就開著）；這一頁放不了（例如沒有 body 的頁面）回 false，popup 會改開新分頁
 */
export function open() {
  if(host && host.isConnected) {
    return true
  }
  const parent = document.body || document.documentElement
  if(!parent) {
    return false
  }

  host = document.createElement(HOST_TAG)
  root = host.attachShadow({ mode: "closed" })
  const style = document.createElement("style")
  style.textContent = CSS
  const historyCss = document.createElement("link")
  historyCss.rel = "stylesheet"
  historyCss.href = chrome.runtime.getURL(HISTORY_CSS)
  const box = document.createElement("div")
  box.className = "box"
  frame = document.createElement("iframe")
  frame.title = i18n("price_history_fav")
  frame.addEventListener("load", ready)
  loading = document.createElement("div")
  loading.className = "loading"
  loading.setAttribute("aria-hidden", "true")
  loading.innerHTML = `<span class="spinner"></span>`
  box.append(frame, loading)
  root.append(style, historyCss, box)

  window.addEventListener("message", onMessage)
  document.addEventListener("keydown", onKeydown, true)
  document.addEventListener("pointerdown", onPointerdown, true)
  // src 在 iframe 放進頁面前就設好，免得先載一次空白頁
  frame.src = favoritesPanelUrl()
  parent.append(host)
  ga("favorites_panel", "open", "")
  return true
}

/**
 * 關掉收藏清單
 * @param {string} [reason] GA 記關掉的方式：button（面板的關閉鈕或面板裡按 Esc）、esc、outside
 */
export function close(reason = "") {
  if(!host) {
    return
  }
  window.removeEventListener("message", onMessage)
  document.removeEventListener("keydown", onKeydown, true)
  document.removeEventListener("pointerdown", onPointerdown, true)
  host.remove()
  host = null
  frame = null
  loading = null
  root = null
  historyLayer = null
  historyFrame = null
  if(reason) {
    ga("favorites_panel", "close", reason)
  }
}

export function isOpen() {
  return !!(host && host.isConnected)
}

function ready() {
  if(loading) {
    loading.hidden = true
  }
}

function onMessage(e) {
  if(historyFrame && e.source === historyFrame.contentWindow) {
    onHistoryMessage(e.data)
    return
  }
  if(!frame || e.source !== frame.contentWindow || !verify(e.data)) {
    return
  }
  const data = e.data.msg
  switch(e.data.type) {
    case "ready":
      ready()
      break
    case "close":
      close("button")
      break
    case "email_login":
      // method 會直接接進登入頁的網址，不照頁面給的
      emailLogin("login")
      break
    case "favorite-changed":
      if(data && typeof data.nindex === "string" && typeof data.oid === "string" && typeof data.subscribed === "boolean") {
        syncFavorite(data.nindex, data.oid, data.subscribed)
      }
      break
    case "open-price-history":
      openHistory(data)
      break
  }
}

function onKeydown(e) {
  if(e.key !== "Escape" || !isOpen()) {
    return
  }
  // 焦點在面板外面時才會收到這裡（在面板裡的話是頁面自己送 close）
  e.stopPropagation()
  e.preventDefault()
  // 歷史價格視窗開著時只關視窗
  if(historyLayer) {
    closeHistory()
    return
  }
  close("esc")
}

function onPointerdown(e) {
  // 點在面板裡的話事件在 iframe 裡，不會到這裡；外框本身（陰影、圓角）算面板
  if(!isOpen() || e.composedPath().includes(host)) {
    return
  }
  close("outside")
}

/** 只放行 http(s) 的網址，不是就回空字串 */
function safeUrl(value) {
  if(typeof value !== "string" || !value || value.length > 2048) {
    return ""
  }
  try {
    const url = new URL(value)
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : ""
  } catch(e) {
    return ""
  }
}

/** 字串就截到 max 個字，不是字串就回空字串 */
function text(value, max) {
  return typeof value === "string" ? value.slice(0, max) : ""
}

/**
 * 檢查清單送來的商品。訊息只收自己那個 iframe 送的（中轉頁只轉 PRICE_HISTORY_DOMAIN 的），這裡再擋型別、長度和網址
 * @returns {{nindex: string, oid: string, title: string, price: number|null, currency: string, url: string, store: {name: string, image: string}}|null}
 */
export function historyItem(msg) {
  if(!msg || typeof msg !== "object") {
    return null
  }
  const { nindex, oid, price } = msg
  if(typeof nindex !== "string" || !/^[\w.-]{1,100}$/.test(nindex) || typeof oid !== "string" || !oid || oid.length > 200) {
    return null
  }
  const store = msg.store && typeof msg.store === "object" ? msg.store : {}
  return {
    nindex,
    oid,
    title: text(msg.title, 500),
    price: typeof price === "number" && Number.isFinite(price) ? price : null,
    // 面板查不到紀錄時拿來當現價的幣別：跟以圖搜尋、一鍵比價一樣給符號（NT$），沒有才給代碼
    currency: text(msg.symbol, 8) || text(msg.currency, 8),
    url: safeUrl(msg.url),
    store: { name: text(store.name, 100), image: safeUrl(store.image) },
  }
}

/**
 * 歷史價格視窗：外框（商店、標題、查看商品、關閉）照 PriceHistory.svelte，中間嵌 /price_history/panel（經中轉頁）。
 * 蓋住整個視窗（含收藏清單），點旁邊的背景、按關閉或 Esc 回到清單。再開別件商品時換掉原本的
 */
function openHistory(msg) {
  const item = historyItem(msg)
  if(!item || !root) {
    return
  }
  closeHistory(false)

  historyLayer = document.createElement("div")
  historyLayer.className = "history-layer"
  const backdrop = document.createElement("div")
  backdrop.className = "history-backdrop"
  backdrop.addEventListener("click", e => {
    if(e.target === backdrop) {
      closeHistory()
    }
  })
  const dialog = document.createElement("div")
  dialog.className = "history"
  dialog.setAttribute("role", "dialog")
  dialog.setAttribute("aria-modal", "true")
  dialog.setAttribute("aria-label", i18n("imgs_history"))
  dialog.tabIndex = -1
  dialog.addEventListener("keydown", trapFocus)

  const closeLabel = i18n("close")
  const closeTitle = `${closeLabel} (${i18n("key_esc")})`
  const head = document.createElement("div")
  head.className = "history-head"
  if(item.store.image) {
    const img = document.createElement("img")
    img.className = "history-store"
    img.alt = ""
    img.addEventListener("error", () => img.style.display = "none")
    img.src = item.store.image
    head.append(img)
  }
  if(item.store.name) {
    const name = document.createElement("span")
    name.className = "history-store-name"
    name.textContent = item.store.name
    head.append(name)
  }
  const title = document.createElement("span")
  title.className = "history-title"
  title.title = item.title
  title.textContent = item.title
  const closeIcon = document.createElement("button")
  closeIcon.type = "button"
  closeIcon.className = "history-close"
  closeIcon.setAttribute("aria-label", closeLabel)
  closeIcon.setAttribute("aria-keyshortcuts", "Escape")
  closeIcon.title = closeTitle
  closeIcon.innerHTML = CLOSE_ICON
  closeIcon.addEventListener("click", () => closeHistory())
  head.append(title, closeIcon)

  const body = document.createElement("div")
  body.className = "history-body framed"
  historyFrame = document.createElement("iframe")
  historyFrame.className = "history-frame"
  historyFrame.title = i18n("imgs_history")
  historyFrame.src = historyPanelUrl({ nindex: item.nindex, id: item.oid, days: historyDays, price: item.price, currency: item.currency })
  body.append(historyFrame)

  const foot = document.createElement("div")
  foot.className = "history-foot"
  if(item.url) {
    const view = document.createElement("a")
    view.className = "primary"
    view.href = item.url
    view.target = "_blank"
    view.rel = "noopener"
    view.textContent = i18n("imgs_history_view")
    foot.append(view)
  }
  const closeButton = document.createElement("button")
  closeButton.type = "button"
  closeButton.className = "secondary"
  closeButton.setAttribute("aria-keyshortcuts", "Escape")
  closeButton.title = closeTitle
  closeButton.textContent = closeLabel
  closeButton.addEventListener("click", () => closeHistory())
  foot.append(closeButton)

  dialog.append(head, body, foot)
  backdrop.append(dialog)
  historyLayer.append(backdrop)
  root.append(historyLayer)
  // 焦點從清單的 iframe 移到視窗上，Esc 才會先關視窗
  dialog.focus()
  ga("favorites_panel", "history_open", item.nindex)
}

/**
 * 關掉歷史價格視窗
 * @param {boolean} [refocus] 焦點放回清單（換開別件商品時不用）
 */
function closeHistory(refocus = true) {
  if(!historyLayer) {
    return
  }
  historyLayer.remove()
  historyLayer = null
  historyFrame = null
  if(refocus && frame) {
    frame.focus()
  }
}

/**
 * 歷史價格面板（/price_history/panel）送來的訊息：close 是焦點在面板裡時按了 Esc，set-days 是換了期間
 */
function onHistoryMessage(data) {
  if(!verify(data)) {
    return
  }
  if(data.type === "close") {
    closeHistory()
  } else if(data.type === "set-days" && PANEL_DAYS.includes(+data.msg)) {
    historyDays = +data.msg
  }
}

/** 焦點留在歷史價格視窗裡（iframe 也算一站，Tab 進去之後由那一頁自己處理），同 PriceHistory.svelte */
function trapFocus(e) {
  if(e.key !== "Tab" || !historyLayer || !root) {
    return
  }
  const dialog = e.currentTarget
  const focusables = [...dialog.querySelectorAll("a[href], button, iframe")]
  if(!focusables.length) {
    return
  }
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  const active = root.activeElement
  if(e.shiftKey && (active === first || active === dialog)) {
    e.preventDefault()
    last.focus()
  } else if(!e.shiftKey && active === last) {
    e.preventDefault()
    first.focus()
  }
}

export default { open, close, isOpen }
