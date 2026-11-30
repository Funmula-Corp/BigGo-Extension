import { post } from "./util"
import { getConfig } from "@shared/config"

/**
 * 把外掛的設定存回帳號（跟設定頁 member/account 送的 /api/set_config.php 同一個格式）。
 * 沒存回去的話，下次同步登入狀態時會被帳號裡的舊設定蓋回來。
 * 後端沒帶的開關一律當成開，所以外掛有的開關都要帶上；promocode（優惠碼）外掛已經沒有這個功能，不帶，維持後端的預設。
 * 沒登入時後端回 401，設定只留在這個瀏覽器。
 */
export async function syncToServer() {
  const { pageFeature } = await getConfig()
  const url = `https://${process.env.API_DOMAIN}/api/set_config.php`
  return post(url, {
    price_history: pageFeature.priceHistory ? 1 : 0,
    more_like_this: pageFeature.moreLikeThis ? 1 : 0,
    google_query: pageFeature.searchEngineSuggest ? 1 : 0,
    block_setting: pageFeature.blockSetting ? 1 : 0,
    image_search_context: pageFeature.imageSearchContext ? 1 : 0,
    image_search_page: pageFeature.imageSearchPage ? 1 : 0,
    region: pageFeature.region,
  })
}
