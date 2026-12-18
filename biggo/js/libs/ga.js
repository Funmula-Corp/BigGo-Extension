import { v1 as uuid } from "uuid"
import { isFirefox } from "../util.shared"
import storage from "../core/shared/storage"

const gaAPIKey = process.env.GA_API_SECRET
const gaId = process.env.GA_MEASUREMENT_ID

// 讀 biggo 自家網域的 _ga cookie 延續匿名分析 id（無個資），取不到就用隨機 UUID
export async function getClientId() {
  const cacheId = await storage.getItem("ga_cid")
  if(cacheId) {
    return cacheId
  }

  return new Promise(resolve => {
    const onFail = () => resolve(getUUID())

    chrome.cookies.get({url: `https://${process.env.API_DOMAIN}`, name: "_ga"}, c => {
      if(!c) {
        return onFail()
      }

      const testResult = /(\d{3,}\.\d{3,})/.exec(c.value || "")
      if(!testResult || !testResult.length) {
        return onFail()
      }

      resolve(testResult[0])
      storage.setItem("ga_cid", testResult[0])
    })

    // 已防萬一
    setTimeout(() => resolve(getUUID()), 1000);
  }).catch(() => getUUID())
}

// 剛安裝時會同時送好幾筆事件，共用同一次讀取，不然各自產生不同的 id
let uuidPromise = null
/** 這個安裝的隨機 id（無個資），第一次用到時產生、之後不變 */
export function getUUID() {
  if(!uuidPromise) {
    uuidPromise = (async () => {
      const storageUUID = await storage.getItem("uuid")
      if(storageUUID && storageUUID.length) {
        return storageUUID
      }

      const _uuid = uuid()
      storage.setItem("uuid", _uuid)
      return _uuid
    })()
  }
  return uuidPromise
}

let gaUserId = ""
export function setGAUserId(id) {
  gaUserId = id
}

/**
 * GA4 的事件名稱只收英數與底線、開頭要是字母、最多 40 字，不合規則的整筆會被丟掉（不會報錯）。
 * 以前 "popup-checkoutpage" 這類有「-」的事件就是這樣一直沒記到。
 */
export function eventName(name) {
  const clean = `${name}`.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 40)
  return /^[A-Za-z]/.test(clean) ? clean : `e_${clean}`.slice(0, 40)
}

// GA4 用 session_id 與 engagement_time_msec 把事件算進工作階段；沒有的話事件不會出現在工作階段相關的報表與即時報表。
// 跟網站一樣以 30 分鐘沒有事件當作工作階段結束。
const SESSION_TIMEOUT = 30 * 60 * 1000
let session = null
async function sessionId(now = Date.now()) {
  if(!session) {
    session = await storage.getItem("ga_session", null)
  }
  if(!session || !session.id || now - (+session.last || 0) > SESSION_TIMEOUT) {
    session = {id: `${Math.floor(now / 1000)}`, last: now}
  }
  session.last = now
  storage.setItem("ga_session", session)
  return session.id
}

/**
 * send ga event
 * @param {string} eventCategory
 * @param {string} eventAction
 * @param {string} eventLabel
 * @returns {Promise<Response|null>}
 */
export default async function(eventCategory, eventAction, eventLabel) {
  if(isFirefox()) {
    return
  }

  // Analytics is opt-in at build time via GA_API_SECRET / GA_MEASUREMENT_ID env vars.
  if(!gaAPIKey || !gaId) {
    return
  }

  try {
    if (!eventAction && !eventCategory) {
      console.warn('sendAnalyticsEvent() called with no eventAction or ' + 'eventCategory.')
      // We want this to be a safe method, so avoid throwing unless absolutely necessary.
      return
    }

    // Create hit data
    const payloadData = {
      // GA4 用 client_id 分辨裝置，每個安裝一個。以前是外掛 ID，所有使用者共用同一個，使用者數和工作階段會不準
      client_id: await getUUID(),
      // 有登入是會員 id（下面的 gaUserId），沒登入是 biggo 網域的 _ga 或上面的隨機 id
      user_id: await getClientId(),
      events: [{
        name: eventName(eventCategory),
        params: {
          action: eventAction,
          label: eventLabel,
          session_id: await sessionId(),
          engagement_time_msec: 1,
        },
      }]
    }

    if(gaUserId) {
      payloadData.user_id = gaUserId
    }

    // Post to Google Analytics endpoint
    const url = `https://www.google-analytics.com/mp/collect?api_secret=${gaAPIKey}&measurement_id=${gaId}`
    return navigator?.sendBeacon
      ? navigator?.sendBeacon(url, JSON.stringify(payloadData))
      : fetch(url, {
        body: JSON.stringify(payloadData),
        method: 'POST'
      })
  } catch(e) {
    console.error(e)
  }
}
