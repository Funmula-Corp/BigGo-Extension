import { getCurrentTab } from "@background/util"
import { envCall } from "./env"
import { getSiteList } from "./sites"
import { send } from "@/content/messenger"
import storage from "./storage"

export const REGION = ["tw"]

export async function isCashbackNindex(nindex) {
  const sites = await getSiteList()
  if(!sites[nindex]) {
    return false
  }

  return sites[nindex].detail && sites[nindex].detail.rate_desc
}

export function isCashbackRegion(region) {
  return REGION.includes(region)
}

export function getItemKey(nindex, tabid) {
  return `cashback:${tabid}:${nindex}`
}

async function getActivityTime(nindex, tabid) {
  if(nindex === "tw_bid_shopee") {
    nindex = "tw_mall_shopeemall"
  }
  return storage.getItem(getItemKey(nindex, tabid || await envCall({
    content: () => send("get", "tabId"),
    background: async () => (await getCurrentTab()).id || ""
  })))
}

export async function isActivity(nindex, tabid) {
  try {
    const time = await getActivityTime(nindex, tabid)

    if(!time) {
      return false
    }

    return (Date.now() - time) / 1000 <= 1800
  }catch(e){
    return false
  }
}

/**
 * 返現有沒有被取消過（結帳完成、離站、登出）。只看紀錄還在不在、不看 30 分鐘：
 * 閒置計時器就是滿 30 分鐘才響，那時 isActivity 已經是 false
 */
export async function isNotCancelled(nindex, tabid) {
  try {
    return !!await getActivityTime(nindex, tabid)
  }catch(e){
    return false
  }
}
