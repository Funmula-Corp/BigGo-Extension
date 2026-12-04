/**
 * 降價通知的推播（Web Push）：後端查到到價就送推播，瀏覽器在背景收到就發通知，不用等每 3 小時一次的定時查價。
 *
 * 只有 Chrome 版（MV3 的 service worker）收得到推播。Firefox、Safari 的外掛不支援，照舊只靠定時查價（libs/priceWatch.js）。
 * 定時查價在 Chrome 上也照常跑：使用者沒給通知權限、後端沒回應時都還有它。
 * 兩邊用同一份「到價／通知過」的紀錄（core/shared/priceWatch.js 的 applyPrice），同一次降價不會通知兩次。
 *
 * 流程（後端 API 見 docs/web-push.md）：
 * 1. 有在追蹤、而且使用者給了通知權限（選用權限，實測給了之後馬上就能訂閱）：
 *    訂閱推播（userVisibleOnly: true），把訂閱和整份追蹤清單送給後端（POST {PUSH_API}/subscribe）
 * 2. 清單、門檻、通知過沒有變了就重送；權限被拿掉或清單清空：請後端刪掉（POST {PUSH_API}/unsubscribe）並取消訂閱。
 *    權限被拿掉時 Chrome 不會通知外掛，要靠 chrome.permissions.onRemoved
 * 3. 收到推播：照本機的清單和規則判斷，該通知才用 registration.showNotification 發
 *    （userVisibleOnly 的推播要有通知，Chrome 認的是這個 API，不是 chrome.notifications）
 *
 * 不帶使用者的登入：訂閱本身就是身分，沒登入也能用。build 時沒給 PUSH_API 或 WEB_PUSH_VAPID_KEY 就整個不啟用。
 */
import * as storage from "@shared/storage"
import { listWatches, getWatch, recordPrices, markNotified } from "@shared/priceWatch"
import { fetchWithTimeout } from "./siteAuth"
import ga from "./ga"
import { hasNotifyPermission, notificationText, openWatchPage, NOTIFICATION_ICON } from "./priceWatch"
import { PUSH_VERSION, vapidKey, sameKey, subscribeBody, syncDigest, parsePush } from "./webPushData"

const PUSH_API = (process.env.PUSH_API || "").replace(/\/+$/, "")
const VAPID_PUBLIC_KEY = process.env.WEB_PUSH_VAPID_KEY || ""
const VAPID_KEY = vapidKey(VAPID_PUBLIC_KEY)
// 上一次送給後端的內容：{endpoint, digest, at}。內容沒變就不重送，但隔一天至少送一次，後端清掉的話補回去
const STATE_KEY = "price_watch_push"
const RESEND_MS = 24 * 60 * 60 * 1000
const REQUEST_TIMEOUT_MS = 15000
const NOTIFICATION_KIND = "price_watch"

/** 在 service worker 裡才有（MV3）；MV2 的背景頁、Safari 都沒有 */
function registration() {
  try {
    return typeof ServiceWorkerGlobalScope !== "undefined" && self instanceof ServiceWorkerGlobalScope ? self.registration : null
  } catch (e) {
    return null
  }
}

/** 這個 build、這個瀏覽器能不能用推播 */
export function isAvailable() {
  return !!(PUSH_API && VAPID_KEY && registration()?.pushManager)
}

/** @returns {Promise<boolean>} 後端有沒有收到（2xx） */
async function post(path, body) {
  const ok = await fetchWithTimeout(`${PUSH_API}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "omit",
    body: JSON.stringify(body),
  }, REQUEST_TIMEOUT_MS, res => Promise.resolve(res.ok))
  return ok === true
}

/** 請後端刪掉這個訂閱、取消訂閱。後端沒收到也沒關係：之後推播會被推播服務回 410，後端看到就會刪 */
async function drop(subscription, state) {
  const endpoint = subscription?.endpoint || state?.endpoint
  if (endpoint) {
    await post("/unsubscribe", { v: PUSH_VERSION, endpoint })
  }
  if (subscription) {
    await subscription.unsubscribe().catch(() => false)
  }
  await storage.removeItem(STATE_KEY)
}

async function run(force) {
  const pushManager = registration().pushManager
  const [watches, permitted, state] = await Promise.all([
    listWatches(),
    hasNotifyPermission(),
    storage.getItem(STATE_KEY, null),
  ])
  let subscription = await pushManager.getSubscription()

  if (!permitted || watches.length === 0) {
    if (subscription || state) {
      await drop(subscription, state)
    }
    return false
  }

  // 換了 VAPID 金鑰（新版的 build）：舊的訂閱後端送不了，換一個
  if (subscription && !sameKey(subscription.options?.applicationServerKey, VAPID_KEY)) {
    await subscription.unsubscribe().catch(() => false)
    subscription = null
  }
  if (!subscription) {
    subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: VAPID_KEY })
    ga("price_watch", "push_subscribe")
  }

  const body = subscribeBody(subscription.toJSON(), watches, {
    version: chrome.runtime.getManifest().version,
    vapid: VAPID_PUBLIC_KEY,
    replaces: state?.endpoint,
  })
  const digest = syncDigest(body)
  if (!force && state && state.endpoint === body.subscription.endpoint && state.digest === digest && Date.now() - state.at < RESEND_MS) {
    return true
  }
  if (!(await post("/subscribe", body))) {
    return false
  }
  await storage.setItem(STATE_KEY, { endpoint: body.subscription.endpoint, digest, at: Date.now() })
  return true
}

let queue = Promise.resolve(false)
/**
 * 讓後端的訂閱跟本機的清單一致：該訂閱的訂閱、內容變了的重送、不該訂閱的刪掉。隨時呼叫都可以，沒變就不打後端。
 * 同時只跑一個，後面的排隊。
 * @param {{force?: boolean}} [opt] force：內容沒變也重送
 * @returns {Promise<boolean>} 現在是不是訂閱中、而且後端收到了
 */
export function sync({ force = false } = {}) {
  if (!isAvailable()) {
    return Promise.resolve(false)
  }
  queue = queue.catch(() => false).then(() => run(force)).catch(e => {
    console.error(e)
    return false
  })
  return queue
}

async function onPush(event) {
  let data = null
  try {
    data = event.data ? event.data.json() : null
  } catch (e) { }
  const msg = parsePush(data)
  if (!msg) {
    return
  }

  const watch = await getWatch(msg.key)
  // 本機已經不追蹤這件（後端還沒收到新的清單），或已經通知過（例如定時查價先查到）、價格沒到門檻：
  // 不通知，把本機現在的清單和狀態再送一次給後端
  const due = watch ? await recordPrices({ [msg.key]: msg.price }) : []
  if (due.length === 0 || !(await hasNotifyPermission())) {
    await sync({ force: !watch })
    return
  }

  const { title, message } = notificationText(due[0])
  await registration().showNotification(title, {
    body: message,
    icon: chrome.runtime.getURL(NOTIFICATION_ICON),
    tag: `${NOTIFICATION_KIND}:${msg.key}`,
    data: { kind: NOTIFICATION_KIND, key: msg.key },
  })
  await markNotified([msg.key])
  ga("price_watch", "push_notify", watch.nindex)
  // 讓後端知道這次已經通知過
  await sync()
}

function onNotificationClick(event) {
  const data = event.notification?.data
  if (!data || data.kind !== NOTIFICATION_KIND || typeof data.key !== "string") {
    return
  }
  event.notification.close()
  event.waitUntil(openWatchPage(data.key))
}

let listening = false
/** 掛上推播相關的事件。MV3 的 service worker 要在第一輪就掛好，所以由 background.bundle.js 在最外層呼叫 */
export function listen() {
  if (listening || !isAvailable()) {
    return
  }
  listening = true
  self.addEventListener("push", event => {
    event.waitUntil(onPush(event).catch(console.error))
  })
  self.addEventListener("notificationclick", onNotificationClick)
  self.addEventListener("pushsubscriptionchange", event => {
    event.waitUntil(sync({ force: true }))
  })
  // 使用者在設定頁、面板或瀏覽器的外掛設定裡開關通知權限
  const onPermission = change => {
    if ((change?.permissions || []).includes("notifications")) {
      sync()
    }
  }
  chrome.permissions.onAdded.addListener(onPermission)
  chrome.permissions.onRemoved.addListener(onPermission)
  // 瀏覽器啟動、外掛更新：對一次（更新時版本號變了，重送）
  chrome.runtime.onStartup.addListener(() => sync())
  chrome.runtime.onInstalled.addListener(() => sync({ force: true }))
}
