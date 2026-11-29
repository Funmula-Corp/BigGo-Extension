import Receiver from "./prototype/Receiver/content"
import { i18n, getSitesLang } from "./util.shared"
import { send } from "./content/messenger"
import ga from "@shared/ga"
import { getMLTFold, closeMLTFold, openMLTFold, hideMLTSite, showMLTSite } from "@shared/status"
import { getSiteList } from "@shared/sites"
import { shouldShow as shouldShowReview, record as recordReview, markMoment as markReviewMoment } from "@shared/reviewPrompt"

// TODO 之後有多種命名要改
;(() => {
  const rev = Receiver.getReceiver(Receiver)

  rev.onMessage("get_sites_list", async (_, reply) => {
    reply(await getSiteList())
  })

  rev.onMessage("get_extension_url", ({path}, reply) => {
    reply(chrome.runtime.getURL(path))
  })

  rev.onMessage("i18n", ({key, param=[]}={}, reply) => {
    reply(i18n(key, param))
  })

  rev.onMessage("biggo_r", ({nindex, login=false, lb}) => {
    // 頁面上的「啟用回饋」按鈕（商店說明彈窗 extension_firstopen、閒置提醒等）。label 是從哪裡按的
    ga("cashback", "enable", lb || "page")
    if(!login) {
      send("util", "update_same_nindex_url", {nindex, lb})
      return
    }

    send("util", "update_nindex_url_with_login", {nindex, lb})
  })

  rev.onMessage("get_mlt", async ({nindex, id}, reply) => {
    reply(await send("api", "get_mlt", {nindex, id}))
  })

  // 頁面內的以圖搜尋面板：實際的上傳與查詢在背景頁（libs/imageSearch.js）
  rev.onMessage("image_search_start", async (src, reply) => {
    reply(await send("api", "image_search_start", src))
  })

  rev.onMessage("image_search_boxes", async (url, reply) => {
    reply(await send("api", "image_search_boxes", url))
  })

  rev.onMessage("image_search_similar", async (param, reply) => {
    reply(await send("api", "image_search_similar", param))
  })

  rev.onMessage("get_mlt_fold", async (_, reply) => {
    reply(await getMLTFold())
  })

  rev.onMessage("get_ui_lang", (_, reply) => {
    reply(getSitesLang())
  })

  rev.onMessage("set_mlt_close", () => {
    closeMLTFold()
    ga("more_like_this", "toggle", "close")
  })

  rev.onMessage("set_mlt_open", () => {
    openMLTFold()
    ga("more_like_this", "toggle", "open")
  })

  // 相似商品面板上的「在這個網站不要顯示」與它的復原
  rev.onMessage("hide_mlt_site", async (nindex, reply) => {
    await hideMLTSite(nindex)
    ga("more_like_this", "hide_site", nindex)
    reply(true)
  })

  rev.onMessage("show_mlt_site", async (nindex, reply) => {
    await showMLTSite(nindex)
    ga("more_like_this", "show_site", nindex)
    reply(true)
  })

  rev.onMessage("ga", ({label, action, desc}) => {
    ga(label, action, desc)
  })

  rev.onMessage("mlt_ready", () => {
    document.querySelector("biggo-mlt").style.display = ""
  })

  // 評價邀請：要不要顯示、使用者做了什麼、BigGo 剛幫上忙的時刻（規則見 core/shared/reviewPrompt.js）
  rev.onMessage("review_should_show", async (_, reply) => {
    reply(await shouldShowReview())
  })

  rev.onMessage("review_action", async (action) => {
    const moment = await recordReview(action)
    ga("review_prompt", action, moment)
  })

  rev.onMessage("review_moment", (type) => {
    markReviewMoment(type)
  })

  // 面板上的「回報問題」：feature 是從哪個入口點的
  rev.onMessage("open_report", ({feature, nindex, product_id} = {}) => {
    send("util", "open_report", {feature, nindex, product_id})
  })

  rev.onMessage("to_setting_page", (anchor="") => {
    send("util", "create_tab", `https://extension.biggo.com/member/account.php${anchor!=""?"#" + anchor:""}`)
  })

  rev.listen()
})()
