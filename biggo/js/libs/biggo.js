import ga from "./ga"
import * as Region from "@shared/region"
import { getNindexFromURL } from "@shared/sites"
import { getProductId } from "@shared/eclist"
import { isNotMainFrame, getShopeePid } from "./util"
import Sync from "./sync"
import User from "./user"
import { sleep } from "../util.shared"
import storage, { STORAGE_KEY_ACCOUNT_TOKEN } from "@shared/storage"
import Cashback from "./cashback"
import { updateAllPopMenu } from "./popup"
import { send as sendPopup } from "../prototype/Sender/popup.js"
import BigGoDomains from "../../manifest.biggo.json"
import { installContextMenu } from "./contextMenu"
import { resetRefreshCooldown } from "./siteAuth"

function getDomainsFilter(opt={}) {
  return BigGoDomains.map(dn => ({
    hostEquals: dn,
    ...opt
  }))
}

// 組 https://{API_DOMAIN}/r/?... BigGo 自家導購連結；purl 只做編碼、逐字保留，不竄改既有參數
// pid 解析不到（空字串）時退回 biggo
export function getRUrl({nindex, url, domain, lb="", pid="", loginRequired=false}={}) {
  let purl = encodeURIComponent(url)

  if(nindex === "tw_ec_carrefour") {
    purl = encodeURIComponent(purl)
  }

  return `https://${domain}/r/?f=extension&id=${pid || "biggo"}&i=${nindex}&purl=${purl}${loginRequired?"&rasklogin=1":""}${lb?`&lb=${lb}`:""}`
}

// 用 eclist 的 regex 規則從商家網址解析商品 id（與 popup 同一套）；解析不到回傳空字串
// 蝦皮的規則統一掛在 tw_mall_shopeemall，直接用 getShopeePid，不走 resolveTrueNindex 以免多打一次商品 API
async function getPidFromURL(nindex, url) {
  try {
    if(["tw_mall_shopeemall", "tw_bid_shopee"].includes(nindex)) {
      return await getShopeePid(url) || ""
    }
    return getProductId(await Sync.syncECList(), nindex, url)
  } catch(error) {
    // 解析失敗不能擋住導購，退回 biggo
    console.error("get pid from url error: ", error)
    return ""
  }
}

export async function r(url, nindex, loginRequired=false, lb="") {
  if(!url) {
    return
  }

  nindex = nindex || await getNindexFromURL(url)
  if(!nindex) {
    return
  }
  const domain = process.env.API_DOMAIN
  const pid = await getPidFromURL(nindex, url)
  const rurl = getRUrl({nindex, domain, url, pid, loginRequired, lb})

  let query = {url}
  if(loginRequired) {
    query = {active: true, currentWindow: true}
  }

  chrome.tabs.query(query, tabs => {
    tabs.forEach(item => {
      // rasklogin 的登入型導購會一路 302 串到商家頁，login.php?token= 只是中繼跳、
      // onCommitted 看不到；改在該分頁導航完成時補抓 token，讓登入狀態能更新
      if(loginRequired) {
        watchLoginRedirect(item.id, url)
      }
      chrome.tabs.update(item.id, {url: rurl})
    })
  })
}

// 監看 loginRequired 導購的那個分頁。這條路徑有兩種狀態：
//  - 已登入：一路 302 直接回到原本導購的網域（商家頁）
//  - 未登入：中途會卡在第三方登入頁（google/fb），登入完才 302 回來
// 所以完成條件是「導航回到原本 url 的網域」才 syncAccountToken(true) 補同步、然後自我移除。
// 另設 10 分鐘 fallback TTL，時間到還沒完成就直接砍掉監聽器，避免洩漏。
function watchLoginRedirect(tabId, targetUrl) {
  let targetHost = ""
  try { targetHost = new URL(targetUrl).host } catch(e) {}

  let timer = null

  const onDone = async (info) => {
    if(info.tabId !== tabId || isNotMainFrame(info)) {
      return
    }

    let host = ""
    try { host = new URL(info.url).host } catch(e) {}
    // 還沒回到原本導購的網域（可能卡在 google/fb 登入頁）就繼續等
    if(!targetHost || host !== targetHost) {
      return
    }

    chrome.webNavigation.onCompleted.removeListener(onDone)
    if(timer) {
      clearTimeout(timer)
    }
    // 導購途中 login_list cookie 的事件可能已經把這次登入同步完了
    if(loginSyncing || Date.now() - loginSyncedAt < LOGIN_SYNC_DEDUPE_MS) {
      return
    }
    const token = await Sync.syncAccountToken(true)
    if(token && token !== "[]") {
      // 同一次登入，login_list cookie 的事件也會來：記下剛同步過，不要再跑一次
      loginSyncedAt = Date.now()
      loginHandle()
    }
  }

  chrome.webNavigation.onCompleted.addListener(onDone)

  // fallback：10 分鐘還沒回到原網域就砍掉監聽器
  timer = setTimeout(() => {
    chrome.webNavigation.onCompleted.removeListener(onDone)
  }, 10 * 60 * 1000)
}

export async function redirectActiveTab(nindex, lb="") {
  const bigGoDomain = process.env.API_DOMAIN

  // 只導目前作用中的分頁（使用者正在看的那個商家頁），不碰背景分頁
  chrome.tabs.query({active: true, currentWindow: true}, tabs => {
    tabs.forEach(async tab => {
      if(!tab.url) {
        return
      }

      const rurl = getRUrl({
        nindex, lb,
        domain: bigGoDomain,
        url: tab.url,
        pid: await getPidFromURL(nindex, tab.url),
      })
      chrome.tabs.update(tab.id, {url: rurl})
    })
  })
}

// 登出的時間：登出途中（apiLogout 還沒打完）回來的伺服器回應還會說「已登入」，這段時間不要拿來重新登入
let logoutAt = 0
const LOGOUT_SETTLE_MS = 60 * 1000

export async function logoutHandle() {
  logoutAt = Date.now()
  // 剛登入過也要能馬上換另一個帳號登入
  loginSyncedAt = 0
  ga("account", "logout")
  User.setLogin(false)
  Sync.clearAccountToken()
  Cashback.clear()
  updateAllPopMenu()
  sendPopup("logout")
  installContextMenu()
}

export async function loginHandle() {
  ga("account", "login")
  User.setLogin(true)
  Sync.syncLogin(true)
  updateAllPopMenu()
  sendPopup("login")
  installContextMenu()
}

const INSTALL_COOKIE_NAME = "extension_installed"

// 只在 biggo 各區域自家網域寫「擴充已安裝」旗標 cookie，非商家 affiliate cookie
export function updateInstallCookie() {
  Region.list.forEach(region => {
    const domain = `https://${Region.getRegionDomain(region)}/`
    const nowTimestamp = Date.now() / 1000

    chrome.cookies.set({
      expirationDate: nowTimestamp + 60 * 60 * 24 * 90,
      path: "/",
      name: INSTALL_COOKIE_NAME,
      value: nowTimestamp+"",
      url: domain
    })
  })
}

export function bindAccountStatusListener() {
  bindAccountLoginListener()
  bindAccountLogoutListener()
  bindInstallCookieUpdater()
}

export function bindAccountLoginListener() {
  if(globalThis.isBindedLoginLtr) {
    return
  }
  globalThis.isBindedLoginLtr = true

  const rule = {
    url: [
      ...getDomainsFilter({
        queryContains: "token",
        pathContains: "/login.php"
      }),
      // 登入完成會落到 <biggo網域>/auth.php（例如 extension.biggo.com/auth.php）
      ...getDomainsFilter({
        pathContains: "/auth.php"
      }),
      {urlPrefix: "https://account.biggo.com/setting"}
    ]
  }

  console.log("[BigGo login] register login listener, rule:", JSON.stringify(rule))

  chrome.webNavigation.onCommitted.addListener(async (info) => {
    // 只印路徑，不印 query（登入回呼網址可能帶 token／code）
    console.log("[BigGo login] onCommitted fired:", info.url.split(/[?#]/)[0])
    // 跳過iframe
    if(isNotMainFrame(info)) {
      console.log("[BigGo login] skip: not main frame")
      return
    }

    const {url} = info
    // 代表這個請求是下面程式碼發出的
    if(`${url}`.startsWith(`https://${process.env.API_DOMAIN}/api/login.php?src=extension`)) {
      console.log("[BigGo login] skip: self-issued login.php?src=extension")
      await Sync.syncAccountToken(false)
      return
    }

    await syncAfterLogin()
  }, rule)

  // account.biggo.com 每次登入成功都會改寫 login_list（這台瀏覽器登入過的帳號清單），
  // 從哪個網站、哪條路徑登入都一樣，補上面導航規則沒涵蓋到的登入方式。
  // 登出不會清這個 cookie，所以只用來偵測登入；登出靠導航監聽和伺服器回應的登入狀態（extState.js）
  chrome.cookies?.onChanged?.addListener(({removed, cookie}) => {
    if(removed || cookie?.name !== "login_list" || `${cookie.domain}`.replace(/^\./, "") !== process.env.ACCOUNT_DOMAIN) {
      return
    }
    console.log("[BigGo login] login_list cookie changed")
    syncAfterLogin().catch(console.error)
  })
}

// 剛登入時的同步：拿 token、換 session、更新畫面。導航和 cookie 兩個事件常常一起來，
// 同時只跑一個，而且剛成功的不重跑。失敗（拿不到 token、請求出錯）不算，下一個事件要能重試
let loginSyncing = false
let loginSyncedAt = 0
const LOGIN_SYNC_DEDUPE_MS = 30 * 1000

async function syncAfterLogin() {
  if(loginSyncing || Date.now() - loginSyncedAt < LOGIN_SYNC_DEDUPE_MS) {
    console.log("[BigGo login] skip: login sync running or just succeeded")
    return
  }
  loginSyncing = true

  // 一定要用 finally 把旗標放掉：中間任何一個請求失敗而沒放掉的話，
  // 之後每一次登入都會被當成「處理中」略過，背景頁不重啟就不會好（MV2 是常駐背景頁，等於要重開瀏覽器）
  try {
    // 事件一進來就記下同步前的狀態，不能等到 sleep 之後：syncAccountToken 拿到 token 會直接把本機標成登入，
    // 而 MV3 背景頁被這個登入事件喚醒時，啟動流程的 syncAccount() 也可能在這一秒內先換好新 token，
    // 那樣會把真正的登入誤判成「原本就登入」，不跳提示、不記 GA、不重建右鍵選單
    const wasLogin = await User.isLogin()
    const prevToken = await storage.getItem(STORAGE_KEY_ACCOUNT_TOKEN)
    await sleep(1000)
    const token = await Sync.syncAccountToken(true)
    console.log("[BigGo login] syncAccountToken => hasToken:", !!(token && token !== "[]"))
    if(token && token !== "[]") {
      loginSyncedAt = Date.now()
      // 帳號中心確定是登入的：之前換主站登入失敗的冷卻不用等了（AI 助理說要登入、使用者去登入完回來，再送要換得到）
      resetRefreshCooldown()
      // 已登入時重新載入 account.biggo.com/setting… 也會走到這裡：
      // account 每次登入都發新 token，同一個 session 拿到的是同一個。
      // 原本就登入、token 也沒變，只更新會員資料，不當成剛登入（不記 GA、不跳提示）
      if(wasLogin && token === prevToken) {
        console.log("[BigGo login] already logged in with same token -> refresh only")
        await Sync.syncLogin(true)
        updateAllPopMenu()
        notifyLoginSynced()
        return
      }
      console.log("[BigGo login] token valid -> loginHandle() + send login_success")
      loginHandle()

      // send to content
      chrome.tabs.query({currentWindow: true, active: true}, tabs => {
        if(tabs.length) {
          setTimeout(() => {
            chrome.tabs.sendMessage(tabs[0].id, {type: "login_success"})
          }, 3000)
        }
      })
      notifyLoginSynced()
    } else {
      console.log("[BigGo login] token empty/invalid -> stay logged out")
    }
  } catch(e) {
    console.error("[BigGo login] sync after login failed:", e)
  } finally {
    loginSyncing = false
  }
}

/**
 * 登入同步完成（剛登入，或原本就登入、重新確認過）：通知所有分頁，停在「需要登入」的比價面板會重新比價。
 * - 原本就登入、token 沒變的不會有 login_success：例如外掛是登入的，比價服務的 session 卻過期了，
 *   使用者按面板的「登入 BigGo」，帳號中心馬上導回來，token 跟原本一樣
 * - 不只送使用中的分頁：同步完成的時候，使用中的可能還是登入視窗
 * 跟 login_success 一樣等幾秒再送：剛登入的 loginHandle() 沒有等 session 換好
 */
function notifyLoginSynced() {
  setTimeout(() => {
    chrome.tabs.query({}, tabs => {
      for(const tab of tabs) {
        if(typeof tab.id === "number" && tab.id >= 0) {
          // 沒有內容腳本的分頁（chrome:// 之類）會失敗，不用管
          chrome.tabs.sendMessage(tab.id, {type: "login_synced"}, () => void chrome.runtime.lastError)
        }
      }
    })
  }, 3000)
}

/**
 * 伺服器回應的登入狀態跟本機不一樣時（extState.js）：重新跟 account.biggo.com 確認。
 * - 有 token：重新換 session。本機原本是登出的，就當成剛登入
 * - 沒有 token：本機原本是登入的，就登出（例如在別台裝置登出、帳號的 session 被清掉）
 */
export async function reconcileLogin(serverLogin) {
  // 剛登出（伺服器那邊可能還沒登出完）、或登入同步正在跑／剛跑完：都不是真的不一致
  if(Date.now() - logoutAt < LOGOUT_SETTLE_MS || loginSyncing || Date.now() - loginSyncedAt < LOGIN_SYNC_DEDUPE_MS) {
    console.log("[BigGo login] reconcile: skip, logout or login sync in progress")
    // 告訴 extState.js 這次沒做事，不要占掉 10 分鐘的間隔
    return false
  }

  // 跟登入同步共用旗標：跑到一半時，導航或 cookie 事件來的登入同步要等它跑完
  loginSyncing = true
  try {
    const wasLogin = await User.isLogin()
    const token = await Sync.syncAccountToken(true)
    // 查詢或交換失敗時無法判斷登入狀態，保留兩邊的 session。
    if(token === undefined) {
      return
    }
    const hasToken = !!(token && token !== "[]")
    console.log("[BigGo login] reconcile: wasLogin:", wasLogin, "hasToken:", hasToken, "serverLogin:", serverLogin)

    if(hasToken) {
      // syncAccountToken 已經用 token 重新換了 session（本機也標成登入）；再跟伺服器要一次會員資料確認
      const isLogin = await Sync.syncLogin(true)
      if(isLogin === undefined) {
        // member.php 失敗，不知道伺服器怎麼說。換 session 成功了，原本登出的就照登入處理
        // （loginHandle 會再查一次會員資料）；原本登入的不動，10 分鐘後的回應再確認
        if(!wasLogin) {
          loginSyncedAt = Date.now()
          loginHandle()
        }
        return
      }
      if(isLogin && !wasLogin) {
        loginSyncedAt = Date.now()
        loginHandle()
      } else if(!isLogin && wasLogin) {
        logoutHandle()
      }
      return
    }

    if(wasLogin) {
      logoutHandle()
    }
    // account 已經登出，extension.biggo.com 的 session 卻還說已登入（它不會自己去問 account）：
    // 把它也登出，不然之後每個回應都會說不一致
    if(serverLogin) {
      User.apiLogout().catch(console.error)
    }
  } finally {
    loginSyncing = false
  }
}

export function bindAccountLogoutListener() {
  if(globalThis.isBindedLogoutLtr) {
    return
  }
  globalThis.isBindedLogoutLtr = true

  chrome.webNavigation.onBeforeNavigate.addListener(details => {
    if(isNotMainFrame(details)) {
      return
    }

    if(details && details.url && details.url.indexOf("?src=extension") > -1) {
      return
    }

    logoutHandle()
  }, {
    url: [{
      hostEquals: "account.biggo.com",
      pathContains: "/logout.php"
    }]
  })

  // 刪除帳號
  if(process.env.MANIFEST_VERSION === "2") {
    chrome.webRequest.onBeforeRequest.addListener((obj) => {
      logoutHandle()
    }, {
      urls: [`https://${process.env.ACCOUNT_DOMAIN}/api/delete_member.php*`],
      types: ["xmlhttprequest"]
    })
  }
}

export function bindInstallCookieUpdater() {
  chrome.webNavigation.onBeforeNavigate.addListener(details => {
    if(isNotMainFrame(details)) {
      return
    }

    if(details.url.includes("/api/")) {
      return
    }

    updateInstallCookie()
  }, {url: getDomainsFilter()})
}

