/**
 * 讀 extension.biggo.com 回應裡附帶的狀態，資料有變才同步，不用固定間隔去問。
 *
 *   X-Ext-State: sites=<region>:<版本>; eclist=<版本>; login=0|1
 *
 * 外掛本來就常打 extension.biggo.com（商品頁的類似商品、收藏狀態、型號、價格歷史、會員資料），
 * 每次都順便帶回商店清單的版本和登入狀態：
 * - 版本跟上次同步時一樣：什麼都不做
 * - 版本不一樣：重新同步那份清單（伺服器有 ETag，沒變會回 304）
 * - 登入狀態跟本機不一樣：馬上確認一次（例如在別台裝置登出、帳號的 session 被清掉）
 *
 * 伺服器還沒加這個 header 之前，什麼都不會發生，sync.js 維持原本的檢查間隔。
 */
import storage from "@shared/storage"
import { isLogin } from "@shared/user"

const KEY_SEEN_AT = "ext_state_seen_at"
const KEY_SITES = "ext_state_sites"
const KEY_ECLIST = "ext_state_eclist"
// 後面接動作名稱（sites、eclist、login），各自一個 key：sites、eclist 常常同時跑，共用一個物件會互相蓋掉
const KEY_LAST_RUN = "ext_state_last_run_"

/** 這段時間內收到過 header，就相信它會通知變動，清單改成每天保險檢查一次 */
export const EXT_STATE_FRESH_MS = 1000 * 60 * 60 * 24

/** 同一件事的同步，最短間隔。避免伺服器的版本來回跳時一直重抓 */
const RESYNC_MIN_MS = 1000 * 60 * 5
const RELOGIN_MIN_MS = 1000 * 60 * 10
/** 「最近收到 header」的時間不用每個請求都寫 storage */
const SEEN_WRITE_MS = 1000 * 60 * 10

/**
 * @param {string|null} value header 的值
 * @returns {{sites?: string, eclist?: string, login?: boolean}}
 */
export function parseExtState(value) {
  const state = {}
  if (typeof value !== "string") {
    return state
  }

  for (const part of value.split(";")) {
    const i = part.indexOf("=")
    if (i < 0) {
      continue
    }
    const key = part.slice(0, i).trim()
    const val = part.slice(i + 1).trim()
    if (!val) {
      continue
    }
    if (key === "sites" || key === "eclist") {
      state[key] = val
    } else if (key === "login" && (val === "0" || val === "1")) {
      state.login = val === "1"
    }
  }
  return state
}

export async function isExtStateFresh() {
  const seenAt = await storage.getItem(KEY_SEEN_AT, 0)
  return Date.now() - +seenAt < EXT_STATE_FRESH_MS
}

const running = {}

/**
 * 同一個 key 同時只跑一個，而且離上次至少 minMs。
 * 上次的時間記在 storage：MV3 的背景頁常被關掉重開，只記在記憶體的話每次重開都會歸零。
 * 開始前就記時間，失敗也算一次，伺服器出問題時不會每個回應都重打；
 * fn 回 false 表示這次略過、沒做事，就還原成原本的時間
 */
async function once(key, minMs, fn) {
  if (running[key]) {
    return
  }
  running[key] = true
  // storage 也可能出錯：全部包在 try 裡，旗標一定會放掉，不然這個動作要等背景頁重開才會再跑
  try {
    const storageKey = KEY_LAST_RUN + key
    const lastRun = +(await storage.getItem(storageKey, 0)) || 0
    if (Date.now() - lastRun < minMs) {
      return
    }
    await storage.setItem(storageKey, Date.now())
    if (await fn() === false) {
      await storage.setItem(storageKey, lastRun)
    }
  } catch (e) {
    console.error(`ext state ${key} failed:`, e)
  } finally {
    running[key] = false
  }
}

let seenWrittenAt = 0

/**
 * @param {string|null} value header 的值
 * @param {{syncSites: Function, syncECList: Function, reconcileLogin: Function}} actions
 */
export async function handleExtState(value, actions) {
  const state = parseExtState(value)
  if (!state.sites && !state.eclist && state.login === undefined) {
    return
  }

  if (Date.now() - seenWrittenAt > SEEN_WRITE_MS) {
    seenWrittenAt = Date.now()
    await storage.setItem(KEY_SEEN_AT, Date.now())
  }

  // 第一次收到時本機還沒有版本：一樣同步一次，確定手上的資料跟這個版本對得上
  if (state.sites && state.sites !== await storage.getItem(KEY_SITES, "")) {
    once("sites", RESYNC_MIN_MS, async () => {
      const data = await actions.syncSites()
      if (data && Object.keys(data).length > 0) {
        await storage.setItem(KEY_SITES, state.sites)
      }
    })
  }

  if (state.eclist && state.eclist !== await storage.getItem(KEY_ECLIST, "")) {
    once("eclist", RESYNC_MIN_MS, async () => {
      const list = await actions.syncECList()
      if (list && Object.keys(list).length > 0) {
        await storage.setItem(KEY_ECLIST, state.eclist)
      }
    })
  }

  if (state.login !== undefined && state.login !== !!(await isLogin())) {
    once("login", RELOGIN_MIN_MS, () => actions.reconcileLogin(state.login))
  }
}
