/**
 * 一鍵比價：價格歷史面板底部的「一鍵比價」（content/priceWatchBar.js，由 content/dragIframe.js 接上）打開的面板。
 *
 * 面板跟以圖搜尋一樣是注入頁面的前端程式（frontend/svelte/compare），透過 window.postMessage 跟這裡要資料。
 * 頁面上任何腳本都能送一模一樣的訊息，所以這裡只回「目前這一頁的商品」的資料，不讓面板指定要查哪件商品。
 */
import * as FrontendSender from "../prototype/Sender/frontend"
import Receiver from "../prototype/Receiver/index"
import ContentReceiver from "../prototype/Receiver/content"
import { send } from "./messenger"
import { ga, emailLogin } from "./util"
import { getNindexRegion } from "../util.shared"
import { getRegionDomain } from "@shared/region"
import { getSiteList } from "@shared/sites"
import { refineRequest } from "../libs/comparePresets"
import { chatRequest, chatUrl, END_EVENTS } from "../libs/compareChat"

/** @type {{nindex: string, id: string}|null} 目前這一頁的商品（不是商品頁就沒有） */
let product = null

export function setProduct(nindex, id) {
  product = nindex && id ? { nindex, id } : null
}

export function hasProduct() {
  return !!product
}

/** 頁面自己標的商品名稱和圖片（og:title、og:image），面板左上角顯示用 */
function pageInfo() {
  const meta = name => {
    const el = document.querySelector(`meta[property="${name}"], meta[name="${name}"]`)
    return el && typeof el.content === "string" ? el.content.trim() : ""
  }

  let image = ""
  try {
    const url = new URL(meta("og:image"), location.href)
    image = url.protocol === "https:" || url.protocol === "http:" ? url.href : ""
  } catch (e) { }

  return { title: meta("og:title") || document.title.trim(), image }
}

/** 這一頁的商店名稱和圖示（sites 資料），面板的「從 momo 商品頁發起」和「你正在看」那一列用 */
async function storeInfo(nindex) {
  try {
    const site = (await getSiteList())[nindex]
    const name = site && site.item && typeof site.item.name === "string" ? site.item.name.trim() : ""
    const image = site && site.detail && typeof site.detail.image === "string" ? site.detail.image : ""
    return { name, image: /^https:\/\//.test(image) ? image : "" }
  } catch (e) {
    return { name: "", image: "" }
  }
}

let listening = false
// 上一次比價服務或 AI 助理回「要登入」（401）
let loginAsked = false
let lastLoginAt = 0
const LOGIN_INTERVAL_MS = 3000
// AI 助理：同時只跑一輪；兩則之間至少隔這麼久（頁面上的腳本也能送 compare_chat，不能讓它連發耗掉使用者的額度）
const CHAT_INTERVAL_MS = 1500
const CHAT_TURN = /^[a-z0-9]{6,32}$/
/** @type {chrome.runtime.Port|null} 正在跑的這一輪 */
let chatPort = null
let lastChatAt = 0

/** AI 助理的事件轉給面板。turn 是面板給的這一輪代號，面板靠它丟掉過時的事件 */
function sendChatEvent(turn, event) {
  FrontendSender.send("compare_chat_event", { turn, event })
}

/** 中止正在跑的這一輪（SPA 換商品）：背景頁收到斷線會停止讀串流，sparrowhawk 那邊也會停 */
function stopChat() {
  const port = chatPort
  chatPort = null
  if (port) {
    try {
      port.disconnect()
    } catch (e) { }
  }
}
function listen() {
  if (listening) return
  listening = true

  const rev = Receiver.getReceiver(ContentReceiver)
  rev.onMessage("compare_presets", async (_, reply) => {
    const asked = product
    if (!asked) {
      return reply({ error: true, current: null, presets: [] })
    }
    // 頁面標題只是備援：BigGo 查不到這件商品時，服務拿它來找
    const page = { ...pageInfo(), url: location.href.split("#")[0] }
    const result = await send("api", "get_compare_presets", { ...asked, page })
    // 背景頁沒有回應（擴充功能剛更新、背景頁出錯）時當成失敗，面板會給重試
    loginAsked = !!(result && result.login)
    reply({ ...(result || { error: true, current: null, presets: [] }), product: asked })
  })
  // 條件列：拿掉條件或打字之後重搜這一組。一樣只查目前這一頁的商品，面板送來的欄位先整理過（refineRequest）
  rev.onMessage("compare_refine", async (msg, reply) => {
    const asked = product
    const refine = refineRequest(msg)
    if (!asked || !refine) {
      return reply({ error: true, current: null, presets: [], preset: null })
    }
    const page = { ...pageInfo(), url: location.href.split("#")[0] }
    const result = await send("api", "refine_compare_preset", { ...asked, page, refine })
    loginAsked = !!(result && result.login)
    reply({ ...(result || { error: true, current: null, presets: [], preset: null }), product: asked })
  })
  // AI 助理：問一則。面板送來的欄位先整理過（chatRequest），商品和頁面網址用這裡自己的。
  // 先回覆「收到了」，回應的事件之後一個一個用 compare_chat_event 送過去
  rev.onMessage("compare_chat", (msg, reply) => {
    const asked = product
    const turn = typeof msg?.turn === "string" && CHAT_TURN.test(msg.turn) ? msg.turn : ""
    if (!chatAvailable(asked)) return reply({ error: "unavailable" })
    if (!asked || !turn) return reply({ error: "invalid" })
    const now = Date.now()
    if (chatPort || now - lastChatAt < CHAT_INTERVAL_MS) return reply({ error: "busy" })
    const body = chatRequest(msg, { product: asked, page: { title: pageInfo().title, url: location.href.split("#")[0] } })
    if (!body) return reply({ error: "invalid" })

    let port
    try {
      port = chrome.runtime.connect({ name: "compare_chat" })
    } catch (e) {
      // 擴充功能剛更新，這一頁的內容腳本已經跟背景頁斷了
      return reply({ error: "failed" })
    }
    lastChatAt = now
    chatPort = port
    let ended = false
    port.onMessage.addListener(event => {
      if (!event || typeof event.type !== "string" || ended) return
      if (END_EVENTS.includes(event.type)) ended = true
      // 沒登入：面板會顯示「登入 BigGo」，讓 compare_login 開得了登入視窗
      if (event.type === "no_login" || (event.type === "http_error" && event.status === 401)) loginAsked = true
      sendChatEvent(turn, event)
    })
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError
      if (chatPort === port) chatPort = null
      if (!ended) {
        ended = true
        sendChatEvent(turn, { type: "error", error: "interrupted" })
      }
    })
    port.postMessage(body)
    reply({ ok: true })
  })
  // 服務回 401（沒登入）時面板上的「登入 BigGo」。登入完成會收到 login_success（loginDone）。
  // 頁面上的腳本也能送這個訊息，所以只在服務回了「要登入」之後才開登入視窗，而且幾秒內只開一次
  rev.onMessage("compare_login", () => {
    const now = Date.now()
    if (!loginAsked || now - lastLoginAt < LOGIN_INTERVAL_MS) return
    lastLoginAt = now
    emailLogin()
  })
  rev.listen()
}

/** 這件商品能不能問 AI 助理：開放的地區（CHAT_REGIONS，正式站打那個地區的 BigGo 網站），或 build 時固定了 HAWK_API */
function chatAvailable(asked) {
  return !!asked && !!chatUrl(getNindexRegion(asked.nindex), { domainOf: getRegionDomain, fixed: process.env.HAWK_API })
}

/**
 * 開比價面板。有些網站的 CSP 會擋掉注入的前端程式，這時改到 BigGo 搜尋這件商品。
 * @returns {Promise<boolean>} 面板有沒有接手
 */
export async function open() {
  if (!product) return false
  ga("price_compare", "open", product.nindex)

  const ready = await Promise.race([
    FrontendSender.post("is_ready").then(Boolean).catch(() => false),
    new Promise(resolve => setTimeout(() => resolve(false), 500)),
  ])

  if (!ready) {
    const region = getNindexRegion(product.nindex)
    const query = encodeURIComponent(pageInfo().title)
    send("util", "create_tab", `https://${getRegionDomain(region)}/s/?q=${query}`)
    ga("price_compare", "open_fallback", product.nindex)
    return false
  }

  listen()
  FrontendSender.send("open_compare", { product, page: pageInfo(), store: await storeInfo(product.nindex), chat: chatAvailable(product) })
  return true
}

/** 登入完成（背景頁送的 login_success）：面板開過的話通知它，停在「需要登入」時會重新比價 */
export function loginDone() {
  if (listening) FrontendSender.send("compare_login_done")
}

/** SPA 換商品時關掉：面板上是上一件商品的結果。AI 助理還在回上一件商品的問題也一起停掉 */
export function close() {
  stopChat()
  FrontendSender.send("close_compare")
}

export default { setProduct, hasProduct, open, close, loginDone }
