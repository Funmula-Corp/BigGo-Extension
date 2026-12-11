import { isLogin } from "@shared/user"
import { STORAGE_KEY_LOGIN } from "@shared/storage"

/**
 * 用使用者在 BigGo 主站的身分打 API。以圖搜尋的上傳、之後的 AI Agent 等，要記到使用者名下的請求都走這裡。
 *
 * 主站的身分是 JWT，存在 biggo.com.tw 的 BG_AT cookie（只有 1 小時；BG_RT 是換新用的）。
 * BigGo 的 API 前面有一層閘道（istio-envoy）會先驗 JWT：過期或無效直接回 401「Jwt is expired」，請求到不了服務；
 * 沒帶 JWT 就當匿名。後端用閘道驗過的 JWT 認人。
 *
 * 身分一律用 Authorization: Bearer <BG_AT> 帶（從 cookie API 讀），不靠瀏覽器自己帶 cookie：
 * BG_AT 是 SameSite=Lax，Safari 把外掛背景頁的請求當成跨站，不會帶這個 cookie（Chrome、Firefox 會帶）。
 * 讀不到 cookie API 時才退回讓瀏覽器帶 cookie（auth: "cookie"，只適合 biggo.com.tw 本身）。
 * 主站網頁在 JWT 過期時會自己導去 /api/login.php 換新；外掛不會自動換，所以由這裡負責。
 *
 * 三個原則：
 * 1. 外掛是登出的：直接走匿名。瀏覽器可能還留著過期的 BG_AT，帶了只會被閘道擋
 * 2. 外掛是登入的：一定帶有效的 JWT，記到使用者名下的東西（例如以圖搜尋紀錄）才不會漏。
 *    BG_AT 沒有（沒開過主站）或快過期就先換新；帶了還是 401（例如被撤銷）就再換一次
 * 3. 不能卡住：換不到有效的 JWT 就改成匿名；整個流程有總時限，連線失敗或逾時直接放棄、不再重試
 */

const SITE_ORIGIN = "https://biggo.com.tw"
/** 一次請求（含換新、重試）預設最多等多久 */
const DEFAULT_DEADLINE_MS = 45000
/** 時限用完時，匿名的退路至少還能用這麼久：不然退路會一送出就逾時，等於沒有退路 */
const ANONYMOUS_MIN_MS = 15000
/** 換新一次（get_token.php＋login.php，必要時再開分頁導航）最多等多久；跟呼叫端的時限無關，多個呼叫端共用同一次 */
const REFRESH_BUDGET_MS = 20000
/** 換新確定失敗（帳號中心說沒登入、或存不到 cookie）後，這段時間內直接走匿名，不要每個請求都再等一次換新。外掛的登入狀態一變就重來 */
const REFRESH_FAIL_COOLDOWN_MS = 3 * 60 * 1000
/** 不開分頁的換新失敗後，自動送的請求隔多久再試。Safari 背景本來就換不到，所以拉長一點 */
const QUIET_REFRESH_FAIL_COOLDOWN_MS = 30 * 60 * 1000
/** BG_AT 剩不到這麼久就先換新，不要等閘道擋了才換 */
const JWT_MIN_LEFT_MS = 60 * 1000

/** 離期限還剩多少，但不超過 max；已經過了也給 1ms，讓請求馬上逾時結束 */
const remaining = (deadline, max) => Math.max(1, Math.min(max, deadline - Date.now()))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * 有逾時的 fetch。讀回應內容也算在逾時裡：伺服器回了 header 之後卡住，也不能讓畫面一直轉圈。
 * options.signal 可以從外面取消（例如讀串流的時候對方斷線了）。
 * @param {(res: Response) => Promise<any>} read 讀回應的方式，預設讀成 JSON（不是 2xx 回 null）
 * @returns {Promise<any>} read 的結果；連線失敗、逾時、被取消、讀不出來都回 null
 */
export async function fetchWithTimeout(url, options = {}, timeoutMs = 20000, read = res => res.ok ? res.json() : null) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const outer = options.signal
  const abort = () => controller.abort()
  if(outer) {
    if(outer.aborted) {
      clearTimeout(timer)
      return null
    }
    outer.addEventListener("abort", abort)
  }
  try {
    const res = await fetch(url, { ...options, signal: controller.signal })
    return await read(res)
  } catch(e) {
    return null
  } finally {
    clearTimeout(timer)
    if(outer) outer.removeEventListener("abort", abort)
  }
}

/** JWT 的到期時間（毫秒）；解不開回 0 */
function jwtExpiresAt(jwt) {
  try {
    const part = jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")
    const { exp } = JSON.parse(atob(part + "=".repeat((4 - part.length % 4) % 4)))
    return +exp * 1000 || 0
  } catch(e) {
    return 0
  }
}

/**
 * 瀏覽器送到 biggo.com.tw 時會帶的 BG_AT。可能同時有好幾個（例如 biggo.com.tw 和 .biggo.com.tw 各一個），
 * 閘道讀到哪個不一定，所以全部都要還有效才算有效。
 * @returns {Promise<{jwt: string|null, fresh: boolean}|undefined>}
 *   jwt 是最晚到期的那個（給 bearer 用）；沒有任何 BG_AT 時 jwt 是 null。讀不到 cookie API 回 undefined
 */
function readSiteJwt() {
  return new Promise(resolve => {
    try {
      chrome.cookies.getAll({ url: `${SITE_ORIGIN}/`, name: "BG_AT" }, cookies => {
        if(chrome.runtime.lastError || !Array.isArray(cookies)) {
          resolve(undefined)
          return
        }
        const list = cookies.map(c => ({ jwt: c.value, exp: jwtExpiresAt(c.value) })).sort((a, b) => b.exp - a.exp)
        resolve({
          jwt: list.length ? list[0].jwt : null,
          fresh: list.length > 0 && list.every(c => c.exp - Date.now() > JWT_MIN_LEFT_MS),
        })
      })
    } catch(e) {
      resolve(undefined)
    }
  })
}

/**
 * 換新主站登入：用帳號中心的 token 打 biggo.com.tw/api/login.php（主站網頁自己換新時導去的同一支），
 * 成功會 307 導回首頁並寫回新的 BG_AT／BG_RT cookie。沒開過主站的人也會在這裡登入主站。
 * @returns {Promise<{ok: boolean, cooldown: boolean, stuck?: boolean}>} ok：換到有效的 BG_AT（讀不到 cookie API 時，login.php 有回應就算）；
 *   cooldown：再試也不會好（帳號中心說沒登入、或 login.php 回了卻存不到 cookie），先別重試。
 *   stuck：沒開分頁時 login.php 回了卻還是沒拿到能用的 BG_AT（Safari 背景存不了 cookie），不開分頁的再試也一樣。
 *   連不上、逾時這種一時的失敗不冷卻，下一個請求照樣換新，登入者的紀錄才不會因為一次網路不穩就漏掉
 */
/**
 * @param {string} [rejected] 剛被閘道擋掉的 JWT。被撤銷的 JWT 看 exp 還沒過期，換新後手上如果還是同一張（Safari 背景請求換不掉 cookie）
 *   就不算換到，要繼續用分頁導航換
 * @param {boolean} [allowTab] 背景請求換不到時，可不可以開分頁導航去換。使用者沒在操作時（例如定時查價）不要開
 */
async function doRefresh(rejected, allowTab = true) {
  const usable = site => !!site && site.fresh && site.jwt !== rejected
  const deadline = Date.now() + REFRESH_BUDGET_MS
  const text = await fetchWithTimeout(`https://${process.env.ACCOUNT_DOMAIN}/api/get_token.php`,
    { credentials: "include" }, remaining(deadline, 8000), res => res.ok ? res.text() : null)
  if(text === null) {
    return { ok: false, cooldown: false }
  }
  // 已登入是 JSON 字串（帶引號的 token），沒登入是 `[]`；其他內容（錯誤頁之類）都不當成 token
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch(e) {
    return { ok: false, cooldown: false }
  }
  const token = typeof parsed === "string" ? parsed.trim() : ""
  if(!token) {
    return { ok: false, cooldown: Array.isArray(parsed) }
  }

  const loginUrl = target => `${SITE_ORIGIN}/api/login.php?token=${encodeURIComponent(token)}&url=${encodeURIComponent(target)}`
  // 先在背景打：只要它寫的 cookie，不跟著導過去（redirect: manual 拿到的是 opaqueredirect）
  const answered = await fetchWithTimeout(loginUrl(`${SITE_ORIGIN}/`), { credentials: "include", redirect: "manual" }, remaining(deadline, 8000),
    async res => res.type === "opaqueredirect" || res.ok)
  // 導回去不代表成功（token 無效也可能被導走）：確認真的拿到有效的 BG_AT
  let site = await readSiteJwt()
  if(site === undefined) {
    return { ok: !!answered, cooldown: false }
  }
  if(usable(site)) {
    return { ok: true, cooldown: false }
  }
  // Safari 不存背景請求寫回來的 cookie：改成開一個不切過去的分頁真的導航過去（跟主站網頁一樣是第一方），拿到就關掉
  if(allowTab && await refreshInTab(loginUrl(`${SITE_ORIGIN}/robots.txt`), deadline, usable)) {
    return { ok: true, cooldown: false }
  }
  site = await readSiteJwt()
  const ok = usable(site)
  // 沒開分頁就放棄的不冷卻：還沒試過分頁導航，使用者接下來自己操作時要能再換一次
  return { ok, cooldown: !ok && !!answered && allowTab, stuck: !ok && !!answered && !allowTab }
}

/**
 * 開一個背景分頁（不切過去）導航到 url，等到拿到能用的 BG_AT（usable 判斷）或時限到就關掉。
 * @returns {Promise<boolean>} 有沒有拿到有效的 BG_AT
 */
function refreshInTab(url, deadline, usable) {
  return new Promise(resolve => {
    let tabId = null
    let done = false
    let poll = null
    let timer = null
    const closeTab = id => {
      try {
        chrome.tabs.remove(id, () => void chrome.runtime.lastError)
      } catch(e) {}
    }
    const finish = ok => {
      if(done) {
        return
      }
      done = true
      clearInterval(poll)
      clearTimeout(timer)
      if(tabId !== null) {
        closeTab(tabId)
      }
      resolve(ok)
    }
    timer = setTimeout(() => finish(false), remaining(deadline, 8000))
    poll = setInterval(async () => {
      if(usable(await readSiteJwt())) {
        finish(true)
      }
    }, 300)
    try {
      chrome.tabs.create({ url, active: false }, tab => {
        if(chrome.runtime.lastError || !tab) {
          finish(false)
          return
        }
        // 已經結束（例如逾時）才建好的分頁，直接關掉
        if(done) {
          closeTab(tab.id)
        } else {
          tabId = tab.id
        }
      })
    } catch(e) {
      finish(false)
    }
  })
}

// 同時好幾個請求都需要換新時（多個分頁、右鍵選單和面板同時用），共用同一次。
// 換新用自己的時限跑，各呼叫端只等到自己的時限為止，不會被別人剩沒多少時間的時限拖累
let refreshing = null
/** 正在跑的那次換新可不可以開分頁 */
let refreshingAllowTab = true
let refreshFailedAt = 0
// 不開分頁的換新（自動查價那種）失敗的時間。Safari 背景換不到，沒有這個的話每進一個商品頁都會白打一次帳號中心；
// 只擋不開分頁的換新，使用者自己操作時照樣換
let quietRefreshFailedAt = 0
try {
  chrome.storage.onChanged.addListener(changes => {
    if(STORAGE_KEY_LOGIN in changes) {
      refreshFailedAt = 0
      quietRefreshFailedAt = 0
    }
  })
} catch(e) {}

/** 剛確認帳號中心是登入的（使用者從登入視窗回來）：不用等冷卻，下一個請求就換新 */
export function resetRefreshCooldown() {
  refreshFailedAt = 0
  quietRefreshFailedAt = 0
}

// 同時有好幾個呼叫端時共用同一次換新。使用者操作的（allowTab）搭上不開分頁的那次、而且它沒換到時，自己再換一次（可以開分頁）
async function refresh(deadline, rejected, allowTab = true) {
  if(Date.now() - refreshFailedAt < REFRESH_FAIL_COOLDOWN_MS) {
    return false
  }
  if(!allowTab && Date.now() - quietRefreshFailedAt < QUIET_REFRESH_FAIL_COOLDOWN_MS) {
    return false
  }
  const joinedQuiet = !!refreshing && allowTab && !refreshingAllowTab
  if(!refreshing) {
    refreshingAllowTab = allowTab
    refreshing = doRefresh(rejected, allowTab).then(({ ok, cooldown, stuck }) => {
      refreshFailedAt = cooldown ? Date.now() : 0
      if(ok) {
        quietRefreshFailedAt = 0
      } else if(stuck) {
        // 只有「不開分頁再試也一樣」的才冷卻；連不上、逾時這種一時的失敗，下一個自動的請求照樣換新
        quietRefreshFailedAt = Date.now()
      }
      return ok
    }, () => false).finally(() => {
      refreshing = null
    })
  }
  const ok = await Promise.race([refreshing, sleep(Math.max(0, deadline - Date.now())).then(() => false)])
  if(ok || !joinedQuiet || Date.now() >= deadline) {
    return ok
  }
  return refresh(deadline, rejected, true)
}

/**
 * 確保手上有能用的主站登入。
 * @param {boolean} force 不管 BG_AT 看起來有沒有效，一律換新（帶了還是被擋的時候）
 * @param {string} [rejected] 見 doRefresh
 * @param {boolean} [allowTab] 見 doRefresh
 * @returns {Promise<{ok: boolean, jwt?: string, refreshed: boolean}>}
 *   ok：可以用使用者的身分送；jwt：有效的 BG_AT（讀不到 cookie API 時沒有，只能靠瀏覽器自己帶 cookie）；refreshed：這次有沒有換新過
 */
async function ensureLogin(deadline, force = false, rejected, allowTab = true) {
  if(!await isLogin()) {
    return { ok: false, refreshed: false }
  }
  let site = await readSiteJwt()
  if(!force) {
    if(site === undefined) {
      // 讀不到 cookie 不知道有沒有過期：照樣讓瀏覽器帶 cookie 送，被擋了再換新
      return { ok: true, refreshed: false }
    }
    if(site.fresh) {
      return { ok: true, jwt: site.jwt, refreshed: false }
    }
  }
  if(!await refresh(deadline, rejected, allowTab)) {
    return { ok: false, refreshed: true }
  }
  site = await readSiteJwt()
  if(site === undefined) {
    return { ok: true, refreshed: true }
  }
  return site.fresh && site.jwt !== rejected ? { ok: true, jwt: site.jwt, refreshed: true } : { ok: false, refreshed: true }
}

/**
 * 用使用者的身分打 BigGo 的 API（三個原則見檔案開頭）。
 * @param {string} url
 * @param {RequestInit} options 不要自己放 credentials 和 Authorization，這裡會依登入狀態決定
 * @param {{auth?: "cookie"|"bearer", timeoutMs?: number, deadlineMs?: number, read?: (res: Response) => Promise<any>, anonymous?: boolean, interactive?: boolean}} opt
 *   auth："cookie" 表示讀不到 cookie API 時可以退回讓瀏覽器帶 cookie（只適合 biggo.com.tw 本身）；"bearer" 則改走匿名。
 *   讀得到 BG_AT 時兩種都用 Authorization: Bearer。timeoutMs 是單一請求的上限，
 *   deadlineMs 是用使用者身分嘗試（含換新）的上限；時限用完時，匿名的退路另外至少還有 15 秒。
 *   anonymous：false 表示這支 API 一定要登入（例如 AI 助理），換不到使用者的身分就不送，回 {status: 0, data: null, asUser: false}；
 *   用使用者的身分送了卻被回 403（這個身分不能用，登入也沒用）時照實回那個 403，不要讓呼叫端當成沒登入。
 *   interactive：false 表示不是使用者操作觸發的（定時查價、進商品頁自動查的），換新登入時不開分頁（Safari 才會用到）
 * @returns {Promise<{status: number, data: any, asUser: boolean}|null>}
 *   data 是 read 的結果（預設：2xx 的 JSON，其他為 null）；asUser 表示這次是不是用使用者的身分送出。連線失敗或逾時回 null
 */
export async function fetchAsUser(url, options = {}, { auth = "cookie", timeoutMs = 30000, deadlineMs = DEFAULT_DEADLINE_MS, read, anonymous = true, interactive = true } = {}) {
  const deadline = Date.now() + deadlineMs
  const readBody = read || (res => res.ok ? res.json().catch(() => null) : null)
  // login 是 ensureLogin 的結果；沒給或不能用就匿名
  const send = login => {
    const asUser = !!login?.ok && (!!login.jwt || auth === "cookie")
    // 一定要登入的 API：讀不到 BG_AT（cookie API 不能用）又不能靠瀏覽器帶 cookie 時，送出去也只是匿名的，就不送
    if(!asUser && !anonymous) {
      return Promise.resolve({ status: 0, data: null, asUser: false })
    }
    const opts = { ...options, credentials: "omit" }
    if(asUser && login.jwt) {
      opts.headers = { ...options.headers, Authorization: `Bearer ${login.jwt}` }
    } else if(asUser) {
      // 讀不到 cookie API：只能讓瀏覽器自己帶 cookie
      opts.credentials = "include"
    }
    const budget = asUser ? remaining(deadline, timeoutMs) : Math.min(timeoutMs, Math.max(ANONYMOUS_MIN_MS, deadline - Date.now()))
    return fetchWithTimeout(url, opts, budget, async res => ({ status: res.status, data: await readBody(res), asUser }))
  }
  // 閘道擋掉使用者的身分：401 是 JWT 有問題（可以換新），403 是不讓這個身分用（換新也沒用）
  const rejected = res => res?.status === 401 || res?.status === 403

  // 最後一次用使用者的身分被擋下的回應
  let blocked = null
  let login = await ensureLogin(deadline, false, undefined, interactive)
  if(login.ok) {
    const res = await send(login)
    if(!rejected(res)) {
      return res
    }
    blocked = res
    // 看起來沒過期卻是 401（例如被撤銷）：這次還沒換新過就換一次再試
    if(res.status === 401 && !login.refreshed) {
      login = await ensureLogin(deadline, true, login.jwt, interactive)
      if(login.ok) {
        const again = await send(login)
        if(!rejected(again)) {
          return again
        }
        blocked = again
      }
    }
  }
  // 外掛是登出的、或換不到能用的登入：匿名（一定要登入的 API 就不送了）
  if(!anonymous) {
    return blocked && blocked.status === 403 && blocked.asUser ? blocked : { status: 0, data: null, asUser: false }
  }
  return send(null)
}
