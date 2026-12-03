import storage, { STORAGE_KEY_LOGIN, STORAGE_KEY_LOGIN_PROFILE } from "./storage"

export async function login() {
  await storage.setItem(STORAGE_KEY_LOGIN, true)
}

export async function logout() {
  await storage.setItem(STORAGE_KEY_LOGIN, false)
}

/**
 * 本機是不是登入。一律回 boolean：舊版可能把狀態存成字串，"false" 要當成登出。
 * 呼叫的地方有的用 !! 轉、有的直接比對，值不統一的話會互相判斷不一致
 * （例如 extState.js 一直以為跟伺服器不同步，反覆觸發重新確認）
 */
export async function isLogin() {
  const login = await storage.getItem(STORAGE_KEY_LOGIN, false)
  return login === true || login === "true"
}

export async function getUserProfile() {
  if(!(await isLogin())) {
    return false
  }

  return await storage.getItem(STORAGE_KEY_LOGIN_PROFILE, false)
}

export async function setUserProfile(profile) {
  await storage.setItem(STORAGE_KEY_LOGIN_PROFILE, profile||false)
}