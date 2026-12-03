import assert from "node:assert/strict"
import { before, after, beforeEach, test } from "node:test"
import { resolve } from "node:path"
import { createServer } from "vite"

let server, imageSearch, body

before(async () => {
  globalThis.chrome = {
    runtime: { getManifest: () => ({manifest_version: 3}), sendMessage: async () => {} },
    storage: { local: { get(keys, done) { done({}) }, set(values, done) { done() }, remove(keys, done) { done() } } },
  }
  server = await createServer({
    configFile: false, envFile: false, server: { middlewareMode: true, watch: null, ws: false },
    resolve: { alias: {
      "@": resolve("biggo/js"), "@shared": resolve("biggo/js/core/shared"),
      "@background": resolve("biggo/js/libs"), "@core": resolve("biggo/js/core")
    } },
    define: { "process.env.ACCOUNT_DOMAIN": '"account.example"', "process.env.API_DOMAIN": '"extension.example"' },
  })
  imageSearch = await server.ssrLoadModule("/biggo/js/libs/imageSearch.js")
})

after(async () => {
  for(const timer of Object.values(globalThis.globalQueueTimers || {})) clearTimeout(timer)
  await server?.close()
})

beforeEach(t => {
  body = undefined
  t.mock.method(globalThis, "fetch", async () => body instanceof Error ? Promise.reject(body) : Response.json(body))
})

const item = {nindex: "tw_ec_x", id: "A1"}

test("a doc under the requested key gives sorted points", async () => {
  body = {"tw_ec_x-A1": {current_price: 90, symbol: "NT$", price_history: [{x: 2000, y: 100}, {x: 1000, y: 120}, {x: 3000, y: 0}]}}
  assert.deepEqual(await imageSearch.history(item), {key: "tw_ec_x-A1", current: 90, symbol: "NT$", points: [{x: 1000, y: 120}, {x: 2000, y: 100}]})
})

test("an empty array means no records, not a failure", async () => {
  body = {"tw_ec_x-A1": []}
  assert.deepEqual(await imageSearch.history(item), {key: "tw_ec_x-A1", current: 0, symbol: "", points: []})
})

test("a doc under a different doc id is still used", async () => {
  body = {"TW_EC_X-a1": {current_price: 5, symbol: "$", price_history: [{x: 1, y: 5}]}}
  assert.deepEqual((await imageSearch.history(item)).points, [{x: 1, y: 5}])
})

test("a failed response or request is a failure", async () => {
  for(const failure of [{result: false}, new Error("offline"), null]) {
    body = failure
    assert.equal(await imageSearch.history(item), null)
  }
})
