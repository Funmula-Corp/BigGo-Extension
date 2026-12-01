import ga from "./ga"
import * as Region from "@shared/region"
import { i18n } from "../util.shared"
import ImageSearch from "./imageSearch"
import { markMoment as markReviewMoment } from "@shared/reviewPrompt"
import { getConfig } from "@core/shared/config"
import { openReport } from "./reportEntry"

const REPORT_MENU_ID = "biggoreport"
// 工具列圖示的右鍵選單：MV3 叫 action，MV2（Firefox、Safari）叫 browser_action
const ACTION_CONTEXT = chrome.runtime.getManifest().manifest_version === 3 ? "action" : "browser_action"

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
  if(info.menuItemId === REPORT_MENU_ID) {
    // 點的是工具列圖示：tab 是當下正在看的那一頁
    openReport({ feature: "toolbar" }, tab?.url).catch(console.error)
    return
  }

  const domain = await Region.getCurrentRegionDomain()
  const handle = info.selectionText ? onSelection : onImageSearch
  handle(info, tab, domain).catch(console.error)
}

export async function installContextMenu() {
  const region = await Region.getRegion()
  const isSupport = Region.isSupportSearchRegion(region)
  const config = isSupport ? await getConfig() : null

  const createContextMenus = () => {
    // 「回報問題」每個地區都要有。瀏覽器不支援工具列圖示的選單時會建不起來，不要因此影響其他項目
    try {
      chrome.contextMenus.create({
        id: REPORT_MENU_ID,
        title: i18n("report_issue"),
        contexts: [ACTION_CONTEXT]
      }, () => void chrome.runtime.lastError)
    } catch(e) {}

    // 搜尋、以圖搜尋只在支援搜尋的地區
    if(!isSupport) {
      return
    }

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
