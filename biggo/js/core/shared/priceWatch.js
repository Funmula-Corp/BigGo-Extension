/**
 * 降價通知：使用者在價格歷史面板上設定「降到多少通知我」的商品。
 *
 * 清單和門檻存在這台瀏覽器（chrome.storage.local）；設定時會同時加入 BigGo 帳號的收藏。
 * 背景頁用 alarms 定時查價（libs/priceWatch.js），到價時發瀏覽器通知。
 * Chrome 版開了通知的話，清單和門檻也會送給後端，後端查到到價就送推播（libs/webPush.js）。
 * 兩邊用這裡同一份「到價／通知過」的紀錄（applyPrice），同一次降價只通知一次。
 * 瀏覽器沒開就收不到通知（推播會等到下次開瀏覽器）。
 */
import * as storage from "./storage"

const STORAGE_KEY = "price_watch"
// 上限：每次查價是一個請求帶全部商品，數量要可控
export const MAX_WATCHES = 20

export function watchKey(nindex, pid) {
  return `${nindex}-${pid}`
}

async function load() {
  const all = await storage.getItem(STORAGE_KEY, {})
  return all && typeof all === "object" ? all : {}
}

/** @returns {Promise<object[]>} 最近設定的在前 */
export async function listWatches() {
  return Object.values(await load()).sort((a, b) => b.createdAt - a.createdAt)
}

export async function getWatch(key) {
  return (await load())[key] || null
}

function text(value, max) {
  return typeof value === "string" || typeof value === "number" ? String(value).slice(0, max) : ""
}

/**
 * 新增或修改。改門檻會把「已到價／已通知」清掉，之後重新判斷。
 * @returns {Promise<{ok: boolean, reason?: "invalid"|"limit", watch?: object}>}
 */
export async function saveWatch(input, now = Date.now()) {
  const target = Math.floor(+input.target)
  if (!input.nindex || !input.pid || !(target > 0)) {
    return { ok: false, reason: "invalid" }
  }

  const all = await load()
  const key = watchKey(input.nindex, input.pid)
  const old = all[key]
  if (!old && Object.keys(all).length >= MAX_WATCHES) {
    return { ok: false, reason: "limit" }
  }

  const watch = {
    key,
    nindex: text(input.nindex, 64),
    pid: text(input.pid, 160),
    // 收藏用的是不含規格的商品編號
    oid: text(input.oid || input.pid, 128),
    title: text(input.title, 200),
    url: text(input.url, 2000),
    symbol: text(input.symbol, 8),
    target,
    price: +input.price > 0 ? +input.price : (old ? old.price : 0),
    createdAt: old ? old.createdAt : now,
    checkedAt: old ? old.checkedAt : 0,
    reachedAt: 0,
    notifiedAt: 0,
  }
  all[key] = watch
  await storage.setItem(STORAGE_KEY, all)
  return { ok: true, watch }
}

export async function removeWatch(key) {
  const all = await load()
  if (!all[key]) {
    return false
  }
  delete all[key]
  await storage.setItem(STORAGE_KEY, all)
  return true
}

/**
 * 套用一次查到的價格（不讀寫 storage，方便單獨驗證）。
 * 到價只通知一次；價格回到門檻以上之後，下次再降下來會重新通知。
 * @returns {{watch: object, notify: boolean}}
 */
export function applyPrice(watch, price, now = Date.now()) {
  const next = { ...watch, price, checkedAt: now }
  if (price <= next.target) {
    if (!next.reachedAt) {
      next.reachedAt = now
    }
    return { watch: next, notify: !next.notifiedAt }
  }

  next.reachedAt = 0
  next.notifiedAt = 0
  return { watch: next, notify: false }
}

/**
 * 把查到的價格寫回去。
 * @param {Record<string, number>} prices key → 現價
 * @returns {Promise<object[]>} 這次剛到價、還沒通知過的
 */
export async function recordPrices(prices, now = Date.now()) {
  const all = await load()
  const due = []
  for (const [key, price] of Object.entries(prices)) {
    if (!all[key] || !(price > 0)) {
      continue
    }
    const result = applyPrice(all[key], price, now)
    all[key] = result.watch
    if (result.notify) {
      due.push(result.watch)
    }
  }
  await storage.setItem(STORAGE_KEY, all)
  return due
}

export async function markNotified(keys, now = Date.now()) {
  const all = await load()
  for (const key of keys) {
    if (all[key]) {
      all[key].notifiedAt = now
    }
  }
  await storage.setItem(STORAGE_KEY, all)
}
