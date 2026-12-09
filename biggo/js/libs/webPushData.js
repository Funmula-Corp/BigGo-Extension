/**
 * 降價通知推播（libs/webPush.js）跟後端交換的資料。純函式、不碰瀏覽器 API，方便單獨測試。
 * API 的格式見 docs/web-push.md。
 */

export const PUSH_VERSION = 1
// 商品的 key 是「nindex-商品編號」（core/shared/priceWatch.js 的 watchKey），兩段各有長度上限
const KEY_MAX = 260

/**
 * VAPID 公鑰（base64url）轉成 pushManager.subscribe 的 applicationServerKey。格式不對回 null
 * @param {string} base64url
 * @returns {Uint8Array|null}
 */
export function vapidKey(base64url) {
  if (typeof base64url !== "string" || !/^[A-Za-z0-9_-]+={0,2}$/.test(base64url)) {
    return null
  }
  try {
    const base64 = base64url.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/")
    const raw = atob(base64 + "=".repeat((4 - base64.length % 4) % 4))
    // P-256 的公鑰沒壓縮是 65 bytes，0x04 開頭
    if (raw.length !== 65 || raw.charCodeAt(0) !== 4) {
      return null
    }
    return Uint8Array.from(raw, c => c.charCodeAt(0))
  } catch (e) {
    return null
  }
}

/** 兩把 applicationServerKey 是不是同一把（訂閱的那把是 ArrayBuffer） */
export function sameKey(a, b) {
  if (!a || !b) return false
  const x = new Uint8Array(a)
  const y = new Uint8Array(b)
  return x.length === y.length && x.every((v, i) => v === y[i])
}

/**
 * 不含規格的商品編號。後端靠它找商品，規格的價格另外看（oid 和規格編號都可能含「-」，不能從 pid 拆）。
 * 只在 pid 就是 oid、或 pid 是「oid-規格」時才帶：對不上的（例如被截斷）不帶，讓後端自己判斷，
 * 不然後端會回 400，整份清單都送不上去
 */
function oidOf(watch) {
  const oid = typeof watch.oid === "string" ? watch.oid : ""
  const pid = String(watch.pid)
  return oid && (oid === pid || pid.startsWith(`${oid}-`)) ? oid : ""
}

/**
 * 送給後端的訂閱和追蹤清單（POST {PUSH_API}/subscribe）。清單每次整份送，後端整份換掉。
 * @param {{endpoint: string, keys?: {p256dh?: string, auth?: string}}} subscription PushSubscription.toJSON()
 * @param {object[]} watches core/shared/priceWatch.js 的清單
 * @param {{version: string, vapid: string, replaces?: string}} info
 *   vapid：這個訂閱用的 VAPID 公鑰（後端換金鑰時靠它挑對的私鑰）；replaces：之前送過的 endpoint，訂閱換了的話請後端刪掉舊的
 */
export function subscribeBody(subscription, watches, { version, vapid, replaces } = {}) {
  const endpoint = subscription.endpoint
  return {
    v: PUSH_VERSION,
    subscription: {
      endpoint,
      keys: { p256dh: subscription.keys?.p256dh || "", auth: subscription.keys?.auth || "" },
    },
    vapid: vapid || "",
    watches: watches.map(w => ({
      key: w.key,
      nindex: w.nindex,
      // 有選規格時是「oid-規格編號」
      pid: w.pid,
      ...(oidOf(w) ? { oid: oidOf(w) } : {}),
      target: w.target,
      // 外掛上一次知道的價格，後端可以拿來對照；不是門檻
      price: w.price > 0 ? w.price : 0,
      // 這一次降到門檻以下已經通知過（不管是推播還是定時查價發的），後端不用再送
      notified: !!w.notifiedAt,
    })),
    version: version || "",
    ...(replaces && replaces !== endpoint ? { replaces } : {}),
  }
}

/**
 * 判斷要不要重送：訂閱、商品、門檻、通知過沒有，任何一個變了才重送。
 * 價格每次查價都會變，不算，不然每次定時查價後都要重送一次
 */
export function syncDigest(body) {
  return JSON.stringify([body.subscription.endpoint, body.watches.map(w => [w.key, w.target, w.notified])])
}

/**
 * 後端送來的推播：{v: 1, type: "price_drop", key, price}。格式不對回 null
 * @returns {{type: "price_drop", key: string, price: number}|null}
 */
export function parsePush(data) {
  if (!data || typeof data !== "object" || data.v !== PUSH_VERSION || data.type !== "price_drop") {
    return null
  }
  const price = Number(data.price)
  if (typeof data.key !== "string" || !data.key || data.key.length > KEY_MAX || !Number.isFinite(price) || !(price > 0)) {
    return null
  }
  return { type: "price_drop", key: data.key, price }
}
