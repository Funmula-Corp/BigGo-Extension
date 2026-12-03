import test from 'node:test'
import assert from 'node:assert/strict'
import {mockPresetsFromMlt, fetchComparePresets, refineRequest, refineUrl} from '../biggo/js/libs/comparePresets.js'

const item = (id, price, extra = {}) => ({nindex: 'tw_pec_x', id, title: `item ${id}`, price, symbol: '$', url: `https://x.test/${id}`, store: {name: 'x'}, ...extra})

test('failed or missing response is an error, not an empty result', () => {
  for(const data of [null, undefined, {error: true}]) {
    assert.deepEqual(mockPresetsFromMlt(data), {error: true, current: null, presets: []})
  }
})

test('no similar products gives no presets', () => {
  assert.deepEqual(mockPresetsFromMlt({found: false, more: [], current: {price: 100}}), {current: {price: 100}, presets: []})
})

test('splits mlt results into presets and drops the empty ones', () => {
  const items = [
    item('a', 120),
    item('b', 80, {match: 'same'}),
    item('c', '1,000', {cashback: {rate_desc: '3%'}}),
    item('d', 50),
    item('e', 0),
  ]
  const {current, presets} = mockPresetsFromMlt({found: true, more: items, current: {price: 100, symbol: '$'}}, 'zh-TW')

  assert.deepEqual(current, {price: 100, symbol: '$'})
  assert.deepEqual(presets.map(p => p.id), ['same', 'cheaper', 'cashback', 'all'])
  assert.deepEqual(presets.find(p => p.id === 'same').items.map(i => i.id), ['b'])
  // 比目前便宜的由低到高；沒有價格的（0）不算便宜
  assert.deepEqual(presets.find(p => p.id === 'cheaper').items.map(i => i.id), ['d', 'b'])
  assert.deepEqual(presets.find(p => p.id === 'cashback').items.map(i => i.id), ['c'])
  assert.equal(presets.find(p => p.id === 'all').items.length, 5)
  assert.equal(presets[0].label, '可能是同款')
  for(const preset of presets) {
    assert.ok(preset.label && preset.desc)
  }
})

test('most relevant appears only when the backend split results into tiers', () => {
  const flat = mockPresetsFromMlt({found: true, more: [item('a', 10), item('b', 20)], current: null})
  assert.ok(!flat.presets.some(p => p.id === 'relevant'))

  const tiered = mockPresetsFromMlt({found: true, more: [item('a', 10, {tier: 1}), item('b', 20, {tier: 2})], current: null})
  assert.deepEqual(tiered.presets.find(p => p.id === 'relevant').items.map(i => i.id), ['a'])
})

test('labels fall back to English outside Chinese', () => {
  const {presets} = mockPresetsFromMlt({found: true, more: [item('a', 10)], current: null}, 'ja')
  assert.equal(presets[0].label, 'All results')
})

test('tier 2 items only count as cheaper when they are the same product', () => {
  const items = [item('a', 50, {tier: 2}), item('b', 60, {tier: 2, match: 'same'})]
  const {presets} = mockPresetsFromMlt({found: true, more: items, current: {price: 100}})
  assert.deepEqual(presets.find(p => p.id === 'cheaper').items.map(i => i.id), ['b'])
})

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
    assert.deepEqual(data.presets, [])
  }))

test('compare service: network failure and non-JSON bodies are errors without a requestId', async () => {
  await withFetch(() => { throw new Error('offline') }, async () => {
    const data = await fetchComparePresets(API, {})
    assert.equal(data.error, true)
    assert.equal('requestId' in data, false)
  })
  await withFetch(() => new Response('<html>bad gateway</html>', { status: 502 }), async () => {
    const data = await fetchComparePresets(API, {})
    assert.equal(data.error, true)
    assert.equal(data.status, 502)
    assert.equal('requestId' in data, false)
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
