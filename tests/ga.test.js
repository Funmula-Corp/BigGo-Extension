import assert from "node:assert/strict"
import { before, beforeEach, after, test } from "node:test"
import { resolve } from "node:path"
import { createServer } from "vite"

let server, ga, cashbackSession, data, sessionData, sent
const realFetch = globalThis.fetch

// chrome.storage 的 get／set，存在 target() 指的物件裡
const area = target => ({
  get(keys, done) {
    const list = [].concat(keys)
    const result = structuredClone(Object.fromEntries(list.filter(k => k in target()).map(k => [k, target()[k]])))
    return done ? done(result) : Promise.resolve(result)
  },
  set(values, done) { Object.assign(target(), structuredClone(values)); return done ? done() : Promise.resolve() },
  remove(keys, done) { for(const key of [].concat(keys)) delete target()[key]; done?.() },
})

before(async () => {
  globalThis.chrome = {
    runtime: { id: "extension-id", getManifest: () => ({manifest_version: 3, version: "9.9.9"}), sendMessage: async () => {} },
    i18n: { getMessage: () => "zh_TW", getUILanguage: () => "zh-TW" },
    cookies: { get: (_, done) => done(null) },
    tabs: { query: (_, done) => done([]) },
    storage: { local: area(() => data), session: area(() => sessionData) },
  }
  globalThis.fetch = async (url, options) => {
    if(String(url).startsWith("https://www.google-analytics.com/")) {
      sent.push(JSON.parse(options.body))
    }
    return new Response("{}", {headers: {"Content-Type": "application/json"}})
  }
  server = await createServer({
    configFile: false, envFile: false, server: { middlewareMode: true, watch: null, ws: false },
    resolve: { alias: {
      "@": resolve("biggo/js"), "@shared": resolve("biggo/js/core/shared"),
      "@background": resolve("biggo/js/libs"), "@core": resolve("biggo/js/core")
    } },
    define: {
      "process.env.ACCOUNT_DOMAIN": '"account.example"', "process.env.API_DOMAIN": '"extension.example"',
      "process.env.GA_API_SECRET": '"secret"', "process.env.GA_MEASUREMENT_ID": '"G-TEST"',
      "process.env.BROWSER": '"chrome"', "process.env.MANIFEST_VERSION": '"3"',
    },
  })
  ga = await server.ssrLoadModule("/biggo/js/libs/ga.js")
  cashbackSession = await server.ssrLoadModule("/biggo/js/libs/cashbackSession.js")
})

beforeEach(() => {
  sent = []
  sessionData = {}
  data = {
    region: "tw",
    login_status: true,
    sites: {
      tw_pec_shop: {item: {name: "有返現"}, detail: {rate_desc: "5%", desc: "說明"}},
      tw_pec_plain: {item: {name: "沒有返現"}},
      tw_mall_shopeemall: {item: {name: "蝦皮商城"}, detail: {rate_desc: "10%", desc: "說明"}},
      tw_bid_shopee: {item: {name: "蝦皮購物"}},
    },
    domain_map: {"shop.example": ["tw_pec_shop"], "plain.example": ["tw_pec_plain"]},
  }
})

after(async () => {
  for(const timer of Object.values(globalThis.globalQueueTimers || {})) clearTimeout(timer)
  globalThis.fetch = realFetch
  await server?.close()
})

const settle = () => new Promise(done => setTimeout(done, 50))
const events = () => sent.flatMap(body => body.events).map(e => [e.name, e.params.action, e.params.label].join("/"))

test("client_id 是這個安裝的隨機 id：同時送的、背景頁重開之後的都一樣，不是外掛 ID", async () => {
  await Promise.all([ga.default("extension", "install", "1"), ga.default("popup", "open", "other"), ga.default("popup", "tab", "home")])
  const ids = new Set(sent.map(body => body.client_id))
  assert.equal(sent.length, 3)
  assert.equal(ids.size, 1)
  const [id] = ids
  assert.match(id, /^[0-9a-f-]{36}$/)
  assert.equal(data.uuid, id)

  // 背景頁重開：模組重新載入，從 storage 讀回同一個
  server.moduleGraph.invalidateAll()
  const reloaded = await server.ssrLoadModule("/biggo/js/libs/ga.js")
  assert.notEqual(reloaded.default, ga.default)
  await reloaded.default("popup", "open", "other")
  assert.equal(sent.at(-1).client_id, id)

  // 換一個安裝（storage 是空的）就是另一個 id
  data = {}
  server.moduleGraph.invalidateAll()
  const another = await server.ssrLoadModule("/biggo/js/libs/ga.js")
  await another.default("popup", "open", "other")
  assert.notEqual(sent.at(-1).client_id, id)
})

/** 剛從 /r/ 導購出去、還沒回到賣場的分頁 */
function startSession(tabId, host, nindex) {
  sessionData.cashback_sessions = {[tabId]: {host, nindex, isLanded: false}}
  data[`cashback:${tabId}:${nindex}`] = Date.now()
}

test("返現：導購後第一次回到賣場記 activated，站內換頁不重複記，離站記 end_leave", async () => {
  startSession(1, "shop.example", "tw_pec_shop")
  await cashbackSession.landingSite({url: "https://affiliate.example/go", tabId: 1})
  await settle()
  assert.deepEqual(events(), [])

  await cashbackSession.landingSite({url: "https://shop.example/a", tabId: 1})
  await cashbackSession.landingSite({url: "https://shop.example/b", tabId: 1})
  await settle()
  assert.deepEqual(events(), ["cashback/activated/tw_pec_shop"])

  await cashbackSession.listenOtherSite({url: "https://other.example/", tabId: 1, frameId: 0, parentFrameId: -1})
  await settle()
  assert.deepEqual(events(), ["cashback/activated/tw_pec_shop", "cashback/end_leave/tw_pec_shop"])
  assert.equal(data["cashback:1:tw_pec_shop"], undefined)
})

test("返現：閒置已經取消過的，離站不再記一次", async () => {
  startSession(2, "shop.example", "tw_pec_shop")
  await cashbackSession.landingSite({url: "https://shop.example/a", tabId: 2})
  delete data["cashback:2:tw_pec_shop"]
  await cashbackSession.listenOtherSite({url: "https://other.example/", tabId: 2, frameId: 0, parentFrameId: -1})
  await settle()
  assert.deepEqual(events(), ["cashback/activated/tw_pec_shop"])
})

test("返現：沒有返現的賣場也會經過 /r/，不記", async () => {
  startSession(3, "plain.example", "tw_pec_plain")
  await cashbackSession.landingSite({url: "https://plain.example/a", tabId: 3})
  await cashbackSession.listenOtherSite({url: "https://other.example/", tabId: 3, frameId: 0, parentFrameId: -1})
  await settle()
  assert.deepEqual(events(), [])
})

test("返現：同網域的 iframe 不算降落，聯盟中繼頁也不會因此取消返現", async () => {
  startSession(4, "shop.example", "tw_pec_shop")
  await cashbackSession.landingSite({url: "https://shop.example/frame", tabId: 4, frameId: 7})
  await cashbackSession.listenOtherSite({url: "https://affiliate.example/go", tabId: 4, frameId: 0, parentFrameId: -1})
  await settle()
  assert.deepEqual(events(), [])
  assert.ok(data["cashback:4:tw_pec_shop"])

  await Promise.all([
    cashbackSession.landingSite({url: "https://shop.example/frame", tabId: 4, frameId: 8}),
    cashbackSession.landingSite({url: "https://shop.example/a", tabId: 4, frameId: 0}),
  ])
  await settle()
  assert.deepEqual(events(), ["cashback/activated/tw_pec_shop"])
})

test("返現：蝦皮降落在商城才記，個人賣家不記", async () => {
  startSession(5, "shopee.tw", "tw_mall_shopeemall")
  await cashbackSession.landingSite({url: "https://shopee.tw/someone", tabId: 5, frameId: 0})
  await settle()
  await cashbackSession.listenOtherSite({url: "https://other.example/", tabId: 5, frameId: 0, parentFrameId: -1})
  await settle()
  assert.deepEqual(events(), [])

  startSession(6, "shopee.tw", "tw_mall_shopeemall")
  await cashbackSession.landingSite({url: "https://shopee.tw/mall", tabId: 6, frameId: 0})
  await settle()
  await cashbackSession.listenOtherSite({url: "https://other.example/", tabId: 6, frameId: 0, parentFrameId: -1})
  await settle()
  assert.deepEqual(events(), ["cashback/activated/tw_mall_shopeemall", "cashback/end_leave/tw_mall_shopeemall"])
})

test("返現：沒登入不記；登入並啟用的，等登入狀態同步完再記", async t => {
  const realTimeout = globalThis.setTimeout
  const pause = () => new Promise(done => realTimeout(done, 50))
  t.mock.timers.enable({apis: ["setTimeout"]})

  data.login_status = false
  startSession(7, "shop.example", "tw_pec_shop")
  await cashbackSession.landingSite({url: "https://shop.example/a", tabId: 7, frameId: 0})
  await pause(); t.mock.timers.tick(5000); await pause()
  assert.deepEqual(events(), [])
  await cashbackSession.listenOtherSite({url: "https://other.example/", tabId: 7, frameId: 0, parentFrameId: -1})
  await pause()
  assert.deepEqual(events(), [])

  startSession(8, "shop.example", "tw_pec_shop")
  await cashbackSession.landingSite({url: "https://shop.example/a", tabId: 8, frameId: 0})
  await pause()
  assert.deepEqual(events(), [])
  data.login_status = true
  t.mock.timers.tick(5000); await pause()
  assert.deepEqual(events(), ["cashback/activated/tw_pec_shop"])
})

test("返現：閒置計時器滿 30 分鐘才響，過期但沒取消的要分得出來", async () => {
  const cashback = await server.ssrLoadModule("/biggo/js/core/shared/cashback.js")
  data["cashback:9:tw_pec_shop"] = Date.now() - 1801 * 1000
  assert.equal(await cashback.isActivity("tw_pec_shop", 9), false)
  assert.equal(await cashback.isNotCancelled("tw_pec_shop", 9), true)
  delete data["cashback:9:tw_pec_shop"]
  assert.equal(await cashback.isNotCancelled("tw_pec_shop", 9), false)
})
