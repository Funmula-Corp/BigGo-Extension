/**
 * 決定 MLT 清單裡哪一筆可以貼「最低價」標籤。
 *
 * 後端（mlt.php?opt=exclude_self,dedupe,current,match）的清單已經不含目前商品，
 * 所以「第一筆」不再保證比使用者正在看的商品便宜；直接貼在第一筆會把更貴、或不同規格的
 * 商品標成最低價。這裡改成跟目前商品的價格比，後端有同款判斷（match）時只看同款。
 */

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
 * @param {Array<{nindex: string, id: string, price: number|string, match?: string}>} items 依價格由低到高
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
      if(item?.match === "same" && price < currentPrice && price < bestPrice) {
        best = item
        bestPrice = price
      }
    }

    return best ? itemKey(best) : null
  }

  // c. 還沒有同款判斷：第一筆（清單裡最便宜的）比目前便宜才貼
  return toPrice(items[0]?.price) < currentPrice ? itemKey(items[0]) : null
}
