/**
 * 「回報問題」的情境。
 *
 * 回報表單是 extension.biggo.com 的遠端頁面（/report）。使用者從外掛的某個入口點進去時，
 * 外掛先把「從哪裡點的、當時在看什麼」記在本機，只把一個隨機的 ctx 放進網址；
 * 表單頁再透過網頁↔外掛的通道（client/handle.js 的 get_report_context）把情境要回去，
 * 列給使用者看過、同意了才會跟著回報一起送出。
 * 這樣頁面網址不會在使用者同意之前就出現在伺服器的 access log 裡。
 */
import * as storage from "./storage"
import { getRegion } from "./region"

const STORAGE_KEY = "report_contexts"
// 開了表單之後放著沒送、過一陣子再回來的情況還要拿得到
export const REPORT_CONTEXT_TTL = 30 * 60 * 1000
const MAX_CONTEXTS = 10

// 回報表單（extension.biggo.com 的 ReportValidator::FEATURES）不認得的 feature 會連 ctx 一起丟掉，新增前要先確定表單那邊上線了。
// toolbar：工具列圖示的右鍵選單；popup：工具列圖示的 popup 底部按鈕（或 popup 裡的遠端頁面）
export const REPORT_FEATURES = ["mlt", "image_search", "price_history", "price_compare", "cashback", "site_broken", "review", "popup", "toolbar", "other"]

// 一鍵比價的這次請求（服務回的 requestId）和使用者當時看的那一組。格式跟回報表單的檢查一樣，不合的不送
const REQUEST_ID = /^[0-9a-f]{8,64}$/
const PRESET_ID = /^[a-z0-9_]{1,40}$/

/** 只留 origin＋path：query 和 fragment 可能帶著登入狀態或個人資訊 */
export function cleanPageUrl(url) {
  try {
    const u = new URL(url)
    if (u.protocol !== "https:" && u.protocol !== "http:") {
      return ""
    }
    // 自己的頁面（設定頁、回報頁本身）不是使用者要回報的那一頁
    if (u.hostname === process.env.API_DOMAIN) {
      return ""
    }
    return u.origin + u.pathname
  } catch (e) {
    return ""
  }
}

function text(value, max) {
  return typeof value === "string" || typeof value === "number" ? String(value).slice(0, max) : ""
}

function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("")
}

function dropExpired(all, now) {
  const alive = Object.entries(all || {}).filter(([, item]) => item && now - item.time < REPORT_CONTEXT_TTL)
  // 只留最近幾筆，免得一直點入口把 storage 塞大
  alive.sort((a, b) => b[1].time - a[1].time)
  return Object.fromEntries(alive.slice(0, MAX_CONTEXTS))
}

/**
 * 記下一筆情境，回傳放進網址的 ctx。
 * @param {{feature?: string, nindex?: string, product_id?: string, page_url?: string, request_id?: string, preset_id?: string}} input
 */
export async function createContext(input = {}, now = Date.now()) {
  const feature = REPORT_FEATURES.includes(input.feature) ? input.feature : "other"
  const data = {
    feature,
    nindex: text(input.nindex, 64),
    product_id: text(input.product_id, 128),
    page_url: cleanPageUrl(input.page_url).slice(0, 2000),
    ...(typeof input.request_id === "string" && REQUEST_ID.test(input.request_id) ? { request_id: input.request_id } : {}),
    ...(typeof input.preset_id === "string" && PRESET_ID.test(input.preset_id) ? { preset_id: input.preset_id } : {}),
    ext_version: chrome.runtime.getManifest().version,
    browser: process.env.BROWSER || "chrome",
    // 外掛用的是哪一份 _locales（例如 zh_TW），客服才知道使用者看到的是哪個語言的介面
    locale: chrome.i18n.getMessage("@@ui_locale") || chrome.i18n.getUILanguage(),
    region: await getRegion().catch(() => "") || "",
  }

  const all = dropExpired(await storage.getItem(STORAGE_KEY, {}), now)
  const id = randomId()
  all[id] = { time: now, data }
  await storage.setItem(STORAGE_KEY, dropExpired(all, now))
  return { id, feature }
}

/** 表單頁來要情境。過期或不存在回 null；有效期間內可以重複讀（重新整理頁面也要拿得到）。 */
export async function readContext(id, now = Date.now()) {
  if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) {
    return null
  }
  const all = await storage.getItem(STORAGE_KEY, {})
  const item = all && all[id]
  if (!item || now - item.time >= REPORT_CONTEXT_TTL) {
    return null
  }
  return item.data
}

export function reportUrl(feature, id) {
  return `https://${process.env.API_DOMAIN}/report?feature=${encodeURIComponent(feature)}&ctx=${id}`
}
