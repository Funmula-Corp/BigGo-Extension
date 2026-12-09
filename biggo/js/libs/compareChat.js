/**
 * 一鍵比價面板的 AI 助理（sparrowhawk 的 /api/v1/spa/agent/ext/message）：不碰瀏覽器 API 的部分，方便測試。
 *
 * 流程：面板（frontend/svelte/compare）→ 內容腳本（content/comparePanel.js，用 chatRequest 整理）
 *   → 背景頁（libs/compareChatStream.js，用主站的 BG_AT 打 sparrowhawk、讀 SSE）→ 一個一個事件原路送回面板。
 *
 * 請求：POST <網址（chatUrl）>，Authorization: Bearer <主站 BG_AT>。
 *   正式站打商品那個地區的 BigGo 網站自己的網域（台灣 https://biggo.com.tw/api/v1/spa/agent/ext/message），
 *   跟網站自己呼叫 /api/v1/spa/agent/* 的一樣；不是 api.biggo.com（那邊的 /api/v1/spa/agent/* 會回 403）。
 *   build 時給了 HAWK_API（測試環境）就一律打它。body：
 *   {message, session_id?, lang, context: {request_id?, page, current, preset?}}
 *   搜尋模式（popup 的搜尋框開的面板）沒有商品，context 是 {request_id?, search: {query, region, sort?, min_price?, max_price?, total?, items}}，
 *   打搜尋地區的 BigGo 網站。
 *   context 每一則都送「當下」畫面的狀態（agent 只看最新這份），欄位用 snake_case（sparrowhawk 的慣例）。
 * 回應（SSE，每行 data: {json}）：start{session_id} → delta{content}… → done{session_id, assistant_message_id}。
 *   中間可能有 tool_calls、tool_result、products{query, sort?, min_price?, max_price?, total, items}、compressing、budget_update、timeout；
 *   products 的 sort、min_price、max_price 是 AI 那次搜尋用的條件（搜尋模式的面板照它重搜；舊的 sparrowhawk 沒給）；
 *   error{error} 之後沒有 done。開串流之前的錯誤是一般的 HTTP 狀態碼＋JSON {result:false, error, detail}：
 *   401 login_required／expired_token、404 not_found（session 不能用）、422 invalid_request、429 session_busy／token_budget_exhausted。
 * 回覆裡指回商品一律寫成 [文字](item:<nindex>/<URI 編碼的 id>)（frontend/svelte/compare/chatMarkdown.js 解析）。
 */

import { isBiggoHost } from "../core/shared/regionDomain.js"

/** sparrowhawk 給外掛的路徑：各地區 BigGo 網站的網域都會轉過去 */
export const HAWK_PATH = "/api/v1/spa/agent/ext/message"
/**
 * 開 AI 助理的地區：網站在線上、網域不會轉址的（POST 被 301／302 轉址，瀏覽器會改成 GET，訊息就送不到）。
 * in、mx、au 的網站現在 302 到 biggo.com，br 連不上，先不開
 */
export const CHAT_REGIONS = ["tw", "th", "sg", "hk", "my", "id", "jp", "ph", "vn", "us"]

/**
 * 商品的地區，給 chatUrl 用。util.shared 的 getNindexRegion 認不得的 nindex 會當成 us，
 * 這裡認不得就回空字串：不能讓格式不對的商品被當成美國的，訊息和主站的登入打去美國站
 * @param {string} nindex
 * @returns {string} 泰國是 thai（跟 getNindexRegion 一樣）
 */
export function chatRegion(nindex) {
  const m = typeof nindex === "string" ? /^([a-z]{2,5})_[a-zA-Z0-9]+_[a-zA-Z0-9]+/.exec(nindex) : null
  return m ? m[1] : ""
}

/**
 * AI 助理打哪個網址。build 時給了 HAWK_API（測試環境）就固定打它；正式站打商品那個地區的 BigGo 網站。
 * 背景頁和內容腳本都用這個算：背景頁用商品的 nindex 自己算，不用內容腳本傳來的網址（主站的登入只送到 BigGo）。
 * @param {string} region 商品的地區（chatRegion；泰國的前綴是 thai）
 * @param {{domainOf: (region: string) => string, fixed?: string}} options
 *   domainOf 是 @shared/region 的 getRegionDomain；fixed 是 HAWK_API
 * @returns {string} 不開的地區（CHAT_REGIONS 以外）回空字串
 */
export function chatUrl(region, { domainOf, fixed }) {
  if (fixed) return fixed
  const code = region === "thai" ? "th" : region
  if (typeof code !== "string" || !CHAT_REGIONS.includes(code)) return ""
  const domain = domainOf(code)
  return isBiggoHost(domain) ? `https://${domain}${HAWK_PATH}` : ""
}

/** 使用者一次最多打幾個字（sparrowhawk 收 2000，面板只給 1000） */
export const MAX_MESSAGE = 1000
/** context 裡最多帶幾筆商品 */
export const MAX_ITEMS = 20

/** 背景頁轉給面板的事件：SSE 的這些 type 原樣轉，其他的丟掉 */
export const STREAM_EVENTS = ["start", "delta", "tool_calls", "tool_result", "products", "compressing", "budget_update", "timeout", "error", "done"]
/**
 * 這一輪結束的事件。http_error（開串流之前就被拒絕）和 no_login（外掛沒登入、換不到主站登入，根本沒送）是背景頁自己加的
 */
export const END_EVENTS = ["done", "error", "http_error", "no_login"]

const SLUG = /^[a-z0-9_]{1,60}$/
/** 搜尋模式的排序（跟 libs/comparePresets.js 的 SEARCH_SORTS 一樣；這支檔案前端也會載入，不 import 背景用的模組） */
const SEARCH_SORTS = ["relevance", "price_asc", "price_desc"]
/**
 * nindex（{region}_{type}_{name}）。網站名稱除了英數字、底線，還有 - 和 .（例如 tw_pec_rakuraku-jp、tw_bid_seller.pcstore）。
 * 回覆裡的 item: 連結（chatMarkdown.js）也用這個認
 */
export const NINDEX = /^[a-z]{2,5}_[a-z0-9]+_[a-z0-9_.-]{1,50}$/
const HEX = /^[0-9a-f]{8,64}$/
const SESSION = /^[0-9a-zA-Z-]{8,64}$/
const MATCHES = ["same", "variant", "unrelated"]

/** 去頭尾空白、截長度；不是字串回空字串 */
function str(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : ""
}

function num(value) {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value.replace(/,/g, "")) : NaN
  return Number.isFinite(n) && n > 0 ? n : undefined
}

/** 只留有值的欄位：sparrowhawk 那邊選填的欄位是「省略」，不是空字串或 null */
function compact(obj) {
  const out = {}
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === "" || value === null) continue
    if (Array.isArray(value) && value.length === 0) continue
    out[key] = value
  }
  return out
}

function chatItem(item) {
  if (!item || typeof item !== "object") return null
  const nindex = str(item.nindex, 60)
  const id = str(item.id, 200)
  const title = str(item.title, 300)
  if (!NINDEX.test(nindex) || !id || !title) return null
  return compact({
    nindex,
    id,
    title,
    price: num(item.price),
    symbol: str(item.symbol, 8),
    store: str(item.store?.name, 60) ? { name: str(item.store.name, 60) } : undefined,
    match: MATCHES.includes(item.match) ? item.match : undefined,
    note: str(item.note, 200),
    cashback: str(item.cashback?.rate_desc, 40) ? { rate_desc: str(item.cashback.rate_desc, 40) } : undefined,
  })
}

/**
 * 面板送來的一則訊息，整理成送給 sparrowhawk 的 body（不含 lang，背景頁補）。
 * 面板在頁面裡，頁面上的腳本也能送一樣的訊息，所以每個欄位都要檢查、限制長度；
 * 商品是哪一件、頁面網址由內容腳本自己給（asked、page），不用面板送來的。
 * 搜尋模式（popup 的搜尋框開的面板）給 search 不給 product：關鍵字和地區是內容腳本記的
 * （面板在看 AI 那一組時是那一組的關鍵字，內容腳本用 searchTarget 確認過是 AI 在這一頁搜過的），
 * 情境改帶 search（列表前 20 筆），不帶 current、preset，也不帶這個分頁的網址（可能是任何網站，跟問題無關）。
 * @param {any} msg 面板送來的 {message, session_id?, context?}
 * @param {{product?: {nindex: string, id: string}, page?: {title?: string, url?: string}, search?: {query: string, region: string}}} trusted
 * @returns {object|null} 訊息是空的回 null
 */
export function chatRequest(msg, { product, page, search }) {
  const message = str(msg?.message, MAX_MESSAGE)
  if (!message || !(product || search)) return null
  const ctx = msg?.context && typeof msg.context === "object" ? msg.context : {}
  if (!product) return searchChatRequest(msg, message, ctx, search)

  const current = ctx.current && typeof ctx.current === "object" ? ctx.current : {}
  const context = compact({
    request_id: HEX.test(ctx.request_id || "") ? ctx.request_id : undefined,
    page: compact({ title: str(page?.title, 300), url: str(page?.url, 1000) }),
    current: compact({
      nindex: product.nindex,
      id: product.id,
      title: str(current.title, 300),
      price: num(current.price),
      symbol: str(current.symbol, 8),
      model: str(current.model, 120),
      spec: str(current.spec, 200),
    }),
  })

  const preset = ctx.preset && typeof ctx.preset === "object" ? ctx.preset : null
  if (preset && SLUG.test(preset.id || "")) {
    context.preset = compact({
      id: preset.id,
      label: str(preset.label, 60),
      desc: str(preset.desc, 200),
      query: str(preset.query, 500),
      min_price: num(preset.min_price),
      max_price: num(preset.max_price),
      conditions: (Array.isArray(preset.conditions) ? preset.conditions : [])
        .map(c => ({ id: str(c?.id, 40), text: str(c?.text, 60) }))
        .filter(c => SLUG.test(c.id) && c.text)
        .slice(0, 10),
      items: (Array.isArray(preset.items) ? preset.items : []).slice(0, MAX_ITEMS).map(chatItem).filter(Boolean),
    })
  }

  const body = { message, context }
  if (SESSION.test(msg?.session_id || "")) body.session_id = msg.session_id
  return body
}

/** 搜尋模式的 body：context.search 的格式見 sparrowhawk（query、region、sort、min_price、max_price、total、items） */
function searchChatRequest(msg, message, ctx, search) {
  // 跟 comparePresets.js 的 searchQuery 一樣照字（code point）截 200：內容腳本給的本來就整理過，
  // 照 UTF-16 截的話，含 emoji 的關鍵字會被切掉一截，跟拿去搜的對不上
  const query = typeof search?.query === "string" ? Array.from(search.query.trim()).slice(0, 200).join("").trim() : ""
  const region = str(search?.region, 8)
  if (!query || !region) return null
  const s = ctx.search && typeof ctx.search === "object" ? ctx.search : {}
  const total = Number.isInteger(s.total) && s.total >= 0 ? s.total : undefined
  const context = compact({
    request_id: typeof ctx.request_id === "string" && HEX.test(ctx.request_id) ? ctx.request_id : undefined,
    search: compact({
      query,
      region,
      sort: SEARCH_SORTS.includes(s.sort) ? s.sort : undefined,
      min_price: num(s.min_price),
      max_price: num(s.max_price),
      total,
      items: (Array.isArray(s.items) ? s.items : []).slice(0, MAX_ITEMS).map(chatItem).filter(Boolean),
    }),
  })
  const body = { message, context }
  if (typeof msg?.session_id === "string" && SESSION.test(msg.session_id)) body.session_id = msg.session_id
  return body
}

/**
 * 背景頁打哪個地區的 sparrowhawk：商品模式看商品的 nindex，搜尋模式看內容腳本填的 search.region。
 * 兩個都是內容腳本自己填的，不是面板送來的
 * @param {any} body chatRequest 的結果
 */
export function chatBodyRegion(body) {
  const context = body && body.context
  const nindex = context && context.current && context.current.nindex
  if (typeof nindex === "string" && nindex) return chatRegion(nindex)
  const region = context && context.search && context.search.region
  return typeof region === "string" ? region : ""
}

/**
 * 讀 SSE：一塊一塊餵進來，湊滿一行就解析。只認 `data: {json}` 這種行，其他（註解、event:、id:）略過。
 * @param {(event: object) => void} onEvent 收到一個認得的事件（STREAM_EVENTS）
 */
export function createSseParser(onEvent) {
  let buffer = ""
  const line = raw => {
    const text = raw.replace(/\r$/, "")
    if (!text.startsWith("data:")) return
    const data = text.slice(5).trim()
    if (!data || data === "[DONE]") return
    let event
    try {
      event = JSON.parse(data)
    } catch (e) {
      return
    }
    if (event && typeof event === "object" && STREAM_EVENTS.includes(event.type)) onEvent(event)
  }
  return {
    push(chunk) {
      buffer += chunk
      let i
      while ((i = buffer.indexOf("\n")) >= 0) {
        line(buffer.slice(0, i))
        buffer = buffer.slice(i + 1)
      }
    },
    end() {
      if (buffer) line(buffer)
      buffer = ""
    },
  }
}

/**
 * 回覆裡指回商品的 key：item:<nindex>/<URI 編碼的 id> 的後半段。
 * 括號也編碼：encodeURIComponent 不編 ( )，markdown 的連結會在 ) 斷掉
 */
export function itemKey(nindex, id) {
  return `${nindex}/${encodeURIComponent(id).replace(/[()]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`
}
