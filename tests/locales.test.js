import assert from "node:assert/strict"
import { test } from "node:test"
import { readdirSync, readFileSync } from "node:fs"

// Safari 的 i18n 只在 $N 前面是空白（或在訊息開頭），而且跟前一個 $N 至少隔三個字時才代入，
// 不然參數不會代入，還會吃掉前一個字（例如「拿掉「$1」」變成「拿掉」」）。
// 值要緊貼括號、引號的訊息改寫 {1}，由呼叫端自己代入（見 git log：62d1e30、c88d5b0）
test("every $N placeholder can be substituted by Safari", () => {
  const bad = []
  for (const locale of readdirSync("biggo/_locales")) {
    const messages = JSON.parse(readFileSync(`biggo/_locales/${locale}/messages.json`, "utf8"))
    for (const [key, { message = "" }] of Object.entries(messages)) {
      let prevEnd = -Infinity
      for (const m of message.matchAll(/\$(\d)/g)) {
        if ((m.index > 0 && !/\s/.test(message[m.index - 1])) || m.index - prevEnd < 3) {
          bad.push(`${locale} ${key}: ${message}`)
          break
        }
        prevEnd = m.index + m[0].length
      }
    }
  }
  assert.deepEqual(bad, [])
})
