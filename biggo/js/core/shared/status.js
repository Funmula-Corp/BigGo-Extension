import storage from "./storage"

export async function getPoppedList() {
  const trans = await storage.getItem("popuped", {})
  return purePoppedExpire(trans) || {}
}

export function purePoppedExpire(list) {
  // 5 min
  const EXPIRE_TIME = 1000 * 60 * 5
  const now = Date.now()
  let tmp = {}

  for (const nindex in list) {
    if(now - list[nindex].expire < EXPIRE_TIME) {
      tmp[nindex] = list[nindex]
    }
  }

  return tmp
}

export async function isPopped(nindex) {
  const list = await getPoppedList()
  return !!list[nindex]
}

export async function setPopped(nindex) {
  const list = await getPoppedList()
  list[nindex] = {
    nindex,
    expire: Date.now()
  }

  storage.setItem("popuped", list)
}

/* ----------------------------------------------------------------- */

export const MLT_FOLD_OPEN = "open"
export const MLT_FOLD_CLOSE = "close"
const MLT_FOLD_STORAGE_KEY = "mlt_iframe_fold"

export function setMLTFold(status) {
  storage.setItem(MLT_FOLD_STORAGE_KEY, status)
}

export function closeMLTFold() {
  setMLTFold(MLT_FOLD_CLOSE)
}

export function openMLTFold() {
  setMLTFold(MLT_FOLD_OPEN)
}

export async function getMLTFold() {
  return await storage.getItem(MLT_FOLD_STORAGE_KEY, MLT_FOLD_CLOSE)
}

/* ----------------------------------------------------------------- */

/**
 * 使用者選了「在這個網站不要顯示相似商品」的網站。
 * 存在瀏覽器（chrome.storage.local），格式 { [nindex]: 隱藏的時間（毫秒） }；
 * 不同步到帳號，所以不用登入、不用後端，換瀏覽器或重裝會重來。
 * 設定頁（遠端網頁）透過 client/handle.js 的 get_mlt_hidden_sites／show_mlt_site 讀取與恢復。
 */
const MLT_HIDDEN_SITES_STORAGE_KEY = "mlt_hidden_sites"

export async function getMLTHiddenSites() {
  const list = await storage.getItem(MLT_HIDDEN_SITES_STORAGE_KEY, {})
  return list && typeof list === "object" && !Array.isArray(list) ? list : {}
}

export async function isMLTHiddenSite(nindex) {
  return !!(await getMLTHiddenSites())[nindex]
}

export async function hideMLTSite(nindex) {
  if(!nindex) {
    return
  }

  const list = await getMLTHiddenSites()
  list[nindex] = Date.now()
  await storage.setItem(MLT_HIDDEN_SITES_STORAGE_KEY, list)
}

export async function showMLTSite(nindex) {
  const list = await getMLTHiddenSites()
  delete list[nindex]
  await storage.setItem(MLT_HIDDEN_SITES_STORAGE_KEY, list)
}

/* ----------------------------------------------------------------- */

const POPUP_DOC_SHOW_STORAGE_KEY = "popup_doc_show"
const POPUP_DOC_SHOW_LIMIT = 5

export async function getCountPopupDocShow() {
  return +(await storage.getItem(POPUP_DOC_SHOW_STORAGE_KEY, 0))
}

export function setCountPopupDocShow(v) {
  storage.setItem(POPUP_DOC_SHOW_STORAGE_KEY, +v)
}

export async function increasePopupDocShow(count=1) {
  setCountPopupDocShow(await getCountPopupDocShow() + count)
}

export async function isOverShowPopupDoc() {
  return await getCountPopupDocShow() > POPUP_DOC_SHOW_LIMIT
}

/* ----------------------------------------------------------------- */

const DRAG_PRICEHISTORY_DEF_DAYS_STORAGE_KEY = "drag_pricehistory_def_days"

export async function getDragPricehistoryDays() {
  return +(await storage.getItem(DRAG_PRICEHISTORY_DEF_DAYS_STORAGE_KEY, 90))
}

export function setDragPricehistoryDays(days) {
  storage.setItem(DRAG_PRICEHISTORY_DEF_DAYS_STORAGE_KEY, +days)
}

/* ----------------------------------------------------------------- */

const REVIEW_SHOW_STORAGE_KEY = "review_show"

export function setReviewed() {
  storage.setItem(REVIEW_SHOW_STORAGE_KEY, 1)
}

export async function isReviewed() {
  return !!(await storage.getItem(REVIEW_SHOW_STORAGE_KEY))
}