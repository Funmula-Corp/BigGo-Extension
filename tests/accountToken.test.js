import assert from "node:assert/strict"
import { before, after, beforeEach, test } from "node:test"
import { resolve } from "node:path"
import { createServer } from "vite"

const account = "https://account.example"
const extension = "https://extension.example"
let server, sync, biggo, data, requests, responses

before(async () => {
  globalThis.chrome = {
    runtime: { getManifest: () => ({manifest_version: 3}), sendMessage: async () => {} },
    storage: { local: {
      get(keys, done) { done(Object.fromEntries(keys.map(k => [k, data[k]]))) },
      set(values, done) { Object.assign(data, values); done() },
      remove(keys, done) { for(const key of keys) delete data[key]; done() },
    } },
  }
  // 以外掛的模組路徑載入背景程式，在 Node 裡測真實的同步與登入狀態判斷。
  server = await createServer({
    configFile: false, envFile: false, server: { middlewareMode: true, watch: null, ws: false },
    resolve: { alias: {
      "@": resolve("biggo/js"), "@shared": resolve("biggo/js/core/shared"),
      "@background": resolve("biggo/js/libs"), "@core": resolve("biggo/js/core")
    } },
    define: { "process.env.ACCOUNT_DOMAIN": '"account.example"', "process.env.API_DOMAIN": '"extension.example"' },
  })
  sync = await server.ssrLoadModule("/biggo/js/libs/sync.js")
  biggo = await server.ssrLoadModule("/biggo/js/libs/biggo.js")
})

after(async () => {
  for(const timer of Object.values(globalThis.globalQueueTimers || {})) clearTimeout(timer)
  await server?.close()
})

beforeEach(t => {
  data = {account_token: "previous", sync_token_update_at: 1, login_status: true}
  requests = []
  responses = []
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push(new URL(url))
    const response = responses.shift()
    if(!response) throw new Error("Network unavailable")
    return typeof response === "function" ? response(options) : response
  })
})

function exchanged(url = extension + "/") {
  return {ok: true, redirected: true, url}
}

for(const status of [403, 429]) {
  test(`get_token HTTP ${status} preserves the session and skips login and logout`, async () => {
    responses.push(Response.json({message: status === 403 ? "Access denied" : "Rate limit exceeded"}, {status}))
    await biggo.reconcileLogin(false)
    assert.deepEqual(requests.map(u => u.href), [account + "/api/get_token.php"])
    assert.equal(data.login_status, true)
    assert.equal(data.account_token, "previous")
    assert.equal(data.sync_token_update_at, 1)
    assert.equal(await sync.syncAccountToken(), undefined)
    assert.equal(requests.length, 1)
  })
}

test("malformed, unexpected and missing responses preserve the previous state", async () => {
  for(const response of [new Response("<html>"), Response.json({message: "denied"}), Response.json(["x"]), Response.json(""), null]) {
    if(response) responses.push(response)
    assert.equal(await sync.syncAccountToken(true), undefined)
  }
  assert.deepEqual(requests.map(u => u.pathname), Array(5).fill("/api/get_token.php"))
  assert.equal(data.account_token, "previous")
  assert.equal(data.sync_token_update_at, 1)
})

test("a failed exchange cannot mark the user logged in", async () => {
  data.login_status = false
  for(const response of [new Response("", {status: 403}), new Response("", {status: 429}), exchanged(account + "/"), null]) {
    responses.push(Response.json("new-token"), response)
    await biggo.reconcileLogin(true)
    assert.equal(data.login_status, false)
    assert.equal(data.account_token, "previous")
    assert.equal(data.sync_token_update_at, 1)
  }
  assert.deepEqual(requests.map(u => u.pathname), Array(4).fill(["/api/get_token.php", "/api/login.php"]).flat())
})

test("a verified token replaces a legacy cached error and is exchanged only once", async () => {
  data.account_token = "{message:Access denied}"
  data.sync_token_update_at = Date.now()
  data.login_status = false
  const token = "token+with/symbols="
  responses.push(Response.json(token), exchanged())
  assert.deepEqual(await Promise.all([sync.syncAccountToken(), sync.syncAccountToken()]), [token, token])
  assert.equal(requests.length, 2)
  assert.equal(requests[0].href, account + "/api/get_token.php")
  assert.equal(requests[1].origin + requests[1].pathname, extension + "/api/login.php")
  assert.equal(requests[1].searchParams.get("token"), token)
  assert.equal(requests[1].searchParams.get("src"), "extension")
  assert.equal(data.login_status, true)
  assert.equal(data.account_token, token)
})

test("a login event retries after failure, and a confirmed empty array is cached without exchange", async () => {
  responses.push(new Response("", {status: 429}), Response.json([]))
  assert.equal(await sync.syncAccountToken(), undefined)
  assert.equal(await sync.syncAccountToken(true), "[]")
  assert.equal(data.account_token, "[]")
  assert.ok(data.sync_token_update_at > 1)
  assert.equal(await sync.syncAccountToken(), "[]")
  assert.deepEqual(requests.map(u => u.pathname), ["/api/get_token.php", "/api/get_token.php"])
  await sync.clearAccountToken()
  assert.equal(data.sync_token_retry_at, undefined)
})

test("the next scheduled check can recover after the retry interval", async () => {
  responses.push(Response.json("new-token"), exchanged())
  data.sync_token_retry_at = Date.now() - 1
  data.sync_token_update_at = Date.now()
  assert.equal(await sync.syncAccountToken(), "new-token")
  assert.equal(data.sync_token_retry_at, 0)
  assert.equal(data.account_token, "new-token")
})

test("logging out during an exchange cancels it and clears the cached state", async () => {
  let started
  const pending = new Promise(resolve => { started = resolve })
  responses.push(Response.json("old-account"), ({signal}) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error("aborted")), {once: true})
    started()
  }))
  const syncing = sync.syncAccountToken(true)
  await pending
  data.login_status = false
  await sync.clearAccountToken()
  assert.equal(await syncing, undefined)
  assert.deepEqual(data, {login_status: false})
})

// 未登入的外掛平常只打 sites_v3.php／eclist.php，以前這兩支不帶 X-Ext-State，
// 裝好 24 小時後「最近收到狀態」過期，就一直退回每 30 分鐘打一次 get_token.php
const MIN = 60 * 1000
const HOUR = 60 * MIN

test("logged out with a stale server state still checks the token only once a day", async () => {
  Object.assign(data, {login_status: false, account_token: "[]", ext_state_seen_at: Date.now() - 25 * HOUR})
  for(const age of [31 * MIN, 6 * HOUR, 23 * HOUR]) {
    data.sync_token_update_at = Date.now() - age
    assert.equal(await sync.syncAccountToken(), "[]")
  }
  assert.equal(requests.length, 0)

  data.sync_token_update_at = Date.now() - 25 * HOUR
  responses.push(Response.json([]))
  assert.equal(await sync.syncAccountToken(), "[]")
  assert.deepEqual(requests.map(u => u.pathname), ["/api/get_token.php"])
})

test("logged out stored as the legacy string \"false\" is treated as logged out", async () => {
  Object.assign(data, {login_status: "false", account_token: "[]", ext_state_seen_at: 0, sync_token_update_at: Date.now() - 31 * MIN})
  assert.equal(await sync.syncAccountToken(), "[]")
  assert.equal(requests.length, 0)
})

test("logged in without a recent server state keeps the 30-minute check", async () => {
  Object.assign(data, {login_status: true, account_token: "token", ext_state_seen_at: Date.now() - 25 * HOUR, sync_token_update_at: Date.now() - 31 * MIN})
  responses.push(Response.json("token"), exchanged())
  assert.equal(await sync.syncAccountToken(), "token")
  assert.deepEqual(requests.map(u => u.pathname), ["/api/get_token.php", "/api/login.php"])
})

test("logged in with a recent server state checks once a day", async () => {
  Object.assign(data, {login_status: true, account_token: "token", ext_state_seen_at: Date.now() - HOUR, sync_token_update_at: Date.now() - 23 * HOUR})
  assert.equal(await sync.syncAccountToken(), "token")
  assert.equal(requests.length, 0)
})

test("logged out locally but still holding a token keeps the 30-minute check", async () => {
  Object.assign(data, {login_status: false, account_token: "token", ext_state_seen_at: Date.now() - 25 * HOUR, sync_token_update_at: Date.now() - 31 * MIN})
  responses.push(Response.json("token"), exchanged())
  assert.equal(await sync.syncAccountToken(), "token")
  assert.deepEqual(requests.map(u => u.pathname), ["/api/get_token.php", "/api/login.php"])
})
