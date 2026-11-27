import * as ImageSearch from "../imageSearch"
import { IMAGE_SEARCH_GLOBAL_VAR_NAME } from "./global"

;(global => {
  ImageSearch.open(global[IMAGE_SEARCH_GLOBAL_VAR_NAME])

  window.addEventListener("message", e => {
    if(e.data !== IMAGE_SEARCH_GLOBAL_VAR_NAME) {
      return
    }

    ImageSearch.open(global[IMAGE_SEARCH_GLOBAL_VAR_NAME])
  })
})(window)
