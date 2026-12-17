import { base64ToArrayBuffer, isImageSearchSupportFormat, isSpecOf, IMAGE_SEARCH_UPLOAD_URL, IMAGE_SEARCH_MAX_BYTES } from "../util.shared"
import { isSupportedNindex, normalizeRegion } from "@shared/regionDomain"
import { getRegion } from "@shared/region"
import { markMoment as markReviewMoment } from "@shared/reviewPrompt"
import { fetchAsUser, fetchWithTimeout } from "./siteAuth"
import { getPriceHistory } from "./sync"

/**
 * 以圖搜尋的三個步驟，都在背景頁做（頁面上的面板透過訊息呼叫）：
 * 頁面自己發請求會受該網站的 CSP 限制，也拿不到跨網域圖片的內容。
 *
 * 找相似商品與偵測物件用的是 BigGo 網站以圖搜尋頁同一組 API（api.biggo.com）。
 * 2026-11-28 實測：不用登入、約 0.5 秒、一次回 150 筆。
 */
const DETECT_URL = "https://api.biggo.com/openapi/v1/image/mediapipe"
const SIMILAR_URL = "https://api.biggo.com/api/v1/search/similar_image"
const MAX_ITEMS = 60
// 以圖搜尋只有台灣站有（見 isSupportImageSearch），結果頁跟上傳端點同一個網域，不跟著使用者的地區走
const RESULT_ORIGIN = new URL(IMAGE_SEARCH_UPLOAD_URL).origin

async function fetchJson(url, options = {}, timeoutMs = 20000) {
  return fetchWithTimeout(url, options, timeoutMs)
}

/**
 * 上傳圖片。以圖搜尋紀錄是在上傳時寫進使用者名下的（後端看閘道驗過的 JWT 認人），
 * 所以用使用者的身分送（見 siteAuth.js）：登出走匿名、登入一定帶有效的 JWT、換不到就匿名、整個流程有總時限
 */
async function postUpload(form) {
  const res = await fetchAsUser(IMAGE_SEARCH_UPLOAD_URL, { method: "POST", body: form }, { auth: "cookie", timeoutMs: 30000 })
  return res?.data || null
}

/**
 * 把圖片讀成 Blob。只收 PNG／JPEG／WebP，而且看檔頭判斷、不信任 Content-Type：
 * 有的圖床回的 Content-Type 不準，而錯誤頁（text/html）不該被當成圖片上傳。
 * @param {string} src 圖片網址、data URL 或純 base64
 * @returns {Promise<Blob|null>}
 */
async function readImage(src) {
  if(!src || typeof src !== "string") {
    return null
  }

  let buffer
  if(src.startsWith("http")) {
    buffer = await fetch(src)
      .then(res => res.ok ? res.arrayBuffer() : undefined)
      .catch(() => undefined)
    if(!buffer) {
      console.error("image fetch failed")
      return null
    }
  } else {
    // data URL 要先去掉「data:image/png;base64,」這段前綴，atob 才吃得下
    const base64 = src.startsWith("data:") ? src.slice(src.indexOf(",") + 1) : src
    try {
      buffer = base64ToArrayBuffer(base64)
    } catch(e) {
      console.error("invalid base64 image")
      return null
    }
  }

  if(!isImageSearchSupportFormat(buffer)) {
    console.error("invalid image type")
    return null
  }

  const blob = new Blob([buffer])
  if(blob.size > IMAGE_SEARCH_MAX_BYTES) {
    console.error("image too large")
    return null
  }

  return blob
}

/** 圖片的像素尺寸。選取範圍的座標是像素，所以要知道整張圖多大；量不到回 0 */
async function measure(blob) {
  try {
    const bitmap = await createImageBitmap(blob)
    const size = { width: bitmap.width, height: bitmap.height }
    bitmap.close?.()
    return size
  } catch(e) {
    return { width: 0, height: 0 }
  }
}

/**
 * 上傳圖片。
 * @param {string} src 圖片網址、data URL 或純 base64
 * @returns {Promise<{key: string, url: string, width: number, height: number, moreUrl: string}|null>}
 *   任何失敗都回 null。moreUrl 是 BigGo 網站上的完整結果頁
 */
export async function upload(src) {
  const blob = await readImage(src)
  if(!blob) {
    return null
  }

  const form = new FormData()
  form.append("method", "upload_image")
  form.append("image", blob, "image.jpg")

  const [res, size, region] = await Promise.all([
    postUpload(form),
    measure(blob),
    getRegion(),
  ])

  // 後端沒給 key 就當作失敗（否則會開出 /imgsearch/undefined）
  if(!res || !res.key) {
    console.error("image upload returned no key")
    return null
  }

  return {
    key: res.key,
    url: res.url || "",
    width: size.width,
    height: size.height,
    region,
    moreUrl: `${RESULT_ORIGIN}/imgsearch/${encodeURIComponent(res.key)}`,
  }
}

/**
 * 圖片裡偵測到的物件。
 * @param {string} imageUrl 上傳後的圖片網址
 * @returns {Promise<number[][]>} 每個是 [x, y, 寬, 高]，單位是像素；偵測不到或失敗回空陣列
 */
export async function detect(imageUrl) {
  if(!imageUrl) {
    return []
  }

  const res = await fetchJson(`${DETECT_URL}?image_url=${encodeURIComponent(imageUrl)}`, {}, 10000)
  const boxes = Array.isArray(res?.xywh) ? res.xywh : []
  return boxes
    .map(box => Array.isArray(box) ? box.map(Number) : [])
    .filter(box => box.length === 4 && box.every(n => Number.isFinite(n) && n >= 0) && box[2] > 0 && box[3] > 0)
}

/**
 * 卡片上歷史價格按鈕的圖示：上次價格變動是漲、跌或持平。規則跟 BigGo 網站的歷史價格按鈕一樣：
 * 多規格商品的漲跌只是其中一個規格的、momo 不標漲價，這兩種都用持平的圖示。
 * @returns {"up"|"down"|"stable"}
 */
function trendOf(item) {
  const diff = +item.price_diff_real || 0
  if(!diff || item.is_multiple_product || (item.nindex === "tw_pec_momoshop" && diff > 0)) {
    return "stable"
  }
  return diff > 0 ? "up" : "down"
}

/**
 * 搜尋結果對到的規格（歷史價格用的 id，格式是「nindex-oid-規格」）；不是多規格商品回空字串
 */
function specOf(item) {
  const id = item.history_id
  return typeof id === "string" && isSpecOf(id, item.nindex, String(item.oid)) ? id : ""
}

/**
 * 找相似的商品。
 * @param {{key: string, xywh: number[], region?: string, exclude?: {nindex?: string, id?: string}}} param
 *   xywh 是像素座標（不是 0～1 的比例）；exclude 是使用者正在看的那一件，結果裡不重複列出
 * @returns {Promise<{total: number, list: Array}|null>} 失敗回 null
 */
export async function similar({ key, xywh, region, exclude } = {}) {
  if(!key || !Array.isArray(xywh) || xywh.length !== 4) {
    return null
  }

  const res = await fetchJson(SIMILAR_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      image_id: key,
      xywh: xywh.map(n => Math.max(0, Math.round(n))),
      is_orientation: false,
      v: 4,
      m: "all",
      // 只要現在買得到的
      offline_filter: true,
      region: normalizeRegion(region) || await getRegion(),
    }),
  })

  if(!res || !res.result || !Array.isArray(res.list)) {
    return null
  }

  // 同一件商品可能因為有好幾張相似的圖而出現不只一次；面板用 nindex + id 當 key，重複會讓清單壞掉
  const seen = new Set()
  const list = res.list
    .filter(item => isSupportedNindex(item?.nindex) && item.oid && !item.is_offline && !item.is_notfound)
    .filter(item => !(exclude && item.nindex === exclude.nindex && String(item.oid) === String(exclude.id)))
    .filter(item => {
      const key = `${item.nindex}\n${item.oid}`
      if(seen.has(key)) {
        return false
      }
      seen.add(key)
      return true
    })
    .slice(0, MAX_ITEMS)
    .map(item => {
      // 多規格商品：以圖搜尋對到的是其中一個規格（例如某個顏色），價格和歷史價格都看這個規格。
      // item.price 是整件商品的（最便宜的規格），跟圖片對到的那個不一定一樣（2026-12-06 抽 72 筆有 6 筆不同）
      const spec = specOf(item)
      const specPrice = spec ? +item.multiple?.current_price || 0 : 0
      return {
        nindex: item.nindex,
        id: String(item.oid),
        title: item.title || "",
        price: specPrice || item.price,
        symbol: item.symbol || "",
        currency: item.currency || "",
        image: item.image || "",
        store: { name: item.store?.name || "", image: item.store?.image || "" },
        trend: trendOf(item),
        spec,
        // 有對到規格才帶規格名稱，不然面板會把整件商品的價格標成這個規格的
        specName: spec && typeof item.multiple?.title === "string" ? item.multiple.title.trim() : "",
        specPrice,
        // 跟相似商品的卡片一樣走外掛自己的轉址
        url: `https://${process.env.API_DOMAIN}/r/?i=${encodeURIComponent(item.nindex)}&id=${encodeURIComponent(item.oid)}`,
      }
    })

  if(list.length > 0) {
    // 評價邀請用：以圖搜尋有找到東西，算一次「幫上忙」
    markReviewMoment("image_search")
  }

  return { total: Math.max(+res.total || 0, list.length), list }
}

// 查的天數，跟 extension.biggo.com 的歷史價格面板（/price_history/panel）一樣是兩年
const HISTORY_DAYS = 730

/**
 * 查一個 key（商品或規格）的歷史價格，整理成面板要的樣子。
 * @returns {Promise<{current: number, symbol: string, points: {x: number, y: number}[], specs: {id: string, name: string, price: number}[]}|null>}
 *   讀取失敗回 null；沒有價格紀錄時 points 是空陣列
 */
async function fetchHistory(key) {
  const empty = { current: 0, symbol: "", points: [], specs: [] }
  // 不為了換新登入開分頁：要求是面板（注入頁面的前端）送的，網頁上的腳本也送得出來，確認不了是使用者操作。
  // 沒登入、登入過期換不到時查不到（v2 要登入，見 sync.js），跟讀取失敗一樣
  const data = await getPriceHistory([key], HISTORY_DAYS, { interactive: false }).catch(() => null)
  // 請求出錯、或回應不是以商品為 key 的物件（例如伺服器出錯時的 JSON）：讀取失敗，面板讓使用者重試
  if(!data || typeof data !== "object" || Array.isArray(data)) {
    return null
  }
  const isHistory = v => !!v && typeof v === "object" && !Array.isArray(v) && Array.isArray(v.price_history)
  // 查無資料時值是空陣列：不是失敗，是這件商品還沒有價格紀錄
  if(Array.isArray(data[key])) {
    return empty
  }
  let row = data[key]
  if(!isHistory(row)) {
    // 回應以 doc id 為 key，跟請求的寫法不一定一樣（同商品頁的 getHistoryInfo）。只查了一件，
    // 所以只在剛好一筆歷史資料時採用；全部都是空陣列也是沒有紀錄，其他情況當成失敗
    const values = Object.values(data)
    const docs = values.filter(isHistory)
    if(docs.length === 1) {
      row = docs[0]
    } else if(docs.length === 0 && values.length > 0 && values.every(Array.isArray)) {
      return empty
    } else {
      return null
    }
  }

  const points = (Array.isArray(row.price_history) ? row.price_history : [])
    .map(p => ({ x: +p?.x, y: +p?.y }))
    .filter(p => Number.isFinite(p.x) && p.x > 0 && Number.isFinite(p.y) && p.y > 0)
    .sort((a, b) => a.x - b.x)

  // 多規格商品（不同顏色、容量…各有各的價格）：查商品時會附上規格清單，查規格時是空的
  const specs = (Array.isArray(row.multiple_product) ? row.multiple_product : [])
    // 規格的 id 要是「查的這個 key-規格」的格式，之後才查得回來（內容腳本和 history() 都只收這種）
    .filter(v => v && typeof v.history_id === "string" && v.history_id.startsWith(`${key}-`) && v.history_id.length > key.length + 1)
    .map(v => ({ id: v.history_id, name: typeof v.name === "string" ? v.name.trim() : "", price: +v.price > 0 ? +v.price : 0 }))

  return {
    current: +row.current_price > 0 ? +row.current_price : 0,
    symbol: typeof row.symbol === "string" ? row.symbol : "",
    points,
    specs,
  }
}

/**
 * 某一筆結果的歷史價格，資料跟商品頁的歷史價格面板同一個來源。
 * 現在只有一鍵比價搜尋結果的規格選單用（服務沒給規格清單時，拿 specs）；
 * 以圖搜尋、一鍵比價的歷史價格視窗改嵌 /price_history/panel，由那一頁自己查（content/historyPanel.js）。
 *
 * 沒給 spec 時查整件商品（nindex-id），多規格商品會一併回規格清單（specs）。
 * 有給 spec 時只查那個規格的價格（specs 是空的；面板要規格清單時另外查一次整件商品，兩邊互不等待）。
 * @param {{nindex: string, id: string, spec?: string}} param
 * @returns {Promise<{current: number, symbol: string, points: {x: number, y: number}[], specs: {id: string, name: string, price: number}[]}|null>}
 *   讀取失敗回 null；沒有價格紀錄時 points 是空陣列
 */
export async function history({ nindex, id, spec } = {}) {
  if(!nindex || !id) {
    return null
  }

  if(!spec) {
    return fetchHistory(`${nindex}-${id}`)
  }

  // 規格不是這件商品的：當成失敗。改查整件商品的話，面板會把整件商品的價格標成那個規格的
  return isSpecOf(spec, nindex, id) ? fetchHistory(spec) : null
}

export default { upload, detect, similar, history }
