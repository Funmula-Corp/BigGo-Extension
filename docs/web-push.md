# 降價通知推播（Web Push）

降價通知原本只靠外掛自己每 3 小時查一次價（`libs/priceWatch.js`），最慢 3 小時才知道降價。
加上推播之後，後端查到降到門檻以下就送推播，Chrome 在背景收到馬上發通知。

外掛端在 `libs/webPush.js`（流程）和 `libs/webPushData.js`（跟後端交換的格式）。
後端要做的事在下面的「後端 API」和「送推播」。

## 支援範圍

| 瀏覽器 | 推播 | 說明 |
|---|---|---|
| Chrome（MV3） | 可以 | 外掛的 service worker 收得到推播，睡著時也會被叫醒 |
| Firefox（MV2） | 不行 | Firefox 的外掛不支援推播 |
| Safari | 不行 | Safari 的外掛不支援推播 |

收不到推播的瀏覽器，和沒給通知權限的使用者，照舊只靠定時查價。Chrome 上的定時查價也照常跑。
兩邊用外掛裡同一份「到價／通知過」的紀錄，同一次降價只會通知一次。

build 時要給 `PUSH_API`（後端 API 的網址）和 `WEB_PUSH_VAPID_KEY`（VAPID 公鑰），兩個都有才啟用（見 `.env.example`）。

## 2026-12-04 在 Chrome 155 實測的結果

- 通知權限是選用權限（`optional_permissions`），使用者按「允許」之後馬上就能訂閱，不用重新載入外掛。不用改成必要權限。
- service worker 睡著時，推播會把它叫醒，大約 0.15 秒收到。
- 使用者拿掉通知權限之後，下一則推播會被丟掉，Chrome 同時取消訂閱，之後推播服務回 410。外掛收不到任何通知，
  所以外掛靠 `chrome.permissions.onRemoved` 自己請後端刪掉。
- 不顯示通知的推播（`userVisibleOnly: false`）沒有權限也能訂閱，但跟 Chrome 文件寫的相反，不用。

## 外掛端流程

1. 使用者有在追蹤商品、而且給了通知權限：訂閱推播（`userVisibleOnly: true`），把訂閱和整份追蹤清單送給後端（`/subscribe`）。
2. 這些時候重送（內容沒變就不送，但至少一天送一次）：
   - 新增、刪除追蹤，或改門檻。
   - 定時查價之後（「通知過」可能變了）。
   - 瀏覽器啟動、外掛更新、訂閱被瀏覽器換掉（`pushsubscriptionchange`）。
3. 通知權限被拿掉、或清單清空：請後端刪掉（`/unsubscribe`），並取消訂閱。
4. 收到推播：照外掛自己的清單和規則判斷。還在追蹤、價格在門檻以下、這次還沒通知過，才發通知；
   不然不發，把目前的清單再送一次給後端。點通知會打開那件商品的頁面。

請求不帶使用者的登入，也不帶 cookie：訂閱本身就是身分，沒登入的人也能用。

## 後端 API

`PUSH_API` 是後端的網址，例如 `https://extension.biggo.com/api/push`，底下有兩支。都是 `POST`、JSON。
外掛只看 HTTP 狀態：2xx 算成功，其他都算失敗，之後會重試。回應內容外掛不讀。

### `POST {PUSH_API}/subscribe`

新增或更新一個訂閱，並把它的追蹤清單整份換掉。

```json
{
  "v": 1,
  "subscription": {
    "endpoint": "https://fcm.googleapis.com/fcm/send/…",
    "keys": { "p256dh": "…", "auth": "…" }
  },
  "vapid": "<這個訂閱用的 VAPID 公鑰，base64url>",
  "watches": [
    {
      "key": "tw_pec_momoshop-12345",
      "nindex": "tw_pec_momoshop",
      "pid": "12345",
      "target": 990,
      "price": 1090,
      "notified": false
    }
  ],
  "version": "3.3.0",
  "replaces": "https://fcm.googleapis.com/fcm/send/<舊的>"
}
```

| 欄位 | 說明 |
|---|---|
| `subscription.endpoint` | 主鍵。同一個 endpoint 再送一次就是更新 |
| `subscription.keys` | 加密推播內容用的兩把金鑰 |
| `vapid` | 這個訂閱綁的 VAPID 公鑰。送推播時要用對應的私鑰，換金鑰的過渡期靠它挑 |
| `watches` | 整份清單，最多 20 筆。`key` 是 `nindex-pid`，跟外掛查價格歷史用的一樣 |
| `watches[].target` | 門檻（正整數）。價格降到這個以下（含）就該通知 |
| `watches[].price` | 外掛上一次知道的價格，可以拿來對照，不是門檻。沒有時是 0 |
| `watches[].notified` | `true`：這次降到門檻以下，外掛已經通知過了（可能是定時查價先查到的），價格回到門檻以上之前不要再送 |
| `version` | 外掛版本 |
| `replaces` | 選填。外掛之前送過的另一個 endpoint（訂閱換了），請刪掉 |

建議的檢查（不過就回 400）：

- `endpoint` 是 https，host 在推播服務的白名單裡。Chrome 的是 `fcm.googleapis.com`。
- `keys.p256dh`、`keys.auth` 是 base64url，長度合理。
- `watches` 最多 20 筆，`target` 是正整數，`nindex`、`pid` 有長度上限（外掛是 64、160）。
- 依 IP 限制頻率：這支 API 不用登入，誰都能打。

### `POST {PUSH_API}/unsubscribe`

```json
{ "v": 1, "endpoint": "https://fcm.googleapis.com/fcm/send/…" }
```

刪掉這個訂閱和它的清單。找不到也回 2xx。

## 送推播

判斷規則跟外掛一樣（`core/shared/priceWatch.js` 的 `applyPrice`）：

- 價格降到 `target` 以下（含），而且這次還沒送過（`notified` 是 false）：送一次，記成已送。
- 價格回到 `target` 以上：清掉「已送」，之後再降下來會再送。

推播內容是 JSON，外掛自己組通知的文字（跟定時查價的通知一樣，有翻譯）：

```json
{ "v": 1, "type": "price_drop", "key": "tw_pec_momoshop-12345", "price": 899 }
```

- 加密用標準的 Web Push（RFC 8291 的 aes128gcm）和 VAPID（RFC 8292），PHP 可以用 `minishlink/web-push`。
- `TTL` 建議 24 小時：瀏覽器沒開時，推播服務會等到下次開瀏覽器再送，超過 TTL 就丟掉。
- `Urgency` 用 `normal`。
- 推播服務回 404 或 410：訂閱已經沒了，刪掉。回 429：照 `Retry-After` 延後。
- **每一則推播都要是外掛會發通知的**（訂閱是 `userVisibleOnly`）。不要送心跳之類不會通知的推播，
  Chrome 可能會自己跳出「已在背景更新」的通知。
- 查價的頻率由後端決定，比外掛的 3 小時短才有意義。

## VAPID 金鑰

- 產生一組 P-256 金鑰。私鑰只放在後端的 secret；公鑰（base64url）給外掛 build 時的 `WEB_PUSH_VAPID_KEY`。
- 盡量不要換。真的要換的話：外掛新版會用新公鑰重新訂閱（舊的訂閱會取消），但還沒更新的外掛仍然綁舊公鑰，
  所以過渡期兩把私鑰都要留著，依 `/subscribe` 帶來的 `vapid` 挑。

## 隱私

開了推播之後，這些資料會送到後端：推播的 endpoint 和兩把加密金鑰、追蹤的商品（`nindex`、`pid`）、門檻、
外掛看到的價格、外掛版本。不送登入資訊、商品名稱和網址。

原本這些都只存在使用者的瀏覽器裡，所以隱私權政策和 Chrome Web Store 的資料使用聲明要補上這段。

## 本機測試

1. 產生一組測試用的 VAPID 金鑰（例如 `npx web-push generate-vapid-keys`）。私鑰不要 commit。
2. 用 `PUSH_API=<本機假後端的網址>`、`WEB_PUSH_VAPID_KEY=<公鑰>` build。
3. 要用正式版 Google Chrome：Chromium 沒有 Google 的金鑰，連不上 FCM，訂閱會失敗。
4. 開通知、追蹤一件商品，假後端會收到 `/subscribe`。拿裡面的訂閱和私鑰，用 `web-push` 送上面格式的推播。
