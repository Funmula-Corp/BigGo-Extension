import { getQueryVariable, sleep } from "../util.shared"
import { getNindexFromURL } from "@shared/sites"
import Cashback from "./cashback"
import { isNotMainFrame, resolveTrueNindex } from "./util"
import { isCashbackNindex, isActivity } from "@shared/cashback"
import { isLogin } from "@shared/user"
import ga from "./ga"

export class Session {
  constructor(host, nindex) {
    this.host = host
    this.nindex = nindex
    this.isLanded = false
    // 降落那一頁真正的賣場（蝦皮分商城和個人賣家），GA 用；查到之前是 undefined
    this.landedNindex = undefined
  }

  isSameHost(host) {
    return this.host === host
  }
}

const STORAGE_KEY = "cashback_sessions"

/**
 * MV3: chrome.storage.session（SW 重啟後保留，瀏覽器關閉時清除）
 * MV2: 記憶體 Map（background page 持久存在）
 */
const SessionMap = process.env.MANIFEST_VERSION === "3" ? {
  async _load() {
    const data = await chrome.storage.session.get(STORAGE_KEY)
    return data[STORAGE_KEY] || {}
  },
  async _save(map) {
    await chrome.storage.session.set({ [STORAGE_KEY]: map })
  },
  async has(id) {
    const map = await this._load()
    return id in map
  },
  async get(id) {
    const map = await this._load()
    const data = map[id]
    if (!data) return null
    const session = new Session(data.host, data.nindex)
    session.isLanded = data.isLanded
    session.landedNindex = data.landedNindex
    return session
  },
  async set(id, session) {
    const map = await this._load()
    map[id] = { host: session.host, nindex: session.nindex, isLanded: session.isLanded, landedNindex: session.landedNindex }
    await this._save(map)
  },
  async delete(id) {
    const map = await this._load()
    delete map[id]
    await this._save(map)
  },
  async update(id, fn) {
    const map = await this._load()
    if (!(id in map)) return
    fn(map[id])
    await this._save(map)
  }
} : (() => {
  const map = new Map
  return {
    async has(id) { return map.has(id) },
    async get(id) { return map.get(id) || null },
    async set(id, session) { map.set(id, session) },
    async delete(id) { map.delete(id) },
    async update(id, fn) {
      const s = map.get(id)
      if (s) fn(s)
    }
  }
})()

export async function isInSession(id) {
  return SessionMap.has(id)
}

export async function isLanded(id) {
  if(await isInSession(id)) {
    const session = await SessionMap.get(id)
    return session.isLanded
  }
  return false
}

function getHost(url) {
  try {
    const temp = new URL(url)
    return temp.hostname
  } catch(e) {}

  return ""
}

// 「登入並啟用」的人回到賣場時，登入狀態可能還在同步（biggo.js watchLoginRedirect），等一下再確認一次
const LOGIN_SYNC_WAIT_MS = 5000

// 每個經過 /r/ 的導購都有 session。沒有返現的賣場、沒登入的人（返現不算啟用）不記
async function recordCashback(action, nindex, loginWait=0) {
  if(!await isCashbackNindex(nindex)) {
    return
  }

  if(!await isLogin()) {
    if(!loginWait) {
      return
    }
    await sleep(loginWait)
    if(!await isLogin()) {
      return
    }
  }

  ga("cashback", action, nindex)
}

async function recordLanding(tabId, session, url) {
  // domain map 把 shopee.tw 整個當成商城，個人賣家沒有返現，要跟內容腳本一樣再分一次
  const { nindex } = await resolveTrueNindex(session.nindex, url)
  await SessionMap.update(tabId, s => {
    // 查詢途中分頁可能已經換成別的導購
    if(s.isLanded && s.nindex === session.nindex) {
      s.landedNindex = nindex
    }
  })
  await recordCashback("activated", nindex, LOGIN_SYNC_WAIT_MS)
}

export async function listenBigGoR(info) {
  const {url, tabId} = info

  // onBeforeNavigate 不帶宣告式 URL filter（Safari 18.4 帶 filter 時 listener 不會觸發），
  // 改在此手動只挑 BigGo /r/ 導購連結
  if(!`${url}`.includes("/r/?")) {
    return
  }

  if(isNotMainFrame(info)) {
    return
  }

  const sourceUrl = getQueryVariable(url, "purl")
  if(!sourceUrl) {
    return
  }

  const originUrl = decodeURIComponent(sourceUrl)
  const host = getHost(originUrl)
  const nindex = await getNindexFromURL(originUrl)

  if(!host || !nindex) {
    return
  }

  await SessionMap.set(tabId, new Session(host, nindex))
  Cashback.updateCashbackActivity(nindex, tabId)
}

// webNavigation.onCommitted（主框架）只比對 host 來「過期」返現 session（離站放棄歸屬），不記錄/不外傳 URL
export async function listenOtherSite(info) {
  if(isNotMainFrame(info)) {
    return
  }

  const {url, tabId} = info

  if(!await isLanded(tabId)) {
    return
  }

  const host = getHost(url)

  if(host === process.env.API_DOMAIN) {
    return
  }

  for (const pattern of [/acs\.nccc\.com\.tw/]) {
    if(pattern.test(url) || pattern.test(host)) {
      return
    }
  }

  const session = await SessionMap.get(tabId)
  const nindex = await getNindexFromURL(url)
  const isShopeeMall = session.nindex === "tw_mall_shopeemall" && `${url}`.indexOf("https://shopee.tw/mall") === 0
  if(nindex === session.nindex || isShopeeMall) {
    return
  }
  // 同一個網站裡認不出賣場的頁面：國外電商是用 eclist 認的，只認得商品頁，購物車、結帳頁查不到。還在這家店，不算離站。
  // 國內的網站整個網域都在 domain map 裡，同一個網域一定查得到，不受影響
  if(!nindex && session.isSameHost(host)) {
    return
  }

  await SessionMap.delete(tabId)
  // 閒置過期時返現已經取消（記過 end_idle），之後離站不再記一次
  if(session.landedNindex && await isActivity(session.nindex, tabId)) {
    recordCashback("end_leave", session.landedNindex).catch(console.error)
  }
  Cashback.cancelCashback(session.nindex, tabId)
}

export async function landingSite({url, tabId, frameId}) {
  // 只認主頁面：舊頁面裡同網域的 iframe 在導購途中載完，會被當成已經降落，
  // 接著經過聯盟中繼頁就被當成離站、取消返現
  if(frameId) {
    return
  }

  if(!await isInSession(tabId)) {
    return
  }

  const host = getHost(url)
  const session = await SessionMap.get(tabId)
  if(session.isSameHost(host)) {
    // 導購後第一次回到賣場才算啟用成功；之後在站內換頁不重複記
    let isFirst = false
    await SessionMap.update(tabId, s => {
      isFirst = !s.isLanded
      s.isLanded = true
    })
    if(isFirst) {
      recordLanding(tabId, session, url).catch(console.error)
    }
  }
}

export async function onTabClosed(tabId) {
  if(await isInSession(tabId)) {
    const session = await SessionMap.get(tabId)
    await SessionMap.delete(tabId)
    Cashback.cancelCashback(session.nindex, tabId)
  }
}
