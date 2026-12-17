/**
 * 一鍵比價面板（frontend/svelte/compare）的資料：幾組搜尋 preset，每組一串商品。
 *
 * 由一鍵比價 API（extension-web 的 /api/llm/compare）整包回傳：LLM 看過這件商品後整理出幾種找法，每一種各自搜好商品。
 * 服務的網址在 build 時用 COMPARE_API 指定（fetchComparePresets），沒填就是正式站（util/vite-build.js）。
 *
 * 面板只認這個格式（標「選填」的欄位後端有給才顯示，沒給面板照樣能用）：
 * {
 *   requestId?: string,                 // 這次請求的代號（16 碼 hex，錯誤也有）。回報問題時帶上，後端對得到 log
 *   error?: true,                       // 請求失敗（跟「沒有結果」分開，面板會給重試）
 *   status?: number,                    // 失敗時的 HTTP 狀態
 *   empty?: true,                       // 服務自己回的 502：認不出商品、什麼都找不到，面板當成沒結果、不給重試（fetchComparePresets 加的）
 *   login?: true,                       // 服務回 401（沒登入）：面板顯示「登入 BigGo」
 *   current: {                          // 目前這件商品，當基準價格；沒認出來是 null
 *     price, symbol, title?,
 *     model?: string,                   // 選填：型號，例如「ASUS Vivobook 14 X1404VA」（標題列和 AI 回覆裡用，沒給就用 title）
 *     spec?: string,                    // 選填：規格，例如「Core 7-150U / 16G / 512G」
 *     note?: string, tags?: Array<Tag>, // 選填：第一列（你正在看）的 AI 說明和標籤，例如「同型號最低價」「90 天最低」
 *   } | null,
 *   moreUrl?: string,                   // 在 BigGo 看完整結果（標題列的連結）
 *   presets: Array<{                    // 左邊的幾組（例如單機價、軟體組合價、配件組合價），由 LLM 決定
 *     id: string,                       // 同一次回應裡不重複
 *     label: string,                    // 名稱，已經是使用者的語言
 *     desc?: string,                    // 一句話說明這組比什麼，例如「只比筆電本體」
 *     moreUrl?: string,                 // 在 BigGo 看這組的完整結果
 *     query?: string, minPrice?: number, maxPrice?: number,  // 這組用的搜尋。query 不顯示，調整條件時原樣送回去
 *     conditions?: Array<{id, text}>,   // 條件列上的 chip（例如 {id: "spec", text: "16G / 512G"}），使用者可以拿掉。
 *                                       // id 是 [a-z0-9_]{1,40}；"price" 留給外掛自己用 minPrice／maxPrice 畫的價格區間 chip
 *     items: Array<Item>,               // 格式同 mlt.php 的 more：nindex、id、title、price、symbol、image、url、store、cashback，再加上：
 *   }>,
 * }
 * Item 選填的欄位（LLM 比對過才有）：
 *   match?: "same" | "variant" | "unrelated",  // 跟目前這件比：同款｜規格不同（列出僅供參考，底色不同）｜不相關（預設藏起來）
 *   note?: string,                      // AI 說明差在哪，例如「8G 記憶體版本，與目前商品的 16G 不同」（後端只有 variant 才給）
 *   tags?: Array<Tag>,                  // 店名旁的小標籤，最多 3 個
 * Tag = string | {text: string, tone?: "good" | "promo" | "info" | "muted"}
 *   good 是價格好（90 天最低）、promo 是贈品優惠（送 1TB SSD）、info 是出貨（24h 到貨）、muted 是其他（規格不同 · 8G）
 *   inStock?: boolean,                  // false 的預設藏起來（「隱藏缺貨商品」）。後端目前不給（下架的已經濾掉）
 * 目前這件不用放在 items 裡：面板第一列固定是它（你正在看、基準價格），其他列的「貴 $X／便宜 $X」都跟它比。
 * 有 current、presets 卻是空的（服務會把目前這件從結果拿掉，只找到它自己時每一組都是空的）：面板右邊只列出目前這件，
 * 左邊說可能是獨家商品。沒有 current 的空結果才寫「找不到」。
 *
 * 調整條件（右邊的條件列）：POST {COMPARE_API}/refine（refineUrl），body 是 refineRequest() 整理過的
 *   {nindex, id, lang, page, requestId, preset: {id, label, desc, query, minPrice, maxPrice, conditions}, remove, instruction}
 *   remove 是使用者拿掉的 chip id（"price" 代表拿掉價格區間），instruction 是使用者打的字（例如「排除福利品」）。
 * 回應：{requestId, preset: <同上面的一組，條件換成新的>}；錯誤同上（error、status、login），preset 是 null。
 *   status：400 格式不對、401 沒登入、422 打的字不是這一組能用的條件（例如「改看 iPhone」）、
 *   502 照條件找不到（或全是不相關的）、503 LLM 或搜尋失敗
 *
 * 分段回傳：POST {COMPARE_API}/stream（streamUrl），請求跟上面一樣，回應是 SSE（streamComparePresets）。
 * 整包算完要四、五秒，其中一半在等 LLM 認型號；分段之後 0.3 秒左右就有東西能先顯示。
 * 每個事件的 data 是一行 JSON，裡面有 type 和 requestId：
 *   start    {current, presets}                   相似商品回來了。presets 是 [] 或只有一組 same（相似商品裡標成同款的）；
 *                                                 current 還沒有 model、spec，查不到目前商品時是 null
 *   presets  {current, moreUrl?, presets, pending} 型號認出來、第一輪搜尋完成。商品都還沒有 match；
 *                                                 pending 是之後會收到 preset 的那幾組的 id
 *   preset   {id, preset}                         一組判斷完了，整組換掉；preset 是 null 代表這組拿掉。
 *                                                 只會是 pending 裡的 id，每個 pending 的 id 在 done 之前都會有一個
 *   done     {current, moreUrl?, presets}         結束，內容跟上面整包回傳的一樣（面板以這個為準）
 *   error    {status, message}                    開始串流之後才失敗（401 是搜尋發現登入失效），之後沒有事件
 * 快取命中時只有 done。開始串流之前的錯誤（415、400、401、502）是一般的 JSON，跟整包回傳的錯誤一樣。
 */
/** 調整條件的網址：比價服務底下的 /refine */
export function refineUrl(api) {
  return `${String(api).replace(/\/+$/, "")}/refine`
}

/**
 * 搜尋模式（popup 的搜尋框開的面板）：POST {COMPARE_API}/search（searchUrl），body 是 searchRequest() 整理過的
 *   {q, lang, region, page, sort, minPrice?, maxPrice?}。一般搜尋（不打 LLM），一頁最多 25 筆，往下捲再要下一頁。
 *   要登入（BGEXT_SSID）；服務不限流，靠內容腳本節流（同一個搜尋同時一頁、間隔 500ms）。
 * 回應：{requestId, query, suggestedQuery?, page, hasMore, total, moreUrl?, items: Array<Item>}
 *   Item 跟上面的一樣，但沒有 match、note、tags；多這些選填的欄位（面板的 SearchItem.svelte 有才畫，沒有就不畫）：
 *     priceRange?: {min, max}           // 多規格商品各規格價格不同，price 是最便宜的規格
 *     historyId?: string                // 歷史價格的 id。多規格商品是預設規格的（「nindex-id-規格」），打開歷史價格時直接看這個規格
 *     priceDiff?: number                // 最近一次價格變動多少（正的是漲價），歷史價格按鈕上寫「漲價 $X／降價 $X」
 *     multiple?: {title, price}         // 多規格商品的預設規格（規格選單上顯示的那個）
 *     specs?: Array<{title, price, historyId}>  // 多規格商品的規格清單。沒給時點開規格選單才查（compare_history 回的 specs）
 *   suggestedQuery：原字查不到時上游改用建議字重搜，這時列表是建議字的結果。
 *   total 是上游的總數（估計值，含被濾掉的），hasMore 看上游還有沒有下一頁（最多 200 頁）。
 *   同一頁裡不會重複，跨頁可能會（上游同分的順序會變），面板自己用 nindex＋id 去重。
 *   沒結果是 200、items: []；這一頁濾完可能 0 筆但 hasMore 還是 true。
 * 錯誤：{requestId, error: true, message}，status 400 格式不對、401 沒登入、415、429 上游太忙、503 上游失敗。
 */
export function searchUrl(api) {
  return `${String(api).replace(/\/+$/, "")}/search`
}

export const SEARCH_SORTS = ["relevance", "price_asc", "price_desc"]
/** 搜尋服務收的地區（外掛設定的地區代碼，泰國是 th）。其他的服務回 400，popup 照舊開 BigGo 搜尋頁 */
export { list as SEARCH_REGIONS } from "../core/shared/regionDomain.js"
export const SEARCH_MAX_PAGE = 200
export const MAX_QUERY = 200

/**
 * 使用者打的關鍵字：去頭尾空白、最多 200 字（服務以 code point 算，用 Array.from 截，不會把 emoji 切成半個）。
 * 空的、只有點的（放進網址路徑會變成 . 或 ..）回空字串
 */
export function searchQuery(value) {
  const q = typeof value === "string" ? Array.from(value.trim()).slice(0, MAX_QUERY).join("").trim() : ""
  return /^\.*$/.test(q) ? "" : q
}

const MAX_PRICE = 1e9

/**
 * 搜尋的價格範圍：大於 0 的數字才算（0、空的都是沒設），最多兩位小數，上限至少 1（服務的規定）。
 * 下限比上限高就對調（服務不對調，會回 400）
 * @returns {{minPrice?: number, maxPrice?: number}}
 */
export function searchPrices(minValue, maxValue) {
  const num = value => typeof value === "number" && Number.isFinite(value) && value > 0 && value <= MAX_PRICE ? Math.round(value * 100) / 100 : 0
  let min = num(minValue)
  let max = num(maxValue)
  if (min && max && min > max) [min, max] = [max, min]
  if (max && max < 1) max = 0
  return { ...(min ? { minPrice: min } : {}), ...(max ? { maxPrice: max } : {}) }
}

/**
 * 面板要搜哪個關鍵字。沒帶 query 是目前這次搜尋（內容腳本記的）；帶了 query 是面板在看 AI 助理搜過的那一組，
 * 只收 AI 在這一頁搜過的關鍵字（內容腳本從背景頁轉來的 products 事件記下的，不是面板說了算），地區不變
 * @param {any} msg 面板送的 compare_search
 * @param {{query: string, region: string}|null} search 內容腳本記的這次搜尋
 * @param {Set<string>} aiQueries AI 助理搜過的關鍵字（searchQuery 整理過的）
 * @returns {{query: string, region: string}|null} 不收的回 null
 */
export function searchTarget(msg, search, aiQueries) {
  if (!search) return null
  if (!msg || msg.query === undefined) return search
  const query = searchQuery(msg.query)
  return query && (query === search.query || aiQueries.has(query)) ? { query, region: search.region } : null
}

/**
 * 面板要的那一頁整理成要送給服務的欄位。關鍵字和地區用內容腳本自己記的（popup 送來的，或 searchTarget 認可的），
 * 面板只能選頁數、排序和價格範圍
 * @param {any} msg 面板送的 {page, sort, minPrice?, maxPrice?}
 * @param {{query: string, region: string}} search 內容腳本記的這次搜尋
 * @returns {{q: string, region: string, page: number, sort: string, minPrice?: number, maxPrice?: number}|null} 格式不對回 null
 */
export function searchRequest(msg, search) {
  const q = searchQuery(search && search.query)
  const region = search && typeof search.region === "string" ? search.region : ""
  const page = msg && msg.page
  if (!q || !region || !Number.isInteger(page) || page < 1 || page > SEARCH_MAX_PAGE) return null
  const sort = SEARCH_SORTS.includes(msg.sort) ? msg.sort : "relevance"
  return { q, region, page, sort, ...searchPrices(msg.minPrice, msg.maxPrice) }
}

/** 分段回傳的網址：比價服務底下的 /stream */
export function streamUrl(api) {
  return `${String(api).replace(/\/+$/, "")}/stream`
}

/** 內容腳本跟背景頁要分段回傳時開的 port（background.listener.js） */
export const STREAM_PORT = "compare_presets"
/** 分段回傳中途的事件（轉給面板的）；done、error 由 streamComparePresets 收成最後的結果，不轉 */
export const PROGRESS_EVENTS = ["start", "presets", "preset"]

const SLUG = /^[a-z0-9_]{1,40}$/
const REQUEST_ID = /^[0-9a-f]{8,64}$/
const MAX_INSTRUCTION = 100
const MAX_REMOVE = 10

function clip(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : ""
}

function priceOrNull(value) {
  const n = typeof value === "number" ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * 面板送來的「調整條件」整理成要送給服務的欄位。面板跑在頁面裡，頁面上的腳本也能送一模一樣的訊息，
 * 所以只留認得的欄位、限制長度；沒有要調整的（沒拿掉 chip 也沒打字）回 null。
 * @param {any} msg 面板送的 {requestId, preset, remove, instruction}
 */
export function refineRequest(msg) {
  const preset = msg && typeof msg.preset === "object" && msg.preset ? msg.preset : null
  if (!preset || !SLUG.test(preset.id)) return null

  const remove = [...new Set((Array.isArray(msg.remove) ? msg.remove : []).filter(id => typeof id === "string" && SLUG.test(id)))].slice(0, MAX_REMOVE)
  const instruction = clip(msg.instruction, MAX_INSTRUCTION)
  if (remove.length === 0 && !instruction) return null

  const conditions = (Array.isArray(preset.conditions) ? preset.conditions : [])
    .filter(c => c && typeof c.id === "string" && SLUG.test(c.id) && clip(c.text, 60))
    .slice(0, 10)
    .map(c => ({ id: c.id, text: clip(c.text, 60) }))

  return {
    ...(typeof msg.requestId === "string" && REQUEST_ID.test(msg.requestId) ? { requestId: msg.requestId } : {}),
    preset: {
      id: preset.id,
      label: clip(preset.label, 60),
      desc: clip(preset.desc, 200),
      query: clip(preset.query, 500),
      minPrice: priceOrNull(preset.minPrice),
      maxPrice: priceOrNull(preset.maxPrice),
      conditions,
    },
    remove,
    instruction,
  }
}

/** 一鍵比價服務最多等多久（面板自己等 15 秒） */
const FETCH_TIMEOUT_MS = 15000

/** 失敗的結果：面板靠 error 和 status 分辨（見檔頭） */
function failed(extra) {
  return { error: true, current: null, presets: [], ...extra }
}

/**
 * 讀服務回的 JSON（整包回傳，或分段回傳在開始串流之前的錯誤）。
 * 401 是沒登入（login: true），服務自己回的 502 是認不出商品、什麼都找不到（empty: true，面板當成沒結果）
 */
async function readJson(res) {
  const data = await res.json().catch(() => null)
  if (!res.ok || !data || typeof data !== "object" || data.error) {
    const text = key => data && typeof data[key] === "string" ? data[key] : ""
    // 錯誤也帶 requestId：使用者回報時後端對得到 log
    const requestId = text("requestId")
    // 服務的回應一定是 JSON 而且帶 requestId。閘道在部署中、上游掛掉時回的 502 是純文字或 HTML，
    // 那是服務出錯（面板給重試），不能當成「找不到」：同一件商品再開面板也不會重比
    const empty = res.status === 502 && !!requestId
    return failed({ status: res.status, message: text("message"), login: res.status === 401, ...(empty ? { empty } : {}), ...(requestId ? { requestId } : {}) })
  }
  return data
}

function postJson(url, body, signal, accept) {
  return fetch(url, {
    method: "POST",
    mode: "cors",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(accept ? { Accept: accept } : {}) },
    body: JSON.stringify(body),
    signal,
  })
}

/**
 * 打一鍵比價服務（POST JSON）。身分靠 extension.biggo.com 的登入 cookie（BGEXT_SSID），瀏覽器自己帶。
 * 失敗都回 error 和 status：401 是沒登入（login: true），服務自己回的 502 是認不出商品、什麼都找不到（empty: true，面板當成沒結果），
 * 其他是服務出錯或連不上。
 * @param {string} url COMPARE_API
 * @param {{nindex: string, id: string, lang: string, page?: {url?: string, title?: string, image?: string}}} body
 * @param {AbortSignal} [signal] 串流退回一般查詢時共用原本的取消訊號和逾時期限
 */
export async function fetchComparePresets(url, body, signal) {
  try {
    await shareSessionCookie(url)
    if (signal?.aborted) return failed()
    return await readJson(await postJson(url, body, signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS)))
  } catch (e) {
    return failed({ message: String(e && e.message || e) })
  }
}

/**
 * SSE 的 data 行一個一個交給 onEvent（只認 JSON 物件、有字串的 type）。服務每個事件的 data 都是一行
 * @param {(event: {type: string}) => void} onEvent
 */
export function createEventParser(onEvent) {
  let buffer = ""
  const line = raw => {
    const text = raw.replace(/\r$/, "")
    if (!text.startsWith("data:")) return
    let event
    try {
      event = JSON.parse(text.slice(5).trim())
    } catch (e) {
      return
    }
    if (event && typeof event === "object" && !Array.isArray(event) && typeof event.type === "string") onEvent(event)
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
 * 打一鍵比價服務的分段回傳（POST {COMPARE_API}/stream，SSE）。中途的事件（PROGRESS_EVENTS）一個一個交給 onProgress，
 * 最後回的結果跟 fetchComparePresets 一樣（done 的內容，或 error、status、login、empty）。
 *
 * 串流端點不存在（404、405）或第一個事件前連線失敗，改請求整包結果，沿用原來的 15 秒期限。
 * 收到事件之後才斷的不退回（服務那邊還在算，再打一次等於算兩次），當成失敗，面板留著已經顯示的。
 * @param {string} api COMPARE_API
 * @param {{nindex: string, id: string, lang: string, page?: {url?: string, title?: string, image?: string}}} body
 * @param {(event: {type: string}) => void} onProgress
 * @param {AbortSignal} [abort] 對方不要了（面板所在的分頁關了）
 */
export async function streamComparePresets(api, body, onProgress, abort) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  const onAbort = () => controller.abort()
  if (abort) {
    if (abort.aborted) controller.abort()
    else abort.addEventListener("abort", onAbort)
  }

  let started = false
  let result = null
  try {
    await shareSessionCookie(api)
    if (controller.signal.aborted) return failed()
    const res = await postJson(streamUrl(api), body, controller.signal, "text/event-stream")
    if (res.status === 404 || res.status === 405) {
      return await fetchComparePresets(api, body, controller.signal)
    }
    const sse = (res.headers.get("content-type") || "").toLowerCase().includes("text/event-stream")
    if (!res.ok || !sse || !res.body) {
      // 開始串流之前的錯誤，或回的是整包的 JSON：照整包回傳的讀法
      return await readJson(res)
    }

    const parser = createEventParser(event => {
      if (result) return
      started = true
      const { type, ...data } = event
      if (type === "done") {
        result = data
      } else if (type === "error") {
        const status = Number.isInteger(data.status) ? data.status : 0
        result = failed({
          status,
          message: typeof data.message === "string" ? data.message : "",
          login: status === 401,
          ...(typeof data.requestId === "string" && data.requestId ? { requestId: data.requestId } : {}),
        })
      } else if (PROGRESS_EVENTS.includes(type)) {
        onProgress(event)
      }
    })
    const decoder = new TextDecoder()
    const reader = res.body.getReader()
    while (!result) {
      const { done, value } = await reader.read()
      if (done) break
      parser.push(decoder.decode(value, { stream: true }))
    }
    if (!result) {
      parser.push(decoder.decode())
      parser.end()
    } else {
      reader.cancel().catch(() => {})
    }
    // 串流結束了卻沒有 done 也沒有 error
    return result || failed({ message: "stream ended early" })
  } catch (e) {
    if (result) return result
    if (!started && !controller.signal.aborted) {
      return await fetchComparePresets(api, body, controller.signal)
    }
    return failed({ message: String(e && e.message || e) })
  } finally {
    clearTimeout(timer)
    if (abort) abort.removeEventListener("abort", onAbort)
  }
}

const LOCAL_HOSTS = ["localhost", "127.0.0.1"]

/**
 * 只給本機測試用：服務跑在 localhost 時，瀏覽器不會把 extension.biggo.com 的 BGEXT_SSID 帶過去，
 * 先複製一份到本機服務的網址。正式的服務掛在 extension.biggo.com 底下，不會複製；也只複製到本機，不會送到別的網域。
 */
async function shareSessionCookie(url) {
  const target = new URL(url)
  if (!LOCAL_HOSTS.includes(target.hostname)) return
  const cookie = await new Promise(resolve => {
    chrome.cookies.get({ url: `https://${process.env.API_DOMAIN}/`, name: "BGEXT_SSID" }, resolve)
  })
  if (!cookie) return
  await new Promise(resolve => {
    chrome.cookies.set({
      url: `${target.origin}/`,
      name: cookie.name,
      value: cookie.value,
      sameSite: "lax",
      expirationDate: cookie.expirationDate,
    }, resolve)
  })
}
