import assert from "node:assert/strict"
import { before, after, beforeEach, test } from "node:test"
import { resolve } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import { createServer } from "vite"

// 「您已登入」的提示（背景程式送 login_success 給目前分頁）只在真的剛登入時送。
// 登入訊號之一是「載入帳號設定頁」，已登入的人重新整理也會觸發，不能每載入一次就提示一次。
const account = "https://account.example"
const extension = "https://extension.example"
let server, biggo, data, requests, sent, onCommitted

// 同步前等 1 秒、提示再晚 3 秒送：等這麼久才知道有沒有送
const HINT_SETTLED_MS = 4500

before(async () => {
  globalThis.chrome = {
    runtime: { getManifest: () => ({manifest_version: 3}), sendMessage: async () => {}, getURL: path => "chrome-extension://test/" + path },
    i18n: { getMessage: key => key, getUILanguage: () => "zh-TW" },
    storage: { local: {
      get(keys, done) { done(Object.fromEntries(keys.map(k => [k, data[k]]))) },
      set(values, done) { Object.assign(data, values); done() },
      remove(keys, done) { for(const key of keys) delete data[key]; done() },
    } },
    webNavigation: { onCommitted: { addListener(listener) { onCommitted = listener } } },
    cookies: { onChanged: { addListener() {} }, set() {} },
    tabs: {
      // 目前分頁查得到；更新各分頁彈出視窗的那一次（不帶條件）回空的，跟提示無關
      query(filter, done) { done(filter.active ? [{id: 7, url: account + "/setting"}] : []) },
      sendMessage(tabId, message) { sent.push({tabId, ...message}) },
    },
    contextMenus: { removeAll(done) { done?.() }, create() {}, onClicked: { addListener() {} } },
  }
  server = await createServer({
    configFile: false, envFile: false, server: { middlewareMode: true, watch: null, ws: false },
    resolve: { alias: {
      "@": resolve("biggo/js"), "@shared": resolve("biggo/js/core/shared"),
      "@background": resolve("biggo/js/libs"), "@core": resolve("biggo/js/core")
    } },
    define: { "process.env.ACCOUNT_DOMAIN": '"account.example"', "process.env.API_DOMAIN": '"extension.example"' },
  })
  biggo = await server.ssrLoadModule("/biggo/js/libs/biggo.js")
  biggo.bindAccountLoginListener()
})

after(async () => {
  for(const timer of Object.values(globalThis.globalQueueTimers || {})) clearTimeout(timer)
  await server?.close()
})

let clock = Date.now()
beforeEach(t => {
  requests = []
  sent = []
  // 剛同步成功的 30 秒內不重跑：每個案例把時間往後推，才不會被上一個案例擋掉
  clock += 60 * 1000
  t.mock.timers.enable({apis: ["Date"], now: clock})
})

// account 回 token、extension 換 session 成功；其餘請求（會員資料等）一律當成連不上
function serve(t, token) {
  t.mock.method(globalThis, "fetch", async (url) => {
    const target = new URL(url)
    requests.push(target)
    if(target.pathname === "/api/get_token.php") return Response.json(token)
    if(target.pathname === "/api/login.php") return {ok: true, redirected: true, url: extension + "/"}
    throw new Error("Network unavailable")
  })
}

async function loadSettingsPage() {
  await onCommitted({frameId: 0, parentFrameId: -1, url: account + "/setting/privacy"})
  await wait(HINT_SETTLED_MS - 1000)
}

test("isNewLogin: logged out, or logged in with a different token", () => {
  assert.equal(biggo.isNewLogin(false, "", "token-a"), true)
  assert.equal(biggo.isNewLogin(false, "[]", "token-a"), true)
  assert.equal(biggo.isNewLogin(true, "token-a", "token-a"), false)
  assert.equal(biggo.isNewLogin(true, "token-a", "token-b"), true)
})

test("signing in while logged out sends the hint once", async t => {
  data = {account_token: "[]", sync_token_update_at: 1, login_status: false}
  serve(t, "token-a")
  await loadSettingsPage()
  assert.deepEqual(sent, [{tabId: 7, type: "login_success"}])
  assert.equal(data.login_status, true)
  assert.equal(data.account_token, "token-a")
})

test("reloading the settings page while already logged in syncs but sends no hint", async t => {
  data = {account_token: "token-a", sync_token_update_at: 1, login_status: true}
  serve(t, "token-a")
  await loadSettingsPage()
  assert.deepEqual(sent, [])
  // 同步照做：重新確認 token、換 session，登入狀態不變
  assert.deepEqual(requests.slice(0, 2).map(u => u.pathname), ["/api/get_token.php", "/api/login.php"])
  assert.equal(data.login_status, true)
  assert.equal(data.account_token, "token-a")
})

test("signing in as another account without logging out sends the hint", async t => {
  data = {account_token: "token-a", sync_token_update_at: 1, login_status: true}
  serve(t, "token-b")
  await loadSettingsPage()
  assert.deepEqual(sent, [{tabId: 7, type: "login_success"}])
  assert.equal(data.account_token, "token-b")
})
