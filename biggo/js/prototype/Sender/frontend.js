import {wrapData} from "../Bridge"
import receiver from "../Receiver/content"
import * as BrowserSender from "./browser"

export function getWrapData(type, data) {
  return wrapData({type, data, name: "frontend"})
}

export function send(type, data, hash="") {
  BrowserSender.send(getWrapData(type, data, hash))
}

// 以圖搜尋面板用：先問前端程式在不在（有些網站的 CSP 會擋掉注入的前端程式）
export async function post(type, data) {
  return await BrowserSender.post(getWrapData(type, data), receiver)
}
