/**
 * 決定 MLT 清單裡哪一筆可以貼「最低價」標籤。
 *
 * 後端（mlt.php?opt=exclude_self,dedupe,current,match）的清單已經不含目前商品，
 * 所以「第一筆」不再保證比使用者正在看的商品便宜；直接貼在第一筆會把更貴、或不同規格的
 * 商品標成最低價。這裡改成跟目前商品的價格比，後端有同款判斷（match）時只看同款。
 */

/**
 * 要不要貼「最低價」圖示（宣稱這一筆是同款而且最便宜）。目前關閉。
 *
 * 這個圖示的前提是後端的同款判斷（match === "same"）夠準。2026-11-28 用三批商品實測：
 * 家電這類型號又長又獨特的商品幾乎不會錯，但同系列多型號的 3C 有一半以上判錯
 * （羅技 G502 X 被對到 G502 HERO、Archer AX55 被對到 AX53），整體貼錯的比例大約四分之一。
 * 在同款判斷可靠之前，畫面上不宣稱同款，只用「更便宜」標籤陳述價格（isCheaperThanCurrent）。
 *
 * 關閉時 pickCheapestKey 不會被呼叫，所有比目前便宜的卡片都顯示「更便宜」。
 * promoteCheaperSame 的排序不受影響：判錯時被往前排的本來也是比較便宜的商品。
 */
export const SHOW_SAME_BADGE = false

/** 清單項目的識別：同一個 nindex + id 才是同一筆，不用陣列位置。 */
export function itemKey(item) {
  if(!item) {
    return ""
  }

  return `${item.nindex ?? ""}\n${item.id ?? ""}`
}

/** 價格可能是數字或字串（可能帶千分位），轉不出來回 NaN。 */
export function toPrice(value) {
  if(typeof value === "number") {
    return value
  }

  if(typeof value === "string" && value.trim() !== "") {
    return Number(value.replace(/,/g, ""))
  }

  return NaN
}

/**
 * price 是已知的價格而且比 currentPrice 低。0 或負數是後端沒有價格，不能當成比較便宜。
 * @param {number} price
 * @param {number} currentPrice
 */
function isLowerPrice(price, currentPrice) {
  return price > 0 && price < currentPrice
}

/**
 * 這一筆是不是比使用者正在看的商品便宜。只比價格，不管是不是同款：
 * 不同款但更便宜的商品（例如別的品牌的衛生紙）一樣有參考價值。
 * 拿不到目前商品的價格、或這一筆沒有價格（轉不成數字、0）時回 false。
 *
 * @param {{price: number|string}|null|undefined} item
 * @param {{price: number|string}|null|undefined} current 目前商品（後端回傳的 current）
 * @returns {boolean}
 */
export function isCheaperThanCurrent(item, current) {
  const currentPrice = toPrice(current?.price)
  return currentPrice > 0 && isLowerPrice(toPrice(item?.price), currentPrice)
}

/**
 * 畫面上要不要把這一筆算成「更便宜」（收合時的「N 個更便宜」、卡片上的標籤）。
 *
 * 後端（BigGo3 v4.9.229 起，帶 exclude_self 時）把結果分兩層：tier 1 是原本最相關的結果，
 * tier 2 是第一層不夠時補上的低相關結果，大多已經是不同商品（例如找 Dyson 收納夾補到的是
 * Dyson 的其他配件）。不同的東西比較便宜不值得特別標出來，所以第二層只有後端判為同款的才算。
 *
 * 沒有 tier（舊後端、或轉發的 extension.biggo.com 還沒放行這個欄位）時當作第一層，
 * 維持原本只比價格的行為。
 *
 * @param {{price: number|string, tier?: number, match?: string}|null|undefined} item
 * @param {{price: number|string}|null|undefined} current 目前商品（後端回傳的 current）
 * @returns {boolean}
 */
export function countsAsCheaper(item, current) {
  if(!isCheaperThanCurrent(item, current)) {
    return false
  }

  return item?.tier !== 2 || item?.match === "same"
}

/**
 * 把「同款而且比目前商品便宜」的項目提到最前面，其餘維持後端給的順序（價格由低到高）。
 *
 * 後端純粹照價格排，比較便宜的同款常被更便宜的福利品、舊款、小容量擠到後面幾頁
 * （實測 iPhone 17 Pro 的頁面，便宜的同款排在第 16 筆）。那一筆是使用者最該先看到的。
 *
 * 只提「同款而且更便宜」的，不把所有同款都往前排：不同款但更便宜的商品一樣有參考價值
 * （例如別的品牌的衛生紙），不該被比較貴的同款擠到後面。
 *
 * 拿不到目前商品的價格、或沒有符合的項目時，順序不變。
 *
 * @template T
 * @param {T[]} items 後端依價格由低到高
 * @param {{price: number|string}|null|undefined} current 目前商品（後端回傳的 current）
 * @returns {T[]} 新陣列，不改動傳入的陣列
 */
export function promoteCheaperSame(items, current) {
  if(!Array.isArray(items)) {
    return []
  }

  const currentPrice = toPrice(current?.price)
  if(!(currentPrice > 0)) {
    return [...items]
  }

  const isCheaperSame = item => item?.match === "same" && isLowerPrice(toPrice(item?.price), currentPrice)
  const promoted = items.filter(isCheaperSame)
  if(promoted.length === 0) {
    return [...items]
  }

  return [...promoted, ...items.filter(item => !isCheaperSame(item))]
}

/**
 * @param {Array<{nindex: string, id: string, price: number|string, match?: string}>} items 後端依價格由低到高；經過 promoteCheaperSame 後，便宜的同款在最前面
 * @param {{price: number|string}|null|undefined} current 目前商品（後端回傳的 current）
 * @returns {string|null} 要貼標籤那一筆的 itemKey；null 代表都不貼
 */
export function pickCheapestKey(items, current) {
  if(!Array.isArray(items) || items.length === 0) {
    return null
  }

  const currentPrice = toPrice(current?.price)

  // a. 拿不到目前商品的價格（舊後端、後端異常）：沒有比較基準，維持舊行為貼在第一筆
  if(!(currentPrice > 0)) {
    return itemKey(items[0])
  }

  // b. 後端有標同款：只在「同款而且比目前便宜」裡挑最便宜的；沒有就不貼
  const hasMatch = items.some(item => item?.match !== undefined && item?.match !== null)
  if(hasMatch) {
    let best = null
    let bestPrice = Infinity
    for(const item of items) {
      const price = toPrice(item?.price)
      if(item?.match === "same" && isLowerPrice(price, currentPrice) && price < bestPrice) {
        best = item
        bestPrice = price
      }
    }

    return best ? itemKey(best) : null
  }

  // c. 還沒有同款判斷（清單不會被 promoteCheaperSame 重排，第一筆就是最便宜的）：第一筆比目前便宜才貼
  return isLowerPrice(toPrice(items[0]?.price), currentPrice) ? itemKey(items[0]) : null
}
