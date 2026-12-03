import { getJson, getText, postJson } from "./util"
import User from "./user"
import { setConfigFromServer } from "@shared/config"
import wrapQueue from "./queue"
import storage, { STORAGE_KEY_ACCOUNT_TOKEN, STORAGE_KEY_SITES, STORAGE_KEY_EC_LIST, STORAGE_KEY_LOGIN, STORAGE_KEY_LOGIN_LAST_TIME, STORAGE_KEY_REGION, STORAGE_UNION_LIST, STORAGE_KEY_DOMAIN_MAP, STORAGE_KEY_DOMAIN_REGION_MAP } from "@shared/storage"
import { getNindexRegion } from "@/util.shared"
import fallbackSites from "@/sites.json"
import { isLogin as getIsLogin } from "@/core/shared/user"
import { isExtStateFresh } from "./extState"

// 伺服器回應有附帶狀態（extState.js）時，清單和登入狀態有變會馬上知道，定期檢查只是保險
const DAY = 1000 * 60 * 60 * 24
// 伺服器還沒附帶狀態時，登入狀態維持原本的 30 分鐘：在別台裝置登出、session 過期，只能靠定期確認發現
const LOGIN_CHECK_WITHOUT_EXT_STATE = 1000 * 60 * 30

// TODO 或許可以把API隔開來當一個庫
// geoip 只用來選使用者地區/語言，非位置追蹤
export function syncRegion() {
  return wrapQueue("sync:region", async (_region) => {
    if(_region) {
      return _region
    }

    const lastUpdate = await storage.getItem("region_update_at", 0)
    const isOverTime = Date.now() - +lastUpdate > (1000 * 60 * 60 * 3)
    if(!isOverTime) {
      return await storage.getItem(STORAGE_KEY_REGION)
    }

    const url = `https://${process.env.API_DOMAIN}/api/geoip_country.php`
    const data = await getText(url).catch(e => {
      console.error('getRegion err: ', e)
      return ""
    })

    storage.setItem("region_update_at", Date.now())
    storage.setItem(STORAGE_KEY_REGION, data)
    const baseConfig = {
      domain: process.env.API_DOMAIN,
      name: "region",
      value: data,
      path: "/",
      url: `https://${process.env.API_DOMAIN}`
    }
    chrome.cookies.set(baseConfig)
    chrome.cookies.set({...baseConfig, path: "/api"})
    return data
  })
}

/**
 * sites_v3 只留外掛會讀的欄位（domain、item.name、item.checkout_done_url、detail.image／desc／rate_desc），
 * 結構跟 v2 一樣。伺服器有 ETag，內容沒變回 304；回應的 X-Ext-State 帶的 sites 版本就是這個 ETag。
 * v2 留給還沒更新的舊版外掛
 */
export function getSiteData(region="") {
  region = region === 'th' ? 'thai' : region
  const param = region && `region=${region}` || ""
  const url = `https://${process.env.API_DOMAIN}/api/sites_v3.php?${param}`
  // 一定跟伺服器確認（沒變回 304）：extState.js 收到新版本才來抓，不能拿到瀏覽器快取裡的舊內容
  return getJson(url, {cache: "no-cache"})
}

export function buildDomainMap(sites) {
  const map = {}
  const regionMap = {}
  for (const nindex in sites) {
    if (nindex.startsWith("biggo")) {
      continue
    }

    const site = sites[nindex]
    // sites API（v2）回傳的 domain 是字串，v3 和內建 sites.json 是陣列，都要支援
    const domains = Array.isArray(site?.domain) ? site.domain : (typeof site?.domain === "string" && site.domain ? [site.domain] : [])
    if (domains.length > 0) {
      for (const domain of domains) {
        if (domain in map) {
          // 第一次碰撞，把原本的也搬到 regionMap
          if (!regionMap[domain]) {
            regionMap[domain] = {
              [getNindexRegion(map[domain])]: map[domain]
            }
          }
          regionMap[domain][getNindexRegion(nindex)] = nindex
          delete map[domain]
        } else if (domain in regionMap) {
          // 已在 regionMap 中，直接加入
          regionMap[domain][getNindexRegion(nindex)] = nindex
        } else {
          map[domain] = nindex
        }
      }
    }
  }
  return { map, regionMap }
}

/**
 * sites_v2 API 回傳的 domain 是字串（v3 已經是陣列，存著舊資料時也要能轉），但下游（buildDomainMap、getNindexFromSitelist、popup 等）
 * 都預期陣列，統一在存入 storage 前轉成陣列
 */
export function normalizeSites(sites) {
  if (!sites || typeof sites !== "object") {
    return sites
  }
  for (const nindex in sites) {
    const site = sites[nindex]
    if (site && typeof site.domain === "string" && site.domain) {
      site.domain = [site.domain]
    }
  }
  return sites
}

export async function updateSites() {
  let data
  try {
    data = normalizeSites(await getSiteData())
    await storage.setObject({ [STORAGE_KEY_SITES]: data, ec_last_time: Date.now() })
  } catch(e) {
    // API 失敗不存 STORAGE_KEY_SITES，fallbackSites 只有 domain 欄位不適合作為完整 sites 資料
  }
  await updateSitesMap(data)
  return data
}

let _fallbackDomainMap
export function buildFallbackDomainMap() {
  if (!_fallbackDomainMap) _fallbackDomainMap = buildDomainMap(fallbackSites)
  return _fallbackDomainMap
}

export async function updateSitesMap(sites) {
  if (!sites) {
    sites = await storage.getItem(STORAGE_KEY_SITES, undefined)
    if (!sites || Object.keys(sites).length === 0) {
      sites = fallbackSites
    }
  }

  const { map, regionMap } = buildDomainMap(sites)
  await storage.setObject({
    [STORAGE_KEY_DOMAIN_MAP]: map,
    [STORAGE_KEY_DOMAIN_REGION_MAP]: regionMap,
  })
}

export async function syncSitesProcess(force=false) {
  try {
    // 6 hr；伺服器會通知版本變動時改成每天保險一次
    const CACHE_EXPIRE_TIME = await isExtStateFresh() ? DAY : 1000 * 60 * 60 * 6
    // check last get data time
    const lastTime = await storage.getItem("ec_last_time")
    const isFirstTime = !lastTime
    const isOverTime = Date.now() - +lastTime > CACHE_EXPIRE_TIME

    if(force || isFirstTime || isOverTime) {
      return await updateSites()
    }

    const sites = await storage.getItem(STORAGE_KEY_SITES)
    if(sites) {
      return sites
    }
  } catch (error) {
    console.error("get sites list error: ", error)
  }

  return {}
}

export async function syncSites(force=false) {
  return wrapQueue("sync:sites", () => syncSitesProcess(force))
}

export async function getMemberData(force=false) {
  if (force || await getIsLogin()) {
    const url = `https://${process.env.API_DOMAIN}/api/member.php`
    return await getJson(url)
  }

  // 本機是登出、又不是強制查：不用問伺服器，就是登出
  return false
}

export async function syncLoginProcess(force=false) {
  try {
    // 登入、登出由事件觸發（biggo.js 的導航監聽、extState.js），這裡每天保險確認一次；
    // 伺服器還沒附帶狀態時維持 30 分鐘。
    // 不是為了保持登入：extension.biggo.com 的 session 是 30 天滑動續期，打任何 API 都會續
    const TIMEOUT = await isExtStateFresh() ? DAY : LOGIN_CHECK_WITHOUT_EXT_STATE
    // flag
    const loginStatus = await storage.getItem(STORAGE_KEY_LOGIN)
    const loginLast = await storage.getItem(STORAGE_KEY_LOGIN_LAST_TIME, 0)
    const isFirstTime = !loginStatus
    const isOverTime = Date.now() - +loginLast > TIMEOUT

    if(isFirstTime || isOverTime || force) {
      const data = await getMemberData(force)

      if(data === false) {
        return false
      }
      // 請求失敗、或回應不是會員資料（例如伺服器出錯時回的錯誤 JSON）不等於登出：
      // 回 undefined 讓呼叫的人分得出來（只看真假的呼叫者不受影響）
      if(!data || typeof data.is_login === "undefined") {
        return undefined
      }

      const isLogin = !!data.is_login

      User.setLogin(isLogin, data)
      storage.setItem(STORAGE_KEY_LOGIN_LAST_TIME, Date.now())

      // 如果有設定值
      if(data.extension_config) {
        setConfigFromServer(data.extension_config)
      }

      return isLogin
    }

    return !!JSON.parse(loginStatus)
  } catch (error) {
    console.error("sync login error: ", error)
  }

  return undefined
}

export async function syncLogin(force=false) {
  return wrapQueue("sync:login", () => syncLoginProcess(force))
}

/**
 * 將
 * tw: {
 *   nindex: {...}
 * }
 * 轉換成
 * {
 *   nindex: {
 *     region: tw,
 *     ...
 *   }
 * }
 */
export function transformECList(object) {
  const tmp = {}

  for (const region in object) {
    const list = object[region]
    for (const nindex in list) {
      const data = list[nindex]

      tmp[nindex] = {
        ...data,
        region,
        nindex
      }
    }
  }

  return tmp
}

export async function updateECList() {
  try {
    const url = `https://${process.env.API_DOMAIN}/api/eclist.php`
    // 同 getSiteData：一定跟伺服器確認，沒變回 304
    const obj = await getJson(url, {cache: "no-cache"})

    let list = {}
    if(obj.result) {
      list = transformECList(obj.data)
      await storage.setObject({
        [STORAGE_KEY_EC_LIST]: list,
        [STORAGE_UNION_LIST]: obj.union,
        ec_list_update_at: Date.now()
      })
    }

    return list
  } catch (error) {
    console.error("sync ec error: ", error)
  }

  return {}
}

export async function syncECListProcess(force=false) {
  // 3 hr；伺服器會通知版本變動時改成每天保險一次
  const CACHE_EXPIRE_TIME = await isExtStateFresh() ? DAY : 1000 * 60 * 60 * 3

  const lastUpdate = await storage.getItem("ec_list_update_at", 0)
  const isOverTime = Date.now() - +lastUpdate > CACHE_EXPIRE_TIME
  let list = await storage.getItem(STORAGE_KEY_EC_LIST)
  if(force || !list || isOverTime) {
    list = await updateECList()
  }
  return list
}

export async function syncECList(force=false) {
  return wrapQueue("sync:eclist", () => syncECListProcess(force))
}

export async function getPriceHistory(item, days) {
  const url = `https://${process.env.PRICE_HISTORY_DOMAIN}/api/product_price_history.php`
  const body = {item, days}
  return postJson(url, body)
}

export async function getLastLoginList() {
  return getJson(`https://${process.env.ACCOUNT_DOMAIN}/api/get_loginlist.php`)
}

/**
 * 跟 account.biggo.com 要登入 token；有 token 就拿去 extension.biggo.com 換 session。
 *
 * 登入是事件觸發的（force=true）：登入頁的導航、login_list cookie 被改寫、伺服器回應的登入狀態
 * 跟本機不一樣。沒有 force 時只在從沒查過、或超過間隔時查一次：伺服器有附帶狀態時一天，
 * 還沒有時維持 30 分鐘（沒有別的方法發現在別台裝置登出）。
 *
 * 30 分鐘的間隔：MV3 的背景頁閒置 30 秒就會被關掉，之後一有事件就重新啟動並呼叫這裡，
 * 所以不論有沒有登入，每個開著瀏覽器的使用者一天最多會打 48 次 get_token.php（已登入還要再加 login.php）。
 * 這不是為了保持登入：extension.biggo.com 的 session 是 30 天滑動續期，account 的 session 是 180 天。
 * 查到沒有 token 也算查過。登出時 clearAccountToken 會清掉時間，下次一定重查。
 */
export async function syncAccountToken(force=false) {
  const lastUpdate = await storage.getItem("sync_token_update_at", 0)
  const interval = await isExtStateFresh() ? DAY : LOGIN_CHECK_WITHOUT_EXT_STATE
  const isOverTime = !lastUpdate || Date.now() - +lastUpdate > interval
  let token = await storage.getItem(STORAGE_KEY_ACCOUNT_TOKEN)

  console.log("[BigGo login] syncAccountToken force:", force, "isOverTime:", isOverTime, "hasCachedToken:", !!(token && token !== "[]"))

  if(isOverTime || force) {
    const url = `https://${process.env.ACCOUNT_DOMAIN}/api/get_token.php`
    // get_token.php 回傳 JSON：已登入是帶引號的 token 字串，未登入是 `[]`（account 那邊是 json_encode(array())）。
    // 去引號／空白後儲存，所以未登入存的是 "[]"，下面都要把 "[]" 當成沒有 token。
    token = (await getText(url) + "").replaceAll(/\"/g, "").trim()
    console.log("[BigGo login] get_token.php => hasToken:", !!(token && token !== "[]"))
    await storage.setObject({
      [STORAGE_KEY_ACCOUNT_TOKEN]: token,
      sync_token_update_at: Date.now()
    })
  }

  if (token && token !== "[]" && (force || isOverTime)) {
    console.log("[BigGo login] token valid -> call login.php?src=extension + setLogin(true)")
    await getText(`https://${process.env.API_DOMAIN}/api/login.php?src=extension&token=${token}`)
    User.setLogin(true)
  } else {
    console.log("[BigGo login] setLogin NOT called (token empty/invalid or not force/overtime)")
  }

  return token
}

export async function clearAccountToken() {
  // 登出時清掉快取 token（含更新時間戳），讓下次 syncAccountToken 一定重抓 get_token.php
  return storage.removeItem([STORAGE_KEY_ACCOUNT_TOKEN, "sync_token_update_at"])
}

export default {
  syncRegion,
  syncSites,
  updateSites,
  syncLogin,
  syncECList,
  updateECList,
  getMemberData,
  getPriceHistory,
  getLastLoginList,
  syncAccountToken,
  clearAccountToken
}
