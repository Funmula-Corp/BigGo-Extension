import clientHandle from "../client/handle"
import verify from "../client/verify"

const _biggo_listener = clientHandle()

// 只接受這個頁面自己送的訊息，回覆也只送給同一個 origin。
// 安裝轉換只能領一次：歡迎頁裡如果嵌了別的 iframe，不能讓它代領把這次轉換用掉
const SAME_WINDOW_ONLY = new Set(["claim_install_conversion"])

window.addEventListener("message", async (e) => {
  if(!verify(e.data)) {
    return
  }

  const type = e.data.type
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


if(location.origin === 'https://' + process.env.PRICE_HISTORY_DOMAIN && location.pathname === '/price_history/proof') {
  window.addEventListener('message', event => {
    if(event.source !== window || event.origin !== location.origin || event.data?.type !== 'biggo-history-solved') return
    chrome.runtime.sendMessage({name: 'api', type: 'history_proof_exchange', msg: {nonce: location.hash.slice(1), proof: event.data.proof}}, ok => {
      parent.postMessage({type: 'biggo-history-finished', ok: ok === true}, '*')
    })
  })
}
