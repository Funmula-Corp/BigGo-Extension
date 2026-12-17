import { syncRegion } from "@background/sync"
import { getConfig } from "./config"
import { isLogin } from "./user"
import * as storage from "./storage"
import { envCall } from "./env"
import { send } from "@/content/messenger"
import { list, getRegionDomain, normalizeRegion } from "./regionDomain"

// 地區和網域的對照在 regionDomain.js（不依賴其他模組，注入頁面的前端也能用），這裡轉出去，其他地方照舊從這裡引入
export { list, getRegionDomain }

export async function getRegion() {
  const config = await getConfig()
  if(config.pageFeature.region && config.pageFeature.region !== "auto" && await isLogin()) {
    return config.pageFeature.region
  }

  const region = await storage.getItem(storage.STORAGE_KEY_REGION)
    || await envCall({content: () => send("sync", "region"), background: syncRegion})
  return normalizeRegion(region)
}

export async function getCurrentRegionDomain() {
  const region = await getRegion()
  return getRegionDomain(region)
}

export function isSupportSearchRegion(region) {
  return !!normalizeRegion(region)
}

export function isSupportImageSearch(region) {
  return region == "tw"
}
