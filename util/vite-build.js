import "dotenv/config"
import { build } from "vite"
import { svelte } from "@sveltejs/vite-plugin-svelte"
import path from "path"
import * as url from "url"

const __dirname = url.fileURLToPath(new URL(".", import.meta.url))
const root = path.resolve(__dirname, "..")

const isWatch = process.argv.includes("--watch")
const isDev = process.env.NODE_ENV === "development"

if(process.env.HAWK_TEST_TOKEN) {
  // 正式版的 build（build、build:v2、build:safari）和 CI 都是做要發佈的套件，token 會以明文包進背景程式：一律不 build。
  // Safari 版在本機 build，只印警告很容易漏看
  if(process.env.CI || !isDev) {
    throw new Error("HAWK_TEST_TOKEN 只能用在本機測試的 build:dev 或 watch，正式版的 build 和 CI 不能帶（檢查 .env 和 ENV_FILE secret）")
  }
  console.warn("\n⚠ HAWK_TEST_TOKEN 有設定：AI 助理固定用這個 token，這個 build 只能自己測試，不能發佈\n")
}

const fileList = [
  "js/content.bundle",
  "js/content.listener",
  "js/background.bundle",
  "js/frontend.bundle",
  "js/iframe/biggo.internal.listener",
  "js/frontend/loader/mlt",
  "js/frontend/loader/idleCashback",
  "js/frontend/loader/imageSearch",
  "js/frontend/loader/compare",
  "js/injection/SPA",
  "pages/popmenu/script/popmenu",
  "pages/privacy/page",
  "pages/price_history/relay",
]

const dir = "./biggo"
const outputDir = "./dist"

async function buildEntry(name) {
  const inputPath = path.resolve(root, `${dir}/${name}.js`)
  const outDir = path.resolve(root, outputDir, path.dirname(name))
  const fileName = path.basename(name)

  await build({
    configFile: false,
    root,
    plugins: [
      svelte({
        emitCss: false,
        compilerOptions: {
          css: "injected"
        },
        onwarn(warning, handler) {
          if (warning.code?.startsWith("a11y")) return
          handler(warning)
        }
      })
    ],
    resolve: {
      alias: {
        "@core": path.resolve(root, "./biggo/js/core/"),
        "@shared": path.resolve(root, "./biggo/js/core/shared"),
        "@background": path.resolve(root, "./biggo/js/libs"),
        "@": path.resolve(root, "./biggo/js")
      }
    },
    define: {
      "process.env.NODE_ENV": JSON.stringify(process.env.NODE_ENV || "production"),
      "process.env.API_DOMAIN": JSON.stringify("extension.biggo.com"),
      "process.env.BROWSER": JSON.stringify(process.env.BROWSER || ""),
      "process.env.ACCOUNT_DOMAIN": JSON.stringify("account.biggo.com"),
      "process.env.MANIFEST_VERSION": JSON.stringify(process.env.MANIFEST_VERSION || ""),
      "process.env.GA_API_SECRET": JSON.stringify(process.env.GA_API_SECRET || ""),
      "process.env.GA_MEASUREMENT_ID": JSON.stringify(process.env.GA_MEASUREMENT_ID || ""),
      // 歷史價格面板（drag.php）和它用到的 API（歷史價格、規格、收藏）打哪個網域。預設跟其他 API 一樣是正式站，
      // 測 dev 時設成 dev 的網域；外掛的登入、看相似、popup 等不受影響（中轉頁 pages/price_history/relay.js 也照這個網域）
      "process.env.PRICE_HISTORY_DOMAIN": JSON.stringify(process.env.PRICE_HISTORY_DOMAIN || "extension.biggo.com"),
      // 工具列 popup 裡的遠端頁面（/popmenu/*.php）從哪個網域載。預設正式站，測 dev 的 popup 頁面時設成 dev 的網域；
      // 只換 popup 的 iframe，外掛的登入、其他 API 還是打 API_DOMAIN
      "process.env.POPUP_DOMAIN": JSON.stringify(process.env.POPUP_DOMAIN || "extension.biggo.com"),
      // 一鍵比價服務的網址（libs/comparePresets.js）。沒填就是正式站；接測試環境、本機時填那邊的網址（見 .env.example）
      "process.env.COMPARE_API": JSON.stringify(process.env.COMPARE_API || "https://extension.biggo.com/api/llm/compare"),
      // 一鍵比價面板的 AI 助理（sparrowhawk 的 /api/v1/spa/agent/ext/message，libs/compareChat.js 的 chatUrl）。
      // 沒給的話打商品那個地區的 BigGo 網站（正式站）；測 dev 時設成 dev 的完整網址，所有地區都打它
      "process.env.HAWK_API": JSON.stringify(process.env.HAWK_API || ""),
      // 降價通知的推播（libs/webPush.js）：後端 API 和 VAPID 公鑰。兩個都有才啟用，後端還沒上線前留空
      "process.env.PUSH_API": JSON.stringify(process.env.PUSH_API || ""),
      "process.env.WEB_PUSH_VAPID_KEY": JSON.stringify(process.env.WEB_PUSH_VAPID_KEY || ""),
      // 只給本機測試：AI 助理固定用這個主站 BG_AT，不管外掛的登入（libs/compareChatStream.js）。
      // token 會被包進 dist，絕對不要拿有設這個的 build 去發佈
      "process.env.HAWK_TEST_TOKEN": JSON.stringify(process.env.HAWK_TEST_TOKEN || ""),
    },
    build: {
      outDir,
      emptyOutDir: false,
      lib: {
        entry: inputPath,
        formats: ["iife"],
        name: fileName.replace(/[.-]/g, "_"),
        fileName: () => `${fileName}.rollup.js`,
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        }
      },
      sourcemap: isDev ? "inline" : false,
      minify: false,
      terserOptions: isDev ? undefined : {
        output: {
          comments: function (node, comment) {
            var text = comment.value
            var type = comment.type
            if (type == "comment2") {
              return /@preserve|@license|@cc_on/i.test(text)
            }
          },
        },
      },
      watch: isWatch ? {} : null,
    },
    logLevel: "info",
  })
}

async function buildAll() {
  if (isWatch) {
    // In watch mode, build all entries concurrently (each watches independently)
    await Promise.all(fileList.map(name => buildEntry(name)))
  } else {
    // Sequential builds for cleaner output
    for (const name of fileList) {
      console.log(`\nBuilding ${name}...`)
      await buildEntry(name)
    }
  }
}

buildAll().catch(err => {
  console.error(err)
  process.exit(1)
})
