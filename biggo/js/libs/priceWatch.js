/**
 * 降價通知的背景工作：定時查價、到價時發瀏覽器通知。
 * 清單與判斷規則在 core/shared/priceWatch.js。Chrome 版另外會收後端的推播（libs/webPush.js），到價不用等下一次定時查價。
 */
import * as Sync from "./sync"
import ga from "./ga"
import { i18n, getNindexISO } from "../util.shared"
import * as storage from "@shared/storage"
import { listWatches, getWatch, saveWatch, removeWatch, recordPrices, markNotified, watchKey, MAX_WATCHES } from "@shared/priceWatch"

export const ALARM_NAME = "priceWatchCheck"
const CHECK_PERIOD_MINUTES = 180
const NOTIFICATION_PREFIX = "price_watch:"
// 自動詢問通知權限只做一次。使用者拒絕過之後，要自己按「開啟瀏覽器通知」才會再問
const ASKED_KEY = "price_watch_asked"

/** 這個版本的 manifest 有沒有宣告通知這個選用權限（目前只有 Chrome 版有） */
function canNotify() {
  return (chrome.runtime.getManifest().optional_permissions || []).includes("notifications")
}

/** 有在追蹤才留著鬧鐘，沒有就取消，免得背景頁每幾小時白白被叫醒 */
export async function ensureAlarm() {
  const watches = await listWatches()
  if (watches.length === 0) {
    chrome.alarms.clear(ALARM_NAME)
    return
  }
  chrome.alarms.get(ALARM_NAME, alarm => {
    if (!alarm) {
      chrome.alarms.create(ALARM_NAME, { delayInMinutes: CHECK_PERIOD_MINUTES, periodInMinutes: CHECK_PERIOD_MINUTES })
    }
  })
}

export function hasNotifyPermission() {
  return new Promise(resolve => {
    try {
      chrome.permissions.contains({ permissions: ["notifications"] }, ok => resolve(!chrome.runtime.lastError && !!ok))
    } catch (e) {
      resolve(false)
    }
  })
}

/**
 * 要求通知權限。一定要在收到使用者點擊的訊息之後「馬上」呼叫（中間不能先 await 別的），
 * 否則瀏覽器不認為這是使用者的操作。已經有權限時不會再跳視窗。
 * manifest 沒有宣告這個選用權限的瀏覽器（目前只有 Chrome 版有宣告）會直接回 unavailable。
 * @returns {Promise<"granted"|"denied"|"unavailable">}
 */
function requestNotifyPermission() {
  return new Promise(resolve => {
    try {
      chrome.permissions.request({ permissions: ["notifications"] }, ok => {
        if (chrome.runtime.lastError) {
          return resolve("unavailable")
        }
        storage.setItem(ASKED_KEY, true)
        if (ok) {
          bindNotificationClick()
        }
        resolve(ok ? "granted" : "denied")
      })
    } catch (e) {
      resolve("unavailable")
    }
  })
}

function money(watch, value) {
  return `${watch.symbol}${(+value).toLocaleString(getNindexISO(watch.nindex))}`
}

export const NOTIFICATION_ICON = "icons/biggo_ic_128.png"

/** 到價通知的標題和內文。定時查價和推播發的通知用同一套文字 */
export function notificationText(watch) {
  return {
    title: i18n("price_watch_notify_title"),
    message: i18n("price_watch_notify_body", [watch.title || watch.key, money(watch, watch.price), money(watch, watch.target)]),
  }
}

function notify(watch) {
  const { title, message } = notificationText(watch)
  return new Promise(resolve => {
    chrome.notifications.create(NOTIFICATION_PREFIX + watch.key, {
      type: "basic",
      iconUrl: chrome.runtime.getURL(NOTIFICATION_ICON),
      title,
      message,
    }, () => resolve(!chrome.runtime.lastError))
  })
}

/** 點了到價通知：打開那件商品的頁面（清單裡已經沒有這件就不開） */
export async function openWatchPage(key) {
  const watch = await getWatch(key)
  if (watch && /^https?:\/\//.test(watch.url)) {
    ga("price_watch", "notification_click", watch.nindex)
    chrome.tabs.create({ url: watch.url, active: true })
  }
}

let clickBound = false
let lastClick = { id: "", time: 0 }
/** 點通知回到商品頁。背景頁每次啟動都要重新掛；剛拿到權限時也要掛一次 */
export function bindNotificationClick() {
  if (clickBound || !chrome.notifications) {
    return
  }
  clickBound = true
  chrome.notifications.onClicked.addListener(async id => {
    if (!id.startsWith(NOTIFICATION_PREFIX)) {
      return
    }
    // 權限關掉再打開之後這裡可能被掛兩次，同一次點擊只處理一次
    if (lastClick.id === id && Date.now() - lastClick.time < 2000) {
      return
    }
    lastClick = { id, time: Date.now() }
    chrome.notifications.clear(id)
    await openWatchPage(id.slice(NOTIFICATION_PREFIX.length))
  })
}

/**
 * 查價。keys 不給就查全部。
 * @returns {Promise<number>} 這次發了幾則通知
 */
export async function check(keys) {
  const watches = (await listWatches()).filter(w => !keys || keys.includes(w.key))
  if (watches.length === 0) {
    return 0
  }

  // 一個請求帶全部商品；只要現價，所以天數給最小
  const data = await Sync.getPriceHistory(watches.map(w => w.key), 1).catch(() => null)
  if (!data || typeof data !== "object") {
    return 0
  }

  const prices = {}
  const rows = Array.isArray(data) ? data : Object.entries(data).map(([key, row]) => ({ key, ...row }))
  for (const row of rows) {
    if (row && +row.current_price > 0) {
      prices[row.key || watchKey(row.nindex, row.oid)] = +row.current_price
    }
  }

  const due = await recordPrices(prices)
  if (due.length === 0 || !(await hasNotifyPermission()) || !chrome.notifications) {
    return 0
  }

  bindNotificationClick()
  const sent = []
  for (const watch of due) {
    if (await notify(watch)) {
      sent.push(watch.key)
      ga("price_watch", "notify", watch.nindex)
    }
  }
  await markNotified(sent)
  return sent.length
}

/** 面板、設定頁要顯示的狀態 */
export async function status(key) {
  const watches = await listWatches()
  return {
    watch: watches.find(w => w.key === key) || null,
    count: watches.length,
    max: MAX_WATCHES,
    ...(await notifyStatus()),
  }
}

/** 通知的開關狀態：permission 現在有沒有權限；canNotify 這個瀏覽器能不能開；asked 有沒有自動問過 */
export async function notifyStatus() {
  return {
    permission: await hasNotifyPermission(),
    canNotify: canNotify(),
    asked: !!(await storage.getItem(ASKED_KEY, false)),
  }
}

/**
 * 使用者自己按「開啟瀏覽器通知」。跟 set 一樣，要由點擊直接觸發。
 * 開啟之後馬上查一次價：已經到價、之前沒辦法通知的，現在補通知。
 */
export function notifyOn() {
  const permission = requestNotifyPermission()
  return (async () => {
    const result = await permission
    if (result === "granted") {
      ga("price_watch", "notify_on")
      await check()
    }
    return { ...(await notifyStatus()), result }
  })()
}

/** 使用者自己按「關閉瀏覽器通知」：把權限還回去。追蹤清單不動，到價時改成只在面板上標示 */
export async function notifyOff() {
  await new Promise(resolve => {
    try {
      chrome.permissions.remove({ permissions: ["notifications"] }, () => resolve(chrome.runtime.lastError))
    } catch (e) {
      resolve()
    }
  })
  // 關掉之後 chrome.notifications 會消失；之後重新開啟時要再掛一次點擊處理
  clickBound = false
  ga("price_watch", "notify_off")
  return notifyStatus()
}

/**
 * 設定或修改。同時把商品加入帳號的收藏。
 * @param {object} input {nindex, pid, oid, target, title, url, price, symbol}
 * @param {(arg: {nindex: string, id: string, type: boolean}) => any} subscribe
 * @param {boolean} ask 要不要順便要求通知權限。面板上按「開始通知」才要；設定頁只是改門檻，不該跳出詢問
 */
export function set(input, subscribe, ask = true) {
  // 先要權限（見 requestNotifyPermission 的說明），其他事等一下再做
  const permission = ask
    ? requestNotifyPermission()
    : hasNotifyPermission().then(ok => ok ? "granted" : "denied")

  return (async () => {
    const result = await saveWatch(input)
    if (!result.ok) {
      return { ...result, permission: await permission }
    }

    ga("price_watch", "set", input.nindex)
    Promise.resolve(subscribe({ nindex: result.watch.nindex, id: result.watch.oid, type: true })).catch(() => {})
    await ensureAlarm()
    // 馬上查一次：如果已經在門檻以下，當場就告訴使用者
    const granted = await permission
    await check([result.watch.key])
    return { ok: true, watch: await getWatch(result.watch.key), permission: granted }
  })()
}

export async function remove(key) {
  const removed = await removeWatch(key)
  if (removed) {
    ga("price_watch", "remove", key.split("-")[0])
  }
  await ensureAlarm()
  return removed
}

export async function list() {
  return listWatches()
}
