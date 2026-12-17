import { i18n } from "../util.shared"

export const BAR_HEIGHT = 38

// 價格歷史面板底部，樣式用 shadow DOM 隔開，避免商店的按鈕樣式干擾。
const CSS = `
:host { display: block; width: 100%; flex: none; }
button {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: ${BAR_HEIGHT}px;
  border: 0;
  border-top: 1px solid #edf0f4;
  background: #fff;
  color: #00736e;
  font: 500 14px/1.2 system-ui, -apple-system, "Noto Sans TC", "Microsoft JhengHei", sans-serif;
  cursor: pointer;
}
button:hover { background: #eaf6f5; }
button:focus-visible { outline: 2px solid #00857f; outline-offset: -3px; }
svg { flex: none; }
`
const SEARCH = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="8" cy="8" r="5"></circle><path d="M11.8 11.8l3.7 3.7"></path></svg>`

export default function createCompareBar(onCompare) {
  const host = document.createElement("div")
  host.id = "_biggo_float_drag_compare"
  const root = host.attachShadow({mode: "open"})
  const style = document.createElement("style")
  style.textContent = CSS
  const button = document.createElement("button")
  button.type = "button"
  button.className = "bar compare"
  button.innerHTML = SEARCH
  button.append(i18n("compare_title"))
  button.addEventListener("keydown", e => e.stopPropagation())
  button.addEventListener("click", e => {
    // 比價會呼叫 LLM，只接受使用者實際點擊或鍵盤操作。
    if(e.isTrusted) onCompare()
  })
  root.append(style, button)
  return host
}
