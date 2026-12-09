import { getQueryVariable, getNindexRegion } from "../../util.shared"

export const isInListBlock = (nindex) => {
  return [].includes(nindex)
}

export const getUrlMatch = (url, regex) => {
  return new RegExp(regex).exec(url)
}

export const getIdWithRegexp = (url, regex, template="%1", config={}) => {
  let match = getUrlMatch(url, regex)
  let pid

  if(match) {
    pid = match[1]
  }

  // TODO 改成自適應數量 適配足夠的
  // TODO 目前只支援到2個 之後可以改成支援多個
  // TODO 支援負數%
  if(template && match) {
    pid = template.replace("%1", match[1])
    if(template.indexOf("%2") > -1 && match.length > 2) {
      pid = template.replace("%2", match[2])
      if(pid.indexOf("%1") > -1) {
        pid = pid.replace("%1", match[1])
      }
    }
  }

  if("len" in config && "pad" in config && config.len && pid.includes("%p") && +config.len > pid.length) {
    pid = pid.replace("%p", Array(config.len - (pid.length - 2)).fill().map(_ => config.pad).join())
  }

  return {match, pid}
}

export const getParser = (url, nindex, config) => {
  const isUppercase = !!config.uppercase
  const isLowercase = !!config.lowercase

  let regex = config.match || ""
  let query = config.query || ""
  let template = config.template || "%1"

  // init parameter
  let match = []
  let pid = ""

  if(!isInListBlock(nindex)) {
    // check regexp
    if(regex) {
      // 都包裝成array統一處理
      if(!Array.isArray(regex)) {
        regex = [regex]
      }
      if(!Array.isArray(template)) {
        template = [template]
      }

      // 取得結果
      const tmp = regex
        .map((re, index) => getIdWithRegexp(url, re, template[index]||template[0]), config)
        .filter(obj => obj.pid)
      if(tmp.length > 0) {
        match = tmp[0].match
        pid = tmp[0].pid
      }
    }

    // check url search query
    if(query) {
      pid = getQueryVariable(url, query) || pid
    }
  }

  // custom rule
  if(nindex === "tw_pmall_rakuten") {
    if(match[1] && match[2]) {
      return `${match[1]}_${match[2].toUpperCase()}`
    }
  }

  if(isUppercase) {
    pid = pid.toUpperCase()
  }

  if(isLowercase) {
    pid = pid.toLowerCase()
  }

  return pid
}

/**
 * 用 eclist 的 ptn 認出網址是哪個電商的商品頁，回 nindex（認不得回空字串）。
 * domain map 是用 sites_v3 建的，伺服器照使用者的地區只回那個地區的網站；eclist 不分地區，
 * 所以使用者地區以外的電商（例如台灣的使用者逛日本 Amazon）靠這裡認。
 * - 跳過使用者自己地區的（skipRegion）：自己地區的網站以 domain map 為準，這裡只補國外的。
 * - 拿「網域＋路徑」比，不看 query，?u=www.amazon.co.jp 這種網址不會被認成日本 Amazon。
 * - ptn 大多只寫網域，少數帶路徑（例如 www\.nike\.com\/tw\/）。比中的地方要對齊網域：
 *   從網域開頭或「.」後面開始，一路比到網域結尾（帶路徑的再比進路徑），所以 www\.amazon\.com 不會比中 www.amazon.com.au。
 * - 有些 ptn 只寫主網域（yahoo\.co\.jp 連新聞都比得中），所以還要照那筆的 match 抓得到商品 ID 才算，只認商品頁。
 * - 好幾筆都符合時挑比中最長的（帶路徑的比只寫網域的精確），一樣長就照 eclist 的順序。
 *   同一個網站分 bid／mall 兩筆的（蝦皮），後面還有 resolveTrueNindex 會再判斷。
 * @param {Object<string, {ptn?: string}>} list transformECList 轉過的 eclist
 * @param {string} url
 * @param {string} [skipRegion] 使用者的地區，用 nindex 的寫法（泰國是 thai）
 * @returns {string}
 */
export const getNindexFromECList = (list, url, skipRegion="") => {
  let target, hostLength
  try {
    const {protocol, hostname, pathname} = new URL(url)
    if(protocol !== "https:" && protocol !== "http:") {
      return ""
    }
    target = hostname + pathname
    hostLength = hostname.length
  } catch(e) {
    return ""
  }

  const found = []
  for(const nindex in list || {}) {
    const ptn = list[nindex] && list[nindex].ptn
    if(!ptn || typeof ptn !== "string" || nindex.startsWith("biggo") || (skipRegion && getNindexRegion(nindex) === skipRegion)) {
      continue
    }

    let regex
    try {
      regex = new RegExp(ptn, "g")
    } catch(e) {
      continue
    }

    let length = 0
    for(const match of target.matchAll(regex)) {
      const start = match.index
      const end = start + match[0].length
      if((start === 0 || target[start - 1] === ".") && start < hostLength && end >= hostLength) {
        length = Math.max(length, match[0].length)
      }
    }
    if(length) {
      found.push({nindex, length})
    }
  }

  // sort 是穩定的，一樣長的照 eclist 的順序
  found.sort((a, b) => b.length - a.length)
  // match 寫壞的（new RegExp 丟例外）當成抓不到商品 ID，跳過；不然那個網域上每一頁的判斷都會失敗
  const hit = found.find(({nindex}) => {
    try {
      return getProductId(list, nindex, url)
    } catch(e) {
      return ""
    }
  })
  return hit ? hit.nindex : ""
}

export const getProductId = (list, nindex, url) => {
  let pid = ""
  if(list[nindex]) {
    const current = list[nindex]
    pid = getParser(url, nindex, current)
  }

  pid = pid && pid.pid || pid || ""
  if(typeof pid === "string") {
    return pid
  }
  return ""
}

export default {getIdWithRegexp, getProductId}