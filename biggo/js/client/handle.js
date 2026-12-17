import * as util from "../content/util"
import msg from "../content/messenger"
import { getSiteList } from "@shared/sites"
import { getRegion, getRegionDomain } from "@shared/region"
import { isLogin, getUserProfile } from "@shared/user"
import { isOverShowPopupDoc, increasePopupDocShow, getMLTFold, openMLTFold, closeMLTFold, getMLTHiddenSites, showMLTSite } from "@shared/status"
import { isActivity } from "@shared/cashback"
import { getConfig } from "@shared/config"
import { arrayBufferToBase64, getNindexRegion } from "@/util.shared"
import { shouldShow as shouldShowReview, record as recordReview } from "@shared/reviewPrompt"
import { readContext as readReportContext } from "@shared/reportIssue"

// 追蹤清單只存 nindex；賣場名稱要查賣場列表，查不到給空字串（頁面會自己退回顯示網域）
function withStore(watch, sites) {
  return {...watch, store: sites?.[watch.nindex]?.item?.name || ""}
}

async function getHistoryClick() {
  return msg.post("pop", "get_history_click")
}

async function setHistoryClick(obj) {
  await msg.post("pop", "set_history_click", obj)
}

function newTab(url, ...param) {
  msg.send("util", "new_tab", {url, ...param})
}

/**
 * popup 的框要給 popup 本身處理的訊息：Chrome、Firefox 上框裡的頁面把訊息送給自己的視窗，由框裡的這支 content script 收到
 *（Safari 才直接送給外層的 popup），這裡轉給外層；真正處理的是 popup 自己（popmenu.js 用同名的 handler 蓋掉這幾個）。
 * 要回覆的由 popup 直接送回框裡的頁面（`{type: "<type>_reply"}`），這裡不回。
 * 只送給外掛自己的頁面：BigGo 的頁面被別的網站嵌進 iframe 時，外層收不到
 */
function relayToPopup(type, data) {
  if(window.parent === window) {
    return
  }
  const origin = new URL(chrome.runtime.getURL("")).origin
  window.parent.postMessage({source: "_biggo_", type, msg: data}, origin)
}

/**
 * 這支 content script 是不是跑在 popup 的框裡（首頁 /popup/…、帳號頁和商店頁 /popmenu/…）。
 * 只用來決定要不要轉給 popup：不是的話照舊直接找背景頁，免得送出去沒人回、頁面一直等
 */
function inPopupFrame() {
  if(window.parent === window
    || location.hostname !== process.env.POPUP_DOMAIN
    || !/^\/(popup|popmenu)\//.test(location.pathname)) {
    return false
  }
  // 外層的 origin 拿得到（Chrome、Safari）而且不是外掛自己：是別的網站把這一頁框起來，轉給「popup」也沒人收。
  // 拿不到（Firefox 沒有 ancestorOrigins，或被遮成 "null"）就照上面的判斷
  const parent = location.ancestorOrigins?.[0]
  return !parent || parent === "null" || parent === new URL(chrome.runtime.getURL("")).origin
}

/**
 * 只有 popup 才做得到的功能（要轉給目前分頁的一鍵比價、收藏清單）：has_feature 只在 popup 裡說支援。
 * Chrome、Firefox 是框裡的這支程式自己回（inPopupFrame）；Safari 框裡的頁面直接問外層的 popup，由 popmenu.js 回
 */
export const POPUP_FEATURES = ["compare_search", "compare_product", "favorites_panel"]

/**
 * @param {{send: (key: string, method: any, data?: any)=>void, post: (key: string, method: any, data?: any)=>Promise<any>}} msg 跟bg溝通的物件
 * @returns {Record<string, (data: any, reply: (msg: any):void)=>any}
 */
export default function(){
  return {
    async close_page() {
      msg.send("util", "close_tab")
    },
    close() {
      window.close()
    },
    async social_login({type}) {
      msg.send("util", "set_cookie", {key: "loginUrl", value: "/auth.php", url: `https://${process.env.API_DOMAIN}/`})
      const reUrl = encodeURIComponent(`https://${process.env.API_DOMAIN}/auth`)
      const url = `https://${process.env.ACCOUNT_DOMAIN}/?app=extension&url=${reUrl}&method=${type}`
      util.openLoginWindow(url)
    },
    async email_login({method, ...param}) {
      util.emailLogin(method, param)
    },
    async get_extension_config(_, postMessage) {
      postMessage(await getConfig())
    },
    async get_last_login(_, postMessage) {
      postMessage(await msg.post("util", "get_last_login"))
    },
    async get_login_profile(_, postMessage) {
      postMessage(await getUserProfile())
    },
    open_setting() {
      msg.send("pop", "open_option_page")
    },
    async logout_user(_, postMessage) {
      postMessage(await msg.post("util", "logout"))
    },
    // popup 的商店頁（/popmenu/store.php）的「啟用回饋」按鈕
    async enable_cashback({nindex}) {
      msg.send("cashback", "enable", {nindex, lb: "extension_logobutton"})
    },
    async goto_store_overview() {
      newTab(`https://${process.env.API_DOMAIN}/store/overview.php`)
    },
    async goto_store_desc(nindex) {
      newTab(`https://${process.env.API_DOMAIN}/store/?nindex=${nindex}`)
    },
    async new_tab(url) {
      newTab(url)
    },
    async get_sites(_, postMessage) {
      postMessage(await getSiteList())
    },
    async get_site(nindex, postMessage) {
      const sites = await getSiteList()
      postMessage(sites && sites[nindex] || false)
    },
    async is_activity(nindex, postMessage) {
      postMessage(await isActivity(nindex))
    },
    async get_history(_, postMessage) {
      postMessage(await getHistoryClick())
    },
    async put_history(param, postMessage) {
      const history = await getHistoryClick()
      for (const obj of history) {
        if(param.id === obj.id) {
          return postMessage(history)
        }
      }

      history.push(param)
      setHistoryClick(history)
      postMessage(history)
    },
    async rm_history(id, postMessage) {
      const history = await getHistoryClick()
      for (let i=0; i<history.length; i++) {
        if(id === history[i].id) {
          history.splice(i, 1)
          setHistoryClick(history)
        }
      }
      postMessage(history)
    },
    async is_login(_, postMessage) {
      postMessage(await isLogin())
    },
    // 設定頁（member/account）的「相似商品預設展開／收合」
    async get_mlt_fold(_, postMessage) {
      postMessage(await getMLTFold())
    },
    async set_mlt_fold(status) {
      if(status === "open") {
        openMLTFold()
      }else{
        closeMLTFold()
      }
    },
    // 設定頁用：列出使用者選了「不要顯示相似商品」的網站，最近隱藏的排前面
    async get_mlt_hidden_sites(_, postMessage) {
      const hidden = await getMLTHiddenSites()
      const sites = await getSiteList()
      postMessage(Object.keys(hidden)
        .map(nindex => {
          const site = sites?.[nindex] || {}
          return {
            nindex,
            name: site.item?.name || nindex,
            domain: site.item?.domain || Object.keys(site.domain || {})[0] || "",
            time: +hidden[nindex] || 0,
          }
        })
        .sort((a, b) => b.time - a.time))
    },
    async show_mlt_site({nindex} = {}, postMessage) {
      if(nindex) {
        await showMLTSite(nindex)
      }
      postMessage(true)
    },
    async is_over_show_doc(_, postMessage) {
      postMessage(await isOverShowPopupDoc())
    },
    async show_doc() {
      increasePopupDocShow()
    },
    // 設定頁（member/account）改設定時送來整份設定
    set_config(config) {
      msg.send("config", "set_config_from_server", config)
    },
    // 【待移除】popup 首頁的熱門商店 2026-11-29 拿掉後沒有頁面在用。等舊版外掛淘汰、確認沒有頁面再送這則訊息後移除
    async get_hotlist_store(region, postMessage) {
      postMessage(await msg.post("api", "get_hotlist_store", region))
    },
    // popup 的商店頁（/popmenu/store.php）用
    async get_store_desc({nindex}, postMessage) {
      postMessage(await msg.post("api", "get_store_desc", {nindex}))
    },
    async get_region(_, postMessage) {
      postMessage(await getRegion())
    },
    async claim_install_conversion(_, postMessage) {
      postMessage(await msg.post('util', 'claim_install_conversion'))
    },
    async get_toolbar_pin_status(_, postMessage) {
      const status = await msg.post("util", "get_toolbar_pin_status").catch(() => null)
      postMessage(status ?? {isOnToolbar: null})
    },
    open_store_detail_popup({name, descHTML, image}) {
      msg.send("pop", "open_store_detail_popup", {name, descHTML, image})
    },
    open_biggo_cashback_detail(nindex) {
      newTab(`https://${getRegionDomain(getNindexRegion(nindex))}/store/?i=${nindex}`)
    },
    async get_domain(_, postMessage) {
      postMessage(getRegionDomain(await getRegion()))
    },
    // 確認是否有安裝用的
    hello(_, postMessage) {
      postMessage(true)
    },
    force_update_member() {
      msg.send("util", "force_update_member")
    },
    has_feature(f, postMessage) {
      // POPUP_FEATURES 要靠 popup 轉給目前分頁（relayToPopup）：不在 popup 的框裡（例如直接開那一頁）就說不支援，
      // 網頁才會照舊開 BigGo 搜尋頁、不顯示按鈕，不會送出沒人接的訊息。Safari 的 popup 由 popmenu.js 蓋掉這個 handler 回答
      if(POPUP_FEATURES.includes(f) && !inPopupFrame()) {
        return postMessage(false)
      }
      postMessage([
        "login_and_active",
        "review",
        "block_setting",
        "get_domain",
        "image_search_context",
        "image_search_page",
        "image_search_popup_v2",
        "mlt_hidden_sites",
        "review_prompt_v2",
        "report_issue",
        "price_watch",
        // popup 的搜尋框改成在目前分頁開一鍵比價面板搜尋（open_compare_search，見下面和 popmenu.js）
        "compare_search",
        // popup 的「一鍵搜尋當頁商品」：目前分頁是商品頁時，在那個分頁開這件商品的一鍵比價面板
        //（has_current_product、open_compare_product，見下面和 popmenu.js）
        "compare_product",
        // popup 設定頁的 Favorites：在目前分頁開「我的收藏」清單（open_favorites_panel，見下面和 popmenu.js）
        "favorites_panel",
      ].includes(f))
    },
    // popup 的搜尋框：在目前分頁開一鍵比價面板搜尋
    open_compare_search(data) {
      relayToPopup("open_compare_search", data)
    },
    // popup 的「一鍵搜尋當頁商品」：目前分頁認不認得出商品（回布林值，認得出才顯示按鈕）、按了在那個分頁開比價面板
    has_current_product(data) {
      relayToPopup("has_current_product", data)
    },
    open_compare_product(data) {
      relayToPopup("open_compare_product", data)
    },
    // popup 設定頁的 Favorites：在目前分頁開「我的收藏」清單，開不了的話 popup 改開帳號頁
    open_favorites_panel(data) {
      relayToPopup("open_favorites_panel", data)
    },
    // popup 的商店頁（/popmenu/store.php）沒登入時的「啟用回饋」
    r_with_login(nindex) {
      msg.send("util", "update_nindex_url_with_login_and_tab", nindex)
    },
    // 價格歷史面板（遠端網頁）裡的評價提示用這兩支。名稱不變，改成照 reviewPrompt.js 的規則：
    // has_reviewed 回 false 的時候網頁就會把提示顯示出來，所以回 false 等於一次曝光。
    async hide_review() {
      // 關閉和「去評分」都會先送這支；去評分的話，緊接著的 ga 事件會再把狀態改成不再問
      await recordReview("snooze")
    },
    async has_reviewed(_, postMessage) {
      const show = await shouldShowReview()
      if(show) {
        const moment = await recordReview("impression")
        util.ga("review_prompt", "impression", moment)
      }
      postMessage(!show)
    },
    async ga(obj=[]) {
      // 網頁沒有另外告訴外掛使用者按的是哪一個，只能從它送的 GA 事件分辨
      if(obj[0] === "rateus_popup" && obj[1] === "click") {
        await recordReview("rate")
      }
      util.ga(...obj)
    },
    // 之後 popup 要顯示邀請時用
    async review_should_show(_, postMessage) {
      postMessage(await shouldShowReview())
    },
    async review_action(action, postMessage) {
      const moment = await recordReview(action)
      util.ga("review_prompt", action, moment)
      postMessage(true)
    },
    // 降價通知：設定頁的「追蹤中的商品」清單用。清單存在這台瀏覽器（core/shared/priceWatch.js）
    // 每筆多帶 store（賣場名稱）給頁面顯示；清單本身只存 nindex，名稱要查賣場列表，查不到給空字串
    async get_price_watches(_, postMessage) {
      const list = await msg.post("api", "price_watch_list")
      if(!Array.isArray(list) || list.length === 0) {
        return postMessage(list)
      }

      const sites = await getSiteList()
      postMessage(list.map(watch => withStore(watch, sites)))
    },
    async remove_price_watch({key} = {}, postMessage) {
      postMessage(await msg.post("api", "price_watch_remove", {key}))
    },
    // 設定頁的「到價時顯示瀏覽器通知」開關。回 {permission, canNotify, asked}；
    // canNotify 是 false 的瀏覽器（目前是 Firefox、Safari）沒辦法開，開關不要顯示。
    // 打開要由使用者的點擊直接觸發，瀏覽器會跳出詢問
    async get_price_watch_notify(_, postMessage) {
      postMessage(await msg.post("api", "price_watch_notify_status"))
    },
    async set_price_watch_notify(on, postMessage) {
      postMessage(await msg.post("api", on ? "price_watch_notify_on" : "price_watch_notify_off"))
    },
    // 只改門檻，不會跳出通知權限的詢問（那只在面板上按「開始通知」時才問）
    async set_price_watch_target({key, target} = {}, postMessage) {
      const list = await msg.post("api", "price_watch_list")
      const watch = (list || []).find(w => w.key === key)
      if(!watch) {
        return postMessage({ok: false, reason: "invalid"})
      }
      // 頁面會拿回覆裡的 watch 直接換掉那一列，所以這裡也要帶賣場名稱，不然改完價賣場會變回網域
      const result = await msg.post("api", "price_watch_set", {...watch, target, ask: false})
      if(result && result.watch) {
        result.watch = withStore(result.watch, await getSiteList())
      }
      postMessage(result)
    },
    // 「回報問題」。遠端頁面（popup、價格歷史面板）用 open_report 開表單頁；
    // 表單頁用 get_report_context 取回外掛記下的情境（見 core/shared/reportIssue.js）
    open_report({feature, nindex, product_id} = {}) {
      msg.send("util", "open_report", {feature, nindex, product_id})
    },
    async get_report_context({ctx} = {}, postMessage) {
      postMessage(await readReportContext(ctx))
    },
    async upload_image(buffer, postMessage) {
      // popup 首頁的以圖搜尋（選檔或貼上）：交給 popup 在目前分頁開以圖搜尋面板（popmenu.js 的同名 handler），
      // 開不了才上傳後開結果頁。回覆由 popup 送回框裡的頁面
      if(inPopupFrame()) {
        relayToPopup("upload_image", buffer)
        return
      }
      // 不在 popup 裡：上傳後由背景頁開結果頁
      util.ga("image_search", "popup_upload")
      postMessage(await msg.post("pop", "upload_image", typeof buffer != "string" ? arrayBufferToBase64(buffer) : buffer))
    }
  }
}
