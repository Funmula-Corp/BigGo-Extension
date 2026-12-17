import * as FrontendSender from "../prototype/Sender/frontend"
import Receiver from "../prototype/Receiver/index"
import ContentReceiver from "../prototype/Receiver/content"
import { send } from "./messenger"
import { ga } from "./util"
import { isSpecOf } from "../util.shared"
import { historyPanelUrl } from "./historyPanel"

const MARKER_ATTR = "data-biggo-img-marker"
const HOVER_BTN_ID = "_biggo_img_hover_btn"
const MIN_SIZE = 320
const MIN_LAYOUT_SIZE = 260

let hoverBtn = null
let observer = null
let inertObserver = null
let currentImg = null
let hoverTarget = null
let _nindex = null

/** 夠大、像是商品圖的圖片：「找相似」按鈕只出現在這種圖上，右鍵以圖搜尋也只會換成這種圖 */
function isCandidate(img, nindex) {
  const overMinSize = limit => img.naturalWidth >= limit && img.naturalHeight >= limit
  const overLayoutSize = limit => img.height >= limit && img.width >= limit

  switch (nindex) {
    case "tw_pec_momoshop":
    case "tw_ec_carrefour":
      return overMinSize(MIN_SIZE) && overLayoutSize(MIN_LAYOUT_SIZE) && img.role != "presentation"
    case "tw_mall_shopeemall":
    case "tw_bid_shopee":
      // 蝦皮的商品圖本身是 pointer-events: none，上面還疊著免運、優惠的標籤，滑鼠事件到不了圖片。
      // 以前是直接改蝦皮元素的 pointer-events；現在不動網站的元素，改由 imageUnder() 從滑鼠位置找圖。
      return overMinSize(MIN_SIZE) && overLayoutSize(MIN_LAYOUT_SIZE)
    default:
      return overMinSize(MIN_SIZE) && overLayoutSize(MIN_LAYOUT_SIZE)
  }
}

function markImage(img, nindex) {
  if (!img.hasAttribute(MARKER_ATTR) && isCandidate(img, nindex)) {
    img.setAttribute(MARKER_ATTR, "")
  }
}

function markAllImages() {
  for (const img of document.images) {
    markImage(img, _nindex)
  }
}

function createHoverBtn() {
  const btn = document.createElement("div")
  btn.id = HOVER_BTN_ID
  const s = (prop, val) => btn.style.setProperty(prop, val, "important")
  s("position", "absolute")
  s("display", "none")
  s("align-items", "center")
  s("gap", "4px")
  s("padding", "5px 8px")
  s("background-color", "#00BDC2")
  s("border-radius", "14px")
  s("cursor", "pointer")
  s("z-index", "99999999")
  btn.title = chrome.i18n.getMessage("image_search_btn_title")

  const icon = document.createElement("img")
  icon.src = chrome.runtime.getURL("images/BigGo_B_icon_w.png")
  const si = (prop, val) => icon.style.setProperty(prop, val, "important")
  si("width", "12px")
  si("height", "12px")
  btn.appendChild(icon)

  const label = document.createElement("span")
  label.textContent = chrome.i18n.getMessage("image_search_btn_label")
  const sl = (prop, val) => label.style.setProperty(prop, val, "important")
  sl("color", "#FEFEFF")
  sl("font-size", "12px")
  sl("line-height", "16px")
  sl("font-weight", "normal")
  sl("line-height", "1")
  sl("white-space", "nowrap")
  btn.appendChild(label)

  // 結果直接在這一頁的面板裡顯示（frontend/svelte/imageSearch），不再跳新分頁。
  // 面板自己會顯示「搜尋中」，同一張圖重複點也只會搜尋一次。
  btn.addEventListener("click", async (e) => {
    // 按鈕在頁面的 DOM 裡，網頁的腳本也能對它 dispatch 假的 click；只理會使用者真的點的
    if (!e.isTrusted || !currentImg) return
    const src = getSrcFromImg(currentImg)
    ga("image_search", "page_click")
    if (!(await openPanel(src))) {
      // 這個網站開不了面板：照舊上傳後開新分頁
      send("pop", "upload_image", src)
    }
  })

  btn.addEventListener("mouseleave", (e) => {
    // 移回圖片（或蓋在圖片上的標籤）：交給 mouseover 處理
    if (imageUnder(e.relatedTarget, { x: e.clientX, y: e.clientY })) {
      return
    }
    hideBtn()
  })

  // 有些網站開燈箱時，會把 body 底下其他元素都設成 inert（例如 Apple 的商品圖庫），
  // 我們的按鈕掛在 body 底下也會中，變成點不到。這裡只把自己按鈕上的 inert 拿掉，不動網站的元素。
  inertObserver = new MutationObserver(() => {
    if (btn.hasAttribute("inert")) {
      btn.removeAttribute("inert")
    }
  })
  inertObserver.observe(btn, { attributes: true, attributeFilter: ["inert"] })

  document.body.appendChild(btn)
  return btn
}

let product = null

/** 目前這一頁的商品（不是商品頁就沒有） */
export function setProduct(nindex, id) {
  product = nindex && id ? { nindex, id } : null
}

/*
 * 以圖搜尋面板（注入頁面的前端程式）透過 window.postMessage 跟這裡溝通，頁面上任何腳本都能送一模一樣的訊息。
 * 所以這裡只處理「自己交給面板的圖片」，以及那張圖上傳後拿到的網址與 key；其他的一律不理。
 * 不擋的話，網頁可以叫背景頁去抓任意網址（例如內網）的圖片、上傳到 BigGo，再從回覆拿到公開的網址。
 */
const MAX_REMEMBERED = 20
const panelSources = new Set()
const uploadedUrls = new Set()
const uploadedKeys = new Set()
// 回給面板的搜尋結果（nindex + id）：歷史價格只查這些
const MAX_RESULTS = 300
const resultItems = new Set()

function remember(set, value, max = MAX_REMEMBERED) {
  if (!value) return
  set.delete(value)
  set.add(value)
  while (set.size > max) {
    set.delete(set.values().next().value)
  }
}

let panelListening = false
function listenPanel() {
  if (panelListening) return
  panelListening = true

  const rev = Receiver.getReceiver(ContentReceiver)
  rev.onMessage("image_search_start", async (src, reply) => {
    if (typeof src !== "string" || !panelSources.has(src)) {
      return reply(null)
    }
    const result = await send("api", "image_search_start", src)
    if (result) {
      remember(uploadedUrls, result.url)
      remember(uploadedKeys, result.key)
    }
    reply(result)
  })

  rev.onMessage("image_search_boxes", async (url, reply) => {
    reply(typeof url === "string" && uploadedUrls.has(url) ? await send("api", "image_search_boxes", url) : [])
  })

  rev.onMessage("image_search_similar", async (param, reply) => {
    const result = param && uploadedKeys.has(param.key) ? await send("api", "image_search_similar", param) : null
    for (const item of result?.list || []) {
      remember(resultItems, `${item.nindex}\n${item.id}`, MAX_RESULTS)
    }
    reply(result)
  })

  // 結果的歷史價格視窗：回 extension.biggo.com 歷史價格面板的網址（見 historyPanel.js），資料由那一頁自己查
  rev.onMessage("image_search_history_url", (param, reply) => {
    const { nindex, id } = param || {}
    const known = typeof nindex === "string" && typeof id === "string" && resultItems.has(`${nindex}\n${id}`)
    // 規格只收這件商品底下的（id 的格式是「nindex-id-規格」）；給了別的就當成失敗，不能改查整件商品
    const spec = param?.spec == null || param.spec === "" ? undefined : param.spec
    const valid = known && (spec === undefined || (isSpecOf(spec, nindex, id) && spec.length <= 300))
    reply(valid ? historyPanelUrl({ nindex, id, spec, days: param.days, price: param.price, currency: param.currency }) : null)
  })

  rev.listen()
}

/**
 * 在頁面內開以圖搜尋面板。
 * 面板由注入頁面的前端程式負責；有些網站的 CSP 會擋掉那支程式，這時回 false，呼叫端改用開新分頁的舊路。
 * @returns {Promise<boolean>} 面板有沒有接手
 */
export async function openPanel(src) {
  if (!src) return false

  const ready = await Promise.race([
    FrontendSender.post("is_ready").then(Boolean).catch(() => false),
    new Promise(resolve => setTimeout(() => resolve(false), 500)),
  ])
  if (!ready) return false

  listenPanel()
  remember(panelSources, src)
  FrontendSender.send("open_image_search", { src, product })
  return true
}

function getSrcFromImg(img) {
  if (img.src) {
    return img.src
  }

  if (img.srcset) {
    return img.srcset.split(" ")[0]
  }

  return
}

/**
 * 滑鼠（或右鍵）底下的那張圖，換成真正要搜的商品圖。各網站的特例：
 *  - 樂天：放大鏡疊了兩張 magnifier-image，第二張才是商品圖
 *  - 蝦皮：商品圖上疊著外框圖（alt="custom-overlay"）或沒有 alt 的標籤圖，商品圖在旁邊（picture 裡）
 */
function productImage(img, nindex) {
  const def = () => img.tagName != "IMG" ? img.querySelector("img") : img

  switch (nindex) {
    case "tw_pmall_rakuten": {
      const magnifier = img?.parentElement?.parentElement?.parentElement?.querySelectorAll("img.magnifier-image")
      return magnifier?.length == 2 ? magnifier[1] : def()
    }
    case "tw_mall_shopeemall":
    case "tw_bid_shopee":
      // 找不到就用滑鼠底下這一張，不要讓按鈕點了沒反應
      if (img.alt == "custom-overlay") {
        return img.parentElement?.parentElement?.querySelector("img") || img
      }
      if (!img.alt) {
        return img.parentElement?.parentElement?.querySelector("picture img") || img
      }
      return def()
    default:
      return def()
  }
}

function showBtn(img) {
  currentImg = productImage(img, _nindex)
  hoverTarget = img
  positionBtn()
  if (hoverTarget) {
    startWatch()
  }
}

const CLIPPING_OVERFLOW = /hidden|clip|scroll|auto/

/**
 * 這個祖先是不是 absolute／fixed 後代的 containing block。
 * 不是的話，它的 overflow 裁不到那個後代（例如 static 的 overflow:hidden 容器裁不到裡面的 absolute 元素）。
 * absolute 看得到任何有定位的祖先；fixed 只認 transform、filter 這類屬性，一般的 position: relative 不算。
 */
function isContainingBlockFor(style, pos) {
  if (pos === "absolute" && style.position !== "static") {
    return true
  }

  return style.transform !== "none"
    || style.filter !== "none"
    || style.perspective !== "none"
    || (!!style.backdropFilter && style.backdropFilter !== "none")
    || /transform|filter|perspective/.test(style.willChange)
    || /paint|layout|strict|content/.test(style.contain)
    || (!!style.containerType && style.containerType !== "normal")
}

// 輪播（如 swiper）切換時，滑進來的 img rect 會超出 overflow:hidden 容器，
// 直接用它定位會讓按鈕跑到容器外亂飄，所以裁切成實際可見範圍。
// 只拿「真的會裁到這張圖」的祖先來裁，否則原本正常的版面反而會壞（見各分支的註解）。
function getVisibleRect(el) {
  let { top, left, right, bottom } = el.getBoundingClientRect()
  let pos = getComputedStyle(el).position

  for (let node = el.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    const style = getComputedStyle(node)

    // display: contents 不產生 box：不裁切，也當不了 containing block
    if (style.display === "contents") {
      continue
    }

    if ((pos === "absolute" || pos === "fixed") && !isContainingBlockFor(style, pos)) {
      continue
    }
    // 從這裡往上，改看這個祖先自己是怎麼定位的
    pos = style.position

    // overflow 對行內元素不生效（computed style 仍會回報 hidden），
    // 而且行內元素的 rect 只有一行字高，拿來裁會把圖片裁到只剩底部一條
    if (style.display === "inline") {
      continue
    }

    // 兩個方向分開看：overflow-x: clip 搭配 overflow-y: visible 只裁水平方向
    const clipX = CLIPPING_OVERFLOW.test(style.overflowX)
    const clipY = CLIPPING_OVERFLOW.test(style.overflowY)
    if (!clipX && !clipY) {
      continue
    }

    // 裁切邊界是 padding box：扣掉邊框，clientWidth/Height 本身不含捲軸。
    // client* 是沒套 transform 的尺寸，乘上縮放比例才對得上 getBoundingClientRect。
    const box = node.getBoundingClientRect()
    const scaleX = node.offsetWidth ? box.width / node.offsetWidth : 1
    const scaleY = node.offsetHeight ? box.height / node.offsetHeight : 1

    if (clipX) {
      const clipLeft = box.left + node.clientLeft * scaleX
      left = Math.max(left, clipLeft)
      right = Math.min(right, clipLeft + node.clientWidth * scaleX)
    }
    if (clipY) {
      const clipTop = box.top + node.clientTop * scaleY
      top = Math.max(top, clipTop)
      bottom = Math.min(bottom, clipTop + node.clientHeight * scaleY)
    }

    if (right <= left || bottom <= top) {
      return null
    }
  }

  return { top, left, right, bottom }
}

/* ---------- 滑鼠底下是哪一張圖 ----------
 * 滑鼠事件的目標不一定是圖片本身：圖片可能被設成 pointer-events: none（蝦皮），
 * 或上面疊著標籤、外框圖（免運、優惠）。這裡用位置來判斷，不去改網站元素的樣式。
 */
const OVERLAY_TOLERANCE = 2
const MAX_CANDIDATES = 40
// 右鍵時（accept 模式）一個區塊最多看幾張 img：先篩出算數的圖再套 MAX_CANDIDATES，這個只防極端的頁面
const MAX_SCANNED = 400

function isMarked(el) {
  return el?.tagName === "IMG" && el.hasAttribute(MARKER_ATTR)
}

function hasPoint(rect, point) {
  return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom
}

// opacity: 0 或 visibility: hidden 的圖（淡入淡出輪播沒輪到的那幾張）不算
function isShown(img) {
  return typeof img.checkVisibility !== "function" || img.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
}

/**
 * 滑鼠在 el 上、座標是 point 時，底下是哪一張標記過的圖；沒有就回 null。
 *  1. el 就是標記過的圖
 *  2. el 是圖片的祖先：瀏覽器把事件給了祖先，表示圖片自己不收滑鼠事件，而且沒有別的東西蓋在上面
 *  3. el 蓋在圖片上：必須跟圖片在同一個小區塊裡（往上兩層內），而且範圍不超出圖片。
 *     這兩個條件是為了排除蓋住整頁的東西（彈出視窗的背景、選單），它們底下的圖不該出現按鈕
 * @param {(img: HTMLImageElement) => boolean} [accept] 哪些圖算數。沒給就只認標記過的；
 *   右鍵以圖搜尋時圖片不一定標記過（沒開「找相似」按鈕），改用這個直接判斷
 */
function imageUnder(el, point, accept = null) {
  if (!el || el.nodeType !== 1 || !point) return null
  const ok = accept ? img => img?.tagName === "IMG" && accept(img) : isMarked
  if (ok(el)) return el
  if (el === hoverBtn || hoverBtn?.contains(el)) return null

  const elRect = el.getBoundingClientRect()
  // 右鍵時 <picture> 只是包 <img> 的外殼，不算一層：蝦皮列表卡片的外框圖是 img → picture → 外框容器 → 圖片區
  const up = node => {
    const parent = node?.parentElement
    return accept && parent?.tagName === "PICTURE" ? parent.parentElement : parent
  }
  const scopes = [el, up(el), up(up(el))]
  const seen = new Set()

  for (let level = 0; level < scopes.length; level++) {
    const scope = scopes[level]
    if (!scope) break
    // 往上找到 body 就等於整頁都算「同一個區塊」，不找
    if (level > 0 && (scope === document.body || scope === document.documentElement)) break

    let imgs = scope.querySelectorAll(accept ? "img" : `img[${MARKER_ATTR}]`)
    // 右鍵時圖片沒標記過，先挑出算數的圖再數：區塊裡的小圖示、縮圖不該讓它放棄
    if (accept) {
      if (imgs.length > MAX_SCANNED) break
      imgs = [...imgs].filter(ok)
    }
    if (imgs.length > MAX_CANDIDATES) break

    for (const img of imgs) {
      if (seen.has(img)) continue
      seen.add(img)

      const rect = img.getBoundingClientRect()
      if (!hasPoint(rect, point)) continue

      if (level > 0) {
        const covers = elRect.left >= rect.left - OVERLAY_TOLERANCE && elRect.right <= rect.right + OVERLAY_TOLERANCE
          && elRect.top >= rect.top - OVERLAY_TOLERANCE && elRect.bottom <= rect.bottom + OVERLAY_TOLERANCE
        if (!covers) continue
      }

      if (!isShown(img)) continue

      // 被輪播容器裁掉、實際看不到的部分不算
      const visible = getVisibleRect(img)
      if (visible && hasPoint(visible, point)) {
        return img
      }
    }
  }

  return null
}

const BTN_MARGIN = 10

function positionBtn() {
  if (!hoverTarget || !hoverBtn) return
  const rect = getVisibleRect(hoverTarget)
  if (!rect) {
    hideBtn()
    return
  }

  // 要先顯示才量得到按鈕的大小
  hoverBtn.style.setProperty("display", "flex", "important")
  const width = hoverBtn.offsetWidth
  const height = hoverBtn.offsetHeight

  // 看得到的部分連按鈕都放不下（輪播剛滑進來一小條）：不顯示，免得按鈕跑到圖片外面蓋住別的東西
  if (rect.right - rect.left < width || rect.bottom - rect.top < height) {
    hideBtn()
    return
  }

  // 平常貼右上角留 10px；空間不夠留邊時，往可見範圍內靠
  const left = Math.max(rect.left, rect.right - width - BTN_MARGIN)
  const top = Math.min(rect.top + BTN_MARGIN, rect.bottom - height)

  hoverBtn.style.setProperty("top", `${window.scrollY + top}px`, "important")
  hoverBtn.style.setProperty("left", `${window.scrollX + left}px`, "important")
}

let scrollRaf = null

/* ---------- 按鈕顯示期間盯著圖片的位置 ----------
 * 輪播用 transform 動畫換張時不會有 scroll 事件，滑鼠沒動也不會有 mouseover／mouseout，
 * 按鈕就會停在原地、對應到已經滑走的那張圖。所以按鈕顯示期間每個 frame 看一次圖片的位置：
 * 沒變就什麼都不做（只花一次 getBoundingClientRect）；變了才重新定位，並確認滑鼠底下還是不是這張圖。
 */
let watchRaf = null
let lastRectKey = ""
let pointer = null
// 圖片滑走、按鈕收起來之後，再多看一小段時間：下一張圖滑到滑鼠底下時要把按鈕接回去
let seekUntil = 0
const SEEK_MS = 1500

function markedImageAt(point) {
  return point ? imageUnder(document.elementFromPoint(point.x, point.y), point) : null
}

function trackPointer(e) {
  pointer = { x: e.clientX, y: e.clientY }
}

function rectKey(el) {
  const r = el.getBoundingClientRect()
  return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)}`
}

// 收起按鈕，但接下來一小段時間繼續看滑鼠底下：輪播把圖滑走時，瀏覽器會送 mouseout，
// 下一張圖滑到（沒在動的）滑鼠底下時卻不會送 mouseover，要自己接回去
function hideAndSeek() {
  hideBtn()
  seekUntil = performance.now() + SEEK_MS
  watchRaf = requestAnimationFrame(watchTarget)
}

function startWatch() {
  lastRectKey = hoverTarget ? rectKey(hoverTarget) : ""
  if (!watchRaf) {
    watchRaf = requestAnimationFrame(watchTarget)
  }
}

function stopWatch() {
  if (watchRaf) {
    cancelAnimationFrame(watchRaf)
    watchRaf = null
  }
}

function watchTarget() {
  watchRaf = null
  if (!hoverBtn) return

  if (!hoverTarget) {
    if (performance.now() > seekUntil) return
    const next = markedImageAt(pointer)
    if (next) {
      showBtn(next)
    } else {
      watchRaf = requestAnimationFrame(watchTarget)
    }
    return
  }

  if (!hoverTarget.isConnected) {
    hideBtn()
    return
  }

  const key = rectKey(hoverTarget)
  if (key !== lastRectKey) {
    lastRectKey = key

    // 圖片動了。滑鼠底下如果已經換成別的東西，按鈕不能再指著原本那張
    const under = pointer ? document.elementFromPoint(pointer.x, pointer.y) : null
    const onButton = !!under && (under === hoverBtn || hoverBtn.contains(under))
    const img = !under || onButton ? hoverTarget : imageUnder(under, pointer)
    if (img === hoverTarget) {
      positionBtn()
    } else if (img) {
      showBtn(img)
    } else {
      hideAndSeek()
      return
    }
  }

  if (hoverTarget) {
    watchRaf = requestAnimationFrame(watchTarget)
  }
}

// capture 模式下任何元素捲動都會觸發，getVisibleRect 又要逐層量測，用 rAF 節流
function handleScroll() {
  if (!hoverTarget || !hoverBtn || hoverBtn.style.getPropertyValue("display") === "none") return
  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = null
    positionBtn()
  })
}

function hideBtn() {
  stopWatch()
  seekUntil = 0
  currentImg = null
  hoverTarget = null
  hoverBtn?.style.setProperty("display", "none", "important")
}

function handleMouseOver(e) {
  const target = e.target
  if (target === hoverBtn || hoverBtn?.contains(target)) {
    return
  }

  const point = { x: e.clientX, y: e.clientY }
  const img = imageUnder(target, point)
  // 在同一張圖上移動（例如移到圖上的標籤）不用重來
  if (img && img !== hoverTarget) {
    pointer = point
    showBtn(img)
  }
}

function handleMouseOut(e) {
  if (!hoverTarget) {
    return
  }

  const related = e.relatedTarget
  if (related === hoverBtn || hoverBtn?.contains(related)) {
    return
  }

  // 還在同一張圖上，只是移到蓋在上面的標籤（或從標籤移回來）
  if (related && imageUnder(related, { x: e.clientX, y: e.clientY }) === hoverTarget) {
    return
  }

  hideAndSeek()
}

function handleNewImg(img) {
  if (img.naturalWidth > 0) {
    markImage(img, _nindex)
  } else {
    img.addEventListener("load", () => markImage(img, _nindex), { once: true })
  }
}

function startObserver() {
  observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1) continue
        if (node.tagName === "IMG") {
          handleNewImg(node)
        } else if (node.querySelectorAll) {
          for (const img of node.querySelectorAll("img")) {
            handleNewImg(img)
          }
        }
      }
    }
  })
  observer.observe(document.body, { childList: true, subtree: true })
}

/* ---------- 右鍵選單「用 BigGo 以圖搜尋」 ----------
 * 瀏覽器給背景頁的是右鍵點到的那張 <img>（srcUrl），常常是蓋在商品圖上的優惠標籤或外框圖。
 * 右鍵當下就用跟「找相似」按鈕一樣的規則找出底下的商品圖記起來（等到點選單，輪播可能已經換張）；
 * 選單點下去時，瀏覽器給的還是右鍵那張圖，就改搜記下來的商品圖。只記圖片網址，不讀頁面內容。
 * 只在認得的電商頁換：一般網站大圖上疊的小圖（頭像、縮圖）多半就是使用者要搜的那張
 */
const IMAGE_URL = /^(https?:|data:image\/)/
// 右鍵到點選單最多隔多久；超過就當成不相干的右鍵，照用瀏覽器給的圖
const CONTEXT_PICK_MS = 60 * 1000
// 右鍵時底下的商品圖不一定達到「找相似」的門檻（列表頁的小卡片），改成至少比點到的圖大這麼多（面積），而且每邊至少這麼大
const CONTEXT_AREA_RATIO = 3
const CONTEXT_MIN_SIDE = 100
let pageNindex = null
// { srcs: 右鍵點到的那張圖的網址, pick: 要改搜的商品圖, time }
let contextPick = null

/** 這一頁是哪個電商（各網站的特例要用）；不是電商頁就是 null */
export function setNindex(nindex) {
  pageNindex = nindex || null
}

/** 網站明確標成覆蓋圖的（蝦皮的 alt="custom-overlay" 外框）：底下的商品圖常常跟它一樣大 */
function isKnownOverlay(img, nindex) {
  switch (nindex) {
    case "tw_mall_shopeemall":
    case "tw_bid_shopee":
      return img.alt == "custom-overlay"
    default:
      return false
  }
}

/**
 * 右鍵點到的圖底下可能是商品圖的 img。列表頁的小卡片商品圖不到「找相似」的門檻，
 * 所以只要每邊夠大，而且比點到的標籤明顯大；點到的是網站標明的覆蓋圖時一樣大也算
 */
function looksLikeProductUnder(img, target, knownOverlay) {
  if (img === target || !(img.naturalWidth > 0)) return false
  const a = img.getBoundingClientRect()
  if (a.width < CONTEXT_MIN_SIDE || a.height < CONTEXT_MIN_SIDE) return false
  if (knownOverlay) return true
  const b = target.getBoundingClientRect()
  return a.width * a.height >= b.width * b.height * CONTEXT_AREA_RATIO
}

/** 換到的圖必須就在右鍵的位置底下、而且看得到（各網站的特例是照 DOM 結構找的，可能找到別處的圖） */
function isUnderPoint(img, point) {
  if (!isShown(img)) return false
  const visible = getVisibleRect(img)
  return !!visible && hasPoint(visible, point)
}

function onContextMenu(e) {
  contextPick = null
  if (!pageNindex) return
  // 圖在 shadow DOM 裡時 e.target 是 shadow host
  const target = (e.composedPath && e.composedPath()[0]) || e.target
  if (target?.tagName !== "IMG") return

  try {
    const point = { x: e.clientX, y: e.clientY }
    const knownOverlay = isKnownOverlay(target, pageNindex)
    const accept = img => isMarked(img) || isCandidate(img, pageNindex) || looksLikeProductUnder(img, target, knownOverlay)
    const under = imageUnder(target, point, accept)
    const img = under && productImage(under, pageNindex)
    if (!img || img === target || !isUnderPoint(img, point)) return
    // 跟「找相似」按鈕一樣先用 img.src：<picture> 的 currentSrc 可能是 AVIF，上傳不收
    const pick = [getSrcFromImg(img), img.currentSrc].find(src => src && IMAGE_URL.test(src))
    if (pick) {
      contextPick = { srcs: [target.currentSrc, target.src].filter(Boolean), pick, time: Date.now() }
    }
  } catch (err) {
    contextPick = null
  }
}

let contextMenuListening = false
export function listenContextMenu() {
  if (contextMenuListening) return
  contextMenuListening = true
  window.addEventListener("contextmenu", onContextMenu, { capture: true, passive: true })
}

/**
 * 右鍵選單要搜哪張圖：右鍵點到的是蓋在商品圖上的東西時換成商品圖，否則照瀏覽器給的。
 * 記下來的只用一次。右鍵在 iframe 裡（frameId 不是 0）時這一頁收不到那次右鍵，不換
 * @param {string} srcUrl 瀏覽器給的圖
 * @param {number} [frameId] 右鍵是在哪個 frame
 */
export function contextMenuSrc(srcUrl, frameId) {
  const last = contextPick
  contextPick = null
  if (!last || frameId || Date.now() - last.time > CONTEXT_PICK_MS) return srcUrl
  return last.srcs.includes(srcUrl) ? last.pick : srcUrl
}

// 全站 MutationObserver + mouseover 只用來標記大圖、提供「以圖搜尋」hover 按鈕，不讀取頁面內容/表單
export function init(nindex) {
  _nindex = nindex
  const start = () => {
    setTimeout(() => {
      markAllImages()
      hoverBtn = createHoverBtn()
      document.body.addEventListener("mouseover", handleMouseOver)
      document.body.addEventListener("mouseout", handleMouseOut)
      window.addEventListener("scroll", handleScroll, true)
      // 只記座標，給 watchTarget 判斷滑鼠底下是哪個元素
      document.addEventListener("mousemove", trackPointer, { passive: true, capture: true })
      startObserver()
    }, 1000)
  }

  if (document.readyState === "complete") {
    start()
  } else {
    window.addEventListener("load", start)
  }
}

export function remove() {
  product = null
  pageNindex = null
  contextPick = null
  if (observer) {
    observer.disconnect()
    observer = null
  }
  // 排好但還沒執行的重新定位要取消，否則它會在按鈕移除後才跑（SPA 換頁時）
  if (scrollRaf) {
    cancelAnimationFrame(scrollRaf)
    scrollRaf = null
  }
  if (inertObserver) {
    inertObserver.disconnect()
    inertObserver = null
  }
  stopWatch()
  pointer = null
  currentImg = null
  hoverTarget = null
  if (hoverBtn) {
    hoverBtn.remove()
    hoverBtn = null
  }
  document.body.removeEventListener("mouseover", handleMouseOver)
  document.body.removeEventListener("mouseout", handleMouseOut)
  window.removeEventListener("scroll", handleScroll, true)
  document.removeEventListener("mousemove", trackPointer, { capture: true })

  document.querySelectorAll(`[${MARKER_ATTR}]`).forEach(el => {
    el.removeAttribute(MARKER_ATTR)
  })
}

export default { init, remove, setProduct, openPanel, setNindex, listenContextMenu, contextMenuSrc }
