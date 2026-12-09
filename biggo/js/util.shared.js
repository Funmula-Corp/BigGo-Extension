export function getSitesLang() {
  const langList = ["zh_TW", "zh_HK", "en_SG", "th_TH", "ja_JP", "id_ID", "ms_MY", "en_US", "hi_IN", "vi", "vi_VN", "es", "es_419", "pt_BR"]
  const uiLang = chrome.i18n.getUILanguage().replace("-", "_")
  const uiCountry = uiLang.split("_")[0]

  if(langList.includes(uiLang)) {
    return uiLang
  }

  for (const lang of langList) {
    const countryCode = lang.split("_")[0]
    if(uiCountry === countryCode) {
      return lang
    }
  }

  return "en_US"
}

export function i18n(key, param=[]) {
  return chrome.i18n.getMessage(key, param)
}

export function getNindexRegion(nindex) {
  if(!(nindex+"").match(/[a-z]{2,5}_[a-z0-9A-Z]+_[a-z0-9A-Z]+/)) {
    return "us"
  }

  return (nindex+"").split("_")[0]
}

export function getQueryVariable(url, variable, decode=false) {
  try {
    const urlObj = new URL(url)
    if(urlObj.searchParams.has(variable)) {
      return urlObj.searchParams.get(variable)
    }
  } catch (error) {}
  return null
}

export async function getTemplate(filepath) {
  try {
    const path = `template/${filepath}`
    const fsPath = chrome.runtime.getURL(path)
    return await fetch(fsPath).then(res => res.text())
  }catch(e) {
    return ""
  }
}

export function getPageImage(filepath) {
  const path = `pages/popmenu/images/${filepath}`
  try {
    return chrome.runtime.getURL(path)
  }catch(e) {
    return path
  }
}

export function getScriptDom(path) {
  const src = chrome.runtime.getURL(path)
  const dom = document.createElement("script")

  // 照頁面的編碼讀會讓非 UTF-8 頁面上的非 ASCII 字元變亂碼，固定用 UTF-8
  dom.charset = "utf-8"
  dom.src = src
  dom.async = false

  return dom
}

export function getNindexISO(nindex) {
  return getRegionISO(getNindexRegion(nindex))
}

export function getRegionISO(region) {
  const list = {
    sg: "en-sg",
    tw: "zh-tw",
    th: "th-th",
    thai: "th-th",
    jp: "ja-JP",
    id: "id-id",
    my: "en-my",
    ph: "en-ph",
    hk: "zh-hk"
  }

  if(list[region]) return list[region]
  return "en-US"
}

export async function replaceAsync(string, searchValue, replacer) {
  try {
    if (typeof replacer === "function") {
      var values = []
      String.prototype.replace.call(string, searchValue, function () {
        values.push(replacer.apply(undefined, arguments))
        return ""
      })
      return Promise.all(values).then(function (resolvedValues) {
        return String.prototype.replace.call(string, searchValue, function () {
          return resolvedValues.shift()
        })
      })
    } else {
      return Promise.resolve(
        String.prototype.replace.call(string, searchValue, replacer)
      )
    }
  } catch (error) {
    return Promise.reject(error)
  }
}

export function uuid() {
  var d = Date.now()
  if (typeof performance !== 'undefined' && typeof performance.now === 'function'){
    d += performance.now() //use high-precision timer if available
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
    var r = (d + Math.random() * 16) % 16 | 0
    d = Math.floor(d / 16)
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16)
  })
}

export function isFirefox() {
  try {
    return chrome.runtime.getURL("").startsWith("moz-extension://")
  }catch(e){}
  return false
}

export function isSafari() {
  return process.env.BROWSER === "safari"
}

export function isUrl(url) {
  try {
    new URL(url)
    return true
  }catch(e){}
  return false
}

export function chunk(arr, chunkSize) {
  const res = []
  for (let i = 0; i < arr.length; i += chunkSize) {
      const chunk = arr.slice(i, i + chunkSize)
      res.push(chunk)
  }
  return res
}

export async function sleep(ms) {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

export function arrayBufferToBase64(arrayBuffer) {
  var binary = ""
  var bytes = new Uint8Array(arrayBuffer)
  var len = bytes.byteLength
  for (var i = 0; i < len; i++) {
      binary += String.fromCharCode(bytes[i])
  }

  return btoa(binary)
}

/**
 * 以圖搜尋的上傳端點。form-data：method=upload_image、image=檔案；回 {result, key, url}。
 * 取代舊的 /api/imagesearch.php，請求與回應格式相同
 * （2026-11-28 用同一張圖比對過，兩支回的 key 一樣）。以圖搜尋目前只有台灣站有，所以網域固定。
 */
export const IMAGE_SEARCH_UPLOAD_URL = "https://biggo.com.tw/api/v1/spa/app/imagesearch"

/**
 * 這個歷史價格 id 是不是這件商品底下的規格。多規格商品（不同顏色、容量…）每個規格有自己的歷史價格，
 * id 的格式是「nindex-商品 id-規格」
 */
export function isSpecOf(spec, nindex, id) {
  const prefix = `${nindex}-${id}-`
  return typeof spec === "string" && spec.length > prefix.length && spec.startsWith(prefix)
}

export function base64ToArrayBuffer(base64) {
  const binaryString = atob(base64)
  const len = binaryString.length
  const bytes = new Uint8Array(len)
  for (var i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i)
  }
  
  return bytes.buffer
}

/** 以圖搜尋收的圖片最大多大（跟 BigGo 圖片搜尋、popup 首頁的檢查一致） */
export const IMAGE_SEARCH_MAX_BYTES = 20 * 1024 * 1024

/**
 * 以圖搜尋收的圖片格式，看檔頭判斷（不信任檔名和 Content-Type）。
 * @param {ArrayBuffer} buffer
 * @returns {"image/png"|"image/jpeg"|"image/webp"|""} 不是這三種回空字串
 */
export function imageSearchMimeType(buffer) {
  const bytes = new Uint8Array(buffer)

  // Check for PNG
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
      bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A) {
    return "image/png"
  }

  // Check for JPEG：只看開頭的 SOI 與第一個 marker（FF D8 FF）。
  // 不檢查結尾的 FF D9：相機、CDN 常在 EOI 後面多塞資料，解碼器都吃得下，檢查結尾會把這些正常圖片擋掉
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
    return "image/jpeg"
  }

  // Check for WEBP
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return "image/webp"
  }

  return ""
}

export function isImageSearchSupportFormat(buffer) {
  return !!imageSearchMimeType(buffer)
}
