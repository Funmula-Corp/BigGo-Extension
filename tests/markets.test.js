import assert from "node:assert/strict"
import { before, after, beforeEach, test } from "node:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { createServer } from "vite"
import { list, normalizeRegion, getRegionDomain, isBiggoHost, isSupportedNindex } from "../biggo/js/core/shared/regionDomain.js"
import { getUnionMapFromList } from "../biggo/js/core/union.js"
import { chatUrl } from "../biggo/js/libs/compareChat.js"
import { SEARCH_REGIONS } from "../biggo/js/libs/comparePresets.js"

const markets = ["tw", "hk", "jp", "us", "th", "sg", "my", "id", "ph", "vn"]
const removed = ["in", "br", "mx", "au", "it", "fr", "cn"]
let server, sync, config, region, domain, sites, data

before(async () => {
  globalThis.chrome = {
    runtime: { getManifest: () => ({ manifest_version: 3 }) },
    storage: { local: {
      get(keys, done) { done(Object.fromEntries(keys.map(key => [key, structuredClone(data[key])]))) },
      set(values, done) { Object.assign(data, values); done() },
    } },
  }
  server = await createServer({
    configFile: false, envFile: false, server: { middlewareMode: true, watch: null, ws: false },
    optimizeDeps: { noDiscovery: true },
    resolve: { alias: {
      "@": resolve("biggo/js"), "@shared": resolve("biggo/js/core/shared"),
      "@background": resolve("biggo/js/libs"), "@core": resolve("biggo/js/core")
    } },
  })
  sync = await server.ssrLoadModule("/biggo/js/libs/sync.js")
  config = await server.ssrLoadModule("/biggo/js/core/shared/config.js")
  region = await server.ssrLoadModule("/biggo/js/core/shared/region.js")
  domain = await server.ssrLoadModule("/biggo/js/libs/domain.js")
  sites = await server.ssrLoadModule("/biggo/js/core/shared/sites.js")
})
beforeEach(() => { data = { region: "hk", login_status: true } })
after(async () => { await server?.close() })

test("內建站台、搜尋、網域與 AI 助理支援相同的十個市場", () => {
  const fallback = JSON.parse(readFileSync("biggo/js/sites.json", "utf8"))
  const hosts = JSON.parse(readFileSync("biggo/manifest.biggo.json", "utf8"))
  assert.deepEqual(new Set(list), new Set(markets))
  assert.deepEqual(new Set(SEARCH_REGIONS), new Set(markets))
  assert.ok(Object.keys(fallback).every(isSupportedNindex))
  assert.deepEqual(new Set(Object.keys(fallback).map(k => normalizeRegion(k.split("_")[0]))), new Set(markets))
  for (const code of [...markets, "thai"]) {
    assert.ok(region.isSupportSearchRegion(code))
    assert.ok(hosts.includes(getRegionDomain(code)))
    assert.equal(new URL(chatUrl(code, { domainOf: getRegionDomain })).hostname, getRegionDomain(code))
  }
  assert.equal(getRegionDomain("hk"), "biggo.hk")
  for (const code of removed) {
    assert.equal(region.isSupportSearchRegion(code), false)
    assert.equal(chatUrl(code, { domainOf: getRegionDomain }), "")
  }
  for (const host of ["biggo.co.in", "biggo.com.br", "biggo.mx", "biggo.com.au"]) {
    assert.ok(!hosts.includes(host) && !isBiggoHost(host))
  }
})

test("同步站台與商品規則只收支援的 nindex，泰國和香港共用網域仍可辨識", () => {
  const rows = Object.fromEntries([...removed, "hk", "thai"].map(r => [r + "_ec_shop", { domain: "shop.test" }]))
  const normalized = sync.normalizeSites(structuredClone(rows))
  assert.deepEqual(Object.keys(normalized), ["hk_ec_shop", "thai_ec_shop"])
  assert.deepEqual(normalized.hk_ec_shop.domain, ["shop.test"])
  assert.deepEqual(sync.buildDomainMap(rows).regionMap["shop.test"], { hk: "hk_ec_shop", thai: "thai_ec_shop" })
  const groups = Object.fromEntries(Object.entries(rows).map(([key, value]) => [key.split("_")[0], { [key]: value }]))
  assert.deepEqual(Object.keys(sync.transformECList(groups)), Object.keys(normalized))
  const union = getUnionMapFromList([["in_ec_a", "br_ec_b"], ["hk_ec_a", "mx_ec_b", "hk_ec_c"]])
  assert.deepEqual(Object.keys(union), ["hk_ec_a", "hk_ec_c"])
  assert.deepEqual(union.hk_ec_a, ["hk_ec_a", "hk_ec_c"])
  assert.deepEqual(getUnionMapFromList({}), {})
})

test("升級後舊快取不會恢復已移除的站台，共用網域優先選當地站", async () => {
  data.sites = data.ec_list = { in_ec_a: {}, hk_ec_a: {}, br_ec_a: {}, unknown: {} }
  data.domain_map = { "single.test": "mx_ec_a" }
  data.domain_region_map = { "shop.test": { br: "br_ec_a", hk: "hk_ec_a", thai: "thai_ec_a" } }
  assert.deepEqual(Object.keys(await sites.getSiteList()), ["hk_ec_a"])
  assert.deepEqual(Object.keys(await sites.getECList()), ["hk_ec_a"])
  assert.equal(await domain.getId("https://single.test/"), "")
  for (const [code, expected] of [["hk", "hk"], ["th", "thai"], ["thai", "thai"], ["br", "hk"]]) {
    data.region = code
    assert.equal(await domain.getId("https://shop.test/"), expected + "_ec_a")
  }
})

test("本機與帳號的舊市場設定回到自動，保留香港與其他偏好", async () => {
  data.config = { pageFeature: { region: "in", priceHistory: false } }
  assert.equal((await config.getConfig()).pageFeature.region, "auto")
  assert.equal(await region.getRegion(), "hk")
  await config.setConfigFromServer({ region: "br", price_history: false })
  assert.equal(data.config.pageFeature.region, "auto")
  assert.equal(data.config.pageFeature.priceHistory, false)
  data.region = "mx"
  assert.equal(await region.getRegion(), "")
  await config.setPageFeature({ region: "hk" })
  assert.equal(await region.getRegion(), "hk")
})

test("重新下載站台與聯合查詢規則時不會將移除的市場寫回快取", async t => {
  const rows = { hk_ec_a: { domain: "hk.test" }, in_ec_a: { domain: "in.test" } }
  const rules = {
    result: true,
    data: { hk: { hk_ec_a: {}, hk_ec_b: {} }, in: { in_ec_a: {} } },
    union: [["hk_ec_a", "hk_ec_b"], ["in_ec_a", "in_ec_b"]]
  }
  t.mock.method(globalThis, "fetch", async url => Response.json(url.includes("sites_v3.php") ? rows : rules))
  await sync.updateSites()
  await sync.updateECList()
  assert.deepEqual(Object.keys(data.sites), ["hk_ec_a"])
  assert.deepEqual(data.domain_map, { "hk.test": "hk_ec_a" })
  assert.deepEqual(Object.keys(data.ec_list), ["hk_ec_a", "hk_ec_b"])
  assert.deepEqual(data.union_list, [["hk_ec_a", "hk_ec_b"]])
})

test("跨國商品辨識略過舊快取的已移除市場，仍能辨識香港站", async () => {
  data.region = "tw"
  data.domain_map = { "local.test": "tw_ec_shop" }
  data.domain_region_map = { "shared.test": { tw: "tw_ec_shop" } }
  data.ec_list = {
    in_ec_shop: { ptn: "shared\\.example", query: "id" },
    hk_ec_shop: { ptn: "shared\\.example", query: "id" },
    au_ec_shop: { ptn: "au\\.example", query: "id" },
  }
  assert.equal(await domain.getId("https://shared.example/?id=123"), "hk_ec_shop")
  assert.equal(await domain.getId("https://au.example/?id=123"), "")
})
