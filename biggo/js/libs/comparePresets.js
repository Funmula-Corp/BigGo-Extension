/**
 * 一鍵比價面板（frontend/svelte/compare）的資料：幾組搜尋 preset，每組一串商品。
 *
 * 由一鍵比價 API（extension-web 的 /api/llm/compare）整包回傳：LLM 看過這件商品後整理出幾種找法，每一種各自搜好商品。
 * 服務的網址在 build 時用 COMPARE_API 指定（fetchComparePresets）；沒指定時先把看相似（mlt.php）的結果
 * 拆成幾組假的 preset（mockPresetsFromMlt），讓面板可以先看 UI。內容腳本和面板都不用管是哪一種。
 *
 * 面板只認這個格式（標「選填」的欄位後端有給才顯示，沒給面板照樣能用）：
 * {
 *   requestId?: string,                 // 這次請求的代號（16 碼 hex，錯誤也有）。回報問題時帶上，後端對得到 log
 *   error?: true,                       // 請求失敗（跟「沒有結果」分開，面板會給重試）
 *   status?: number,                    // 失敗時的 HTTP 狀態；502 是什麼都找不到，面板當成沒結果、不給重試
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
 *
 * 調整條件（右邊的條件列）：POST {COMPARE_API}/refine（refineUrl），body 是 refineRequest() 整理過的
 *   {nindex, id, lang, page, requestId, preset: {id, label, desc, query, minPrice, maxPrice, conditions}, remove, instruction}
 *   remove 是使用者拿掉的 chip id（"price" 代表拿掉價格區間），instruction 是使用者打的字（例如「排除福利品」）。
 * 回應：{requestId, preset: <同上面的一組，條件換成新的>}；錯誤同上（error、status、login），preset 是 null。
 *   status：400 格式不對、401 沒登入、422 打的字不是這一組能用的條件（例如「改看 iPhone」）、
 *   502 照條件找不到（或全是不相關的）、503 LLM 或搜尋失敗
 */
import { countsAsCheaper, toPrice } from "../frontend/svelte/mlt/cheapest.js"

/*
 * 假 preset 的名稱與說明。正式版由後端（LLM）給，所以不放進 _locales：
 * 中文介面用中文，其他一律英文，接上後端時整段刪掉。
 */
const MOCK_TEXT = {
  zh: {
    same: ["可能是同款", "標題和規格看起來是同一件商品，下單前請再確認規格"],
    cheaper: ["比這件便宜", "價格比你正在看的這一件低，由低到高排"],
    relevant: ["最相關", "跟這件商品最接近的結果"],
    cashback: ["有現金回饋", "在這些店家買，可以拿 BigGo 現金回饋"],
    all: ["全部結果", "所有找到的相關商品"],
  },
  en: {
    same: ["Possibly the same item", "Titles and specs look like the same product. Check the specs before you buy"],
    cheaper: ["Cheaper than this", "Priced lower than the item you're viewing, lowest first"],
    relevant: ["Most relevant", "Closest matches to this product"],
    cashback: ["With cashback", "Earn BigGo cashback when you buy from these stores"],
    all: ["All results", "Every related product we found"],
  },
}

/** 調整條件的網址：比價服務底下的 /refine */
export function refineUrl(api) {
  return `${String(api).replace(/\/+$/, "")}/refine`
}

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

/**
 * 打一鍵比價服務（POST JSON）。身分靠 extension.biggo.com 的登入 cookie（BGEXT_SSID），瀏覽器自己帶。
 * 失敗都回 error 和 status：401 是沒登入（login: true），502 是認不出商品、什麼都找不到（面板當成沒結果），
 * 其他是服務出錯或連不上。
 * @param {string} url COMPARE_API
 * @param {{nindex: string, id: string, lang: string, page?: {url?: string, title?: string, image?: string}}} body
 */
export async function fetchComparePresets(url, body) {
  const failed = extra => ({ error: true, current: null, presets: [], ...extra })
  try {
    await shareSessionCookie(url)
    const res = await fetch(url, {
      method: "POST",
      mode: "cors",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    const data = await res.json().catch(() => null)
    if (!res.ok || !data || typeof data !== "object" || data.error) {
      const text = key => data && typeof data[key] === "string" ? data[key] : ""
      // 錯誤也帶 requestId：使用者回報時後端對得到 log
      const requestId = text("requestId")
      return failed({ status: res.status, message: text("message"), login: res.status === 401, ...(requestId ? { requestId } : {}) })
    }
    return data
  } catch (e) {
    return failed({ message: String(e && e.message || e) })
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

/** 沒有價格（0、轉不成數字）的排最後 */
function byPrice(items) {
  const price = item => {
    const n = toPrice(item?.price)
    return n > 0 ? n : Infinity
  }
  return [...items].sort((a, b) => price(a) - price(b))
}

/**
 * 把 mlt.php 的回應拆成幾組假的 preset（格式見檔案開頭）。沒有商品的組不列。
 * @param {object|null|undefined} data background.listener.js 的 get_mlt 回傳的東西
 * @param {string} lang 介面語言，例如 zh-TW、en-US
 */
export function mockPresetsFromMlt(data, lang = "en") {
  if (!data || data.error) {
    return { error: true, current: null, presets: [] }
  }

  const items = data.found && Array.isArray(data.more) ? data.more.filter(Boolean) : []
  const current = data.current || null
  const text = MOCK_TEXT[String(lang).toLowerCase().startsWith("zh") ? "zh" : "en"]

  const groups = [
    ["same", items.filter(item => item.match === "same")],
    ["cheaper", byPrice(items.filter(item => countsAsCheaper(item, current)))],
    // 後端有分兩層時才有意義：第二層是第一層不夠時補上的低相關結果
    ["relevant", items.some(item => item.tier === 2) ? items.filter(item => item.tier !== 2) : []],
    ["cashback", items.filter(item => item.cashback)],
    ["all", items],
  ]

  return {
    current,
    presets: groups
      .filter(([, list]) => list.length > 0)
      .map(([id, list]) => ({ id, label: text[id][0], desc: text[id][1], items: list })),
  }
}
