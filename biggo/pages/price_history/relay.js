/**
 * Safari 專用：價格歷史面板的中轉頁。
 *
 * Safari 會對外掛插進商品頁的 iframe 套用那個頁面的 CSP，Yahoo、酷澎等網站的 frame-src 不含 extension.biggo.com，
 * 直接嵌面板會被擋成空白。外掛自己的頁面不受頁面 CSP 限制，所以先嵌這一頁，再由這一頁嵌遠端的面板，
 * 訊息在中間原樣轉送（Chrome、Firefox 不受影響，照舊直接嵌遠端頁面）。
 *
 * 網址參數原樣帶給遠端頁面（內容腳本組的：商品頁的面板是 dragIframe.js 的 getIframe，
 * 以圖搜尋、一鍵比價的歷史價格視窗是 historyPanel.js）。page=panel 表示要嵌後者用的 /price_history/panel，
 * 沒帶是商品頁的 drag.php；這個參數不帶給遠端頁面。
 */
(() => {
  const REMOTE_ORIGIN = "https://extension.biggo.com"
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
  const page = params.get("page") === "panel" ? "panel" : "drag.php"
  params.delete("page")
  const query = params.toString()
  remote.src = `${REMOTE_ORIGIN}/price_history/${page}${query ? `?${query}` : ""}`
})()
