export const WELCOME_ORIGIN = `https://${process.env.API_DOMAIN}`

// 一般造訪和首次安裝共用歡迎頁，只有安裝轉換需要另外檢查 is_install。
export function welcomeUrl(href, allowedOrigin = WELCOME_ORIGIN) {
  try {
    const url = new URL(href)
    return url.origin === allowedOrigin && /^\/welcome(?:\.php)?\/?$/.test(url.pathname) ? url : null
  } catch {
    return null
  }
}
