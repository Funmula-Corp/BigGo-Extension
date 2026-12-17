import assert from "node:assert/strict"
import { before, after, beforeEach, test } from "node:test"
import { resolve } from "node:path"
import { createServer } from "vite"

// 假的 JWT（只有到期時間，沒有簽章）：歷史價格（v2）要帶使用者的登入，siteAuth 看它還沒過期就直接帶
const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url")
const fakeJwt = `${b64({ alg: "none" })}.${b64({ exp: Math.floor(Date.now() / 1000) + 3600 })}.x`

let server, imageSearch, body, loggedIn

before(async () => {
  globalThis.chrome = {
    runtime: { getManifest: () => ({manifest_version: 3}), sendMessage: async () => {} },
    cookies: { getAll(query, done) { done([{ value: fakeJwt }]) } },
    storage: {
      local: { get(keys, done) { done(loggedIn ? { login_status: true } : {}) }, set(values, done) { done() }, remove(keys, done) { done() } },
      onChanged: { addListener() {} },
    },
  }
  server = await createServer({
    configFile: false, envFile: false, server: { middlewareMode: true, watch: null, ws: false },
    resolve: { alias: {
      "@": resolve("biggo/js"), "@shared": resolve("biggo/js/core/shared"),
      "@background": resolve("biggo/js/libs"), "@core": resolve("biggo/js/core")
    } },
    define: { "process.env.ACCOUNT_DOMAIN": '"account.example"', "process.env.API_DOMAIN": '"extension.example"', "process.env.PRICE_HISTORY_DOMAIN": '"history.example"' },
  })
  imageSearch = await server.ssrLoadModule("/biggo/js/libs/imageSearch.js")
})

after(async () => {
  for(const timer of Object.values(globalThis.globalQueueTimers || {})) clearTimeout(timer)
  await server?.close()
})

// body 是函式時，依請求查的 key 回不同的內容
let asked, requests
beforeEach(t => {
  body = undefined
  asked = []
  requests = []
  loggedIn = true
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url: `${url}`, method: options?.method, auth: options?.headers?.Authorization, credentials: options?.credentials })
    const key = JSON.parse(options?.body || "{}").item?.[0]
    asked.push(key)
    const value = await (typeof body === "function" ? body(key) : body)
    return value instanceof Error ? Promise.reject(value) : Response.json(value)
  })
})

const item = {nindex: "tw_ec_x", id: "A1"}

// 舊的 product_price_history.php 之後會拔掉；v2 不能匿名，背景程式帶使用者的登入
test("asks the v2 price history API with the user's login", async () => {
  body = {"tw_ec_x-A1": []}
  await imageSearch.history(item)
  assert.deepEqual(requests, [{ url: "https://history.example/api/product_price_history-v2", method: "POST", auth: `Bearer ${fakeJwt}`, credentials: "omit" }])
})

test("logged out: no request, same as a failed read", async () => {
  loggedIn = false
  body = {"tw_ec_x-A1": []}
  assert.equal(await imageSearch.history(item), null)
  assert.equal(requests.length, 0)
})

test("a doc under the requested key gives sorted points", async () => {
  body = {"tw_ec_x-A1": {current_price: 90, symbol: "NT$", price_history: [{x: 2000, y: 100}, {x: 1000, y: 120}, {x: 3000, y: 0}]}}
  assert.deepEqual(await imageSearch.history(item), {current: 90, symbol: "NT$", points: [{x: 1000, y: 120}, {x: 2000, y: 100}], specs: []})
})

test("an empty array means no records, not a failure", async () => {
  body = {"tw_ec_x-A1": []}
  assert.deepEqual(await imageSearch.history(item), {current: 0, symbol: "", points: [], specs: []})
})

test("a doc under a different doc id is still used", async () => {
  body = {"TW_EC_X-a1": {current_price: 5, symbol: "$", price_history: [{x: 1, y: 5}]}}
  assert.deepEqual((await imageSearch.history(item)).points, [{x: 1, y: 5}])
})

test("only empty arrays under another doc id still mean no records", async () => {
  body = {"TW_EC_X-a1": []}
  assert.deepEqual(await imageSearch.history(item), {current: 0, symbol: "", points: [], specs: []})
})

test("failed or unexpected responses are failures", async () => {
  for(const failure of [{result: false}, {error: "timeout"}, {result: true}, {}, new Error("offline"), null, [],
    // key 對不上、又不只一筆歷史資料：分不出哪一筆才是要的
    {"x-1": {price_history: [{x: 1, y: 1}]}, "y-2": {price_history: []}}]) {
    body = failure
    assert.equal(await imageSearch.history(item), null, JSON.stringify(failure))
  }
  // 要的那一件是空陣列，另外有一個不是歷史資料的物件：還是沒有紀錄，不能拿那個物件來畫
  body = {"tw_ec_x-A1": [], meta: {count: 0}}
  assert.deepEqual((await imageSearch.history(item)).points, [])
})

test("search results carry the trend of the last price change, by the same rules as the site's price history button", async () => {
  const row = (nindex, oid, more) => ({nindex, oid, title: "t", price: 100, store: {}, ...more})
  body = {result: true, total: 7, list: [
    row("tw_ec_x", "up", {price_diff_real: 50}),
    row("tw_ec_x", "down", {price_diff_real: -50}),
    row("tw_ec_x", "flat", {price_diff_real: 0}),
    row("tw_ec_x", "unknown"),
    // 多規格商品的漲跌只是其中一個規格的、momo 不標漲價：都用持平的圖示
    row("tw_ec_x", "multi", {price_diff_real: -50, is_multiple_product: true}),
    row("tw_pec_momoshop", "momo-up", {price_diff_real: 50}),
    row("tw_pec_momoshop", "momo-down", {price_diff_real: -50}),
  ]}
  const result = await imageSearch.similar({key: "k", xywh: [0, 0, 10, 10], region: "tw"})
  assert.deepEqual(Object.fromEntries(result.list.map(i => [i.id, i.trend])), {
    up: "up", down: "down", flat: "stable", unknown: "stable", multi: "stable", "momo-up": "stable", "momo-down": "down",
  })
})

const product = {current_price: 90, symbol: "NT$", price_history: [{x: 1, y: 90}], multiple_product: [
  {history_id: "tw_ec_x-A1-black", model_id: "black", name: " 黑色 ", price: 90},
  {history_id: "tw_ec_x-A1-silver", model_id: "silver", name: "銀色", price: 120},
  // 沒有 id、id 不是這件商品底下的：查不回來，不列進選單
  {model_id: "broken"},
  {history_id: "tw_ec_x-a1-red", model_id: "red", name: "紅色", price: 100},
  {history_id: "tw_ec_x-A1-", model_id: "", name: "空的", price: 100},
]}
const silver = {current_price: 120, symbol: "NT$", price_history: [{x: 1, y: 150}, {x: 2, y: 120}], multiple_product: []}

test("a multi-spec product lists its specs", async () => {
  body = {"tw_ec_x-A1": product}
  assert.deepEqual((await imageSearch.history(item)).specs, [
    {id: "tw_ec_x-A1-black", name: "黑色", price: 90}, {id: "tw_ec_x-A1-silver", name: "銀色", price: 120},
  ])
})

test("opening on a spec reads that spec only; the spec list comes from the product", async () => {
  body = key => ({[key]: key === "tw_ec_x-A1-silver" ? silver : product})
  const result = await imageSearch.history({...item, spec: "tw_ec_x-A1-silver"})
  assert.deepEqual(result.points, [{x: 1, y: 150}, {x: 2, y: 120}])
  assert.equal(result.current, 120)
  assert.deepEqual(result.specs, [])
  assert.deepEqual(asked, ["tw_ec_x-A1-silver"])

  body = key => ({[key]: {error: "timeout"}})
  assert.equal(await imageSearch.history({...item, spec: "tw_ec_x-A1-silver"}), null)
})

test("a spec that does not belong to the product is a failure, not the product's prices", async () => {
  body = key => ({[key]: product})
  for(const spec of ["tw_ec_y-B2-black", "tw_ec_x-A1", "tw_ec_x-A1-", "tw_ec_x-A12-black", 5]) {
    asked = []
    assert.equal(await imageSearch.history({...item, spec}), null, String(spec))
    assert.deepEqual(asked, [], String(spec))
  }
  // 沒給規格（空字串也算）才是查整件商品
  for(const spec of [undefined, null, ""]) {
    asked = []
    assert.equal((await imageSearch.history({...item, spec})).current, 90, String(spec))
    assert.deepEqual(asked, ["tw_ec_x-A1"])
  }
})

test("search results carry the spec the image matched", async () => {
  const row = (oid, more) => ({nindex: "tw_ec_x", oid, title: "t", price: 100, store: {}, ...more})
  body = {result: true, total: 5, list: [
    row("multi", {history_id: "tw_ec_x-multi-silver", is_multiple_product: true, multiple: {title: "銀色 ", current_price: 120}}),
    row("single", {history_id: "tw_ec_x-single"}),
    row("odd", {history_id: "tw_ec_y-other-red"}),
    // 沒帶規格的價格、對不到規格：都用整件商品的價格
    row("noprice", {history_id: "tw_ec_x-noprice-red", is_multiple_product: true, multiple: {title: "紅色"}}),
    row("nospec", {history_id: "tw_ec_x-nospec", is_multiple_product: true, multiple: {title: "紅色", current_price: 120}}),
  ]}
  const result = await imageSearch.similar({key: "k", xywh: [0, 0, 10, 10], region: "tw"})
  // 整件商品的價格是 100；對到規格時，卡片的價格用那個規格的
  assert.deepEqual(result.list.map(i => [i.id, i.spec, i.specName, i.price]), [
    ["multi", "tw_ec_x-multi-silver", "銀色", 120], ["single", "", "", 100], ["odd", "", "", 100],
    ["noprice", "tw_ec_x-noprice-red", "紅色", 100], ["nospec", "", "", 100],
  ])
})
