import { WELCOME_ORIGIN, welcomeUrl } from "../core/shared/welcome.js"

export async function getToolbarPinStatus(sender, action) {
  if(sender?.frameId !== 0 || !welcomeUrl(sender.url)) return null

  // Safari 沒有這個 API，有些平台也可能只回空物件。
  try {
    const settings = await action?.getUserSettings?.()
    if(typeof settings?.isOnToolbar === "boolean") {
      return {isOnToolbar: settings.isOnToolbar}
    }
  } catch {
    // 讀不到時保留歡迎頁原本的提醒。
  }
  return {isOnToolbar: null}
}

// 釘選變更時才找已開啟的歡迎頁，背景程式重啟後也不必保存分頁清單。
export async function notifyToolbarPinChange(change, tabs) {
  if(typeof change?.isOnToolbar !== "boolean") return
  const pages = await tabs.query({url: `${WELCOME_ORIGIN}/welcome*`})
  const message = {type: "toolbar_pin_changed", isOnToolbar: change.isOnToolbar}
  await Promise.allSettled(pages
    .filter(tab => tab.id != null && welcomeUrl(tab.url))
    .map(tab => tabs.sendMessage(tab.id, message, {frameId: 0})))
}
