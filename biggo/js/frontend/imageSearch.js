import { inject } from "./shadowDom"
import { mount } from "svelte"
import ImageSearchPanel from "./svelte/imageSearch/ImageSearchPanel.svelte"

const HOST_NAME = "biggo-image-search"
const APP_ID = "biggo-image-search-app"

const HOST_STYLE = {
  position: "fixed",
  top: 0,
  right: 0,
  bottom: 0,
  zIndex: "2147483647",
}
const HOST_CSS = ["style/imageSearch.css", "style/priceHistory.css"]

/** 面板的掛載點，整頁只有這一個 */
let dom = null
/** @type {{open: (param: object) => void}|null} 已經掛好的面板（只掛一次） */
let app = null
/** @type {Promise<{open: (param: object) => void}>|null} */
let mounting = null

// shadowDom.inject 是非同步把內容放進 shadow root 的，等它放好才掛元件
function waitForApp(host) {
  return new Promise((resolve, reject) => {
    let tries = 0
    const timer = setInterval(() => {
      const el = host.shadowRoot && host.shadowRoot.getElementById(APP_ID)
      if(el) {
        clearInterval(timer)
        resolve(el)
      } else if(++tries > 100) {
        clearInterval(timer)
        reject(new Error("image search panel: mount point not found"))
      }
    }, 30)
  })
}

/**
 * 確定頁面上有面板的 host。
 * custom element 只會註冊一次，而且之後建立的每個 host 都會把同一個 dom 搬進自己的 shadow root（見 shadowDom.js）。
 * 所以 SPA 換頁、網站把 host 清掉時，補一個新的 host 就好：已經掛好的面板會跟著 dom 搬過去，
 * 不能再 mount 一次，否則同一個 dom 裡會有兩個面板疊在一起。
 */
function attachHost() {
  if(!dom) {
    dom = document.createElement("div")
    dom.id = APP_ID
  }
  return document.getElementById(HOST_NAME) || inject(HOST_NAME, dom, HOST_STYLE, HOST_CSS)
}

function getApp() {
  const host = attachHost()
  if(app) {
    return Promise.resolve(app)
  }

  if(!mounting) {
    mounting = waitForApp(host)
      .then(target => {
        app = mount(ImageSearchPanel, { target })
        return app
      })
      .catch(e => {
        // 沒放好的 host 拿掉，下次重建一個新的
        host.remove()
        throw e
      })
      .finally(() => {
        mounting = null
      })
  }
  return mounting
}

/**
 * 開面板並開始搜尋。面板已經存在時只換圖。
 * @param {{src: string, product?: {nindex: string, id: string}|null}} param
 */
export async function open(param) {
  if(!param || !param.src) {
    return
  }

  try {
    (await getApp()).open(param)
  } catch(e) {
    console.error(e)
  }
}
