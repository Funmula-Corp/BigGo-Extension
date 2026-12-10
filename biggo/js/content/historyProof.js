import { send } from './messenger'

let pending
function runFrame(url) {
  return new Promise(resolve => {
    const frame = document.createElement('iframe')
    frame.hidden = true
    const finish = ok => {
      clearTimeout(timer)
      window.removeEventListener('message', receive)
      frame.remove()
      resolve(ok)
    }
    const receive = event => {
      if(event.origin === new URL(url).origin && event.source === frame.contentWindow &&
         event.data?.type === 'biggo-history-finished') finish(event.data.ok === true)
    }
    const timer = setTimeout(() => finish(false), 95000)
    window.addEventListener('message', receive)
    frame.onerror = () => finish(false)
    frame.src = url
    document.documentElement.append(frame)
  })
}

export function prepareHistory(force = false) {
  if(!pending) pending = send('api', 'history_proof_prepare', force)
    .then(result => result?.url ? runFrame(result.url) : true)
    .catch(() => false).finally(() => { pending = undefined })
  return pending
}

// A click can use the bounded compatibility lane while a slow or blocked widget finishes.
function readyForClick(job) {
  let timer
  return Promise.race([job, new Promise(resolve => { timer = setTimeout(() => resolve(false), 3000) })])
    .finally(() => clearTimeout(timer))
}

export async function loadHistory(param) {
  // Preflight is speculative. The price endpoint makes the final decision.
  if(pending && !await readyForClick(pending)) return send('api', 'image_search_history', param)
  const modern = {...param, useProof: true}
  let data = await send('api', 'image_search_history', modern)
  if(data?.code === 'proof_required') {
    const solved = await readyForClick(prepareHistory(true))
    data = await send('api', 'image_search_history', solved ? modern : param)
  }
  return data?.code ? null : data
}
