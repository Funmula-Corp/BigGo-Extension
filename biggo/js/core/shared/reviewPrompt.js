import * as storage from "./storage"
import { isReviewed, setReviewed } from "./status"

/**
 * 什麼時候邀請使用者評分。
 *
 * 原本的規則是「只要沒按過略過或評價，就一直顯示」，所以剛安裝、第一次看商品頁就會被問。
 * 現在改成：用了一陣子、而且 BigGo 剛幫上忙之後才問；問過要隔一段時間；有上限；按過評分就不再問。
 *
 * 外掛無法知道使用者有沒有真的在商店留下評價，「按了去評分」就當作已評價。
 * 狀態存在瀏覽器（chrome.storage.local），不進帳號。
 */
export const REVIEW_RULES = {
  minInstallDays: 7,     // 安裝滿幾天才開始問
  minActiveDays: 3,      // 其中至少幾天有實際看過商品頁
  momentValidDays: 7,    // 「剛幫上忙」的時刻幾天內有效
  askWindowHours: 24,    // 一次邀請顯示多久（這段時間內換頁還看得到，只算一次）
  minGapDays: 14,        // 兩次邀請至少隔幾天
  maxAsksPerYear: 3,     // 365 天內最多問幾次
  snoozeDays: 60,        // 按「之後再說」之後安靜幾天
  maxSnoozes: 2,         // 按幾次「之後再說」就不再問
}

/** 算「剛幫上忙」的時刻 */
export const REVIEW_MOMENTS = ["mlt_cheaper_click", "image_search", "cashback_enable"]

const STORAGE_KEY = "review_prompt"
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const ACTIVE_DAYS_KEPT = 10

function today(now) {
  return new Date(now).toISOString().slice(0, 10)
}

async function load(now = Date.now()) {
  const saved = await storage.getItem(STORAGE_KEY, null)
  const state = saved && typeof saved === "object" ? saved : {}
  return {
    firstSeen: +state.firstSeen || now,
    activeDays: Array.isArray(state.activeDays) ? state.activeDays : [],
    lastMoment: state.lastMoment && +state.lastMoment.time ? state.lastMoment : null,
    asks: Array.isArray(state.asks) ? state.asks.filter(t => +t > 0) : [],
    snoozes: +state.snoozes || 0,
    snoozedUntil: +state.snoozedUntil || 0,
    done: !!state.done,
    isNew: !saved,
  }
}

async function save(state) {
  const { isNew, ...data } = state
  await storage.setItem(STORAGE_KEY, data)
}

/**
 * 純函式：依狀態決定現在要不要顯示邀請。
 * @returns {{show: boolean, reason: string}} reason 只給除錯和測試看
 */
export function decide(state, now = Date.now(), rules = REVIEW_RULES) {
  if (state.done) return { show: false, reason: "done" }
  if (now < state.snoozedUntil) return { show: false, reason: "snoozed" }
  if (now - state.firstSeen < rules.minInstallDays * DAY) return { show: false, reason: "too_new" }
  if (state.activeDays.length < rules.minActiveDays) return { show: false, reason: "not_active_enough" }

  const lastAsk = state.asks.length ? Math.max(...state.asks) : 0
  // 同一次邀請還在進行：繼續顯示，不重新計次
  if (lastAsk && now - lastAsk < rules.askWindowHours * HOUR) return { show: true, reason: "asking" }

  const moment = state.lastMoment
  if (!moment || now - moment.time > rules.momentValidDays * DAY) return { show: false, reason: "no_recent_moment" }
  // 這個時刻已經問過了，要有新的才再問
  if (moment.time <= lastAsk) return { show: false, reason: "moment_used" }
  if (lastAsk && now - lastAsk < rules.minGapDays * DAY) return { show: false, reason: "too_soon" }
  if (state.asks.filter(t => now - t < 365 * DAY).length >= rules.maxAsksPerYear) return { show: false, reason: "yearly_cap" }

  return { show: true, reason: "moment" }
}

/** 使用者今天有實際用到（看了商品頁）。一天只寫一次 storage */
export async function markActive(now = Date.now()) {
  const state = await load(now)
  const day = today(now)
  if (!state.isNew && state.activeDays.includes(day)) {
    return
  }

  state.activeDays = [...state.activeDays.filter(d => d !== day), day].slice(-ACTIVE_DAYS_KEPT)
  await save(state)
}

/** BigGo 剛幫上忙：點了更便宜的類似商品、以圖搜尋成功、啟用回饋 */
export async function markMoment(type, now = Date.now()) {
  if (!REVIEW_MOMENTS.includes(type)) {
    return
  }

  const state = await load(now)
  state.lastMoment = { type, time: now }
  await save(state)
}

/** 現在要不要顯示邀請。舊版的旗標（按過略過或評價）一律尊重，不再問 */
export async function shouldShow(now = Date.now()) {
  if (await isReviewed()) {
    return false
  }

  return decide(await load(now), now).show
}

/**
 * 記錄發生的事。
 * impression：邀請真的顯示在畫面上了（同一次邀請只計一次）
 * rate：按了去評分，之後不再問
 * snooze：按了之後再說／關閉
 * @returns {Promise<string>} 觸發這次邀請的時刻，給 GA 當 label
 */
export async function record(action, now = Date.now()) {
  const state = await load(now)
  const moment = state.lastMoment?.type || ""

  switch (action) {
    case "impression": {
      const lastAsk = state.asks.length ? Math.max(...state.asks) : 0
      if (lastAsk && now - lastAsk < REVIEW_RULES.askWindowHours * HOUR) {
        return moment
      }
      state.asks = [...state.asks.filter(t => now - t < 365 * DAY), now]
      break
    }
    case "rate":
      state.done = true
      // 舊旗標一起設定：網站端的提示、舊的判斷都看它
      setReviewed()
      break
    case "snooze":
      if (state.done) {
        return moment
      }
      state.snoozes += 1
      state.snoozedUntil = now + REVIEW_RULES.snoozeDays * DAY
      if (state.snoozes >= REVIEW_RULES.maxSnoozes) {
        state.done = true
      }
      break
    default:
      return moment
  }

  await save(state)
  return moment
}
