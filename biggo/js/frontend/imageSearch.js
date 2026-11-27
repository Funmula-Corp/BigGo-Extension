import { inject } from "./shadowDom"
import { mount } from "svelte"
import ImageSearchPanel from "./svelte/imageSearch/ImageSearchPanel.svelte"

const HOST_NAME = "biggo-image-search"
const APP_ID = "biggo-image-search-app"

/** @type {Promise<{open: (param: object) => void}>|null} */
let panel = null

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

async function build() {
  const dom = document.createElement("div")
  dom.id = APP_ID

  const host = inject(HOST_NAME, dom, {
    position: "fixed",
    top: 0,
    right: 0,
    bottom: 0,
    zIndex: "2147483647",
  }, ["style/imageSearch.css"])

  return mount(ImageSearchPanel, { target: await waitForApp(host) })
}

/**
 * 開面板並開始搜尋。面板已經存在時只換圖。
 * @param {{src: string, product?: {nindex: string, id: string}|null}} param
 */
export async function open(param) {
  if(!param || !param.src) {
    return
  }

  // SPA 換頁時整個節點可能被網站清掉，那就重建
  if(panel && !document.getElementById(HOST_NAME)) {
    panel = null
  }

  panel = panel || build()

  try {
    (await panel).open(param)
  } catch(e) {
    panel = null
    console.error(e)
  }
}
