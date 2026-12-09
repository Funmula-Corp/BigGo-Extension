import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chatRequest, chatUrl, chatRegion, chatBodyRegion, createSseParser, itemKey, MAX_MESSAGE } from '../biggo/js/libs/compareChat.js'
import { parseMarkdown, parseInline, parseItemHref } from '../biggo/js/frontend/svelte/compare/chatMarkdown.js'

const product = { nindex: 'tw_ec_pchome24h', id: 'DMAX00-A900J52LH' }
const page = { title: 'ASUS Vivobook 14', url: 'https://24h.pchome.com.tw/prod/DMAX00-A900J52LH' }

test('chat request takes product and page from the content script, not the panel', () => {
  const body = chatRequest({
    message: '  這幾家哪一家最划算？ ',
    session_id: 'dd88cfb9-9828-4f68-b367-855f9fe3b5d9',
    context: {
      request_id: 'a1b2c3d4e5f60718',
      current: { nindex: 'evil', id: 'evil', title: 'ASUS Vivobook 14 X1404VA', price: 23999, symbol: '$', model: 'X1404VA', spec: '' },
      preset: {
        id: 'llm_bare', label: '單機價', query: '"X1404VA"', min_price: 20000, max_price: undefined,
        conditions: [{ id: 'spec', text: '16G / 512G' }, { id: 'Bad Id', text: 'x' }],
        items: [
          { nindex: 'tw_ec_momo', id: 1, title: 'x' },
          { nindex: 'tw_ec_momo', id: '123', title: 'ASUS X1404VA', price: '24,388', symbol: '$', store: { name: 'momo購物網', image: 'https://x' }, match: 'same', url: 'https://r', cashback: { rate_desc: '回饋 2%' } },
          { nindex: 'Bad Nindex', id: '1', title: 'y' },
        ],
      },
    },
  }, { product, page })

  assert.deepEqual(body, {
    message: '這幾家哪一家最划算？',
    session_id: 'dd88cfb9-9828-4f68-b367-855f9fe3b5d9',
    context: {
      request_id: 'a1b2c3d4e5f60718',
      page: { title: 'ASUS Vivobook 14', url: 'https://24h.pchome.com.tw/prod/DMAX00-A900J52LH' },
      current: { nindex: 'tw_ec_pchome24h', id: 'DMAX00-A900J52LH', title: 'ASUS Vivobook 14 X1404VA', price: 23999, symbol: '$', model: 'X1404VA' },
      preset: {
        id: 'llm_bare', label: '單機價', query: '"X1404VA"', min_price: 20000,
        conditions: [{ id: 'spec', text: '16G / 512G' }],
        items: [{ nindex: 'tw_ec_momo', id: '123', title: 'ASUS X1404VA', price: 24388, symbol: '$', store: { name: 'momo購物網' }, match: 'same', cashback: { rate_desc: '回饋 2%' } }],
      },
    },
  })
})

test('chat request needs a message and drops bad ids', () => {
  assert.equal(chatRequest({ message: '   ' }, { product, page }), null)
  assert.equal(chatRequest({ message: 'hi' }, { product: null, page }), null)
  const body = chatRequest({ message: 'x'.repeat(5000), session_id: 'no spaces!', context: { request_id: 'zz', preset: { id: 'Bad' } } }, { product, page })
  assert.equal(body.message.length, MAX_MESSAGE)
  assert.equal('session_id' in body, false)
  assert.equal('request_id' in body.context, false)
  assert.equal('preset' in body.context, false)
})

test('chat request sends at most 20 items', () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ nindex: 'tw_ec_momo', id: String(i), title: `item ${i}` }))
  const body = chatRequest({ message: 'hi', context: { preset: { id: 'p', items } } }, { product, page })
  assert.equal(body.context.preset.items.length, 20)
})

test('sse parser handles chunks split mid-line and skips unknown events', () => {
  const events = []
  const parser = createSseParser(e => events.push(e))
  parser.push('data: {"type": "start", "session_id": "s1"}\n\ndata: {"type": "del')
  parser.push('ta", "content": "目前"}\r\n\n: keep-alive\nevent: x\ndata: {"type": "weird"}\ndata: not json\n')
  parser.push('data: {"type": "done", "session_id": "s1", "assistant_message_id": "m1"}')
  parser.end()
  assert.deepEqual(events.map(e => e.type), ['start', 'delta', 'done'])
  assert.equal(events[1].content, '目前')
})

test('item links round-trip through itemKey', () => {
  assert.deepEqual(parseItemHref(`item:${itemKey('tw_pec_shopee', 'a/b c')}`), { nindex: 'tw_pec_shopee', id: 'a/b c' })
  assert.equal(parseItemHref('item:Bad Nindex/1'), null)
  assert.equal(parseItemHref('item:tw_ec_momo/%E0%A4%A'), null)
  assert.equal(parseItemHref('https://evil.test/'), null)
})

test('nindexes with - and . (real site names) are kept', () => {
  const names = ['tw_pec_rakuraku-jp', 'tw_bid_seller.pcstore', 'thai_pec_se-ed']
  const items = names.map((nindex, i) => ({ nindex, id: String(i), title: `item ${i}` }))
  const body = chatRequest({ message: 'hi', context: { preset: { id: 'p', items } } }, { product, page })
  assert.deepEqual(body.context.preset.items.map(item => item.nindex), names)
  for (const nindex of names) {
    assert.deepEqual(parseItemHref(`item:${itemKey(nindex, 'a1')}`), { nindex, id: 'a1' }, nindex)
  }
  for (const nindex of ['evil', 'tw_ec', 'TW_ec_momo', 'tw_ec_mo mo', 'tw_ec_']) {
    assert.equal(parseItemHref(`item:${nindex}/1`), null, nindex)
  }
})

test('item links with parentheses in the id', () => {
  // encodeURIComponent 不編括號：itemKey 自己編，連結才不會在 ) 斷掉
  assert.equal(itemKey('tw_ec_momo', 'a(b)'), 'tw_ec_momo/a%28b%29')
  assert.deepEqual(parseInline(`[x](item:${itemKey('tw_ec_momo', 'a(b)')})`), [{ type: 'item', text: 'x', nindex: 'tw_ec_momo', id: 'a(b)' }])
  // AI 沒編碼、直接照寫的成對括號也認得，不會多出一個 )
  assert.deepEqual(parseInline('[x](item:tw_ec_momo/a(b)) 後面'), [
    { type: 'item', text: 'x', nindex: 'tw_ec_momo', id: 'a(b)' },
    { type: 'text', text: ' 後面' },
  ])
})

test('markdown keeps item links and BigGo links, drops other links to text', () => {
  const nodes = parseInline('momo 的 [ASUS X1404VA](item:tw_ec_momo/1) 比 **PChome 貴 [看](https://evil.test/x)**，[BigGo](https://biggo.com.tw/s/?q=x) [r](https://extension.biggo.com/r/?i=1)')
  assert.deepEqual(nodes, [
    { type: 'text', text: 'momo 的 ' },
    { type: 'item', text: 'ASUS X1404VA', nindex: 'tw_ec_momo', id: '1' },
    { type: 'text', text: ' 比 ' },
    { type: 'strong', children: [{ type: 'text', text: 'PChome 貴 ' }, { type: 'text', text: '看' }] },
    { type: 'text', text: '，' },
    { type: 'url', text: 'BigGo', href: 'https://biggo.com.tw/s/?q=x' },
    { type: 'text', text: ' ' },
    { type: 'url', text: 'r', href: 'https://extension.biggo.com/r/?i=1' },
  ])
  assert.ok(parseInline('[x](javascript:alert(1))').every(n => n.type === 'text'))
  assert.ok(parseInline('[x](http://biggo.com.tw/)').every(n => n.type === 'text'), 'http is not allowed')
  assert.ok(parseInline('[x](https://biggo.com.tw.evil.test/)').every(n => n.type === 'text'))
})

test('markdown links to every regional BigGo site are clickable, look-alikes are not', () => {
  for (const host of ['biggo.jp', 'biggo.co.th', 'biggo.sg', 'biggo.hk', 'biggo.id', 'my.biggo.com', 'ph.biggo.com', 'vn.biggo.com', 'biggo.com']) {
    assert.equal(parseInline(`[x](https://${host}/s/?q=1)`)[0].type, 'url', host)
  }
  for (const host of ['biggo.xyz', 'notbiggo.jp', 'biggo.jp.evil.test', 'evil-biggo.com']) {
    assert.equal(parseInline(`[x](https://${host}/)`)[0].type, 'text', host)
  }
})

test('markdown blocks: paragraphs, lists, headings, unfinished bold stays text', () => {
  const blocks = parseMarkdown('# 結論\n第一行\n第二行\n\n- 一\n- **二\n1. 甲\n2) 乙\n\n結尾')
  assert.deepEqual(blocks.map(b => b.type), ['p', 'p', 'ul', 'ol', 'p'])
  assert.deepEqual(blocks[0].lines, [[{ type: 'strong', children: [{ type: 'text', text: '結論' }] }]])
  assert.equal(blocks[1].lines.length, 2)
  assert.deepEqual(blocks[2].items[1], [{ type: 'text', text: '**二' }])
  assert.equal(blocks[3].items.length, 2)
  assert.equal(blocks[3].start, 1)
  assert.equal(blocks[2].start, undefined)
})

test('markdown numbered lists split by blank lines or sub-items keep their numbers', () => {
  const spaced = parseMarkdown('1. momo\n\n2. PChome\n\n3. 蝦皮')
  assert.deepEqual(spaced.map(b => [b.type, b.start]), [['ol', 1], ['ol', 2], ['ol', 3]])
  const nested = parseMarkdown('1. momo\n   - 含運\n2. PChome')
  assert.deepEqual(nested.map(b => [b.type, b.start]), [['ol', 1], ['ul', undefined], ['ol', 2]])
  assert.deepEqual(nested[2].items[0], [{ type: 'text', text: 'PChome' }])
})

test('chat url goes to the product region\'s BigGo site, or the fixed HAWK_API', () => {
  const domains = { tw: 'biggo.com.tw', th: 'biggo.co.th', vn: 'vn.biggo.com', my: 'my.biggo.com', au: 'biggo.com.au' }
  const options = { domainOf: r => domains[r] || 'biggo.com.tw' }
  assert.equal(chatUrl('tw', options), 'https://biggo.com.tw/api/v1/spa/agent/ext/message')
  assert.equal(chatUrl('thai', options), 'https://biggo.co.th/api/v1/spa/agent/ext/message')
  assert.equal(chatUrl('vn', options), 'https://vn.biggo.com/api/v1/spa/agent/ext/message')
  assert.equal(chatUrl('my', options), 'https://my.biggo.com/api/v1/spa/agent/ext/message')
  assert.equal(chatUrl('au', options), '', 'site redirects to biggo.com: no assistant')
  assert.equal(chatUrl('kr', options), '', 'unknown region: no assistant, not the default domain')
  assert.equal(chatUrl(undefined, options), '')
  assert.equal(chatUrl('jp', { domainOf: () => 'evil.test' }), '')
  assert.equal(chatUrl('jp', { domainOf: () => 'biggo.xyz' }), '', 'only the BigGo sites in the region table')
  assert.equal(chatUrl('kr', { ...options, fixed: 'https://dev.test/x' }), 'https://dev.test/x')
})

test('chat region: unknown nindex is no region, not us', () => {
  assert.equal(chatRegion('tw_pec_momoshop'), 'tw')
  assert.equal(chatRegion('thai_pec_lazada'), 'thai')
  assert.equal(chatRegion('us_pec_amazon'), 'us')
  // getNindexRegion 會把這些當成 us，AI 助理不能跟著打去美國站
  for (const nindex of ['weird', '', 'x_tw_pec_momo', undefined, null, 'TW_pec_momo']) {
    assert.equal(chatRegion(nindex), '', String(nindex))
  }
  const options = { domainOf: r => ({ tw: 'biggo.com.tw', us: 'biggo.com' })[r] || 'biggo.com.tw' }
  assert.equal(chatUrl(chatRegion('weird'), options), '')
  assert.equal(chatUrl(chatRegion('us_pec_amazon'), options), 'https://biggo.com/api/v1/spa/agent/ext/message')
})

test('search mode: context carries the search, not the page, product or preset', () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ nindex: 'tw_pmall_momoshop', id: String(i), title: `商品 ${i}`, price: 100 + i, symbol: '$' }))
  const body = chatRequest({
    message: ' 哪個最划算 ',
    session_id: 'abcdef12-3456',
    context: {
      request_id: 'a1b2c3d4e5f60718',
      current: { title: '不該出現' },
      preset: { id: 'single', label: '不該出現', items },
      search: { query: 'evil', region: 'us', sort: 'price_asc', min_price: 100, max_price: 0, total: 1234, items },
    },
  }, { search: { query: 'airpods', region: 'tw' } })
  assert.equal(body.message, '哪個最划算')
  assert.equal(body.session_id, 'abcdef12-3456')
  assert.equal(body.context.request_id, 'a1b2c3d4e5f60718')
  assert.equal(body.context.current, undefined)
  assert.equal(body.context.preset, undefined)
  assert.equal(body.context.page, undefined)
  const s = body.context.search
  // 關鍵字和地區用內容腳本的，不用面板送的
  assert.equal(s.query, 'airpods')
  assert.equal(s.region, 'tw')
  assert.equal(s.sort, 'price_asc')
  assert.equal(s.min_price, 100)
  assert.equal(s.max_price, undefined)
  assert.equal(s.total, 1234)
  assert.equal(s.items.length, 20)
  assert.equal(chatBodyRegion(body), 'tw')
})

test('search mode: bad sort and total are dropped; no search and no product is null', () => {
  const body = chatRequest({ message: 'hi', context: { search: { sort: 'newest', total: -1 } } }, { search: { query: 'x', region: 'jp' } })
  assert.deepEqual(body.context, { search: { query: 'x', region: 'jp' } })
  assert.equal(chatRequest({ message: 'hi' }, {}), null)
  assert.equal(chatRequest({ message: 'hi' }, { search: { query: '', region: 'tw' } }), null)
})

test('chat body region: product nindex first, then the search region', () => {
  assert.equal(chatBodyRegion({ context: { current: { nindex: 'thai_pec_lazada' } } }), 'thai')
  assert.equal(chatBodyRegion({ context: { search: { region: 'sg' } } }), 'sg')
  assert.equal(chatBodyRegion({ context: {} }), '')
  assert.equal(chatBodyRegion(null), '')
})

test('search chat request: keyword is cut at 200 characters like searchQuery, not 200 UTF-16 units', () => {
  const emoji = '😀'.repeat(150)
  assert.equal(chatRequest({ message: 'hi' }, { search: { query: emoji, region: 'tw' } }).context.search.query, emoji)
  const long = '字'.repeat(199) + '😀😀'
  assert.equal(chatRequest({ message: 'hi' }, { search: { query: long, region: 'tw' } }).context.search.query, '字'.repeat(199) + '😀')
})
