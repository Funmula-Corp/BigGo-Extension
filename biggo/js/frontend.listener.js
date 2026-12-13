import Receiver from "./prototype/Receiver/frontend"
import * as StoreDescPopup from "./frontend/storeDescPopup"
import * as StoreDescDialog from "./frontend/storeDescDialog"
import * as FN_KEY from "./frontend/loader/global"
import { getFilePath } from "./frontend/util"
import { requestClose, requestRetry, deliver } from "./frontend/panelBus"

const rev = Receiver.getReceiver(Receiver)

// 以圖搜尋面板開之前，內容腳本先問前端程式有沒有載入（imageMarker.openPanel）
rev.onMessage("is_ready", (_, reply) => {
  reply(true)
})

rev.onMessage("open_store_desc", data => {
  StoreDescPopup.build(data)
})

rev.onMessage("open_store_detail", data => {
  StoreDescDialog.build(data)
})

rev.onMessage("open_mlt", async ({nindex, id}) => {
  window[FN_KEY.MLT_GLOBAL_VAR_NAME] = {nindex, id}
  const src = await getFilePath("js/frontend/loader/mlt.rollup.js")

  if(!document.querySelector(`script[src="${src}"]`)) {
    const script = document.createElement("script")
    // 沒指定的話瀏覽器會照「頁面」的編碼讀這支程式；頁面不是 UTF-8（Big5、沒宣告編碼）時，
    // 程式裡寫死的非 ASCII 字元（例如評價卡的 ★）會變成亂碼
    script.charset = "utf-8"
    script.src = src
    document.body.appendChild(script)
  }else{
    postMessage(FN_KEY.MLT_GLOBAL_VAR_NAME, "*")
  }
})

// 以圖搜尋的結果面板。第一次才載入程式，之後換一張圖只送通知
rev.onMessage("open_image_search", async ({src, product}) => {
  window[FN_KEY.IMAGE_SEARCH_GLOBAL_VAR_NAME] = {src, product}
  const scriptSrc = await getFilePath("js/frontend/loader/imageSearch.rollup.js")

  if(!document.querySelector(`script[src="${scriptSrc}"]`)) {
    const script = document.createElement("script")
    script.charset = "utf-8"
    script.src = scriptSrc
    document.body.appendChild(script)
  }else{
    postMessage(FN_KEY.IMAGE_SEARCH_GLOBAL_VAR_NAME, "*")
  }
})

// 一鍵比價面板（價格歷史面板底部的「一鍵比價」，或 popup 搜尋框的搜尋模式：有 search 沒有 product）。
// update 是面板上換關鍵字：面板開著才換（見 ComparePanel 的 open）。第一次才載入程式，之後只送通知
rev.onMessage("open_compare", async ({product, page, store, chat, search, update}) => {
  window[FN_KEY.COMPARE_GLOBAL_VAR_NAME] = {product, page, store, chat, search, update: update === true}
  const scriptSrc = await getFilePath("js/frontend/loader/compare.rollup.js")

  if(!document.querySelector(`script[src="${scriptSrc}"]`)) {
    const script = document.createElement("script")
    script.charset = "utf-8"
    script.src = scriptSrc
    document.body.appendChild(script)
  }else{
    postMessage(FN_KEY.COMPARE_GLOBAL_VAR_NAME, "*")
  }
})

// SPA 換商品：面板上是上一件商品的結果，關掉（面板還沒載入時沒有人聽，不會怎樣）
rev.onMessage("close_compare", () => {
  requestClose("compare")
})

// 使用者從比價面板的「登入 BigGo」登入完成：面板停在「需要登入」的話重新比價
rev.onMessage("compare_login_done", () => {
  requestRetry("compare")
})

// 比價面板 AI 助理的回應（一個一個事件），轉給面板。面板沒開時沒有人聽
rev.onMessage("compare_chat_event", data => {
  deliver("compare", data)
})

// 比價分段回傳中途的事件（先給相似商品、再給分組、每組判斷完），轉給面板。presets: true 讓面板跟 AI 助理的事件分開
rev.onMessage("compare_presets_event", data => {
  deliver("compare", { ...data, presets: true })
})

rev.onMessage("open_idle_cb", async ({nindex}) => {
  window[FN_KEY.BIGGO_IDLECB_GLOBAL_VAR_NAME] = {nindex}
  const src = await getFilePath("js/frontend/loader/idleCashback.rollup.js")

  if(!document.querySelector(`script[src="${src}"]`)) {
    const script = document.createElement("script")
    // 沒指定的話瀏覽器會照「頁面」的編碼讀這支程式；頁面不是 UTF-8（Big5、沒宣告編碼）時，
    // 程式裡寫死的非 ASCII 字元（例如評價卡的 ★）會變成亂碼
    script.charset = "utf-8"
    script.src = src
    document.body.appendChild(script)
  }
})

rev.listen()
