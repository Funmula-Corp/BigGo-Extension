import assert from "node:assert/strict"
import test from "node:test"

process.env.API_DOMAIN = "extension.example"
const { getToolbarPinStatus, notifyToolbarPinChange } = await import("../biggo/js/libs/toolbarPin.js")
const origin = "https://extension.example"
const sender = {frameId: 0, url: origin + "/welcome.php?is_install=true"}

test("歡迎頁每次查詢都讀取當下的釘選狀態，不需要首次安裝參數", async () => {
  let pinned = false
  const action = {getUserSettings: async () => ({isOnToolbar: pinned, other: 1})}
  assert.deepEqual(await getToolbarPinStatus(sender, action), {isOnToolbar: false})
  pinned = true
  for(const path of ["/welcome.php?is_install=true", "/welcome", "/welcome/", "/welcome.php/"]) {
    assert.deepEqual(await getToolbarPinStatus({...sender, url: origin + path}, action), {isOnToolbar: true})
  }
})

test("未支援、查詢錯誤或非布林值一律回傳未知", async () => {
  for(const action of [
    undefined, {}, {getUserSettings: async () => ({})},
    {getUserSettings: async () => ({isOnToolbar: "true"})},
    {getUserSettings: async () => { throw new Error("讀取失敗") }},
  ]) {
    assert.deepEqual(await getToolbarPinStatus(sender, action), {isOnToolbar: null})
  }
})

test("其他來源、非歡迎頁或子框架不得查詢釘選狀態", async () => {
  let calls = 0
  const action = {getUserSettings() { calls++; return {isOnToolbar: true} }}
  for(const invalid of [
    undefined, {url: sender.url}, {...sender, frameId: 2}, {...sender, url: "invalid"},
    {...sender, url: origin + "/welcome-more"}, {...sender, url: origin + ".example/welcome"},
    {...sender, url: "http://extension.example/welcome.php"},
  ]) {
    assert.equal(await getToolbarPinStatus(invalid, action), null)
  }
  assert.equal(calls, 0)
})

test("釘選變更只通知頂層歡迎頁，關掉其中一頁不影響其他分頁", async () => {
  const sent = []
  const tabs = {
    async query(filter) {
      assert.deepEqual(filter, {url: origin + "/welcome*"})
      return [
        {id: 1, url: sender.url}, {id: 2, url: origin + "/welcome/"},
        {id: 3, url: origin + "/welcome-other"}, {id: 4}, {url: sender.url},
      ]
    },
    async sendMessage(id, message, options) {
      if(id === 1) throw new Error("分頁已關閉")
      sent.push({id, message, options})
    },
  }
  await notifyToolbarPinChange({}, tabs)
  await notifyToolbarPinChange({isOnToolbar: false}, tabs)
  assert.deepEqual(sent, [{
    id: 2, message: {type: "toolbar_pin_changed", isOnToolbar: false}, options: {frameId: 0},
  }])
})
