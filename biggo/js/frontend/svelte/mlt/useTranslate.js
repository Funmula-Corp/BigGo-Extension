import useI18n from "../../hook/useI18n"
import useImagePath from "../../hook/useImagePath"

export default async function() {
  return {
    text: {
      x_items: await useI18n("x_items", ["%s"]),
      mlt_x_product_total: await useI18n("mlt_x_product_total", ["%s"]),
      close: await useI18n("close"),
      no_mlt_result: await useI18n("no_mlt_result"),
      mlt_load_failed: await useI18n("mlt_load_failed"),
      mlt_loading: await useI18n("mlt_loading"),
      cheaper: await useI18n("mlt_cheaper"),
      x_cheaper: await useI18n("mlt_x_cheaper", ["%s"]),
      more_options: await useI18n("mlt_more_options"),
      menu_collapse: await useI18n("mlt_menu_collapse"),
      menu_hide_site: await useI18n("mlt_menu_hide_site"),
      menu_settings: await useI18n("mlt_menu_settings"),
      site_hidden: await useI18n("mlt_site_hidden", ["%s"]),
      undo: await useI18n("mlt_undo"),
      manage: await useI18n("mlt_manage"),
      prev_page: await useI18n("mlt_prev_page"),
      next_page: await useI18n("mlt_next_page"),
      review_do_you_like: await useI18n("review_do_you_like"),
      review_report: await useI18n("review_report"),
      report_issue: await useI18n("report_issue"),
      review_skip: await useI18n("review_skip"),
      review_rate: await useI18n("review_rate"),
    },
    img: {
      trigger: await useImagePath("images/btn_biggo_icon@2x.png"),
      logo: await useImagePath("images/new-logo@3x.png"),
      bigicon: await useImagePath("images/bigcoin.png")
    }
  }
}
