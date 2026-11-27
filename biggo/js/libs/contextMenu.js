import ga from "./ga"
import * as Region from "@shared/region"
import { i18n } from "../util.shared"
import ImageSearch from "./imageSearch"
import { markMoment as markReviewMoment } from "@shared/reviewPrompt"
import { getConfig } from "@core/shared/config"

/**
 * 請分頁裡的內容腳本在頁面內開以圖搜尋面板。
 * 內容腳本不在（瀏覽器內建頁、商店頁、剛安裝還沒重新整理的分頁）或沒回應時回 false，呼叫端改開新分頁。
 * @param {chrome.tabs.Tab} tab
 * @param {string} src
 * @returns {Promise<boolean>}
 */
function openPanelInTab(tab, src) {
  if(!tab || typeof tab.id !== "number" || tab.id < 0) {
    return Promise.resolve(false)
  }

  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), 1500)
    try {
      chrome.tabs.sendMessage(tab.id, { type: "open_image_search", data: { src } }, { frameId: 0 }, res => {
        // 讀一下 lastError，不然沒有接收端時瀏覽器會印未處理的錯誤
        void chrome.runtime.lastError
        clearTimeout(timer)
        resolve(!!(res && res.ok))
      })
    } catch(e) {
      clearTimeout(timer)
      resolve(false)
    }
  })
}

/**
 * @param {chrome.contextMenus.OnClickData} info
 * @param {chrome.tabs.Tab} tab
 * @param {string} domain
 */
async function onSelection (info, tab, domain) {
  const searchQuery = info.selectionText ? encodeURIComponent(info.selectionText) : ""
  const url = `https://${domain}/s/?q=${searchQuery}`
  chrome.tabs.create({ url, active: true })
  ga("google_search_for", "desc", "")
}

/**
 * @param {chrome.contextMenus.OnClickData} info
 * @param {chrome.tabs.Tab} tab
 * @param {string} domain
 */
async function onImageSearch (info, tab, domain) {
  const { srcUrl } = info
  if(!srcUrl || (!srcUrl.startsWith("http") && !srcUrl.startsWith("data:image"))) {
    return
  }

  ga("image_search", "context_menu", srcUrl.startsWith("http") ? "url" : "base64")

  // 先試著在原本的頁面裡開面板，使用者不用離開正在看的頁面
  if(await openPanelInTab(tab, srcUrl)) {
    return
  }

  // 頁面裡開不了：照舊上傳後開新分頁。圖片讀不到、格式不支援或上傳失敗就安靜結束
  const uploaded = await ImageSearch.upload(srcUrl)
  if(!uploaded) {
    return
  }

  chrome.tabs.create({ url: uploaded.moreUrl, active: true })
  markReviewMoment("image_search")
}

/**
 * @param {chrome.contextMenus.OnClickData} info
 * @param {chrome.tabs.Tab} tab
 */
async function onClicked (info, tab) {
  const domain = await Region.getCurrentRegionDomain()
  const handle = info.selectionText ? onSelection : onImageSearch
  handle(info, tab, domain).catch(console.error)
}

export async function installContextMenu() {
  const region = await Region.getRegion()
  const isSupport = Region.isSupportSearchRegion(region)

  if(!isSupport) {
    return
  }

  const config = await getConfig()

  const createContextMenus = () => {
    chrome.contextMenus.create({
      id: "biggosearch",
      title: i18n("@SEARCH_WITH_BIGGO"),
      contexts: ["selection"]
    })

    if(Region.isSupportImageSearch(region) && config.pageFeature.imageSearchContext) {
      chrome.contextMenus.create({
        id: "biggoimagesearch",
        title: i18n("@IMAGE_SEARCH_WITH_BIGGO"),
        contexts: ["image"]
      })
    }
  }

  chrome.contextMenus.removeAll(createContextMenus)
  chrome.contextMenus.onClicked.removeListener(onClicked)
  chrome.contextMenus.onClicked.addListener(onClicked)
}
