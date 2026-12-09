import test from 'node:test'
import assert from 'node:assert/strict'
import {fetchComparePresets, refineRequest, refineUrl, searchUrl, searchQuery, searchRequest, searchPrices, searchTarget} from '../biggo/js/libs/comparePresets.js'

// 一鍵比價服務（extension-web 的 /api/llm/compare）。網址不是 localhost，不會碰到 chrome.cookies
const API = 'https://compare.example.test/api/llm/compare'
function withFetch(respond, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    return respond()
  }
  return run(calls).finally(() => { globalThis.fetch = original })
}
const jsonResponse = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

test('compare service: success passes the body through, requestId included', () =>
  withFetch(() => jsonResponse(200, { requestId: 'a1b2c3d4e5f60718', current: null, presets: [] }), async calls => {
    const data = await fetchComparePresets(API, { nindex: 'tw_ec_x', id: '1', lang: 'zh-TW', page: { title: 't' } })
    assert.equal(data.requestId, 'a1b2c3d4e5f60718')
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].init.credentials, 'include')
    assert.deepEqual(JSON.parse(calls[0].init.body), { nindex: 'tw_ec_x', id: '1', lang: 'zh-TW', page: { title: 't' } })
  }))

test('compare service: 401 asks for login and keeps the requestId', () =>
  withFetch(() => jsonResponse(401, { requestId: '00ff00ff00ff00ff', error: true, message: 'login required', current: null, presets: [] }), async () => {
    const data = await fetchComparePresets(API, {})
    assert.equal(data.error, true)
    assert.equal(data.login, true)
    assert.equal(data.status, 401)
    assert.equal(data.requestId, '00ff00ff00ff00ff')
  }))

test('compare service: 502 (nothing found) reports its status, not login', () =>
  withFetch(() => jsonResponse(502, { requestId: '1234567890abcdef', error: true, message: 'cannot identify product', current: null, presets: [] }), async () => {
    const data = await fetchComparePresets(API, {})
    assert.equal(data.error, true)
    assert.equal(data.login, false)
    assert.equal(data.status, 502)
    assert.equal(data.empty, true)
    assert.deepEqual(data.presets, [])
  }))

test('compare service: network failure and non-JSON bodies are errors without a requestId', async () => {
  await withFetch(() => { throw new Error('offline') }, async () => {
    const data = await fetchComparePresets(API, {})
    assert.equal(data.error, true)
    assert.equal('requestId' in data, false)
  })
  // 閘道、上游掛掉時的 502 不是服務的回應：算出錯（面板給重試），不是「找不到」
  await withFetch(() => new Response('<html>bad gateway</html>', { status: 502 }), async () => {
    const data = await fetchComparePresets(API, {})
    assert.equal(data.error, true)
    assert.equal(data.status, 502)
    assert.equal('requestId' in data, false)
    assert.equal('empty' in data, false)
  })
  await withFetch(() => new Response('upstream connect error or disconnect/reset before headers', { status: 502 }), async () => {
    const data = await fetchComparePresets(API, {})
    assert.equal('empty' in data, false)
  })
})

test('refine url hangs off the compare service', () => {
  assert.equal(refineUrl('https://x.test/api/llm/compare'), 'https://x.test/api/llm/compare/refine')
  assert.equal(refineUrl('https://x.test/api/llm/compare/'), 'https://x.test/api/llm/compare/refine')
})

test('refine request keeps only known fields and needs something to change', () => {
  const preset = { id: 'llm_device_only', label: '單機價', desc: '只比筆電本體', query: '"X1404VA" 16G 512G', minPrice: 20000, maxPrice: 25000, conditions: [{ id: 'spec', text: '16G / 512G' }], items: [{ id: 'x' }], extra: 'drop me' }
  assert.equal(refineRequest({ preset }), null, 'nothing removed and nothing typed')
  assert.equal(refineRequest({ preset: { ...preset, id: 'Bad Id' }, instruction: 'x' }), null)
  assert.equal(refineRequest({ instruction: 'x' }), null)

  const req = refineRequest({ requestId: 'a1b2c3d4e5f60718', preset, remove: ['price', 'price', 'Bad Id', 7], instruction: '  排除福利品  ' })
  assert.deepEqual(req, {
    requestId: 'a1b2c3d4e5f60718',
    preset: { id: 'llm_device_only', label: '單機價', desc: '只比筆電本體', query: '"X1404VA" 16G 512G', minPrice: 20000, maxPrice: 25000, conditions: [{ id: 'spec', text: '16G / 512G' }] },
    remove: ['price'],
    instruction: '排除福利品',
  })
})

test('refine request clips long input and drops bad request ids and prices', () => {
  const req = refineRequest({ requestId: 'not-hex', preset: { id: 'p', minPrice: -1, maxPrice: 'abc', conditions: [{ id: 'X', text: 'y' }, { id: 'ok', text: ' ' }] }, instruction: 'a'.repeat(300) })
  assert.equal('requestId' in req, false)
  assert.equal(req.instruction.length, 100)
  assert.equal(req.preset.minPrice, null)
  assert.equal(req.preset.maxPrice, null)
  assert.deepEqual(req.preset.conditions, [])
})

// 搜尋模式（popup 的搜尋框）：POST {COMPARE_API}/search
test('search: url is /search under the compare service', () => {
  assert.equal(searchUrl(API), `${API}/search`)
  assert.equal(searchUrl(`${API}/`), `${API}/search`)
})

test('search: keyword is trimmed, capped at 200 code points, and dots-only is dropped', () => {
  assert.equal(searchQuery('  iPhone 16  '), 'iPhone 16')
  assert.equal(searchQuery(''), '')
  assert.equal(searchQuery('   '), '')
  assert.equal(searchQuery('..'), '')
  assert.equal(searchQuery(42), '')
  // emoji 是兩個 UTF-16 單位，照 code point 截不會切成半個
  const long = '😀'.repeat(250)
  assert.equal(Array.from(searchQuery(long)).length, 200)
  assert.ok(!/[\ud800-\udbff]$/.test(searchQuery('a' + '😀'.repeat(250))))
})

test('search: the panel may only ask for the current keyword or one the AI searched on this page', () => {
  const asked = { query: 'airpods', region: 'tw' }
  const ai = new Set(['airpods pro 2'])
  // 沒帶 query：目前這次搜尋
  assert.deepEqual(searchTarget({ page: 1 }, asked, ai), asked)
  // AI 搜過的關鍵字（前後空白不算），地區不變
  assert.deepEqual(searchTarget({ page: 1, query: '  airpods pro 2 ' }, asked, ai), { query: 'airpods pro 2', region: 'tw' })
  assert.deepEqual(searchTarget({ page: 1, query: 'airpods' }, asked, ai), asked)
  // 沒搜過的、空的、不是字串的都不收
  for (const query of ['iphone', '', '..', 42, null]) assert.equal(searchTarget({ page: 1, query }, asked, ai), null, String(query))
  // 不是搜尋模式
  assert.equal(searchTarget({ page: 1, query: 'airpods pro 2' }, null, ai), null)
  assert.equal(searchTarget({ page: 1 }, null, ai), null)
})

test('search: the panel picks page, sort and prices; keyword and region come from the content script', () => {
  const asked = { query: 'airpods', region: 'tw' }
  assert.deepEqual(searchRequest({ page: 2, sort: 'price_asc', q: 'evil', region: 'us' }, asked),
    { q: 'airpods', region: 'tw', page: 2, sort: 'price_asc' })
  // 不認得的排序當成 relevance
  assert.equal(searchRequest({ page: 1, sort: 'newest' }, asked).sort, 'relevance')
  // 頁數要是 1–200 的整數（字串不行，服務會回 400）
  for (const page of [0, 201, 1.5, '2', null, undefined]) assert.equal(searchRequest({ page }, asked), null, String(page))
  // 沒有記下的搜尋（不是搜尋模式）
  assert.equal(searchRequest({ page: 1 }, null), null)
  assert.equal(searchRequest({ page: 1 }, { query: '', region: 'tw' }), null)
})

test('search: price range is positive, two decimals, swapped when reversed, max at least 1', () => {
  assert.deepEqual(searchPrices(100, 500), { minPrice: 100, maxPrice: 500 })
  assert.deepEqual(searchPrices(500, 100), { minPrice: 100, maxPrice: 500 })
  assert.deepEqual(searchPrices(19.999, 0), { minPrice: 20 })
  assert.deepEqual(searchPrices(0, 0.5), {})
  assert.deepEqual(searchPrices(-1, '300'), {})
  assert.deepEqual(searchPrices(NaN, Infinity), {})
  assert.deepEqual(searchRequest({ page: 1, minPrice: 900, maxPrice: 300 }, { query: 'x', region: 'tw' }),
    { q: 'x', region: 'tw', page: 1, sort: 'relevance', minPrice: 300, maxPrice: 900 })
})

test('search: 401 asks for login, empty is a normal 200', async () => {
  await withFetch(() => jsonResponse(401, { requestId: 'a1b2c3d4e5f60718', error: true, message: 'login required' }), async () => {
    const data = await fetchComparePresets(searchUrl(API), { q: 'x', region: 'tw', page: 1, sort: 'relevance' })
    assert.equal(data.error, true)
    assert.equal(data.login, true)
  })
  await withFetch(() => jsonResponse(200, { requestId: 'a1b2c3d4e5f60718', query: 'x', page: 1, hasMore: false, total: 0, items: [] }), async calls => {
    const data = await fetchComparePresets(searchUrl(API), { q: 'x', region: 'tw', page: 1, sort: 'relevance' })
    assert.deepEqual(data.items, [])
    assert.equal(data.error, undefined)
    assert.equal(calls[0].url, `${API}/search`)
    assert.equal(JSON.parse(calls[0].init.body).page, 1)
  })
})
