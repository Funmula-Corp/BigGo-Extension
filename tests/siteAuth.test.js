import assert from "node:assert/strict"
import { before, after, beforeEach, test } from "node:test"
import { resolve } from "node:path"
import { createServer } from "vite"

// 假的 JWT（只有到期時間，沒有簽章）：只用來讓 siteAuth 判斷「還沒過期」，請求都送到下面假的 fetch
const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url")
const fakeJwt = `${b64({ alg: "none" })}.${b64({ exp: Math.floor(Date.now() / 1000) + 3600 })}.x`

let server, siteAuth, data, calls, status

before(async () => {
  globalThis.chrome = {
    runtime: { lastError: undefined },
    cookies: { getAll(query, done) { done([{ value: fakeJwt }]) } },
    storage: {
      local: { get(keys, done) { done(Object.fromEntries(keys.map(k => [k, data[k]]))) } },
      onChanged: { addListener() {} },
    },
  }
  server = await createServer({
    configFile: false, envFile: false, server: { middlewareMode: true, watch: null, ws: false },
    resolve: { alias: {
      "@": resolve("biggo/js"), "@shared": resolve("biggo/js/core/shared"),
      "@background": resolve("biggo/js/libs"), "@core": resolve("biggo/js/core")
    } },
  })
  siteAuth = await server.ssrLoadModule("/biggo/js/libs/siteAuth.js")
})

after(() => server?.close())

let originalFetch
beforeEach(() => {
  data = { login_status: true }
  calls = []
  status = 403
  originalFetch ??= globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, auth: init.headers?.Authorization || "" })
    return new Response(JSON.stringify({ error: "forbidden" }), { status, headers: { "Content-Type": "application/json" } })
  }
})

after(() => { globalThis.fetch = originalFetch })

const read = res => res.json().catch(() => null)

test("an API that needs login reports a 403 as it is, not as logged out", async () => {
  const res = await siteAuth.fetchAsUser("https://api.example/x", {}, { auth: "bearer", anonymous: false, read })
  assert.equal(res.status, 403)
  assert.equal(res.asUser, true)
  assert.deepEqual(res.data, { error: "forbidden" })
  assert.equal(calls.length, 1, "403 is not retried: a fresh login would not help")
  assert.equal(calls[0].auth, `Bearer ${fakeJwt}`)
})

test("an API that needs login is not sent when the extension is logged out", async () => {
  data = {}
  const res = await siteAuth.fetchAsUser("https://api.example/x", {}, { auth: "bearer", anonymous: false, read })
  assert.deepEqual(res, { status: 0, data: null, asUser: false })
  assert.equal(calls.length, 0)
})

test("an API that allows anonymous use falls back to anonymous after a 403", async () => {
  const res = await siteAuth.fetchAsUser("https://api.example/x", {}, { auth: "bearer", read })
  assert.equal(res.asUser, false)
  assert.deepEqual(calls.map(c => c.auth), [`Bearer ${fakeJwt}`, ""])
})

test("an automatic request never opens a tab to refresh, and does not block the user's own requests", async () => {
  const stale = `${b64({ alg: "none" })}.${b64({ exp: Math.floor(Date.now() / 1000) - 60 })}.x`
  const getAll = chrome.cookies.getAll
  const tabs = []
  chrome.cookies.getAll = (query, done) => done([{ value: stale }])
  chrome.tabs = { create(opts, done) { tabs.push(opts.url); done(undefined) }, remove() {} }
  // 帳號中心有登入、login.php 也回了，但 cookie 還是舊的（Safari 不存背景請求寫回來的 cookie）
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, auth: init.headers?.Authorization || "" })
    return `${url}`.includes("get_token.php") ? new Response('"account-token"') : new Response("{}")
  }
  try {
    const quiet = await siteAuth.fetchAsUser("https://api.example/x", {}, { auth: "bearer", anonymous: false, interactive: false, read })
    assert.deepEqual(quiet, { status: 0, data: null, asUser: false })
    assert.deepEqual(tabs, [], "no tab for an automatic request")
    assert.ok(!calls.some(c => c.url === "https://api.example/x"), "not sent without a usable login")

    // 自動的失敗了，不能害使用者自己操作的請求也不換新
    await siteAuth.fetchAsUser("https://api.example/x", {}, { auth: "bearer", anonymous: false, read })
    assert.equal(tabs.length, 1, "the user's own request still tries the tab")

    // 自動的失敗過，這段時間內不再白打帳號中心
    calls = []
    siteAuth.resetRefreshCooldown()
    await siteAuth.fetchAsUser("https://api.example/x", {}, { auth: "bearer", anonymous: false, interactive: false, read })
    calls = []
    await siteAuth.fetchAsUser("https://api.example/x", {}, { auth: "bearer", anonymous: false, interactive: false, read })
    assert.deepEqual(calls, [], "automatic requests wait out the cooldown")
  } finally {
    chrome.cookies.getAll = getAll
    delete chrome.tabs
    siteAuth.resetRefreshCooldown()
  }
})

test("a network blip during an automatic refresh does not hold off the next automatic one", async () => {
  const stale = `${b64({ alg: "none" })}.${b64({ exp: Math.floor(Date.now() / 1000) - 60 })}.x`
  const getAll = chrome.cookies.getAll
  chrome.cookies.getAll = (query, done) => done([{ value: stale }])
  let down = true
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, auth: init.headers?.Authorization || "" })
    if(`${url}`.includes("get_token.php")) {
      if(down) throw new TypeError("network down")
      return new Response('"account-token"')
    }
    return new Response("{}")
  }
  try {
    await siteAuth.fetchAsUser("https://api.example/x", {}, { auth: "bearer", anonymous: false, interactive: false, read })
    down = false
    calls = []
    await siteAuth.fetchAsUser("https://api.example/x", {}, { auth: "bearer", anonymous: false, interactive: false, read })
    assert.ok(calls.some(c => `${c.url}`.includes("get_token.php")), "the next automatic request tries again")
  } finally {
    chrome.cookies.getAll = getAll
    siteAuth.resetRefreshCooldown()
  }
})

test("the user's own request does not give up just because it joined an automatic refresh", async () => {
  const stale = `${b64({ alg: "none" })}.${b64({ exp: Math.floor(Date.now() / 1000) - 60 })}.x`
  const getAll = chrome.cookies.getAll
  const tabs = []
  chrome.cookies.getAll = (query, done) => done([{ value: stale }])
  chrome.tabs = { create(opts, done) { tabs.push(opts.url); done(undefined) }, remove() {} }
  // 帳號中心慢慢回：使用者的請求一定會搭上那次自動的換新
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, auth: init.headers?.Authorization || "" })
    if(`${url}`.includes("get_token.php")) {
      await new Promise(r => setTimeout(r, 200))
      return new Response('"account-token"')
    }
    return new Response("{}")
  }
  try {
    const quiet = siteAuth.fetchAsUser("https://api.example/x", {}, { auth: "bearer", anonymous: false, interactive: false, read })
    await new Promise(r => setTimeout(r, 20))
    const own = siteAuth.fetchAsUser("https://api.example/x", {}, { auth: "bearer", anonymous: false, read })
    await Promise.all([quiet, own])
    assert.equal(tabs.length, 1, "the user's own request still tries the tab after the automatic one failed")
  } finally {
    chrome.cookies.getAll = getAll
    delete chrome.tabs
    siteAuth.resetRefreshCooldown()
  }
})

test("an API that needs login is not sent anonymously when the cookie API can't be read", async () => {
  const getAll = chrome.cookies.getAll
  chrome.cookies.getAll = (query, done) => {
    chrome.runtime.lastError = { message: "no host permission" }
    done(undefined)
    chrome.runtime.lastError = undefined
  }
  try {
    const result = await siteAuth.fetchAsUser("https://api.example/x", {}, { auth: "bearer", anonymous: false, interactive: false, read })
    assert.deepEqual(result, { status: 0, data: null, asUser: false })
    assert.ok(!calls.some(c => c.url === "https://api.example/x"), "not sent without the user's login")
  } finally {
    chrome.cookies.getAll = getAll
  }
})
