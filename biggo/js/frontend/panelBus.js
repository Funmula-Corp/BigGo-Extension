/**
 * 頁面右側的全高面板（以圖搜尋、一鍵比價）之間的通知。
 * 兩個面板都貼著右邊、佔滿高度，同時打開會疊在一起，所以開一個就請其他的關掉。
 * 各面板是不同的 loader 載進來的，不共用模組狀態，只能透過 window 上的事件溝通。
 * 頁面上的腳本也能送這個事件，但最多只能把面板關掉，不會拿到任何資料。
 */
const EVENT = "___biggo_side_panel___"

/** 某個面板打開了：其他面板收到後自己關掉 */
export function announceOpen(name) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { open: name } }))
}

/** 請某個面板關掉（例如 SPA 換商品時關掉比價面板） */
export function requestClose(name) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { close: name } }))
}

/**
 * 監聽：別的面板打開、或有人請自己關掉時呼叫 onClose
 * @param {string} name 自己的名稱
 * @param {() => void} onClose
 */
export function listenPanel(name, onClose) {
  window.addEventListener(EVENT, e => {
    const detail = e.detail || {}
    if ((detail.open && detail.open !== name) || detail.close === name) {
      onClose()
    }
  })
}

/** 請某個面板重新載入（例如比價面板停在「需要登入」，使用者登入完成了） */
export function requestRetry(name) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { retry: name } }))
}

/**
 * 監聽：有人請自己重新載入時呼叫 onRetry。頁面上的腳本也能送，所以面板自己要判斷該不該重來
 * @param {string} name 自己的名稱
 * @param {() => void} onRetry
 */
export function listenRetry(name, onRetry) {
  window.addEventListener(EVENT, e => {
    if ((e.detail || {}).retry === name) {
      onRetry()
    }
  })
}

/**
 * 把資料交給某個面板（例如比價面板 AI 助理的串流事件）。
 * 頁面上的腳本也看得到、也能送，面板收到的東西一律當成不可信的資料處理
 */
export function deliver(name, data) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { deliver: name, data } }))
}

/**
 * 監聽交給自己的資料
 * @param {string} name 自己的名稱
 * @param {(data: any) => void} onData
 */
export function listenDeliver(name, onData) {
  window.addEventListener(EVENT, e => {
    const detail = e.detail || {}
    if (detail.deliver === name) {
      onData(detail.data)
    }
  })
}
