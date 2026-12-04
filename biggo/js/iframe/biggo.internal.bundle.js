import verify from "../../js/client/verify"

if(!window.___biggo_extension_handle___) {
  window.___biggo_extension_handle___ = {}
  window.___biggo_extension_handle_taraget___ = {}

  window.addEventListener("message", async (e) => {
    if(!verify(e.data)) {
      return
    }

    const receiver = window.___biggo_extension_handle___[e.data.type]
    const replyTarget = pickTarget(window.___biggo_extension_handle_taraget___[e.data.type], e.source)
      || (e.srcElement||window.parent||window)

    if(receiver) {
      receiver(e.data.msg, msg => {
        replyTarget.postMessage({
          type: `${e.data.type}_reply`,
          msg
        }, "*")
      }, e.source)
    }
  })
}

// 回覆要送到哪個視窗。登記的是一組視窗（popup 有兩個 iframe）時，回給發問的那一個；發問的不在裡面就用第一個
function pickTarget(target, source) {
  if(Array.isArray(target)) {
    return target.includes(source) ? source : target[0]
  }

  return target
}

/**
 * @param {string} name
 * @param {(msg: any, reply: (msg: any) => void, source: MessageEventSource|null) => any} handle
 *   source 是送訊息的視窗：頁面上任何腳本都能送同樣格式的訊息，要確認來源的 handler 拿它跟自己的 iframe 比
 * @param {Window|Window[]|null} target 回覆送到哪裡；不給的話回給事件來源
 */
export function listen(name, handle=()=>{}, target=null) {
  window.___biggo_extension_handle___[name] = handle

  if(target) {
    window.___biggo_extension_handle_taraget___[name] = target
  }
}

export default listen