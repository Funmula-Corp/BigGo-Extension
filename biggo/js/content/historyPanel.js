import { getSitesLang } from "../util.shared"

/**
 * 以圖搜尋、一鍵比價的歷史價格視窗：中間那塊嵌 extension.biggo.com 的 /price_history/panel。
 * 查價、機器人驗證、畫圖都在那一頁；外掛只畫外框（商店、標題、查看商品、關閉）。
 * 歷史價格的 API（v2）要在網頁裡解題，外掛的背景程式只有登入時查得到，所以不能再由外掛查好資料自己畫。
 *
 * 網址一律在內容腳本這裡組，面板（注入頁面的前端）只拿到組好的網址：
 * 商品要是面板列過的、規格要是那件商品底下的（呼叫端先檢查），其他參數這裡檢查。
 * 視窗是注入頁面的前端畫的，iframe 由網頁環境建立，每個瀏覽器都會套用商品頁的 CSP（frame-src 不含 extension.biggo.com 的網站會擋成空白）。
 * 所以一律先嵌外掛自己的中轉頁（pages/price_history/relay.html），由它嵌遠端的面板。
 */

/** 面板頁面認得的期間；其他值它會當成 180 */
export const PANEL_DAYS = [90, 180, 365, 730]

/**
 * @param {{nindex: string, id: string, spec?: string, days?: number, price?: number, currency?: string}} param
 *   spec：完整的規格 id（nindex-id-規格），呼叫端檢查過是這件商品底下的。
 *   price、currency：搜尋結果上的價格和幣別符號，面板查不到紀錄時拿來當現價
 * @returns {string}
 */
export function historyPanelUrl({ nindex, id, spec, days, price, currency }) {
  const params = new URLSearchParams({ i: nindex, id: String(id), lang: getSitesLang() })
  if(spec) {
    params.set("spec", spec)
  }
  params.set("days", String(PANEL_DAYS.includes(+days) ? +days : 180))
  if(Number.isFinite(+price) && +price > 0 && +price < 1e12) {
    params.set("price", String(+price))
    if(typeof currency === "string" && currency && currency.length <= 8) {
      params.set("currency", currency)
    }
  }

  return chrome.runtime.getURL(`pages/price_history/relay.html?page=panel&${params}`)
}
