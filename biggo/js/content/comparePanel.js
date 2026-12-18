/**
 * 一鍵比價：價格歷史面板底部的「一鍵比價」（content/compareBar.js，由 content/dragIframe.js 接上）打開的面板。
 * 同一個面板也是 popup 搜尋框的搜尋結果（搜尋模式，openSearch）：在目前這個分頁打開，直接用關鍵字搜尋。
 *
 * 面板跟以圖搜尋一樣是注入頁面的前端程式（frontend/svelte/compare），透過 window.postMessage 跟這裡要資料。
 * 頁面上任何腳本都能送一模一樣的訊息，所以這裡只回「目前這一頁的商品」的資料，不讓面板指定要查哪件商品；
 * 搜尋模式也一樣，關鍵字和地區用 popup 送來、這裡記下的，面板只能選頁數、排序和價格範圍。
 */
import * as FrontendSender from "../prototype/Sender/frontend"
import Receiver from "../prototype/Receiver/index"
import ContentReceiver from "../prototype/Receiver/content"
import { send } from "./messenger"
import { ga, emailLogin } from "./util"
import { getNindexRegion, isSpecOf } from "../util.shared"
import { historyPanelUrl } from "./historyPanel"
import { getRegion, getRegionDomain } from "@shared/region"
import { getSiteList } from "@shared/sites"
import { refineRequest, searchRequest, searchQuery, searchTarget, SEARCH_REGIONS, STREAM_PORT, PROGRESS_EVENTS } from "../libs/comparePresets"
import { isSupportedNindex } from "@shared/regionDomain"
import { chatRequest, chatUrl, chatRegion, END_EVENTS } from "../libs/compareChat"

/** @type {{nindex: string, id: string}|null} 目前這一頁的商品（不是商品頁就沒有） */
let product = null
/**
 * @type {{nindex: string, id: string}|null} SPA 換網址（leave）時的那件商品：等新的網址認出商品（setProduct）
 * 或確定不是商品頁（settle）才決定要不要關面板。同一件商品（選規格、換圖片也會換網址）就不關
 */
let leaving = null
// 面板現在是哪一種：product（這一頁的商品）｜search（popup 的搜尋框）。
// 搜尋模式跟這一頁是什麼商品無關，SPA 換網址也不關面板
let mode = "product"
/** @type {{query: string, region: string}|null} 搜尋模式的這次搜尋（popup 送來的關鍵字、外掛設定的地區） */
let search = null

function sameProduct(a, b) {
  return !!a && !!b && a.nindex === b.nindex && String(a.id) === String(b.id)
}

export function setProduct(nindex, id) {
  product = nindex && id ? { nindex, id } : null
  const left = leaving
  leaving = null
  if (left && !sameProduct(left, product) && mode === "product") close()
}

/** SPA 換網址：先不認任何商品（面板送來的請求都不收），面板和 AI 助理還在回的這一輪先留著 */
export function leave() {
  if (product) leaving = product
  product = null
}

/** 新的網址處理完了還沒認出商品（不是商品頁、查不到）：換頁前那件商品的面板關掉 */
export function settle() {
  if (!leaving) return
  leaving = null
  if (mode === "product") close()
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
  const ogImage = meta("og:image")
  // 空字串用 location.href 解析會變成這一頁自己的網址，所以沒有就不解析
  if (ogImage) {
    try {
      const url = new URL(ogImage, location.href)
      image = url.protocol === "https:" || url.protocol === "http:" ? url.href : ""
    } catch (e) { }
  }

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
// 服務回「要登入」（401）：比價（含條件重搜）和 AI 助理分開記，免得一邊成功把另一邊要的登入蓋掉。
// 比價每次回來都照結果重設；AI 助理要等登入完成（loginDone）或下一輪成功才清掉
let compareLoginAsked = false
let chatLoginAsked = false
let lastLoginAt = 0
const LOGIN_INTERVAL_MS = 3000
// 登入完成之前最多開幾次登入視窗：使用者關掉視窗再按幾次還開得了，頁面上的腳本也不能一直開
const LOGIN_MAX = 3
let loginOpened = 0
// 比價、條件重搜、AI 助理都會打 LLM，頁面上的腳本也能送這些訊息，不能讓它連發耗掉使用者的額度：
// 每一種在同一件商品上同時只跑一個，兩次之間至少隔這麼久（比價、條件重搜太快的會等到時間到再送）
const COMPARE_INTERVAL_MS = 1500
const CHAT_INTERVAL_MS = 1500
// 搜尋模式往下捲載下一頁：一般搜尋，不打 LLM，間隔短一點
const SEARCH_INTERVAL_MS = 500
// 搜尋模式在面板上換關鍵字：兩次之間至少隔這麼久，太快的等到時間到再換（只換成最後一次的）。
// 翻頁的節流是每個關鍵字分開算的，不限制換關鍵字的話，頁面上的腳本可以一次打很多個不同的關鍵字
const SEARCH_QUERY_INTERVAL_MS = 1000
let queryTimer = 0
let lastQueryAt = 0
// 搜尋結果列過的商品（nindex\nid）：歷史價格只查這些，頁面上的腳本不能拿面板去查別的商品。
// 新的放後面，超過上限丟掉最舊的。上限要涵蓋面板還看得到的：一次搜尋往下捲到底（200 頁）有 5000 筆，
// 面板另外快取 10 次搜尋，丟早了那些商品會查不到歷史價格。只記列過的，所以沒捲那麼多時用不到這麼多
const HISTORY_ITEMS_MAX = 50000
const historyItems = new Set()
function rememberHistoryItem(nindex, id) {
  const key = `${nindex}\n${id}`
  historyItems.delete(key)
  historyItems.add(key)
  while (historyItems.size > HISTORY_ITEMS_MAX) historyItems.delete(historyItems.values().next().value)
}
// 搜尋模式：AI 助理在這一頁搜過的關鍵字（背景頁轉來的 products 事件）。面板看 AI 那一組時拿它照一般搜尋重搜，
// compare_search 只收目前的關鍵字和這些（searchTarget），頁面上的腳本不能拿面板去搜別的。不跟著換搜尋清掉：
// 面板的快取還留著之前那幾次搜尋的 AI 那幾組，回去看還要能往下載（快取 10 次搜尋，每次的對話可能搜好幾次）
const AI_QUERIES_MAX = 200
const aiQueries = new Set()
function rememberAiQuery(value) {
  const query = searchQuery(value)
  if (!query) return
  aiQueries.delete(query)
  aiQueries.add(query)
  while (aiQueries.size > AI_QUERIES_MAX) aiQueries.delete(aiQueries.values().next().value)
}
const CHAT_TURN = /^[a-z0-9]{6,32}$/
/** @type {chrome.runtime.Port|null} 正在跑的這一輪 */
let chatPort = null
/** @type {(() => void)|null} 這一輪還沒結束就停掉時，告訴面板「中斷了」 */
let chatInterrupt = null
let lastChatAt = 0

/**
 * 比價、條件重搜、搜尋模式翻頁的節流（每件商品、每個搜尋分開算）：一模一樣的請求還在跑就共用結果；
 * 同一件商品有別的請求還在跑就不送（回 {error, busy}，面板當成失敗；搜尋模式的面板會等一下再要）；
 * 離上一次開始不到 lane.interval 的等到時間到再送，使用者馬上重試不會被擋。
 * 不同商品不互擋：SPA 換商品時上一件可能還在跑（頁面上的腳本指定不了商品，只能是目前這一頁的）。
 * 一定會 resolve：背景頁沒回應、擴充功能剛更新（sendMessage 直接丟錯）都回 null，面板馬上顯示失敗，不用等到逾時
 * @param {{interval: number, runs: Map<string, {key: string, promise: Promise<any>}>, lastAt: Map<string, number>}} lane 一種請求一條
 * @param {string} product 哪件商品（nindex、id）或哪個搜尋（地區、關鍵字）
 * @param {string} detail 同一件商品的哪個請求（條件重搜的條件、搜尋的頁數和排序）
 * @param {() => Promise<any>} task
 */
function throttled(lane, product, detail, task) {
  const key = `${product}\n${detail}`
  const running = lane.runs.get(product)
  if (running) return running.key === key ? running.promise : Promise.resolve({ error: true, busy: true })
  const now = Date.now()
  const wait = Math.max(0, (lane.lastAt.get(product) || 0) + lane.interval - now)
  lane.lastAt.set(product, now + wait)
  const run = { key, promise: null }
  run.promise = new Promise(resolve => setTimeout(resolve, wait))
    .then(task)
    .catch(() => null)
    .finally(() => {
      if (lane.runs.get(product) === run) lane.runs.delete(product)
    })
  lane.runs.set(product, run)
  return run.promise
}
const presetsLane = { interval: COMPARE_INTERVAL_MS, runs: new Map(), lastAt: new Map() }
const refineLane = { interval: COMPARE_INTERVAL_MS, runs: new Map(), lastAt: new Map() }
const searchLane = { interval: SEARCH_INTERVAL_MS, runs: new Map(), lastAt: new Map() }

function productScope(asked) {
  return `${asked.nindex}\n${asked.id}`
}

/** @type {string} 面板最近一次要比價時給的代號：分段回傳中途的事件帶著它，面板靠它丟掉上一次的 */
let presetsTurn = ""

/**
 * 跟背景頁要分段回傳的比價結果（port，libs/comparePresets.js 的 streamComparePresets）。
 * 中途的事件（先給相似商品、再給分組、每組判斷完）轉給面板，最後 resolve 整包的結果。
 * 一定會 resolve：背景頁沒回、擴充功能剛更新（connect 直接丟錯）、中途斷線都回 null
 * @param {{nindex: string, id: string}} asked
 * @param {{title: string, image: string, url: string}} page
 */
function streamPresets(asked, page) {
  return new Promise(resolve => {
    let port
    try {
      port = chrome.runtime.connect({ name: STREAM_PORT })
    } catch (e) {
      return resolve(null)
    }
    let settled = false
    const finish = result => {
      if (settled) return
      settled = true
      resolve(result)
    }
    port.onMessage.addListener(message => {
      if (!message || settled) return
      if (message.result !== undefined) return finish(message.result || null)
      const event = message.event
      if (event && PROGRESS_EVENTS.includes(event.type) && presetsTurn) {
        FrontendSender.send("compare_presets_event", { turn: presetsTurn, product: asked, event })
      }
    })
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError
      finish(null)
    })
    port.postMessage({ ...asked, page })
  })
}

/** AI 助理的事件轉給面板。turn 是面板給的這一輪代號，面板靠它丟掉過時的事件 */
function sendChatEvent(turn, event) {
  FrontendSender.send("compare_chat_event", { turn, event })
}

/** 中止正在跑的這一輪（SPA 換商品）：背景頁收到斷線會停止讀串流，sparrowhawk 那邊也會停 */
function stopChat() {
  const port = chatPort
  const interrupt = chatInterrupt
  chatPort = null
  chatInterrupt = null
  if (port) {
    try {
      port.disconnect()
    } catch (e) { }
  }
  // 自己呼叫 disconnect() 不會觸發這一端的 onDisconnect：不自己通知的話，面板那一則會一直轉圈、送出鍵也一直停用
  if (interrupt) interrupt()
}
function listen() {
  if (listening) return
  listening = true

  const rev = Receiver.getReceiver(ContentReceiver)
  // 比價和條件重搜只在商品模式：搜尋模式的面板跟這一頁是什麼商品無關
  rev.onMessage("compare_presets", async (msg, reply) => {
    const asked = mode === "product" ? product : null
    if (!asked) {
      return reply({ error: true, current: null, presets: [] })
    }
    // 面板有給代號才轉中途的事件；一模一樣的請求還在跑（共用結果）時，之後的事件改帶新的代號
    presetsTurn = typeof msg?.turn === "string" && CHAT_TURN.test(msg.turn) ? msg.turn : ""
    // 頁面標題只是備援：BigGo 查不到這件商品時，服務拿它來找
    const page = { ...pageInfo(), url: location.href.split("#")[0] }
    const result = await throttled(presetsLane, productScope(asked), "", () => streamPresets(asked, page))
    // 背景頁沒有回應（擴充功能剛更新、背景頁出錯）或被節流擋下時當成失敗，面板會給重試
    compareLoginAsked = !!(result && result.login)
    reply({ ...(result || { error: true, current: null, presets: [] }), product: asked })
  })
  // 條件列：拿掉條件或打字之後重搜這一組。一樣只查目前這一頁的商品，面板送來的欄位先整理過（refineRequest）
  rev.onMessage("compare_refine", async (msg, reply) => {
    const asked = mode === "product" ? product : null
    const refine = refineRequest(msg)
    if (!asked || !refine) {
      return reply({ error: true, current: null, presets: [], preset: null })
    }
    const page = { ...pageInfo(), url: location.href.split("#")[0] }
    const result = await throttled(refineLane, productScope(asked), JSON.stringify(refine),
      () => send("api", "refine_compare_preset", { ...asked, page, refine }))
    compareLoginAsked = !!(result && result.login)
    reply({ ...(result || { error: true, current: null, presets: [], preset: null }), product: asked })
  })
  // 搜尋模式：搜尋結果的某一頁。關鍵字和地區用 popup 送來、這裡記下的；面板只能選頁數、排序和價格範圍（searchRequest）。
  // 面板在看 AI 那一組時帶 query：只收 AI 助理在這一頁搜過的關鍵字（searchTarget）
  rev.onMessage("compare_search", async (msg, reply) => {
    const asked = searchTarget(msg, mode === "search" ? search : null, aiQueries)
    const body = searchRequest(msg, asked)
    if (!body) {
      return reply({ error: true, items: [] })
    }
    const { q, region, ...detail } = body
    const result = await throttled(searchLane, `${region}\n${q}`, JSON.stringify(detail),
      () => send("api", "search_compare", body))
    compareLoginAsked = !!(result && result.login)
    const items = Array.isArray(result?.items) ? result.items.filter(item => isSupportedNindex(item?.nindex)) : []
    for (const item of items) {
      if (item.id != null) rememberHistoryItem(item.nindex, String(item.id))
    }
    reply({ ...(result || { error: true }), items, search: { query: asked.query } })
  })
  // 只收搜尋結果列過的商品；規格只收那件商品底下的（id 的格式是「nindex-id-規格」），給了別的就當成失敗
  const historyParam = param => {
    const nindex = param?.nindex
    const id = param?.id == null ? "" : String(param.id)
    const known = typeof nindex === "string" && !!id && historyItems.has(`${nindex}\n${id}`)
    const spec = param?.spec == null || param.spec === "" ? undefined : param.spec
    return known && (spec === undefined || (isSpecOf(spec, nindex, id) && spec.length <= 300)) ? { nindex, id, spec } : null
  }
  // 搜尋結果點開規格選單時的規格清單（背景頁的 image_search_history，v2 要登入；一鍵比價本來就要登入）
  rev.onMessage("compare_history", async (param, reply) => {
    const valid = historyParam(param)
    reply(valid ? await send("api", "image_search_history", valid) : null)
  })
  // 搜尋結果的歷史價格視窗（跟以圖搜尋同一個）：回 extension.biggo.com 歷史價格面板的網址（見 historyPanel.js）
  rev.onMessage("compare_history_url", (param, reply) => {
    const valid = historyParam(param)
    reply(valid ? historyPanelUrl({ ...valid, days: param.days, price: param.price, currency: param.currency }) : null)
  })
  // 搜尋模式：使用者在面板上改搜別的關鍵字。只在搜尋模式收（popup 開過），地區不變；這裡記下新的關鍵字，
  // 之後的翻頁、AI 助理都只能用它，再叫面板換成這個搜尋（面板那邊會存快取、從第 1 頁開始）。
  // 帶 update：面板關著就不理。網頁上的腳本也能送這則訊息，不能讓它把使用者關掉的面板打開
  rev.onMessage("compare_search_query", (msg, reply) => {
    const query = searchQuery(msg && msg.query)
    if (mode !== "search" || !search || !query) return reply({ ok: false })
    reply({ ok: true })
    clearTimeout(queryTimer)
    const wait = Math.max(0, lastQueryAt + SEARCH_QUERY_INTERVAL_MS - Date.now())
    queryTimer = setTimeout(() => {
      if (mode !== "search" || !search) return
      lastQueryAt = Date.now()
      if (search.query !== query) stopChat()
      search = { query, region: search.region }
      FrontendSender.send("open_compare", { search: { ...search }, chat: chatAvailableIn(search.region), update: true })
    }, wait)
  })
  // AI 助理：問一則。面板送來的欄位先整理過（chatRequest），商品和頁面網址用這裡自己的；搜尋模式用這裡記的關鍵字和地區。
  // 面板在看 AI 那一組時，情境帶那一組的關鍵字（context.search.query）：跟 compare_search 一樣只收 AI 助理在這一頁搜過的。
  // 先回覆「收到了」，回應的事件之後一個一個用 compare_chat_event 送過去
  rev.onMessage("compare_chat", (msg, reply) => {
    const searching = mode === "search" ? search : null
    const target = searching ? searchTarget(msg?.context?.search, searching, aiQueries) : null
    const asked = searching ? null : product
    const turn = typeof msg?.turn === "string" && CHAT_TURN.test(msg.turn) ? msg.turn : ""
    if (searching ? !chatAvailableIn(searching.region) : !chatAvailable(asked)) return reply({ error: "unavailable" })
    if (!(asked || searching) || !turn || (searching && !target)) return reply({ error: "invalid" })
    const now = Date.now()
    if (chatPort || now - lastChatAt < CHAT_INTERVAL_MS) return reply({ error: "busy" })
    const body = searching
      ? chatRequest(msg, { search: target })
      : chatRequest(msg, { product: asked, page: { title: pageInfo().title, url: location.href.split("#")[0] } })
    if (!body) return reply({ error: "invalid" })

    let port
    try {
      port = chrome.runtime.connect({ name: "compare_chat" })
    } catch (e) {
      // 擴充功能剛更新，這一頁的內容腳本已經跟背景頁斷了
      return reply({ error: "failed" })
    }
    lastChatAt = now
    let ended = false
    const interrupt = () => {
      if (ended) return
      ended = true
      sendChatEvent(turn, { type: "error", error: "interrupted" })
    }
    chatPort = port
    chatInterrupt = interrupt
    port.onMessage.addListener(event => {
      if (!event || typeof event.type !== "string" || ended) return
      if (END_EVENTS.includes(event.type)) ended = true
      // 沒登入：面板會顯示「登入 BigGo」，讓 compare_login 開得了登入視窗；這一輪順利回完就不用了
      if (event.type === "no_login" || (event.type === "http_error" && event.status === 401)) chatLoginAsked = true
      else if (event.type === "done") chatLoginAsked = false
      // 搜尋模式 AI 重新搜尋的關鍵字：記下來，面板點開那一組時照一般搜尋重搜
      if (searching && event.type === "products") rememberAiQuery(event.query)
      sendChatEvent(turn, event)
    })
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError
      if (chatPort === port) {
        chatPort = null
        chatInterrupt = null
      }
      interrupt()
    })
    port.postMessage(body)
    reply({ ok: true })
  })
  // 服務回 401（沒登入）時面板上的「登入 BigGo」。登入同步完成會收到 login_synced（loginDone），原本就登入的也會。
  // 頁面上的腳本也能送這個訊息，所以只在服務回了「要登入」之後才開登入視窗，幾秒內只開一次，登入完成前最多開 LOGIN_MAX 次
  rev.onMessage("compare_login", () => {
    const now = Date.now()
    if (!(compareLoginAsked || chatLoginAsked) || now - lastLoginAt < LOGIN_INTERVAL_MS || loginOpened >= LOGIN_MAX) return
    lastLoginAt = now
    loginOpened++
    emailLogin()
  })
  rev.listen()
}

/** 這件商品能不能問 AI 助理：開放的地區（CHAT_REGIONS，正式站打那個地區的 BigGo 網站），或 build 時固定了 HAWK_API */
function chatAvailable(asked) {
  return !!asked && chatAvailableIn(chatRegion(asked.nindex))
}

/** 這個地區能不能問 AI 助理（搜尋模式用外掛設定的地區） */
function chatAvailableIn(region) {
  return !!chatUrl(region, { domainOf: getRegionDomain, fixed: process.env.HAWK_API })
}

// 打開面板的按鈕（GA 的 price_compare / open_from）：bar 是價格歷史面板底部的「一鍵比價」，popup 是 popup 的「一鍵搜尋當頁商品」
const OPEN_SOURCES = ["bar", "popup"]

/**
 * 開比價面板。有些網站的 CSP 會擋掉注入的前端程式，這時改到 BigGo 搜尋這件商品。
 * @param {"bar"|"popup"} source 從哪個按鈕開的，只記在 GA
 * @returns {Promise<boolean>} 面板有沒有接手
 */
export async function open(source) {
  // 開頭就記下這件商品：下面等前端、查商店資料的時候，SPA 換網址（leave）會把 product 清掉或換成別的
  const asked = product
  if (!asked) return false
  ga("price_compare", "open", asked.nindex)
  // 兩個按鈕開的面板一樣，open 分不出來（label 是 nindex），另外記一筆是哪個按鈕。有按就記，不管後面開不開得了
  ga("price_compare", "open_from", OPEN_SOURCES.includes(source) ? source : "other")

  const ready = await Promise.race([
    FrontendSender.post("is_ready").then(Boolean).catch(() => false),
    new Promise(resolve => setTimeout(() => resolve(false), 500)),
  ])

  if (!ready) {
    const region = getNindexRegion(asked.nindex)
    const query = encodeURIComponent(pageInfo().title)
    send("util", "create_tab", `https://${getRegionDomain(region)}/s/?q=${query}`)
    ga("price_compare", "open_fallback", asked.nindex)
    return false
  }

  listen()
  const store = await storeInfo(asked.nindex)
  // 等的時候換到別的商品（或還沒認出新網址的商品）：不開，面板跟它要資料也只會拿到目前這一頁的
  if (!sameProduct(product, asked)) return false
  // 從搜尋模式換回這一頁的商品：AI 助理還在回搜尋的問題就停掉
  if (mode !== "product") stopChat()
  mode = "product"
  search = null
  FrontendSender.send("open_compare", { product: asked, page: pageInfo(), store, chat: chatAvailable(asked) })
  return true
}

/**
 * 搜尋模式：popup 的搜尋框送來的關鍵字，在這個分頁開面板直接搜尋（背景頁轉來的 open_compare_search）。
 * 地區用外掛設定的（跟 popup 原本開 BigGo 搜尋頁一樣）。搜尋服務不收的地區、前端程式被 CSP 擋掉等開不了的情況回 false，
 * popup 改開 BigGo 搜尋頁
 * @param {any} value 關鍵字
 * @returns {Promise<boolean>} 面板有沒有接手
 */
export async function openSearch(value) {
  const query = searchQuery(value)
  if (!query) return false
  const region = await getRegion()
  if (!SEARCH_REGIONS.includes(region)) return false

  const ready = await Promise.race([
    FrontendSender.post("is_ready").then(Boolean).catch(() => false),
    new Promise(resolve => setTimeout(() => resolve(false), 500)),
  ])
  if (!ready) {
    ga("price_compare", "search_open_fallback", region)
    return false
  }

  ga("price_compare", "search_open", region)
  listen()
  // 面板上換關鍵字還在等節流的，以 popup 這次送來的為準
  clearTimeout(queryTimer)
  // 換成搜尋模式或換了關鍵字：AI 助理還在回上一個（商品或上一次搜尋）的問題就停掉。同一個搜尋再開一次，面板會直接顯示原本的
  if (mode !== "search" || search?.query !== query || search?.region !== region) stopChat()
  mode = "search"
  search = { query, region }
  FrontendSender.send("open_compare", { search: { query, region }, chat: chatAvailableIn(region) })
  return true
}

/**
 * 登入同步完成（背景頁送的 login_synced）：面板開過的話通知它，停在「需要登入」時會重新比價。
 * 外掛原本就登入、token 沒變的也會送（比價服務的 session 過期，使用者按「登入 BigGo」馬上被導回來），
 * 不然面板會一直停在「需要登入」，按到 LOGIN_MAX 次之後按鈕就沒反應
 */
export function loginDone() {
  compareLoginAsked = false
  chatLoginAsked = false
  loginOpened = 0
  if (listening) FrontendSender.send("compare_login_done")
}

/** 換到別的商品時關掉：面板上是上一件商品的結果。AI 助理還在回上一件商品的問題也一起停掉 */
export function close() {
  stopChat()
  FrontendSender.send("close_compare")
}

export default { setProduct, leave, settle, hasProduct, open, openSearch, close, loginDone }
