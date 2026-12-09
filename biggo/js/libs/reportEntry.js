/**
 * 「回報問題」在背景頁這一端：記下情境、開回報表單（情境的格式見 core/shared/reportIssue.js）。
 * 網頁通道（open_report，popup 首頁的 header 和帳號頁也是）、工具列圖示的右鍵選單都走這裡。
 */
import ga from "./ga"
import { createContext, reportUrl } from "@shared/reportIssue"
import { getCurrentTab } from "./util"
import { getNindexFromURL } from "@shared/sites"

/**
 * @param {{feature?: string, nindex?: string, product_id?: string, request_id?: string, preset_id?: string}} input
 *   request_id、preset_id：一鍵比價的這次請求和當時看的那一組（createContext 會檢查格式）
 * @param {chrome.tabs.Tab} [sourceTab] 瀏覽器提供的來源分頁。從 popup 開啟時改查目前分頁。
 */
export async function openReport({feature, nindex, product_id, request_id, preset_id} = {}, sourceTab) {
  const tab = sourceTab || await getCurrentTab()
  // popup 裡的頁面（首頁 header、帳號頁）不知道使用者在看哪個賣場，這裡照目前分頁的網址查
  if(!sourceTab && feature === "popup" && !nindex && tab?.url) {
    nindex = await getNindexFromURL(tab.url).catch(() => "")
  }
  const ctx = await createContext({feature, nindex, product_id, request_id, preset_id, page_url: tab?.url || ""})
  ga("report_issue", "open", ctx.feature)
  await chrome.tabs.create({url: reportUrl(ctx.feature, ctx.id), active: true, windowId: tab?.windowId})
}
