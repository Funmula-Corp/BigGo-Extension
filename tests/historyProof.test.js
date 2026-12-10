import assert from 'node:assert/strict'
import {test} from 'node:test'
process.env.PRICE_HISTORY_DOMAIN = 'extension.example'
let removed
globalThis.chrome = {tabs: {onRemoved: {addListener(fn) { removed = fn }}}}
const {prepare, exchange, headers} = await import('../biggo/js/libs/historyProof.js')

test('the result tab receives a frame URL; only its own proof frame may redeem; the background attaches the grant', async t => {
  const sender = {tab: {id: 9}, frameId: 0}
  const grant = 'ph1.' + 'a'.repeat(64)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({url, options})
    return Response.json(url.endsWith('/access') ? {required: true} : {grant, ttl: 90})
  })
  const {url} = await prepare(false, sender)
  const nonce = new URL(url).hash.slice(1)
  const msg = {nonce, proof: '{"test":1}'}
  const frame = {...sender, frameId: 3, url: url.split('#')[0]}
  assert.equal(await exchange(msg, {...frame, tab: {id: 8}}), false)
  assert.equal(await exchange(msg, {...frame, url: 'https://seller.example/'}), false)
  assert.equal(await exchange({...msg, nonce: 'wrong'}, frame), false)
  assert.equal(calls.length, 1)
  assert.equal(await exchange(msg, frame), true)
  assert.equal(await exchange(msg, frame), false)
  assert.equal(await prepare(false, sender), null)
  assert.equal(headers(sender).Authorization, 'Bearer ' + grant)
  assert.equal(headers({tab: {id: 8}}).Authorization, undefined)
  assert.equal(calls[1].options.body, msg.proof)
  removed(9)
  assert.equal(headers(sender).Authorization, undefined)
})
