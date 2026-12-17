import clientHandle from "../client/handle"
import verify from "../client/verify"
import { welcomeUrl } from "@shared/welcome"

const _biggo_listener = clientHandle()

// 只接受這個頁面自己送的訊息，回覆也只送給同一個 origin。
// 安裝轉換只能領一次：歡迎頁裡如果嵌了別的 iframe，不能讓它代領把這次轉換用掉
const SAME_WINDOW_ONLY = new Set(["claim_install_conversion", "get_toolbar_pin_status"])

function isWelcomePage() {
  return window === window.top && !!welcomeUrl(location.href)
}

// 使用者在歡迎頁開著時釘選或取消釘選，沿用查詢的回覆格式。
if(isWelcomePage()) {
  chrome.runtime.onMessage.addListener(message => {
    if(message?.type === "toolbar_pin_changed" && typeof message.isOnToolbar === "boolean" && isWelcomePage()) {
      window.postMessage({
        type: "get_toolbar_pin_status_reply",
        msg: {isOnToolbar: message.isOnToolbar}
      }, location.origin)
    }
  })
}

window.addEventListener("message", async (e) => {
  if(!verify(e.data)) {
    return
  }

  const type = e.data.type
  if(typeof type !== "string") return
  if(type === "get_toolbar_pin_status" && !isWelcomePage()) return
  const strict = SAME_WINDOW_ONLY.has(type)
  if(strict && (e.source !== window || e.origin !== location.origin)) {
    return
  }

  if(_biggo_listener[type]) {
    _biggo_listener[type](e.data.msg, msg => {
      window.postMessage({
        type: `${type}_reply`,
        msg
      }, strict ? location.origin : "*")
    })
  }
})
