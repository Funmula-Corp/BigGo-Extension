import assert from "node:assert/strict"
import { test } from "node:test"
import { vapidKey, sameKey, subscribeBody, syncDigest, parsePush } from "../biggo/js/libs/webPushData.js"

// 隨便一把格式正確的 P-256 公鑰（0x04 開頭、65 bytes），只測格式轉換
const raw = Uint8Array.from({ length: 65 }, (_, i) => (i === 0 ? 4 : i))
const publicKey = Buffer.from(raw).toString("base64url")

test("vapid key: base64url P-256 public key becomes the 65 raw bytes", () => {
  assert.deepEqual(vapidKey(publicKey), raw)
  assert.ok(sameKey(vapidKey(publicKey).buffer, raw))
  assert.equal(vapidKey(""), null)
  assert.equal(vapidKey("not base64!"), null)
  assert.equal(vapidKey(Buffer.from(raw.slice(0, 64)).toString("base64url")), null, "wrong length")
  assert.equal(sameKey(null, raw), false)
  assert.equal(sameKey(raw, Uint8Array.from(raw, (v, i) => (i === 64 ? 0 : v))), false)
})

const watch = (key, extra = {}) => ({ key, nindex: key.split("-")[0], pid: key.split("-")[1], title: "t", url: "https://x.test", symbol: "$", target: 100, price: 120, notifiedAt: 0, ...extra })
const subscription = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "p", auth: "a" } }

test("subscribe body sends the whole list without titles or urls", () => {
  const body = subscribeBody(subscription, [watch("tw_a-1"), watch("tw_b-2", { notifiedAt: 5, price: 0 })], { version: "3.3.0", vapid: publicKey })
  assert.deepEqual(body, {
    v: 1,
    subscription: { endpoint: subscription.endpoint, keys: { p256dh: "p", auth: "a" } },
    vapid: publicKey,
    watches: [
      { key: "tw_a-1", nindex: "tw_a", pid: "1", target: 100, price: 120, notified: false },
      { key: "tw_b-2", nindex: "tw_b", pid: "2", target: 100, price: 0, notified: true },
    ],
    version: "3.3.0",
  })
  assert.equal(subscribeBody(subscription, [], { replaces: "https://fcm.googleapis.com/fcm/send/old" }).replaces, "https://fcm.googleapis.com/fcm/send/old")
  assert.equal("replaces" in subscribeBody(subscription, [], { replaces: subscription.endpoint }), false, "same endpoint is not a replacement")
})

test("subscribe body sends oid only when it matches pid", () => {
  const sent = list => subscribeBody(subscription, list, {}).watches.map(w => w.oid)
  assert.deepEqual(sent([
    // 整件：pid 就是 oid
    watch("tw_a-x1", { pid: "x1", oid: "x1" }),
    // 規格：oid 和規格編號都可能含「-」
    watch("tw_a-x-1-m-2", { pid: "x-1-m-2", oid: "x-1" }),
    // 對不上的不帶：前綴不是「oid-」、被截斷、沒有 oid
    watch("tw_a-x10", { pid: "x10", oid: "x1" }),
    watch("tw_a-x1-m", { pid: "x1-m", oid: "x1-m-longer" }),
    watch("tw_a-x1", { pid: "x1" }),
    watch("tw_a-x1", { pid: "x1", oid: "" }),
  ]), ["x1", "x-1", undefined, undefined, undefined, undefined])
  assert.equal("oid" in subscribeBody(subscription, [watch("tw_a-x1", { pid: "x1" })], {}).watches[0], false)
})

test("sync digest ignores price changes but not targets, notified flags or the endpoint", () => {
  const digest = list => syncDigest(subscribeBody(subscription, list, {}))
  const base = digest([watch("tw_a-1")])
  assert.equal(digest([watch("tw_a-1", { price: 80 })]), base)
  assert.notEqual(digest([watch("tw_a-1", { target: 90 })]), base)
  assert.notEqual(digest([watch("tw_a-1", { notifiedAt: 1 })]), base)
  assert.notEqual(digest([]), base)
  assert.notEqual(syncDigest(subscribeBody({ ...subscription, endpoint: "https://fcm.googleapis.com/fcm/send/new" }, [watch("tw_a-1")], {})), base)
})

test("push payload: only a well-formed price_drop gets through", () => {
  assert.deepEqual(parsePush({ v: 1, type: "price_drop", key: "tw_a-1", price: "99.5" }), { type: "price_drop", key: "tw_a-1", price: 99.5 })
  for (const bad of [null, "x", {}, { v: 2, type: "price_drop", key: "k", price: 1 }, { v: 1, type: "other", key: "k", price: 1 },
    { v: 1, type: "price_drop", key: "", price: 1 }, { v: 1, type: "price_drop", key: "k".repeat(261), price: 1 },
    { v: 1, type: "price_drop", key: "k", price: 0 }, { v: 1, type: "price_drop", key: "k", price: "abc" }, { v: 1, type: "price_drop", key: 5, price: 1 }]) {
    assert.equal(parsePush(bad), null, JSON.stringify(bad))
  }
})
