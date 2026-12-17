/**
 * 價格歷史面板的中轉頁（vite 建置成 relay.rollup.js，網域照 PRICE_HISTORY_DOMAIN）。
 *
 * 網頁的 CSP 會擋掉 iframe：Yahoo、酷澎等網站的 frame-src 不含 extension.biggo.com，直接嵌面板會被擋成空白。
 * 外掛自己的頁面不受頁面 CSP 限制，所以先嵌這一頁，再由這一頁嵌遠端的面板，訊息在中間原樣轉送。
 * - 商品頁的面板（drag.php）：只有 Safari 走這裡。Chrome、Firefox 的 iframe 是內容腳本建的，不受頁面 CSP 限制，直接嵌遠端頁面。
 * - 以圖搜尋、一鍵比價的歷史價格視窗（/price_history/panel）：每個瀏覽器都走這裡。視窗是注入頁面的前端畫的，
 *   iframe 由網頁環境建立，Chrome 也會套用頁面的 CSP。
 *
 * - popup 設定頁打開的「我的收藏」清單（/favorites/panel）：外框是內容腳本建的（content/favoritesPanel.js），
 *   跟歷史價格視窗一樣走這裡。
 *
 * 網址參數原樣帶給遠端頁面（內容腳本組的：商品頁的面板是 dragIframe.js 的 getIframe，
 * 以圖搜尋、一鍵比價的歷史價格視窗是 historyPanel.js，收藏清單是 favoritesPanel.js）。
 * page 決定嵌哪一頁：panel 是 /price_history/panel，favorites 是 /favorites/panel，沒帶是商品頁的 drag.php；
 * 這個參數不帶給遠端頁面。
 */
(() => {
  const REMOTE_ORIGIN = `https://${process.env.PRICE_HISTORY_DOMAIN}`
  const remote = document.getElementById("remote")

  window.addEventListener("message", e => {
    if(e.source === remote.contentWindow) {
      // 遠端面板 -> 商品頁的內容腳本
      if(e.origin !== REMOTE_ORIGIN) {
        return
      }
      window.parent.postMessage(e.data, "*")
    } else if(e.source === window.parent) {
      // 商品頁的內容腳本 -> 遠端面板
      remote.contentWindow.postMessage(e.data, REMOTE_ORIGIN)
    }
  })

  const params = new URLSearchParams(location.search)
  const page = params.get("page")
  const path = page === "panel" ? "/price_history/panel"
    : page === "favorites" ? "/favorites/panel"
      : "/price_history/drag.php"
  params.delete("page")
  // drag.php 是固定大小、不捲動的；歷史價格面板窄的時候整頁一起捲，收藏清單自己捲
  if(page === "panel" || page === "favorites") {
    remote.removeAttribute("scrolling")
  }
  const query = params.toString()
  remote.src = `${REMOTE_ORIGIN}${path}${query ? `?${query}` : ""}`
})()
