/**
 * 一鍵比價面板的掛載。做法同 frontend/imageSearch.js（那邊有 host 與 custom element 的細節說明）。
 */
import { inject } from "./shadowDom"
import { mount } from "svelte"
import ComparePanel from "./svelte/compare/ComparePanel.svelte"

const HOST_NAME = "biggo-compare"
const APP_ID = "biggo-compare-app"

const HOST_STYLE = {
  position: "fixed",
  top: 0,
  right: 0,
  bottom: 0,
  zIndex: "2147483647",
}
const HOST_CSS = ["style/compare.css", "style/priceHistory.css"]

let dom = null
/** @type {{open: (param: object) => void}|null} */
let app = null
let mounting = null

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
        reject(new Error("compare panel: mount point not found"))
      }
    }, 30)
  })
}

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
        app = mount(ComparePanel, { target })
        return app
      })
      .catch(e => {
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
 * 開面板並載入 preset（搜尋模式是搜尋結果）。
 * @param {{product?: {nindex: string, id: string}, search?: {query: string, region: string}, page?: {title: string, image: string}, store?: {name: string, image: string}}} param
 */
export async function open(param) {
  if(!param || !(param.product || param.search)) {
    return
  }

  try {
    (await getApp()).open(param)
  } catch(e) {
    console.error(e)
  }
}
