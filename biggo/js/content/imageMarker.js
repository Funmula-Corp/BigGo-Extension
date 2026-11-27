import * as FrontendSender from "../prototype/Sender/frontend"
import { send } from "./messenger"
import { ga } from "./util"

const MARKER_ATTR = "data-biggo-img-marker"
const HOVER_BTN_ID = "_biggo_img_hover_btn"
const MIN_SIZE = 320
const MIN_LAYOUT_SIZE = 260

let hoverBtn = null
let observer = null
let currentImg = null
let hoverTarget = null
let _nindex = null

function markImage(img, nindex) {
  if (img.hasAttribute(MARKER_ATTR)) {
    return
  }

  const overMinSize = limit => img.naturalWidth >= limit && img.naturalHeight >= limit
  const overLayoutSize = limit => img.height >= limit && img.width >= limit

  let mark = false
  switch (nindex) {
    case "tw_pec_momoshop":
    case "tw_ec_carrefour":
      mark = overMinSize(MIN_SIZE) && overLayoutSize(MIN_LAYOUT_SIZE) && img.role != "presentation"
      break
    case "tw_mall_shopeemall":
    case "tw_bid_shopee":
      mark = overMinSize(MIN_SIZE) && overLayoutSize(MIN_LAYOUT_SIZE)

      // 搜尋結果item 沒有任何免運或者優惠的商品圖片
      if (mark) {
        const parentClass = img.parentElement?.classList
        if (parentClass?.contains("relative") && parentClass?.contains("z-0") && parentClass?.contains("w-full")) {
          img.parentElement.style.pointerEvents = "none"
          img.style.pointerEvents = "auto"
        }
      }
      break
    default:
      mark = overMinSize(MIN_SIZE) && overLayoutSize(MIN_LAYOUT_SIZE)
      break
  }

  if (mark) {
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
  btn.addEventListener("click", async () => {
    if (!currentImg) return
    const src = getSrcFromImg(currentImg)
    ga("image_search", "page_click")
    if (!(await openPanel(src))) {
      // 這個網站開不了面板：照舊上傳後開新分頁
      send("pop", "upload_image", src)
    }
  })

  btn.addEventListener("mouseleave", (e) => {
    const related = e.relatedTarget
    if (related?.tagName === "IMG" && related.hasAttribute(MARKER_ATTR)) {
      return
    }
    hideBtn()
  })

  document.body.appendChild(btn)
  return btn
}

let product = null

/** 目前這一頁的商品（不是商品頁就沒有） */
export function setProduct(nindex, id) {
  product = nindex && id ? { nindex, id } : null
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

function showBtn(img) {
  const def = () => {
    if (img.tagName != "IMG") {
      currentImg = img.querySelector("img")
    } else {
      currentImg = img
    }
  }

  switch (_nindex) {
    case "tw_pmall_rakuten":
      if (img?.parentElement?.parentElement?.parentElement?.querySelectorAll("img.magnifier-image")?.length == 2) {
        currentImg = img.parentElement.parentElement.parentElement.querySelectorAll("img.magnifier-image")[1]
        break
      }

      def()
      break
    case "tw_pec_apple":
      setTimeout(() => {
        if (hoverBtn.hasAttribute("inert")) {
          hoverBtn.removeAttribute("inert")
        }
      }, 200)
      def()
      break
    case "tw_mall_shopeemall":
    case "tw_bid_shopee":
      if (img.alt == "custom-overlay") {
        currentImg = img.parentElement.parentElement.querySelector("img")
        break
      } else if (!img.alt) {
        currentImg = img.parentElement.parentElement.querySelector("picture img")
        break
      }

      def()
      break
    default:
      def()
  }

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
  const el = point ? document.elementFromPoint(point.x, point.y) : null
  return el && el.tagName === "IMG" && el.hasAttribute(MARKER_ATTR) ? el : null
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
    const under = pointer ? document.elementFromPoint(pointer.x, pointer.y) : hoverTarget
    const onButton = under === hoverBtn || hoverBtn.contains(under)
    if (under && under !== hoverTarget && !onButton) {
      if (under.tagName === "IMG" && under.hasAttribute(MARKER_ATTR)) {
        showBtn(under)
      } else {
        hideAndSeek()
        return
      }
    } else {
      positionBtn()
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
  const img = e.target
  if (img.tagName === "IMG" && img.hasAttribute(MARKER_ATTR)) {
    trackPointer(e)
    showBtn(img)
  }
}

function handleMouseOut(e) {
  const related = e.relatedTarget
  if (related === hoverBtn || hoverBtn?.contains(related)) {
    return
  }

  const img = e.target
  if (img.tagName === "IMG" && img.hasAttribute(MARKER_ATTR)) {
    hideAndSeek()
  }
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
  if (observer) {
    observer.disconnect()
    observer = null
  }
  // 排好但還沒執行的重新定位要取消，否則它會在按鈕移除後才跑（SPA 換頁時）
  if (scrollRaf) {
    cancelAnimationFrame(scrollRaf)
    scrollRaf = null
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

export default { init, remove, setProduct, openPanel }
