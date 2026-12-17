import { isUrl, getNindexRegion } from "@/util.shared"
import { filterSiteMap, isSupportedNindex } from "@shared/regionDomain"
import { getRegion } from "@shared/region"
import storage, { STORAGE_KEY_DOMAIN_MAP, STORAGE_KEY_DOMAIN_REGION_MAP, STORAGE_KEY_EC_LIST } from "@shared/storage"
import { getNindexFromECList, getOwnLocalePrefixes } from "@shared/eclist"
import { buildFallbackDomainMap } from "./sync"

export async function getIdProcess(domain, url) {
  if (!url || typeof url != "string") {
    return ""
  }

  if (!url.startsWith("http")) {
    return ""
  }

  return domainLocalQuery(domain, url)
}

export async function domainLocalQuery(domain, url) {
  const hostname = new URL(url).hostname

  let regionMap = await storage.getItem(STORAGE_KEY_DOMAIN_REGION_MAP, () => buildFallbackDomainMap().regionMap)
  if (!regionMap || Object.keys(regionMap).length === 0) {
    regionMap = buildFallbackDomainMap().regionMap
  }
  const regions = regionMap[hostname]
  if (regions) {
    let region = await getRegion()
    if (region === "th") {
      region = "thai"
    }
    if (isSupportedNindex(regions[region])) {
      return regions[region]
    }
    // 舊版快取中可能還有已移除的市場。
    const fallback = Object.values(regions).find(isSupportedNindex)
    if (fallback) return fallback
  }

  let domainMap = await storage.getItem(STORAGE_KEY_DOMAIN_MAP, () => buildFallbackDomainMap().map)
  if (!domainMap || Object.keys(domainMap).length === 0) {
    domainMap = buildFallbackDomainMap().map
  }
  const nindex = domainMap[hostname]
  if (isSupportedNindex(nindex)) {
    return nindex
  }

  // domain map 只有使用者地區的網站（sites_v3 照地區回），國外電商的商品頁改用不分地區的 eclist 認
  let region = await getRegion()
  if (region === "th") {
    region = "thai"
  }
  // 使用者地區登記成帶路徑網域的網站（www.nike.com/tw/）用 hostname 查不到，交給 eclist 時要標出來，
  // 不然自己地區的頁面會被別區只寫網域的規則接走。只取這個地區的：storage 空的時候用的是打包的全地區清單，
  // 裡面也有別區的帶路徑網域（www.nike.com/th），不能拿來限制
  const ownDomains = [
    ...Object.keys(domainMap).filter(key => getNindexRegion(domainMap[key]) === region),
    ...Object.keys(regionMap).filter(key => regionMap[key] && regionMap[key][region]),
  ]
  return getNindexFromECList(filterSiteMap(await storage.getItem(STORAGE_KEY_EC_LIST, {})), url, region, getOwnLocalePrefixes(ownDomains))
}

export async function getId(url) {
  if(!isUrl(url)) {
    return ""
  }

  const _url = new URL(url)
  const domain = `${_url.protocol}//${_url.hostname}`

  // google先跳過
  if(_url.hostname.includes(`google.co`)) {
    return ""
  }

  // 目前直接在本地
  return getIdProcess(domain, url)
}
