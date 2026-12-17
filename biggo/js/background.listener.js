import { normalizeRegion } from "@shared/regionDomain"
import * as Sync from "./libs/sync"
import * as util from "./libs/util"
import * as Cashback from "./libs/cashback"
import * as Sites from "@shared/sites"
import ImageSearch from "./libs/imageSearch"
import { syncToServer } from "./libs/config"
import { markMoment as markReviewMoment } from "@shared/reviewPrompt"
import { openReport } from "./libs/reportEntry"
import * as PriceWatch from "./libs/priceWatch"
import * as WebPush from "./libs/webPush"
import { fetchComparePresets, refineUrl, searchUrl, streamComparePresets, STREAM_PORT as COMPARE_PRESETS_PORT } from "./libs/comparePresets"
import { PORT_NAME as COMPARE_CHAT_PORT, streamChat } from "./libs/compareChatStream"
import * as Config from "@shared/config"
import * as Popup from "./libs/popup"
import * as BigGo from "./libs/biggo"
import * as User from "./libs/user"
import { getCurrentTabId } from "@background/util"
import ga from "./libs/ga"
import * as storage from "@shared/storage"
import { i18n } from "./util.shared"
import { getUserProfile } from "@shared/user"
import { isActivity } from "@shared/cashback"
import { getId } from "@background/domain"
import { installContextMenu } from "@background/contextMenu"
import { getUnionMapFromList } from "@core/union"
import installationTracker from './libs/installationTracker'
import { getToolbarPinStatus, notifyToolbarPinChange } from "./libs/toolbarPin"

// Firefox 的 browser 命名空間提供 Promise 介面。事件須同步註冊才能喚醒 MV3 背景程式。
const toolbarApi = process.env.MANIFEST_VERSION === "3" ? chrome : globalThis.browser
const toolbarAction = toolbarApi?.action ?? toolbarApi?.browserAction
toolbarAction?.onUserSettingsChanged?.addListener(change => {
  notifyToolbarPinChange(change, toolbarApi.tabs).catch(console.error)
})

const receiver = {}

receiver.sync = (() => {
  return {
    sites() {
      return Sync.syncSites()
    },
    eclist() {
      return Sync.syncECList()
    },
    region() {
      return Sync.syncRegion()
    },
  }
})()

receiver.get = (() => {
  return {
    tabId(_, sender) {
      return getCurrentTabId(sender.tab?.id || "")
    },
    domainId(url) {
      return getId(url)
    }
  }
})()

receiver.util = (() => {
  return {
    claim_install_conversion(_, sender) {
      return installationTracker.claim(sender)
    },
    get_toolbar_pin_status(_, sender) {
      return getToolbarPinStatus(sender, toolbarAction)
    },
    async resolve_true_nindex({nindex, url}) {
      return util.resolveTrueNindex(nindex, url)
    },
    update_same_nindex_url({nindex, lb}) {
      BigGo.redirectActiveTab(nindex, lb)
    },
    update_nindex_url_with_login({nindex, lb}, sender) {
      const {url} = sender.tab
      BigGo.r(url, nindex, true, lb)
    },
    update_nindex_url_with_login_and_tab(nindex) {
      chrome.tabs.query({active: true, windowId: chrome.windows.WINDOW_ID_CURRENT}, tab => {
        if(tab && tab.length) {
          BigGo.r(tab[0].url, nindex, true)
        }
      })
    },
    update_select_menu_text(text) {
      const param = {
        title: i18n("SEARCH_WITH_BIGGO", [text]),
        visible: true
      }

      if(!text) {
        param.visible = false
      }

      chrome.contextMenus.update("biggosearch", param)
    },
    ga({label, action, desc}) {
      if(label && action) {
        ga(label, action, desc)
      }
    },
    create_tab(url) {
      chrome.tabs.create({
        active: true,
        url
      })
    },
    close_tab(_, {tab}) {
      const {id} = tab
      chrome.tabs.remove(id, () => {
        console.log(`remove tab ${id}`)
      })
    },
    get_product({nindex, pid}) {
      return util.getProduct(nindex, pid)
    },
    async get_union_map() {
      return getUnionMapFromList(await storage.getItem(storage.STORAGE_UNION_LIST, {}))
    },
    social_login_window(param) {
      const lastUrl = globalThis.___login_u
      globalThis.___login_u = param.url

      const create = () => {
        chrome.windows.create(param, w => {
          globalThis.___login_w = w.id
        })
      }

      if(globalThis.___login_w) {
        return chrome.windows.get(globalThis.___login_w, {populate: true}, w => {
          if(!w) {
            return create()
          }

          // 跟上次開不同網址
          if(globalThis.___login_w && lastUrl != param.url) {
            // 只有在該視窗確定是「單一分頁」（登入 popup 本來就只有一頁）時才關，
            // 避免 window id 過期/被重用時誤關使用者的多分頁主視窗、連帶關掉整個 Chrome
            if(w.tabs && w.tabs.length === 1) {
              chrome.windows.remove(globalThis.___login_w)
            }
            return create()
          }

          chrome.windows.update(w.id, {
            focused: true
          })
        })
      }

      create()
    },
    get_price_history({item, days, interactive}) {
      // interactive：使用者按了才查的（內容腳本確認過），換新登入時可以開分頁
      return Sync.getPriceHistory(item, days, { interactive: interactive === true }).catch(() => null)
    },
    get_last_login() {
      return Sync.getLastLoginList()
    },
    get_login_profile() {
      return getUserProfile()
    },
    logout() {
      BigGo.logoutHandle()
      return User.apiLogout()
    },
    new_tab({url, ...param}) {
      chrome.tabs.create({
        url,
        active: true,
        ...param
      })
    },
    // 「回報問題」：記下情境、開表單頁。頁面網址由這裡自己取，不採信呼叫端傳來的
    // popup 不是分頁（沒有 sender.tab）：openReport 會改用目前正在看的那一頁
    open_report({feature, nindex, product_id, request_id, preset_id} = {}, sender) {
      return openReport({feature, nindex, product_id, request_id, preset_id}, sender?.tab)
    },
    set_cookie({key, value, url}, sender) {
      url = url || sender.url || sender?.tab?.url
      const param = {
        path: "/",
        name: key,
        value, url
      }

      return new Promise(resolve => chrome.cookies.set(param, resolve))
    },
    force_update_member() {
      Sync.syncLogin(true)
    },
    get_current_tab() {
      return new Promise(resolve => {
        chrome.tabs.query({active: true, currentWindow: true}, tabs => {
          resolve(tabs[0] || null)
        })
      })
    },
    async get_nindex_from_url(url) {
      const nindex = await Sites.getNindexFromURL(url)
      const result = await util.resolveTrueNindex(nindex, url)
      return result.nindex
    },
  }
})()

receiver.pop = (() => {
  return {
    update_icon({nindex, id, options}, sender) {
      Popup.setPopupMenu(
        sender.tab.id,
        sender.tab.url,
        nindex,
        id,
        options
      )
    },
    open_option_page() {
      chrome.runtime.openOptionsPage()
    },
    close() {
      if(!chrome.extension.getViews) {
        return
      }

      const windows = chrome.extension.getViews({type: "popup"})
      if(windows.length) {
        windows[0].close()
      }
    },
    get_history_click() {
      return storage.getItem("popup_history_click", [])
    },
    async set_history_click(obj) {
      await storage.setItem("popup_history_click", obj)
      return true
    },
    open_store_detail_popup({name, descHTML, image}) {
      util.sendMsgToCurrentPage("store_detail", {name, descHTML, image})
    },
    /**
     * 以圖搜尋：把圖片上傳後開搜尋結果頁。
     * @param {string} src 圖片網址、data URL（data:image/...;base64,XXXX）或純 base64
     * @returns {Promise<string>} 上傳成功回 key；任何失敗都回空字串，而且不開分頁
     */
    async upload_image(src) {
      const uploaded = await ImageSearch.upload(src)
      if(!uploaded) {
        return ""
      }

      chrome.tabs.create({ url: uploaded.moreUrl })
      markReviewMoment("image_search")
      return uploaded.key
    }
  }
})()

receiver.cashback = (() => {
  return {
    async mark_activity(nindex, sender) {
      if(await isActivity(nindex, sender.tab && sender.tab.id)) {
        Cashback.updateCashbackActivity(nindex, await getCurrentTabId(sender.tab.id))
      }
    },
    async cancel_cashback(nindex, sender) {
      return Cashback.cancelCashback(nindex, await getCurrentTabId(sender.tab && sender.tab.id || 0))
    },
    enable({nindex}) {
      markReviewMoment("cashback_enable")
      BigGo.redirectActiveTab(nindex)
    }
  }
})()

receiver.config = (() => {
  return {
    // 價格歷史面板設定選單的「關閉歷史價格」（content/dragIframe.js destroyDrag）
    async close_page_feature(feature) {
      await Config.setPageFeature({
        [feature]: false
      })
      syncToServer().catch(console.error)
    },
    set_drag_config(config) {
      Config.setDragConfig(config)
    },
    // 設定頁（遠端網頁）撥開關或改地區時會送來整份設定；頁面載入時也會靜默同步一次，所以只記有變的那幾個
    async set_config_from_server(config) {
      const before = (await Config.getConfig()).pageFeature
      await Config.setConfigFromServer(config)
      const after = (await Config.getConfig()).pageFeature
      for(const key of Object.keys(after)) {
        if(before[key] !== after[key]) {
          ga("settings", "change", `${key}=${after[key] === true ? "on" : after[key] === false ? "off" : after[key]}`)
        }
      }
      installContextMenu()
    }
  }
})()

receiver.api = (() => {
  return {
    get_hotlist_store(region) {
      region = normalizeRegion(region)
      const url = `https://${process.env.API_DOMAIN}/api/store.php?method=hot_store&region=${region||"us"}`
      return util.getJson(url)
    },
    async get_store_desc({nindex}) {
      const url = `https://${process.env.API_DOMAIN}/api/store.php?method=store_detail&id=${nindex}`
      return util.getJson(url)
    },
    get_product_model_list({nindex, id}) {
      const url = `https://${process.env.PRICE_HISTORY_DOMAIN}/api/product.php?method=get_model_id&nindex=${nindex}&oid=${id}`
      return util.getJson(url).catch(() => ({}))
    },
    // 降價通知（libs/priceWatch.js）。price_watch_set 會在這裡要求通知權限，
    // 所以它必須由使用者的點擊直接觸發，而且處理函式裡不能先 await 別的東西
    price_watch_status({key}) {
      return PriceWatch.status(key)
    },
    price_watch_set(input) {
      // 改完清單之後，推播那邊（libs/webPush.js，只有 Chrome）的清單也跟著送一次；不用等它
      return PriceWatch.set(input, arg => receiver.api.subscribe(arg), input.ask !== false).then(result => {
        WebPush.sync()
        return result
      })
    },
    price_watch_remove({key}) {
      return PriceWatch.remove(key).then(removed => {
        WebPush.sync()
        return removed
      })
    },
    price_watch_list() {
      return PriceWatch.list()
    },
    price_watch_notify_status() {
      return PriceWatch.notifyStatus()
    },
    // 跟 price_watch_set 一樣要由使用者的點擊直接觸發
    price_watch_notify_on() {
      return PriceWatch.notifyOn()
    },
    price_watch_notify_off() {
      return PriceWatch.notifyOff()
    },
    // 頁面內的以圖搜尋面板（frontend/svelte/imageSearch）用：上傳、偵測圖裡的物件、找相似商品
    image_search_start(src) {
      return ImageSearch.upload(src)
    },
    image_search_boxes(url) {
      return ImageSearch.detect(url)
    },
    image_search_similar(param) {
      return ImageSearch.similar(param)
    },
    image_search_history(param) {
      return ImageSearch.history(param)
    },
    get_mlt({nindex, id}) {
      // opt 是後端的選擇性開關（不帶時回應維持舊格式，給還沒升級的外掛用）：
      //   exclude_self 清單不含目前商品、dedupe 同店同標題只留一筆、
      //   current 多回傳目前商品（算價差用）、match 每筆標示是否同款。
      // 後端不認得的值會略過，所以先帶上還沒上線的 match，上線後不用再發版。
      const url = `https://${process.env.API_DOMAIN}/api/mlt.php?online&i=${nindex}&id=${id}&opt=exclude_self,dedupe,current,match`
      // 失敗要明確回 error：這裡 reject 的話訊息不會有回應，Chrome 會當成 undefined（畫面顯示成
      // 「沒有類似商品」），Firefox 可能一直等不到回應。分開才能讓使用者重試。
      // util.getJson 不看 HTTP 狀態碼，5xx 帶 JSON 內容也會當成功，所以這裡自己檢查
      return util.get(url)
        .then(res => res.ok ? res.json() : { error: true })
        .catch(() => ({ error: true }))
    },
    // 一鍵比價面板（frontend/svelte/compare）的 preset 是分段回傳，走 port（見下面的 COMPARE_PRESETS_PORT）。
    // 一鍵比價面板的條件列：使用者拿掉條件或打字之後重搜這一組。內容腳本已經用 refineRequest 整理過欄位。
    // COMPARE_API 沒填時是正式站（util/vite-build.js）
    async refine_compare_preset({nindex, id, page, refine}) {
      if(!refine) {
        return {error: true, current: null, presets: [], preset: null}
      }
      const lang = chrome.i18n.getUILanguage()
      return fetchComparePresets(refineUrl(process.env.COMPARE_API), {nindex, id, lang, page, ...refine})
    },
    // 一鍵比價面板的搜尋模式（popup 的搜尋框開的）：一般搜尋的某一頁。內容腳本已經用 searchRequest 整理過欄位
    async search_compare(search) {
      if(!search) {
        return {error: true, items: []}
      }
      const lang = chrome.i18n.getUILanguage()
      return fetchComparePresets(searchUrl(process.env.COMPARE_API), {...search, lang})
    },
    async subscribe({nindex, id, type}) {
      // 收藏跟歷史價格面板（drag.php 的收藏按鈕）要打同一個網域，兩邊的狀態才對得起來
      const url = `https://${process.env.PRICE_HISTORY_DOMAIN}/api/subscribe.php?method=${type?"add":"remove"}&nindex=${nindex}&oid=${id}`
      return util.getJson(url).then(() => true).catch(e => false)
    },
    async is_subscribe({nindex, id}) {
      const url = `https://${process.env.PRICE_HISTORY_DOMAIN}/api/subscribe.php?method=found&nindex=${nindex}&oid=${id}`
      const { is_subscribe=false } = await util.getJson(url).catch(e => ({is_subscribe: false}))
      return is_subscribe
    }
  }
})()

function getHandle(name) {
  switch(name) {
    case "cashback": return receiver.cashback
    case "pop": return receiver.pop
    case "config": return receiver.config
    case "api": return receiver.api
    case "sync": return receiver.sync
    case "get": return receiver.get
    default: return receiver.util
  }
}

// 一鍵比價面板的 AI 助理：回覆是串流，一來一往的 onMessage 送不了，改用 port（libs/compareChatStream.js）。
// 只收分頁裡的內容腳本開的，一個 port 只送一則訊息
chrome.runtime.onConnect.addListener(port => {
  if(port.name !== COMPARE_CHAT_PORT || !port.sender || !port.sender.tab) {
    return
  }
  let started = false
  port.onMessage.addListener(body => {
    if(started || !body || typeof body.message !== "string") {
      return
    }
    started = true
    streamChat(port, body)
  })
})

// 一鍵比價的分段回傳：先給相似商品、再給分組、最後補上判斷（格式見 libs/comparePresets.js），一樣用 port。
// 中途的事件送 {event}，最後送 {result}（整包的結果，或 error、status、login、empty）然後關掉 port。
// 內容腳本斷線（分頁關了）就不再讀；服務那邊照樣算完、寫進快取
chrome.runtime.onConnect.addListener(port => {
  if(port.name !== COMPARE_PRESETS_PORT || !port.sender || !port.sender.tab) {
    return
  }
  let started = false
  port.onMessage.addListener(async body => {
    if(started || !body || typeof body.nindex !== "string" || typeof body.id !== "string") {
      return
    }
    started = true
    const controller = new AbortController()
    let open = true
    port.onDisconnect.addListener(() => {
      open = false
      controller.abort()
    })
    const post = message => {
      if(!open) return
      try {
        port.postMessage(message)
      } catch(e) {
        open = false
      }
    }
    const {nindex, id, page} = body
    const lang = chrome.i18n.getUILanguage()
    const result = await streamComparePresets(process.env.COMPARE_API, {nindex, id, lang, page}, event => post({event}), controller.signal)
    post({result})
    if(open) {
      open = false
      try {
        port.disconnect()
      } catch(e) {}
    }
  })
})

// once request
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if(!request.name || !request.type) {
    sendResponse(false)
    return false
  }

  const {name, type} = request
  const handler = getHandle(name)
  if(handler && handler[type]) {
    Promise.resolve(handler[type](request.msg, sender, sender.tab)).then(sendResponse)
  } else {
    sendResponse(true)
  }

  return true
})
