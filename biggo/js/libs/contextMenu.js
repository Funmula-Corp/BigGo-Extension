import ga from "./ga"
import * as Region from "@shared/region"
import { i18n } from "../util.shared"
import ImageSearch from "./imageSearch"
import { markMoment as markReviewMoment } from "@shared/reviewPrompt"
import { getConfig } from "@core/shared/config"
import { openReport } from "./reportEntry"

const REPORT_MENU_ID = "biggoreport"
const SEARCH_MENU_ID = "biggosearch"
const IMAGE_SEARCH_MENU_ID = "biggoimagesearch"
// 工具列圖示的右鍵選單：MV3 叫 action，MV2（Firefox、Safari）叫 browser_action
const ACTION_CONTEXT = chrome.runtime.getManifest().manifest_version === 3 ? "action" : "browser_action"

/**
 * 請分頁裡的內容腳本在頁面內開以圖搜尋面板。
 * 內容腳本不在（瀏覽器內建頁、商店頁、剛安裝還沒重新整理的分頁）或沒回應時 ok 是 false，呼叫端改開新分頁。
 * 內容腳本會把蓋在商品圖上的標籤換成底下的商品圖，src 是換過的（沒換就沒有）。
 * @param {chrome.tabs.Tab} tab
 * @param {string} src
 * @param {number} [frameId] 右鍵是在哪個 frame；內容腳本只在最上層，不是 0 時不換圖
 * @returns {Promise<{ok: boolean, src?: string}>}
 */
function openPanelInTab(tab, src, frameId) {
  if(!tab || typeof tab.id !== "number" || tab.id < 0) {
    return Promise.resolve({ ok: false })
  }

  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({ ok: false }), 1500)
    try {
      chrome.tabs.sendMessage(tab.id, { type: "open_image_search", data: { src, frameId } }, { frameId: 0 }, res => {
        // 讀一下 lastError，不然沒有接收端時瀏覽器會印未處理的錯誤
        void chrome.runtime.lastError
        clearTimeout(timer)
        resolve({ ok: !!(res && res.ok), src: res && typeof res.src === "string" ? res.src : undefined })
      })
    } catch(e) {
      clearTimeout(timer)
      resolve({ ok: false })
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

function isImageUrl(url) {
  return typeof url === "string" && (url.startsWith("http") || url.startsWith("data:image"))
}

/**
 * @param {chrome.contextMenus.OnClickData} info
 * @param {chrome.tabs.Tab} tab
 * @param {string} domain
 */
async function onImageSearch (info, tab, domain) {
  const { srcUrl } = info
  if(!isImageUrl(srcUrl)) {
    return
  }

  ga("image_search", "context_menu", srcUrl.startsWith("http") ? "url" : "base64")

  // 先試著在原本的頁面裡開面板，使用者不用離開正在看的頁面
  const panel = await openPanelInTab(tab, srcUrl, info.frameId)
  if(panel.ok) {
    return
  }

  // 頁面裡開不了：照舊上傳後開新分頁（內容腳本換成商品圖的話用換過的）。圖片讀不到、格式不支援或上傳失敗就安靜結束
  const uploaded = await ImageSearch.upload(isImageUrl(panel.src) ? panel.src : srcUrl)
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
    openReport({ feature: "toolbar" }, tab).catch(console.error)
    return
  }

  // 用選單項目分派：有選取文字時在圖上點「以圖搜尋」，selectionText 也會有值
  const handle = info.menuItemId === IMAGE_SEARCH_MENU_ID ? onImageSearch
    : info.menuItemId === SEARCH_MENU_ID ? onSelection
      : null
  if(!handle) {
    return
  }
  const domain = await Region.getCurrentRegionDomain()
  handle(info, tab, domain).catch(console.error)
}

// 首次點擊可能正好喚醒 MV3 背景程式，必須在任何非同步初始化之前註冊。
chrome.contextMenus?.onClicked?.addListener(onClicked)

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
      id: SEARCH_MENU_ID,
      title: i18n("@SEARCH_WITH_BIGGO"),
      contexts: ["selection"]
    })

    if(Region.isSupportImageSearch(region) && config.pageFeature.imageSearchContext) {
      chrome.contextMenus.create({
        id: IMAGE_SEARCH_MENU_ID,
        title: i18n("@IMAGE_SEARCH_WITH_BIGGO"),
        contexts: ["image"]
      })
    }
  }

  chrome.contextMenus?.removeAll(createContextMenus)
}
