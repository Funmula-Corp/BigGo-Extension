/**
 * AI 助理回覆的 markdown：只認一小部分，解析成資料結構讓 Svelte 畫，不用 {@html}（回覆是 LLM 寫的，不能當 HTML）。
 *
 * 認得的：段落（空行分開，段落裡的換行保留）、清單（- * • 或 1. 1)）、標題（# 開頭，畫成粗體段落）、
 * 粗體 **…**、行內程式碼 `…`、連結 [文字](網址)。
 * 連結只有兩種會變成可以點的：
 *   item:<nindex>/<URI 編碼的 id>：指回列表裡的某一筆（面板負責捲過去、或打開導購連結）
 *   BigGo 自己網域（各地區的網站和它們的子網域，見 core/shared/regionDomain.js）的 https 網址
 * 其他連結只留文字：避免導到釣魚網址，也避免導購連結沒經過 BigGo，現金回饋斷掉。
 * 串流中還沒寫完的語法（例如只有開頭的 **）照原樣當文字顯示，等後面的字到了自然變成粗體。
 */

import { isBiggoHost } from "../../../core/shared/regionDomain.js"
import { NINDEX } from "../../../libs/compareChat.js"

/** item:<nindex>/<id> 拆開；格式不對回 null */
export function parseItemHref(href) {
  const m = /^item:([^/\s]+)\/(\S+)$/.exec(href)
  if (!m || !NINDEX.test(m[1])) return null
  try {
    const id = decodeURIComponent(m[2])
    return id ? { nindex: m[1], id } : null
  } catch (e) {
    return null
  }
}

function linkNode(label, href) {
  const item = parseItemHref(href)
  if (item) return { type: "item", text: label, ...item }
  try {
    const url = new URL(href)
    if (url.protocol === "https:" && isBiggoHost(url.hostname)) return { type: "url", text: label, href: url.href }
  } catch (e) { }
  return { type: "text", text: label }
}

// 連結的網址可以帶成對的括號（商品 id 裡有括號，AI 沒有編碼就照寫），不然會在第一個 ) 斷掉
const INLINE = /\*\*([^*\n]+?)\*\*|\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|`([^`\n]+)`/g

/** 一行（或一段）裡的粗體、連結、程式碼 */
export function parseInline(text) {
  const out = []
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push({ type: "text", text: text.slice(last, m.index) })
    if (m[1] !== undefined) {
      out.push({ type: "strong", children: parseInline(m[1]) })
    } else if (m[2] !== undefined) {
      out.push(linkNode(m[2], m[3]))
    } else {
      out.push({ type: "code", text: m[4] })
    }
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) })
  return out
}

/**
 * @returns {Array<{type: "p", lines: Array<Array<object>>} | {type: "ul", items: Array<Array<object>>} | {type: "ol", start: number, items: Array<Array<object>>}>}
 *   p 的每一行是一串 inline；清單的每一項也是一串 inline。
 *   ol 的 start 是原文第一項的編號：項目之間空一行、或夾著子項目時會拆成好幾個 ol，不記的話每段都從 1 開始
 */
export function parseMarkdown(text) {
  const blocks = []
  let para = null
  let list = null
  const endPara = () => { para = null }
  const endList = () => { list = null }

  for (const raw of String(text || "").replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trimEnd()
    if (!line.trim()) {
      endPara()
      endList()
      continue
    }
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line)
    const ordered = /^\s*(\d{1,3})[.)]\s+(.*)$/.exec(line)
    if (bullet || ordered) {
      const type = bullet ? "ul" : "ol"
      endPara()
      if (!list || list.type !== type) {
        list = ordered ? { type, start: Math.max(1, Number(ordered[1])), items: [] } : { type, items: [] }
        blocks.push(list)
      }
      list.items.push(parseInline(bullet ? bullet[1] : ordered[2]))
      continue
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line)
    if (heading) {
      endPara()
      endList()
      blocks.push({ type: "p", lines: [[{ type: "strong", children: parseInline(heading[1]) }]] })
      continue
    }
    // 清單項目下一行沒有符號：接在上一項後面
    if (list && /^\s+/.test(raw)) {
      list.items[list.items.length - 1].push({ type: "text", text: " " }, ...parseInline(line.trim()))
      continue
    }
    endList()
    if (!para) {
      para = { type: "p", lines: [] }
      blocks.push(para)
    }
    para.lines.push(parseInline(line.trim()))
  }
  return blocks
}
