// The bearer stays in the background. The result page receives only a frame URL and completion signal.
const origin = 'https://' + process.env.PRICE_HISTORY_DOMAIN
const framePath = '/price_history/proof'
const tabs = new Map()

chrome.tabs.onRemoved.addListener(id => tabs.delete(id))

export async function prepare(force, sender) {
  const id = sender.tab?.id
  if(id == null) return null
  const state = tabs.get(id)
  if(!force && state?.grant && state.until > Date.now()) return null
  if(state?.nonce && state.until > Date.now()) return {url: state.url}
  if(!force) {
    try {
      const res = await fetch(origin + '/api/price_history/access', {credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(3000)})
      if(!res.ok || !(await res.json()).required) return null
    } catch {
      return null
    }
  }
  const nonce = crypto.randomUUID()
  const url = origin + framePath + '#' + nonce
  tabs.set(id, {nonce, url, until: Date.now() + 95000})
  return {url}
}

export async function exchange(message, sender) {
  const id = sender.tab?.id
  const state = tabs.get(id)
  const url = sender.url?.split('#')[0]
  const proof = message?.proof
  if(!state?.nonce || state.nonce !== message?.nonce || state.until <= Date.now() ||
      !sender.frameId || url !== origin + framePath ||
      typeof proof !== 'string' || proof.length > 32768) return false
  tabs.delete(id)
  try {
    const res = await fetch(origin + '/api/price_history/exchange', {method: 'POST', redirect: 'error',
      credentials: 'include', headers: {'Content-Type': 'application/json'}, body: proof, signal: AbortSignal.timeout(5000)})
    if(!res.ok) return false
    const {grant, ttl} = await res.json()
    if(!/^ph1\.[0-9a-f]{64}$/.test(grant) || !(ttl > 0)) return false
    tabs.set(id, {grant, until: Date.now() + ttl * 1000})
    return true
  } catch {
    return false
  }
}

export function headers(sender) {
  const state = tabs.get(sender.tab?.id)
  const headers = {'X-Price-Protocol': '1'}
  if(state?.grant && state.until > Date.now()) headers.Authorization = 'Bearer ' + state.grant
  return headers
}
