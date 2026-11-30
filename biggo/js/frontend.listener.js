import Receiver from "./prototype/Receiver/frontend"
import * as StoreDescPopup from "./frontend/storeDescPopup"
import * as StoreDescDialog from "./frontend/storeDescDialog"
import * as FN_KEY from "./frontend/loader/global"
import { getFilePath } from "./frontend/util"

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
