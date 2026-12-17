// 先準備停用 GA 的 Chrome 測試包，解壓後執行 node tests/compareNavigation.browser.cjs <解壓目錄>。
// 需安裝 Playwright 與完整 Chromium。只用臨時瀏覽器資料，商品頁和 API 全部由本機模擬。
const { chromium } = require("playwright")
const assert = require("node:assert/strict")
const { resolve } = require("node:path")
const { setTimeout: delay } = require("node:timers/promises")

async function setup() {
  const nindex = "hk_ec_watsons"
  const host = "shop.example.test"
  await chrome.storage.local.set({
    region: "hk", login_status: true, sites: { [nindex]: { domain: [host], item: { name: "Shop" } } },
    domain_map: { [host]: nindex }, domain_region_map: { "other.test": { hk: nindex } },
    union_list: [], ec_list_update_at: Date.now(), ec_list: { [nindex]: { query: "id", ptn: "shop\\.example\\.test" } },
    config: { pageFeature: { priceHistory: true, moreLikeThis: false, imageSearchPage: false, blockSetting: false },
      dragPriceHistory: { position: 32, default: "def-full" } },
  })
  const real = globalThis.fetch
  globalThis.streams = []
  globalThis.release = {}
  globalThis.fetch = async (url, options = {}) => {
    const u = new URL(url)
    if (u.protocol === "chrome-extension:") return real(url, options)
    const oid = u.searchParams.get("oid")
    // 精確控制回覆順序，不依賴網路速度。
    if ((oid === "101" && u.pathname.endsWith("/get_product.php")) ||
        (oid === "303" && u.searchParams.get("method") === "get_model_id")) {
      await new Promise(resolve => { globalThis.release[oid] = resolve })
    }
    if (u.pathname.endsWith("/get_product.php")) return Response.json({ result: true })
    if (u.pathname.endsWith("/compare")) {
      globalThis.fallback = "pending"
      return new Promise((_, reject) => {
        options.signal.addEventListener("abort", () => {
          globalThis.fallback = "aborted"
          reject(new DOMException("aborted", "AbortError"))
        }, { once: true })
      })
    }
    if (!u.pathname.endsWith("/compare/stream")) return Response.json({})
    const { id } = JSON.parse(options.body)
    if (id === "707") return new Response(null, { status: 404 })
    const first = !globalThis.streams.includes(id)
    globalThis.streams.push(id)
    const current = { price: 300, symbol: "$", title: "目前商品" + id }
    const item = { id: "1", title: "比價商品" + id, nindex, price: 250, symbol: "$", url: "https://example.test/item", store: { name: "商家" } }
    const ready = { id: "first", label: "第一組", items: [item] }
    const next = { id: "second", label: "第二組", items: [{ ...item, id: "2" }] }
    const partial = first && ["505", "606"].includes(id)
    const event = { type: partial ? "presets" : "done", current, presets: [ready, next], pending: partial ? ["second"] : [] }
    return new Response("data: " + JSON.stringify(event) + "\n\n", { headers: { "Content-Type": "text/event-stream" } })
  }
}

async function run(context) {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker", { timeout: 8000 })
  await context.route(/^https?:/, route => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>商品頁</title><body>測試</body>" }))
  await delay(500)
  await worker.evaluate(setup)
  const page = await context.newPage()
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  page.setDefaultTimeout(5000)
  const button = page.locator("#_biggo_drag_iframe-wrap button")
  const alert = page.locator(".main-head [role=alert]")
  const push = id => page.evaluate(id => history.pushState({}, "", "?id=" + id), id)
  const panel = async id => {
    await page.locator('#_biggo_drag_iframe[src*="&id=' + id + '&"]').waitFor()
    await button.waitFor()
    assert.equal(await button.count(), 1)
  }
  const waitWorker = async (check, value) => {
    for (let i = 0; i < 100; i++) {
      if (await worker.evaluate(check, value)) return
      await delay(50)
    }
    assert.fail("背景程式未進入預期狀態 " + value)
  }
  const waitPending = id => waitWorker(id => !!globalThis.release[id], id)
  const release = async id => {
    await worker.evaluate(id => globalThis.release[id](), id)
    await delay(250)
  }
  const results = id => page.getByText("比價商品" + id, { exact: true }).waitFor()
  const reopen = async () => {
    // 開比價面板時把手會收起來，再次滑到把手上才能按比價。
    await page.locator("#_biggo_diff_wrap").hover()
    await button.click()
  }
  const close = async () => {
    await page.keyboard.press("Escape")
    await page.locator(".panel").waitFor({ state: "hidden" })
  }
  await page.goto("https://shop.example.test/?id=101")
  await page.waitForFunction(() => window.__biggo_set_history_listener_flag)
  await waitPending("101")
  await push("202")
  await panel("202")
  await release("101")
  await button.click()
  await results("202")
  assert.deepEqual(await worker.evaluate(() => globalThis.streams), ["202"])
  await close()
  console.log("✓ 舊商品最後才回覆，仍比對新商品")

  await page.evaluate(() => history.back())
  await panel("101")
  await page.evaluate(() => {
    window.popCount = 0
    window.onpopstate = () => window.popCount++
    history.forward()
  })
  await panel("202")
  assert.equal(await page.evaluate(() => window.popCount), 1)
  assert.deepEqual(errors, [])
  console.log("✓ 未設定及另設 onpopstate 時，上一頁與下一頁都正常")

  await push("303")
  await waitPending("303")
  await push("404")
  await panel("404")
  await release("303")
  await panel("404")
  assert.equal(await page.locator("#_biggo_float_ph_wrap").count(), 1)
  await button.click()
  await results("404")
  await close()
  console.log("✓ 舊規格查詢不會重建把手")

  for (const id of ["505", "606"]) {
    await push(id)
    await panel(id)
    await button.click()
    await results(id)
    await alert.waitFor()
    assert.equal(await page.getByRole("tab").count(), 1)
    if (id === "505") {
      await alert.getByRole("button").click()
    } else {
      await close()
      await reopen()
    }
    await page.getByRole("tab", { name: /第二組/ }).waitFor()
    assert.equal(await alert.count(), 0)
    await close()
    await reopen()
    await results(id)
    assert.equal(await worker.evaluate(id => globalThis.streams.filter(x => x === id).length, id), 2)
    await close()
  }
  assert.deepEqual(errors, [])
  console.log("✓ 中斷可重試、重開自動重查，完整結果可重用")

  await push("707")
  await panel("707")
  await button.click()
  await waitWorker(state => globalThis.fallback === state, "pending")
  await page.close()
  await waitWorker(state => globalThis.fallback === state, "aborted")
  console.log("✓ 串流回 404 後關閉分頁，備援請求也會取消")
}

async function main() {
  assert.ok(process.argv[2], "請指定解壓後的測試包目錄")
  const dir = resolve(process.argv[2])
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium", headless: true,
    args: ["--disable-extensions-except=" + dir, "--load-extension=" + dir, "--host-resolver-rules=MAP * ~NOTFOUND", "--no-proxy-server"],
  })
  try {
    console.log("Chromium", context.browser().version())
    await run(context)
  } finally {
    await context.close()
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
