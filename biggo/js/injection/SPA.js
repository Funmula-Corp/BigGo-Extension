import { HISTORY_CHANGE_EVENT } from "@/content/constant"

if (!window.__biggo_set_history_listener_flag) {
  window.__biggo_set_history_listener_flag = true

  const changed = () => window.postMessage(HISTORY_CHANGE_EVENT, "*")
  // 保留網站自己的 onpopstate。pushState 不會觸發 popstate，等網址更新成功後再通知。
  window.addEventListener("popstate", changed)
  const pushState = window.history.pushState
  window.history.pushState = function(...args) {
    const result = pushState.apply(this, args)
    changed()
    return result
  }
}
