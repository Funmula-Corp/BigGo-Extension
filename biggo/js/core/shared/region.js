import { syncRegion } from "@background/sync"
import { getConfig } from "./config"
import { isLogin } from "./user"
import * as storage from "./storage"
import { envCall } from "./env"
import { send } from "@/content/messenger"

export const list = ["tw", "th", "sg", "hk", "my", "id", "jp", "ph", "vn", "in", "br", "mx", "au", "us"]

// 各地區 BigGo 網站實際服務的網域（2026-12-04 對過）：biggo.my、biggo.ph 會 301 到 my.biggo.com、ph.biggo.com；
// id 反過來，id.biggo.com 會 301 到 biggo.id。in、mx、au 目前 302 到 biggo.com，br 連不上。
// 泰國的 nindex 前綴是 thai（getNindexRegion 拿到的），跟 th 一樣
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
    case "in": return "biggo.co.in"
    case "au": return "biggo.com.au"
    case "mx": return "biggo.mx"
    case "br": return "biggo.com.br"
    case "us": return "biggo.com"
    default: return "biggo.com.tw"
  }
}

export async function getRegion() {
  const config = await getConfig()
  if(config.pageFeature.region && config.pageFeature.region !== "auto" && await isLogin()) {
    return config.pageFeature.region
  }

  return await storage.getItem(storage.STORAGE_KEY_REGION)
    || await envCall({content: () => send("sync", "region"), background: syncRegion})
}

export async function getCurrentRegionDomain() {
  const region = await getRegion()
  return getRegionDomain(region)
}

export function isSupportSearchRegion(region) {
  return list.includes(region+"")
}

export function isSupportImageSearch(region) {
  return region == "tw"
}
