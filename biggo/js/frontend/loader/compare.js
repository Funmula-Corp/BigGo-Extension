import * as Compare from "../compare"
import { COMPARE_GLOBAL_VAR_NAME } from "./global"

;(global => {
  Compare.open(global[COMPARE_GLOBAL_VAR_NAME])

  window.addEventListener("message", e => {
    if(e.data !== COMPARE_GLOBAL_VAR_NAME) {
      return
    }

    Compare.open(global[COMPARE_GLOBAL_VAR_NAME])
  })
})(window)
