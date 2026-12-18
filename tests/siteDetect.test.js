import assert from "node:assert/strict"
import { before, after, test } from "node:test"
import { resolve } from "node:path"
import { createServer } from "vite"

let server, eclist, domain, reportEntry, cashbackSession, data, activeTab, createdTabs

// 跟正式 eclist 一樣的寫法（ptn 大多只寫網域，少數帶路徑；match 抓商品 ID），只留測試用得到的幾筆
const shopee = {match: ["product\\/(\\d+)\\/(\\d+)", "-?i\\.(\\d+\\.\\d+)"], template: ["%1.%2", "%1"]}
const amazon = {match: "\\/(dp|gp\\/product)\\/([0-9a-zA-Z\\-_]+)", template: "%2"}
const list = {
  tw_mall_shopeemall: {ptn: "shopee\\.tw", ...shopee},
  tw_bid_shopee: {ptn: "shopee\\.tw", ...shopee},
  tw_pec_nike: {ptn: "www\\.nike\\.com\\/tw\\/", match: "\\/t\\/[^/]+-(\\w+)\\/[A-Z0-9\\-]+"},
  thai_pec_nike: {ptn: "www\\.nike\\.com", match: "-([a-zA-Z0-9]+)\\/"},
  jp_pmall_yahoo: {ptn: "yahoo\\.co\\.jp", match: "co\\.jp\\/([0-9a-zA-Z_\\-]+)/([0-9\\-a-zA-Z_]+)\\.html", template: "%1_%2"},
  jp_pmall_amazon: {ptn: "www\\.amazon\\.co\\.jp", ...amazon},
  au_mall_amazon: {ptn: "www\\.amazon\\.com\\.au", ...amazon},
  us_mall_amazon: {ptn: "www\\.amazon\\.com", ...amazon},
  us_ec_apple: {ptn: "www\\.apple\\.com", match: "\\/product\\/([0-9a-zA-Z]+\\/A)"},
  sg_bid_shopeesg: {ptn: "shopee\\.sg", ...shopee},
  sg_mall_shopeemall: {ptn: "shopee\\.sg", ...shopee},
  biggo_tw: {ptn: "biggo\\.com\\.tw", match: "\\/s\\/(\\w+)"},
  tw_broken: {ptn: "(", match: "(\\d+)"},
}
const amazonJp = "https://www.amazon.co.jp/dp/B0DLWDJJQ8?th=1"

before(async () => {
  globalThis.chrome = {
    runtime: { getManifest: () => ({manifest_version: 3, version: "9.9.9"}), sendMessage: async () => {} },
    i18n: { getMessage: () => "zh_TW", getUILanguage: () => "zh-TW" },
    cookies: { get: (_, done) => done(null) },
    tabs: {
      query(_, done) { done(activeTab ? [activeTab] : []) },
      async create(tab) { createdTabs.push(tab) },
    },
    storage: { local: {
      get(keys, done) { done(Object.fromEntries(keys.map(k => [k, data[k]]))) },
      set(values, done) { Object.assign(data, values); done() },
      remove(keys, done) { for(const key of [].concat(keys)) delete data[key]; done?.() },
    } },
  }
  server = await createServer({
    configFile: false, envFile: false, server: { middlewareMode: true, watch: null, ws: false },
    resolve: { alias: {
      "@": resolve("biggo/js"), "@shared": resolve("biggo/js/core/shared"),
      "@background": resolve("biggo/js/libs"), "@core": resolve("biggo/js/core")
    } },
    define: {
      "process.env.ACCOUNT_DOMAIN": '"account.example"', "process.env.API_DOMAIN": '"extension.example"',
      "process.env.GA_API_SECRET": '""', "process.env.GA_MEASUREMENT_ID": '""', "process.env.BROWSER": '"chrome"',
    },
  })
  eclist = await server.ssrLoadModule("/biggo/js/core/shared/eclist.js")
  domain = await server.ssrLoadModule("/biggo/js/libs/domain.js")
  reportEntry = await server.ssrLoadModule("/biggo/js/libs/reportEntry.js")
  cashbackSession = await server.ssrLoadModule("/biggo/js/libs/cashbackSession.js")
})

after(async () => {
  for(const timer of Object.values(globalThis.globalQueueTimers || {})) clearTimeout(timer)
  await server?.close()
})

test("eclist: 用 ptn 認國外電商的商品頁，要對齊網域", () => {
  const find = (url, region = "tw") => eclist.getNindexFromECList(list, url, region)
  assert.equal(find(amazonJp), "jp_pmall_amazon")
  // www\.amazon\.com 也會比中 www.amazon.com.au 的前半段，但沒比到網域結尾，不算
  assert.equal(find("https://www.amazon.com.au/dp/B0ABC"), "au_mall_amazon")
  assert.equal(find("https://www.amazon.com/dp/B0ABC"), "us_mall_amazon")
  // 子網域可以，網域前面黏著別的字不行
  assert.equal(find("https://m.shopee.sg/product/1/2"), "sg_bid_shopeesg")
  assert.equal(find("https://notshopee.sg/product/1/2"), "")
  // 只看網域和路徑，query、hash 裡的網址不算
  assert.equal(find("https://example.com/redirect?u=https://www.amazon.co.jp/dp/B0DLWDJJQ8"), "")
  assert.equal(find("https://example.com/#www.amazon.co.jp/dp/B0DLWDJJQ8"), "")
  // ptn 只寫主網域的，要照 match 抓得到商品 ID 才算：新聞不算，購物的商品頁算
  assert.equal(find("https://news.yahoo.co.jp/articles/0123abcd"), "")
  assert.equal(find("https://store.shopping.yahoo.co.jp/shop/item-1.html"), "jp_pmall_yahoo")
  assert.equal(find("https://www.amazon.co.jp/"), "")
  // 帶路徑的 ptn 比只寫網域的精確（日本使用者，兩筆都是國外的）
  assert.equal(find("https://www.nike.com/tw/t/air-max-ABC123/DV1234-001", "jp"), "tw_pec_nike")
  assert.equal(find("https://www.nike.com/th/t/air-max-ABC123/DV1234-001", "jp"), "thai_pec_nike")
  // 一樣長照 eclist 的順序
  assert.equal(find("https://shopee.sg/x-i.1.2"), "sg_bid_shopeesg")
  // 使用者自己地區的不從這裡認（以 domain map 為準）
  assert.equal(find(amazonJp, "jp"), "")
  assert.equal(find("https://shopee.tw/product/1/2"), "")
  assert.equal(find("https://shopee.tw/product/1/2", "jp"), "tw_mall_shopeemall")
  // BigGo 自己的網站、壞掉的 ptn、不是網頁的網址都跳過
  assert.equal(find("https://biggo.com.tw/s/airpods"), "")
  assert.equal(find("ftp://www.amazon.co.jp/dp/B0DLWDJJQ8"), "")
  assert.equal(find("not a url"), "")
  assert.equal(eclist.getNindexFromECList(undefined, amazonJp, "tw"), "")
  // 認出來之後照原本的流程抓得到商品 ID
  assert.equal(eclist.getProductId(list, find(amazonJp), amazonJp), "B0DLWDJJQ8")
})

test("eclist: match 寫壞的那筆當成抓不到商品 ID，不丟例外", () => {
  // ptn 比較長的那筆先試；它的 match 編不起來，跳過換下一筆
  const broken = {
    jp_broken: {ptn: "www\\.amazon\\.co\\.jp\\/dp", match: "(", template: "%1"},
    jp_pmall_amazon: {ptn: "www\\.amazon\\.co\\.jp", ...amazon},
  }
  assert.equal(eclist.getNindexFromECList(broken, amazonJp, "tw"), "jp_pmall_amazon")
  assert.equal(eclist.getNindexFromECList({jp_broken: broken.jp_broken}, amazonJp, "tw"), "")
})

test("eclist: 使用者地區的頁面前綴取「網域＋第一層路徑」", () => {
  assert.deepEqual(eclist.getOwnLocalePrefixes([
    "www.nike.com/tw/",
    "www.apple.com/tw/store", // 登記的是 store，商品頁在 /tw/shop/，所以只取第一層
    "www.apple.com/", // 第一層是空的：整個網域
    "www.strawberrynet.com\\/en-th\\/", // 資料裡有把斜線寫成 \/ 的
    "www.klook.com/zh-TW/", // 一律小寫
    "shopee.tw", // 只寫網域的 domain map 本來就查得到，不算
    "",
    null,
  ]), ["www.nike.com/tw/", "www.apple.com/tw/", "www.apple.com/", "www.strawberrynet.com/en-th/", "www.klook.com/zh-tw/"])
  assert.deepEqual(eclist.getOwnLocalePrefixes(undefined), [])
})

test("eclist: 自己地區的頁面只用自己地區的規則，不被別區只寫網域的規則接走", () => {
  const nikeTw = "https://www.nike.com/tw/t/air-max-ABC123/DV1234-001"
  const prefixes = ["www.nike.com/tw/", "www.apple.com/tw/"]
  const find = (url, ownPrefixes = prefixes) => eclist.getNindexFromECList(list, url, "tw", ownPrefixes)
  // 以前：台灣使用者逛台灣 Nike，台灣的規則被跳過，被泰國只寫網域的規則接走
  assert.equal(find(nikeTw, []), "thai_pec_nike")
  assert.equal(find(nikeTw), "tw_pec_nike")
  // 前綴不分大小寫：/TW/ 也是台灣的頁面，不交給泰國的規則（台灣的 ptn 分大小寫比不中，所以是認不出）
  const nikeTwUpper = "https://www.nike.com/TW/t/air-max-ABC123/DV1234-001"
  assert.equal(find(nikeTwUpper, []), "thai_pec_nike")
  assert.equal(find(nikeTwUpper), "")
  // 網址沒有結尾斜線也算台灣的頁面
  assert.equal(find("https://www.nike.com/tw", ["www.nike.com/tw/"]), "")
  assert.equal(eclist.getNindexFromECList({th: {ptn: "www\\.nike\\.com", match: "(tw)"}}, "https://www.nike.com/tw", "tw", ["www.nike.com/tw/"]), "")
  // 自己地區的頁面，自己地區的規則抓不到商品 ID 就是認不出，不退給別區
  assert.equal(find("https://www.nike.com/tw/w/mens-shoes-nik1zy7ok/", []), "thai_pec_nike")
  assert.equal(find("https://www.nike.com/tw/w/mens-shoes-nik1zy7ok/"), "")
  // 自己地區沒有這家的規則（台灣 Apple）：認不出，不被認成美國 Apple
  assert.equal(find("https://www.apple.com/tw/shop/product/MXNK3TA/A", []), "us_ec_apple")
  assert.equal(find("https://www.apple.com/tw/shop/product/MXNK3TA/A"), "")
  // 同一個網站別區的頁面照舊認國外的
  assert.equal(find("https://www.nike.com/th/t/air-max-ABC123/DV1234-001"), "thai_pec_nike")
  assert.equal(find("https://www.apple.com/us/shop/product/MXNK3TA/A"), "us_ec_apple")
  // 前綴只對齊整段路徑：/tw 不比中 /twx
  assert.equal(find("https://www.nike.com/twx/t/air-max-ABC123/DV1234-001"), "thai_pec_nike")
  // 其他網域不受影響
  assert.equal(find(amazonJp), "jp_pmall_amazon")
})

test("getId: domain map 沒有的國外電商改用 eclist 認", async () => {
  // 台灣使用者：sites_v3 只回台灣的網站，domain map 裡沒有日本 Amazon
  data = {
    region: "tw",
    domain_map: {"shopee.tw": "tw_bid_shopee"},
    domain_region_map: {"www.nike.com": {tw: "tw_pec_nike"}},
    ec_list: list,
  }
  assert.equal(await domain.getId(amazonJp), "jp_pmall_amazon")
  // domain map 有的照舊用 domain map（不會被 eclist 的順序蓋掉）
  assert.equal(await domain.getId("https://shopee.tw/product/1/2"), "tw_bid_shopee")
  assert.equal(await domain.getId("https://www.nike.com/th/t/air-max-ABC123/DV1234-001"), "tw_pec_nike")
  // 兩邊都認不得的一般網站、國外電商的非商品頁
  assert.equal(await domain.getId("https://example.com/dp/B0DLWDJJQ8"), "")
  assert.equal(await domain.getId("https://news.yahoo.co.jp/articles/0123abcd"), "")
  // 日本使用者的 domain map 沒有的日本網站，不從 eclist 補
  data.region = "jp"
  assert.equal(await domain.getId(amazonJp), "")
  // 泰國的地區代碼是 th，nindex 是 thai
  data.region = "th"
  assert.equal(await domain.getId("https://www.nike.com/th/t/air-max-ABC123/DV1234-001"), "tw_pec_nike")
  data.domain_region_map = {}
  assert.equal(await domain.getId("https://www.nike.com/th/t/air-max-ABC123/DV1234-001"), "")
  assert.equal(await domain.getId("https://www.nike.com/tw/t/air-max-ABC123/DV1234-001"), "tw_pec_nike")
  // eclist 還沒同步下來時就只看 domain map
  data.region = "tw"
  delete data.ec_list
  assert.equal(await domain.getId(amazonJp), "")
})

test("getId: 使用者地區登記成帶路徑網域的網站，自己地區的頁面不被認成別區", async () => {
  const nikeTw = "https://www.nike.com/tw/t/air-max-ABC123/DV1234-001"
  const nikeTh = "https://www.nike.com/th/t/air-max-ABC123/DV1234-001"
  // sites_v3 回的台灣清單把 Nike、Apple 登記成帶路徑網域，hostname 查不到
  data = {
    region: "tw",
    domain_map: {"shopee.tw": "tw_bid_shopee", "www.nike.com/tw/": "tw_pec_nike", "www.apple.com/tw/store": "tw_pec_apple"},
    domain_region_map: {"www.momoshop.com.tw": {tw: "tw_pec_momoshop"}},
    ec_list: list,
  }
  assert.equal(await domain.getId(nikeTw), "tw_pec_nike")
  assert.equal(await domain.getId("https://www.apple.com/tw/shop/product/MXNK3TA/A"), "")
  // 別區的頁面、其他國外電商照舊
  assert.equal(await domain.getId(nikeTh), "thai_pec_nike")
  assert.equal(await domain.getId(amazonJp), "jp_pmall_amazon")

  // 只看使用者地區的網域：storage 空的時候用打包的全地區清單，別區的帶路徑網域（www.nike.com/th）不能拿來限制
  data.domain_map = {"www.nike.com/th/": "thai_pec_nike", "www.nike.com/tw/": "tw_pec_nike"}
  assert.equal(await domain.getId(nikeTh), "thai_pec_nike")
  assert.equal(await domain.getId(nikeTw), "tw_pec_nike")
  // 泰國使用者（地區代碼 th）：泰國的頁面只用泰國的規則，台灣的頁面照舊認台灣的
  data.region = "th"
  assert.equal(await domain.getId(nikeTh), "thai_pec_nike")
  assert.equal(await domain.getId(nikeTw), "tw_pec_nike")
  // regionMap 裡使用者地區的帶路徑網域也算
  data.region = "tw"
  data.domain_map = {"shopee.tw": "tw_bid_shopee"}
  data.domain_region_map = {"www.nike.com/tw/": {tw: "tw_pec_nike", hk: "hk_ec_nike"}}
  assert.equal(await domain.getId(nikeTw), "tw_pec_nike")
})

test("回報問題：popup 送來的（沒有來源分頁）照目前分頁的網址查賣場", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("no network in tests") })
  data = {region: "tw", domain_map: {"24h.pchome.com.tw": "tw_ec_pchome24h"}, domain_region_map: {}, ec_list: list}
  // 剛開的表單分頁網址上的 ctx 就是這次記下的情境
  const lastContext = () => data.report_contexts[new URL(createdTabs.at(-1).url).searchParams.get("ctx")].data
  createdTabs = []

  // popup 首頁 header、帳號頁的「回報問題」：popup 不是分頁，改用目前在看的分頁
  activeTab = {id: 7, windowId: 3, url: "https://24h.pchome.com.tw/prod/DYAQ9D-A900G7IOX"}
  await reportEntry.openReport({feature: "popup"})
  assert.equal(lastContext().nindex, "tw_ec_pchome24h")
  assert.equal(lastContext().page_url, "https://24h.pchome.com.tw/prod/DYAQ9D-A900G7IOX")
  assert.match(createdTabs.at(-1).url, /^https:\/\/extension\.example\/report\?feature=popup&ctx=[0-9a-f]{32}$/)
  assert.equal(createdTabs.at(-1).windowId, 3)

  // 國外電商的商品頁一樣查得到
  activeTab = {id: 8, windowId: 3, url: amazonJp}
  await reportEntry.openReport({feature: "popup"})
  assert.equal(lastContext().nindex, "jp_pmall_amazon")

  // 跟 popup 拿到的賣場一樣再分一次：momo 不是 /TP/ 的頁面是 momo 購物網本身
  data.domain_map["www.momoshop.com.tw"] = "tw_bid_momostoreplus"
  activeTab = {id: 10, windowId: 3, url: "https://www.momoshop.com.tw/goods/GoodsDetail.jsp?i_code=123"}
  await reportEntry.openReport({feature: "popup"})
  assert.equal(lastContext().nindex, "tw_pec_momoshop")
  activeTab = {id: 11, windowId: 3, url: "https://www.momoshop.com.tw/TP/TP0001/goodsDetail/TP00010001"}
  await reportEntry.openReport({feature: "popup"})
  assert.equal(lastContext().nindex, "tw_bid_momostoreplus")

  // 頁面自己帶了 nindex 就照它的；認不得的網站是空的
  activeTab = {id: 9, windowId: 3, url: "https://example.com/"}
  await reportEntry.openReport({feature: "popup"})
  assert.equal(lastContext().nindex, "")
  await reportEntry.openReport({feature: "popup", nindex: "tw_bid_shopee"})
  assert.equal(lastContext().nindex, "tw_bid_shopee")

  // 從分頁裡送來的（價格歷史面板等）不另外查，照舊只用頁面帶的
  await reportEntry.openReport({feature: "price_history"}, {id: 7, windowId: 3, url: "https://24h.pchome.com.tw/prod/DYAQ9D-A900G7IOX"})
  assert.equal(lastContext().nindex, "")
  activeTab = null
})

test("返現：從導購連結進國外電商，同一個網域上認不出賣場的頁面不算離站", async () => {
  // sites 給空的：沒有的話記 GA 前查返現會去連網同步賣場清單
  data = {region: "tw", domain_map: {"24h.pchome.com.tw": "tw_ec_pchome24h"}, domain_region_map: {}, ec_list: list, sites: {}}
  const nav = (tabId, url) => ({url, tabId, frameId: 0, parentFrameId: -1})
  const viaBigGo = url => `https://extension.example/r/?purl=${encodeURIComponent(url)}`

  // 日本 Amazon（eclist 認的，只認得商品頁）：購物車還在這家店，換到別的網站才取消
  await cashbackSession.listenBigGoR(nav(21, viaBigGo(amazonJp)))
  await cashbackSession.landingSite(nav(21, amazonJp))
  assert.equal(await cashbackSession.isLanded(21), true)
  await cashbackSession.listenOtherSite(nav(21, "https://www.amazon.co.jp/gp/cart/view.html"))
  assert.equal(await cashbackSession.isInSession(21), true)
  await cashbackSession.listenOtherSite(nav(21, "https://www.google.com/"))
  assert.equal(await cashbackSession.isInSession(21), false)

  // 國內的照舊：同一家店的其他頁留著，別的網站取消
  const pchome = "https://24h.pchome.com.tw/prod/DYAQ9D-A900G7IOX"
  await cashbackSession.listenBigGoR(nav(22, viaBigGo(pchome)))
  await cashbackSession.landingSite(nav(22, pchome))
  await cashbackSession.listenOtherSite(nav(22, "https://24h.pchome.com.tw/cart"))
  assert.equal(await cashbackSession.isInSession(22), true)
  await cashbackSession.listenOtherSite(nav(22, "https://example.com/"))
  assert.equal(await cashbackSession.isInSession(22), false)
})
