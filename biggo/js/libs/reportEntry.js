/**
 * 「回報問題」在背景頁這一端：記下情境、開回報表單（情境的格式見 core/shared/reportIssue.js）。
 * 網頁通道（open_report）、popup 底部的按鈕、工具列圖示的右鍵選單都走這裡。
 */
import ga from "./ga"
import { createContext, reportUrl } from "@shared/reportIssue"

/** 目前視窗正在看的分頁網址；popup、工具列圖示的選單都不是分頁，使用者要回報的是正在看的那一頁 */
function activeTabUrl() {
  return new Promise(resolve => {
    chrome.tabs.query({active: true, lastFocusedWindow: true}, tabs => {
      void chrome.runtime.lastError
      resolve(tabs?.[0]?.url || "")
    })
  })
}

/**
 * @param {{feature?: string, nindex?: string, product_id?: string}} input
 * @param {string} [pageUrl] 由背景頁從瀏覽器取得的網址（發送訊息的分頁、被點的分頁）；不採信網頁傳來的。沒有就用目前分頁
 */
export async function openReport({feature, nindex, product_id} = {}, pageUrl) {
  const url = pageUrl || await activeTabUrl()
  const ctx = await createContext({feature, nindex, product_id, page_url: url})
  ga("report_issue", "open", ctx.feature)
  chrome.tabs.create({url: reportUrl(ctx.feature, ctx.id), active: true})
}
