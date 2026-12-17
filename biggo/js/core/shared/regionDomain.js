/**
 * 各地區 BigGo 網站的網域。不 import 任何東西：注入頁面的前端（例如 AI 回覆裡的連結檢查）和單元測試也能直接用。
 * 其他地方請從 @shared/region 引入（那邊轉出這裡的 list、getRegionDomain）。
 */

export const list = ["tw", "th", "sg", "hk", "my", "id", "jp", "ph", "vn", "us"]

export function normalizeRegion(region) {
  const code = region === "thai" ? "th" : region
  return list.includes(code) ? code : ""
}

// 不用 getNindexRegion，避免格式錯誤時被當成美國站。
export function isSupportedNindex(nindex) {
  const match = typeof nindex === "string" && /^([a-z]+)_[a-zA-Z0-9]+_.+/.exec(nindex)
  return !!match && !!normalizeRegion(match[1])
}

// 只清理從 API 或 storage 讀出的副本，舊版的快取也套用相同規則。
export function filterSiteMap(sites) {
  for (const nindex in sites) {
    if (!isSupportedNindex(nindex)) delete sites[nindex]
  }
  return sites
}

export function getRegionDomain(region) {
  switch (region) {
    case "th":
    case "thai": return "biggo.co.th"
    case "tw": return "biggo.com.tw"
    case "hk": return "biggo.hk"
    case "my": return "my.biggo.com"
    case "id": return "biggo.id"
    case "sg": return "biggo.sg"
    case "jp": return "biggo.jp"
    case "ph": return "ph.biggo.com"
    case "vn": return "vn.biggo.com"
    case "us": return "biggo.com"
    default: return "biggo.com.tw"
  }
}

const DOMAINS = [...new Set(list.map(getRegionDomain))]

/** 是不是 BigGo 自己的網域：各地區的網站，或它們的子網域（例如 extension.biggo.com） */
export function isBiggoHost(hostname) {
  if (typeof hostname !== "string" || !hostname) return false
  const host = hostname.toLowerCase()
  return DOMAINS.some(domain => host === domain || host.endsWith(`.${domain}`))
}
