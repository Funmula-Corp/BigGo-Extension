/**
 * 價格歷史面板底部的「降價通知我」，商品頁還有「一鍵比價」時兩個並排（一鍵比價在左）。
 * 取代原本的「加入收藏」列：設定通知的同時會把商品加入帳號的收藏。
 *
 * 這一列掛在商店的頁面裡（不是 iframe），所以用 shadow DOM 把樣式隔開，
 * 免得被商店自己的 button、input 樣式影響。
 * 清單與規則在 core/shared/priceWatch.js，查價與通知在背景頁 libs/priceWatch.js。
 */
import { i18n, getNindexISO } from "../util.shared"
import msg from "./messenger"
import { emailLogin, ga } from "./util"
import { isLogin } from "@core/shared/user"
import { watchKey } from "@shared/priceWatch"

const CSS = `
:host { display: block; position: relative; width: 100%; }
/* 字型放在裡面這一層：商店自己的 CSS 會蓋過 :host（例如 PChome 讓字變成 16px），蓋不到 shadow DOM 裡面 */
.root { font-family: system-ui, -apple-system, "Noto Sans TC", "Microsoft JhengHei", sans-serif; font-size: 14px; line-height: 1.5; color: #1c2526; text-align: left; }
* { box-sizing: border-box; }
button { font: inherit; cursor: pointer; }
button:focus-visible, input:focus-visible { outline: 2px solid #00857f; outline-offset: 1px; }
.bar { all: unset; box-sizing: border-box; width: 100%; min-height: 38px; padding: 6px 10px; display: flex; align-items: center; justify-content: center; gap: 6px; background: #fff; color: #00736e; font-weight: 500; cursor: pointer; border-top: 1px solid #edf0f4; border-radius: 0 0 10px 10px; }
.bar:hover { background: #eaf6f5; }
.bar.set { color: #44556c; font-weight: 400; }
.bar[aria-busy="true"] { cursor: progress; opacity: 0.6; }
.bar.reached { color: #00736e; font-weight: 700; background: #e6f4f4; }
.bar svg { flex: none; }
.bar span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar span:first-child { flex: none; }
/* 跟「一鍵比價」並排：整列高度不變（1 + 3 + 31 + 3 = 38，dragIframe.js 的 BAR_HEIGHT），兩顆圓角按鈕各佔一半 */
.bars { display: flex; gap: 3px; padding: 3px; background: #fff; border-top: 1px solid #edf0f4; border-radius: 0 0 10px 10px; }
.bars .bar { flex: 1 1 0; min-width: 0; height: 31px; min-height: 0; padding: 0 4px; gap: 5px; border: 0; border-radius: 8px; }
/* 一半寬放不下時，降價通知改用短的說法（render）；還是放不下的字換到第二行，最多兩行 */
.bars .bar span:last-child { white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-height: 1.1; text-align: center; overflow-wrap: anywhere; }
.sheet { position: absolute; left: 0; right: 0; bottom: 100%; padding: 14px; background: #fff; border-top: 1px solid #dde3e3; box-shadow: 0 -8px 20px rgba(0, 41, 83, .16); display: flex; flex-direction: column; gap: 10px; }
.title { font-weight: 700; }
.muted { font-size: 12px; color: #55666a; }
.warn { font-size: 12px; color: #8a3d0c; }
.row { display: flex; gap: 8px; align-items: center; }
.step { flex: none; width: 40px; height: 40px; border-radius: 8px; border: 1px solid #b9c5c6; background: #fff; color: #1c2526; font-size: 18px; line-height: 1; }
.field { flex: 1; min-width: 0; height: 40px; display: flex; align-items: center; border-radius: 8px; border: 1px solid #b9c5c6; padding: 0 10px; gap: 4px; font-size: 17px; font-weight: 700; }
.field input { all: unset; flex: 1; min-width: 0; font: inherit; text-align: right; -moz-appearance: textfield; }
.field input::-webkit-outer-spin-button, .field input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { min-height: 32px; padding: 0 10px; border-radius: 16px; border: 1px solid #b9c5c6; background: #f8f9f9; color: #1c2526; font-size: 12px; }
.chip:hover { background: #eef1f1; }
.primary { flex: 1; min-height: 40px; border-radius: 8px; border: 0; background: #00857f; color: #fff; font-weight: 500; }
.primary:hover { background: #00736e; }
.primary:disabled { background: #9fb3b3; cursor: default; }
.secondary { flex: 1; min-height: 40px; padding: 0 12px; border-radius: 8px; border: 1px solid #b9c5c6; background: #fff; color: #1c2526; }
.secondary.narrow { flex: none; }
.secondary:hover { background: #f4f6f6; }
.notify { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; }
.link { all: unset; min-height: 32px; display: flex; align-items: center; color: #00736e; font-size: 13px; text-decoration: underline; cursor: pointer; }
.link:hover { color: #005a5c; }
`

const BELL = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 13V8a4.5 4.5 0 0 1 9 0v5l1.5 1.5H3z"></path><path d="M7.5 16h3"></path></svg>`
const SEARCH = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="8" cy="8" r="5"></circle><path d="M11.8 11.8l3.7 3.7"></path></svg>`
const CHECK = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 9.5l3.5 3.5 7.5-8"></path></svg>`

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") node.className = value
    else if (key === "html") node.innerHTML = value   // 只用在上面兩個寫死的圖示
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value)
    else if (value !== false && value != null) node.setAttribute(key, value)
  }
  for (const child of [].concat(children)) {
    if (child != null && child !== false) {
      node.append(child)
    }
  }
  return node
}

/** 加減鈕一次動多少：跟價格的量級走 */
function stepOf(price) {
  if (price >= 20000) return 500
  if (price >= 2000) return 100
  if (price >= 200) return 10
  return 1
}

/**
 * @param {object} option
 * @param {string} option.id 這一列的元素 id（沿用原本收藏列的 id）
 * @param {string} option.nindex
 * @param {string} option.pid 價格歷史用的商品編號（有規格時含規格）
 * @param {string} option.oid 不含規格的商品編號（收藏用）
 * @param {() => {price: number, symbol: string, low: number, history: boolean}} option.getData 現價、幣別符號、90 天最低價。
 *   history 是這些數字來自歷史價格；不是的話只有規格清單上的價格和幣別（沒有規格清單是 0 和空字串），沒有最低價
 * @param {((interactive: boolean) => Promise<void>)|null} option.loadData 還沒拿到歷史價格時（getData 的 history 不是 true），打開前先呼叫它查一次。
 *   interactive 是使用者真的按的（event.isTrusted）：登入過期時背景可以開分頁換新
 * @param {(subscribed: boolean) => void} option.onSubscribed 設定成功、商品已加入收藏時
 * @param {(() => void)|null} option.onCompare 有的話左邊多一個「一鍵比價」，按了呼叫它（content/comparePanel.js）
 */
export default function createPriceWatchBar({ id, nindex, pid, oid, getData, loadData = null, onSubscribed = () => {}, onCompare = null }) {
  const key = watchKey(nindex, pid)
  const host = el("div", { id })
  const root = host.attachShadow({ mode: "open" })
  root.append(el("style", {}, CSS))
  const mount = el("div", { class: "root" })
  root.append(mount)

  // loading：正在查現價（按了之後最多等半分鐘），這段時間不理再按的
  const state = { mode: "idle", watch: null, count: 0, max: 20, permission: false, canNotify: false, asked: false, target: 0, busy: false, loading: false }
  // 把手不等歷史價格就建（dragIframe.js），歷史價格回來前 getData 可能沒有幣別：已經設了通知的，用當初存下來的幣別
  const symbol = () => getData().symbol || state.watch?.symbol || ""
  const money = value => `${symbol()}${(+value).toLocaleString(getNindexISO(nindex))}`

  function defaultTarget() {
    const { price, low } = getData()
    // 現在已經是最低價：預設再便宜 5%；否則預設 90 天最低價
    return low > 0 && low < price ? low : Math.max(1, Math.floor(price * 0.95))
  }

  async function refresh() {
    const status = await msg.post("api", "price_watch_status", { key }).catch(() => null)
    if (status) {
      state.watch = status.watch
      state.count = status.count
      state.max = status.max
      state.permission = status.permission
      state.canNotify = status.canNotify
      state.asked = status.asked
    }
    render()
  }

  /**
   * 歷史價格還沒拿到（把手不等歷史價格就建了，見 dragIframe.js）：先查一次。
   * 多規格商品沒有歷史價格時也有規格清單上的價格，所以看的是有沒有歷史價格，不是價格是不是正數：
   * 不然它們永遠不會查，表單沒有「90 天最低」，Safari 登入過期時也不會開分頁換新
   * @param {Event} e 按下去的那個點擊
   * @returns {Promise<boolean>} 有沒有現價（查不到歷史價格時，可以是規格清單上的）；沒有就不能設定
   */
  async function ensurePrice(e) {
    if (!getData().history && loadData) {
      state.loading = true
      render()
      try {
        await loadData(!!e?.isTrusted)
      } catch (err) {
        // 查不到跟沒查一樣
      } finally {
        state.loading = false
      }
    }
    return getData().price > 0
  }

  async function openSheet(e) {
    if (state.loading) {
      return
    }
    if (!(await isLogin())) {
      state.mode = "login"
    } else if (state.watch) {
      state.mode = "set"
    } else if (state.count >= state.max) {
      state.mode = "limit"
    } else if (await ensurePrice(e)) {
      state.target = defaultTarget()
      state.mode = "edit"
      ga("price_watch", "open", nindex)
    } else {
      state.mode = "noprice"
    }
    render()
  }

  // 已經設了通知，改目標價：一樣要有現價
  async function editWatch(e) {
    if (state.loading || !state.watch) {
      return
    }
    const ok = await ensurePrice(e)
    // 查價的期間表單上的按鈕還能按：已經取消通知、或關掉表單了，就照現在的狀態畫（把讀取中拿掉），不再打開表單
    if (!state.watch || state.mode !== "set") {
      render()
      return
    }
    if (ok) {
      state.target = state.watch.target
      state.mode = "edit"
    } else {
      state.mode = "noprice"
    }
    render()
  }

  function close() {
    state.mode = "idle"
    render()
  }

  // 這個函式由按鈕的 click 直接呼叫，而且第一件事就是送訊息給背景頁：
  // 背景頁要靠這次點擊才能跳出「允許通知」的詢問
  function save() {
    const { price } = getData()
    if (state.busy || !(state.target > 0) || state.target >= price) {
      return
    }
    state.busy = true
    // 通知權限只在第一次設定時自動問一次；拒絕過的人之後要自己按「開啟瀏覽器通知」
    const ask = state.canNotify && !state.permission && !state.asked
    const sending = msg.post("api", "price_watch_set", {
      nindex, pid, oid, target: state.target, price, symbol: symbol(), ask,
      title: document.title.trim(),
      url: window.location.href.split("#")[0],
    })
    render()

    sending.catch(() => null).then(result => {
      state.busy = false
      if (result && result.ok) {
        const isNew = !state.watch
        state.watch = result.watch
        state.permission = result.permission === "granted"
        state.asked = state.asked || ask
        state.count += isNew ? 1 : 0
        state.mode = "set"
        onSubscribed(true)
      } else if (result && result.reason === "limit") {
        state.mode = "limit"
      }
      render()
    })
  }

  async function remove() {
    await msg.post("api", "price_watch_remove", { key }).catch(() => null)
    state.watch = null
    state.count = Math.max(0, state.count - 1)
    state.mode = "idle"
    render()
  }

  // 由按鈕的 click 直接呼叫（理由同 save）
  function turnNotifyOn() {
    msg.post("api", "price_watch_notify_on").catch(() => null).then(applyNotify)
  }

  function turnNotifyOff() {
    msg.post("api", "price_watch_notify_off").catch(() => null).then(applyNotify)
  }

  function applyNotify(status) {
    if (status) {
      state.permission = status.permission
      state.canNotify = status.canNotify
      state.asked = status.asked
    }
    refresh()
  }

  function clampTarget(value) {
    const { price } = getData()
    return Math.max(1, Math.min(Math.floor(+value) || 0, Math.max(1, price - 1)))
  }

  function setTarget(value) {
    state.target = clampTarget(value)
    render()
  }

  function sheet() {
    const { price, low } = getData()

    if (state.mode === "login") {
      return el("div", { class: "sheet", role: "dialog", "aria-label": i18n("price_watch_cta") }, [
        el("div", { class: "title" }, i18n("price_watch_login_title")),
        el("div", { class: "muted" }, i18n("price_watch_login_desc")),
        el("div", { class: "row" }, [
          el("button", { type: "button", class: "primary", onclick: () => { close(); emailLogin() } }, i18n("price_watch_login_btn")),
          el("button", { type: "button", class: "secondary narrow", onclick: close }, i18n("price_watch_cancel")),
        ]),
      ])
    }

    if (state.mode === "noprice") {
      return el("div", { class: "sheet", role: "dialog", "aria-label": i18n("price_watch_cta") }, [
        el("div", { class: "title" }, i18n("price_watch_no_price")),
        el("div", { class: "row" }, [
          el("button", { type: "button", class: "secondary", onclick: close }, i18n("price_watch_cancel")),
        ]),
      ])
    }

    if (state.mode === "limit") {
      return el("div", { class: "sheet", role: "dialog", "aria-label": i18n("price_watch_cta") }, [
        el("div", { class: "title" }, i18n("price_watch_limit", [String(state.max)])),
        el("div", { class: "row" }, [
          el("button", { type: "button", class: "secondary", onclick: close }, i18n("price_watch_cancel")),
        ]),
      ])
    }

    if (state.mode === "set" && state.watch) {
      const reached = !!state.watch.reachedAt
      return el("div", { class: "sheet", role: "dialog", "aria-label": i18n("price_watch_cta") }, [
        el("div", { class: "title" }, reached
          ? i18n("price_watch_reached", [money(state.watch.price)])
          : i18n("price_watch_set", [money(state.watch.target)])),
        el("div", { class: "muted" }, i18n("price_watch_set_desc")),
        // 通知的開關：開著可以關掉；關著（或當初拒絕了）可以再打開。不支援通知的瀏覽器只說明
        state.permission
          ? el("div", { class: "notify" }, [
              el("span", { class: "muted" }, i18n("price_watch_notify_is_on")),
              el("button", { type: "button", class: "link", onclick: turnNotifyOff }, i18n("price_watch_notify_off")),
            ])
          : el("div", { class: "notify" }, [
              el("span", { class: "warn" }, i18n(state.canNotify ? "price_watch_no_permission" : "price_watch_no_notify_support")),
              state.canNotify && el("button", { type: "button", class: "link", onclick: turnNotifyOn }, i18n("price_watch_notify_on")),
            ]),
        el("div", { class: "row" }, [
          el("button", { type: "button", class: "secondary", onclick: editWatch }, i18n("price_watch_edit")),
          el("button", { type: "button", class: "secondary", onclick: remove }, i18n("price_watch_remove")),
        ]),
        el("div", { class: "row" }, [
          el("button", { type: "button", class: "secondary", onclick: close }, i18n("close")),
        ]),
      ])
    }

    // edit
    const step = stepOf(price)
    const five = Math.max(1, Math.floor(price * 0.95))
    const hint = el("div")
    const startBtn = el("button", { type: "button", class: "primary", onclick: save }, i18n("price_watch_start"))
    // 只更新提示與「開始通知」能不能按，不重畫整個面板
    const refreshHint = () => {
      const diff = price - state.target
      const valid = state.target > 0 && diff > 0
      hint.className = valid ? "muted" : "warn"
      // Safari 的 i18n 代入很挑：$N 前面要是空白（或在開頭），兩個 $N 之間至少隔三個字，否則參數不會代入、甚至吃掉前一個字。
      // 所以百分比符號跟著數字一起傳，訊息寫成「…$1（省 $2）」
      hint.textContent = valid
        ? i18n("price_watch_hint_diff", [money(diff), `${Math.max(1, Math.round(diff / price * 100))}%`])
        : i18n("price_watch_hint_invalid")
      startBtn.disabled = !valid || state.busy
    }
    // 離開欄位或按 Enter：把數字限制在範圍內，寫回欄位
    const applyTyped = node => {
      state.target = clampTarget(node.value)
      node.value = String(state.target)
      refreshHint()
    }
    const input = el("input", {
      type: "number", inputmode: "numeric", min: "1", max: String(Math.max(1, price - 1)), value: String(state.target),
      "aria-label": i18n("price_watch_ask"),
      // 打字、離開欄位都不重畫整個面板：重畫會把游標弄丟，而且離開欄位發生在按下按鈕的 mousedown，
      // 那時把按鈕換掉，這一下點擊就不見了（要按第二次）。只更新目標價、提示與按鈕狀態
      oninput: e => { state.target = Math.floor(+e.target.value) || 0; refreshHint() },
      onchange: e => applyTyped(e.target),
      onkeydown: e => { if (e.key === "Enter") { applyTyped(e.target) } e.stopPropagation() },
      onkeyup: e => e.stopPropagation(),
      onkeypress: e => e.stopPropagation(),
    })
    refreshHint()

    return el("div", { class: "sheet", role: "dialog", "aria-label": i18n("price_watch_cta") }, [
      el("div", { class: "title" }, i18n("price_watch_ask")),
      el("div", { class: "row" }, [
        el("button", { type: "button", class: "step", "aria-label": i18n("price_watch_minus", [String(step)]), onclick: () => setTarget(state.target - step) }, "−"),
        el("div", { class: "field" }, [el("span", {}, symbol()), input]),
        el("button", { type: "button", class: "step", "aria-label": i18n("price_watch_plus", [String(step)]), onclick: () => setTarget(state.target + step) }, "+"),
      ]),
      hint,
      el("div", { class: "chips" }, [
        low > 0 && low < price && el("button", { type: "button", class: "chip", onclick: () => setTarget(low) }, i18n("price_watch_preset_low", [money(low)])),
        el("button", { type: "button", class: "chip", onclick: () => setTarget(five) }, i18n("price_watch_preset_5", [money(five)])),
      ]),
      el("div", { class: "row" }, [
        startBtn,
        el("button", { type: "button", class: "secondary narrow", onclick: close }, i18n("price_watch_cancel")),
      ]),
    ])
  }

  function render() {
    const watch = state.watch
    const reached = !!(watch && watch.reachedAt)
    // 跟一鍵比價並排時只有一半寬，用短的說法；完整的放在 title
    const text = key => !watch
      ? i18n(key("price_watch_cta"))
      : reached ? i18n(key("price_watch_reached"), [money(watch.price)]) : i18n(key("price_watch_set"), [money(watch.target)])
    const full = text(key => key)
    const label = onCompare ? text(key => `${key}_short`) : full

    const bar = el("button", {
      type: "button",
      class: `bar${watch ? " set" : ""}${reached ? " reached" : ""}`,
      "aria-expanded": state.mode === "idle" ? "false" : "true",
      "aria-busy": state.loading ? "true" : false,
      title: onCompare ? full : false,
      onclick: e => state.loading ? null : state.mode === "idle" ? openSheet(e) : close(),
    }, [el("span", { html: watch ? CHECK : BELL, style: "display:flex" }), el("span", {}, label)])

    const compare = onCompare && el("button", {
      type: "button",
      class: "bar compare",
      onclick: e => {
        // 這一列的 shadow root 是 open，網頁的腳本也能對按鈕 dispatch 假的點擊；一鍵比價會打 LLM，只理會使用者真的點的
        if (!e.isTrusted) return
        if (state.mode !== "idle") close()
        onCompare()
      },
    }, [el("span", { html: SEARCH, style: "display:flex" }), el("span", {}, i18n("compare_title"))])
    const row = compare ? el("div", { class: "bars" }, [compare, bar]) : bar

    mount.replaceChildren(...(state.mode === "idle" ? [row] : [sheet(), row]))
    host.dataset.mode = state.mode
    host.dataset.watch = watch ? (reached ? "reached" : "set") : "none"
  }

  // 面板裡的點擊、按鍵不要傳到商店的頁面（有些商店會攔全域的鍵盤快速鍵）
  host.addEventListener("keydown", e => e.stopPropagation())

  render()
  refresh()
  host.refresh = refresh
  return host
}
