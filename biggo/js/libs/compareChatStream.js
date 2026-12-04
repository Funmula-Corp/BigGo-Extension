/**
 * 一鍵比價面板的 AI 助理：背景頁這一段。內容腳本開一個 port（名稱 compare_chat）送一則訊息，
 * 這裡用主站的 BG_AT 打 sparrowhawk，讀 SSE，把事件一個一個從 port 送回去；內容腳本再轉給面板。
 * 格式見 libs/compareChat.js。
 *
 * 為什麼在背景頁打：BG_AT 只有背景頁讀得到（cookie API），也不能讓頁面上的腳本看到；
 * 背景頁的請求有 host_permissions，不受 CORS 限制。
 * 對方（內容腳本）斷線（關分頁、換頁）就中止這一輪：sparrowhawk 收到斷線會停下來，已經生成的部分照存。
 */
import { fetchAsUser, fetchWithTimeout } from "./siteAuth"
import { chatUrl, createSseParser } from "./compareChat"
import { getNindexRegion } from "../util.shared"
import { getRegionDomain } from "@shared/region"

export const PORT_NAME = "compare_chat"
// Chrome MV3 的背景頁，單一請求超過 5 分鐘會被中止。sparrowhawk 一輪會在 4 分鐘內結束（timeout 事件），多留一點
const STREAM_TIMEOUT_MS = 280000
// Chrome MV3 的背景程式 30 秒沒有收到事件、也沒有呼叫擴充功能 API 就會被關掉。等串流的時候
// （例如 sparrowhawk 重新搜尋，只送 keep-alive 註解行）這裡什麼都不會送，所以定時呼叫一個便宜的 API
const KEEP_ALIVE_MS = 20000

function keepAlive() {
  try {
    chrome.runtime.getPlatformInfo(() => void chrome.runtime.lastError)
  } catch(e) {}
}

/**
 * 讀回應：不是 2xx 就讀錯誤的 JSON；是的話把 SSE 一個一個交給 onEvent，讀完回 {streamed: true}
 */
function reader(onEvent) {
  return async res => {
    if(!res.ok) {
      const body = await res.json().catch(() => null)
      return { error: body && typeof body.error === "string" ? body.error : "" }
    }
    const parser = createSseParser(onEvent)
    const decoder = new TextDecoder()
    const stream = res.body.getReader()
    for(;;) {
      const { done, value } = await stream.read()
      if(done) break
      parser.push(decoder.decode(value, { stream: true }))
    }
    parser.push(decoder.decode())
    parser.end()
    return { streamed: true }
  }
}

/**
 * 送一則訊息、把回應的事件從 port 送回去。最後一定會送一個結束事件（compareChat.js 的 END_EVENTS），然後關掉 port。
 * @param {chrome.runtime.Port} port
 * @param {object} body 內容腳本整理好的 {message, session_id?, context}（chatRequest）
 */
export async function streamChat(port, body) {
  // 打哪裡用商品的地區算（context.current.nindex 是內容腳本自己填的），不收別人給的網址
  const nindex = body && body.context && body.context.current && body.context.current.nindex
  const url = typeof nindex === "string" && nindex
    ? chatUrl(getNindexRegion(nindex), { domainOf: getRegionDomain, fixed: process.env.HAWK_API })
    : ""
  const controller = new AbortController()
  let open = true
  let ended = false
  const keepAliveTimer = setInterval(keepAlive, KEEP_ALIVE_MS)
  port.onDisconnect.addListener(() => {
    open = false
    clearInterval(keepAliveTimer)
    controller.abort()
  })
  const post = event => {
    if(!open || ended) return
    if(event.type === "done" || event.type === "error") ended = true
    try {
      port.postMessage(event)
    } catch(e) {
      open = false
    }
  }
  const finish = event => {
    clearInterval(keepAliveTimer)
    if(event) post(event)
    ended = true
    if(open) {
      open = false
      try {
        port.disconnect()
      } catch(e) {}
    }
  }

  if(!url) {
    return finish({ type: "http_error", status: 0, error: "unavailable" })
  }

  const request = payload => ({
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(payload),
    signal: controller.signal,
  })
  // 只給本機測試：build 時給了 HAWK_TEST_TOKEN 就固定用它，不管外掛有沒有登入、不換主站的登入（見 util/vite-build.js）
  const testToken = process.env.HAWK_TEST_TOKEN
  const send = testToken
    ? payload => {
      const options = request(payload)
      options.credentials = "omit"
      options.headers = { ...options.headers, Authorization: `Bearer ${testToken}` }
      return fetchWithTimeout(url, options, STREAM_TIMEOUT_MS, async res => ({ status: res.status, data: await reader(post)(res), asUser: true }))
    }
    : payload => fetchAsUser(url, request(payload),
      { auth: "bearer", anonymous: false, timeoutMs: STREAM_TIMEOUT_MS, deadlineMs: STREAM_TIMEOUT_MS, read: reader(post) })

  const payload = { ...body, lang: chrome.i18n.getUILanguage() }
  let res = await send(payload)
  // 面板記的 session 已經不能用（伺服器那邊沒有、或不是這個人的）：開新對話再送一次
  if(res && res.status === 404 && res.data && res.data.error === "not_found" && payload.session_id) {
    delete payload.session_id
    res = await send(payload)
  }

  if(!open || ended) {
    return finish()
  }
  if(!res) {
    // 連不上、逾時，或讀到一半斷了
    return finish({ type: "error", error: "interrupted" })
  }
  if(res.status === 0) {
    // 外掛沒登入，或換不到主站的登入：沒送出去
    return finish({ type: "no_login" })
  }
  if(!(res.data && res.data.streamed)) {
    return finish({ type: "http_error", status: res.status, error: (res.data && res.data.error) || "" })
  }
  // 串流讀完了卻沒有 done 也沒有 error
  return finish({ type: "error", error: "interrupted" })
}
