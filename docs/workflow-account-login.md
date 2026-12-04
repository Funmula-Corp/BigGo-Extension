# Account Token 與登入同步

### syncAccountToken — 取得並驗證 Token

`syncAccountToken` 透過 `wrapQueue("sync:accountToken")` 依序處理同步。最近 24 小時收過 `X-Ext-State` 時，例行檢查可沿用一天內的成功結果，否則沿用 30 分鐘。登入事件可用 `force=true` 立即重查。

| 帳號站或交換結果 | 擴充套件的處理 |
|---|---|
| `get_token.php` 回傳 JSON 空陣列 | 快取 `"[]"` 並更新成功時間，略過交換。 |
| 回傳 token 字串 | 呼叫 `login.php?src=extension`。成功導回外掛站後才快取 token、更新成功時間並標記登入。 |
| HTTP 錯誤、斷線、格式異常或交換失敗 | 回傳 `undefined`，保留既有登入狀態與成功快取。例行同步 30 分鐘後可重試。 |

登出會取消進行中的請求，並清除 token、成功時間與重試時間。

### syncLogin — 檢查登入狀態

`syncLogin` 透過 `wrapQueue("sync:login")` 序列化。它呼叫 `getMemberData` 確認登入狀態，例行檢查使用與 token 同步相同的間隔。

```
syncLogin(force?)
  │
  └─► wrapQueue("sync:login")
        │
        └─► syncLoginProcess(force?)
              │
              ├─ TIMEOUT = 一天或 30 分鐘
              │
              ├─ 讀 storage[STORAGE_KEY_LOGIN]
              │    isFirstTime = !loginStatus
              │
              ├─ 讀 storage[STORAGE_KEY_LOGIN_LAST_TIME]（預設 0）
              │    isOverTime = now - loginLast > TIMEOUT
              │
              ├─ isFirstTime || isOverTime || force ?
              │    │
              │    ├─ YES ──► getMemberData(force)
              │    │            │
              │    │            ├─ force || 已登入 → fetch API_DOMAIN/api/member.php
              │    │            └─ 否則 → return false
              │    │
              │    │         依 data 決定下一步
              │    │            ├─ false → return false
              │    │            ├─ 回應缺少 is_login → return undefined
              │    │            └─ 有會員狀態
              │    │                 ├─ User.setLogin(isLogin, data)
              │    │                 ├─ 存 STORAGE_KEY_LOGIN_LAST_TIME
              │    │                 ├─ setConfigFromServer（如有 extension_config）
              │    │                 └─ return isLogin
              │    │
              │    └─ NO ──► return !!JSON.parse(loginStatus)  ← 從 storage 讀取
              │
              └─► catch → return undefined
```

### 呼叫時序

`syncAccountToken` 和 `syncLogin` 通常成對呼叫：先取 token 再檢查登入。

| 觸發點 | syncAccountToken | syncLogin | 說明 |
|--------|-----------------|-----------|------|
| `firstStart()` (INSTALL) | `await`，無 force | `await`，**force=true** | 序列執行，確保安裝時立即檢查登入 |
| main IIFE | 無 force | 無 force | `.then()` chain，syncAccountToken 完成後才 syncLogin |

兩個啟動流程同時執行時，token 同步依序檢查快取。若 token 狀態無法確認，兩個流程都會略過此次會員檢查，繼續開啟歡迎頁或建立選單。
