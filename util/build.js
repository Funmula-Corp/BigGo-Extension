import "dotenv/config"
import { execSync } from "child_process"
import fs from "fs"
import { createRequire } from "module"
const require = createRequire(import.meta.url)

const manifestBase = require("../biggo/manifest.base.json")
const manifestV2 = require("../biggo/manifest.v2.json")
const manifestV3 = require("../biggo/manifest.v3.json")
const manifestBigGoDomain = require("../biggo/manifest.biggo.json")
const manifestSafari = require("../biggo/manifest.safari.json")
const pkg = require("../package.json")

const env = process.env.NODE_ENV || "production"
const manifestVersion = +process.env.MANIFEST_VERSION || 3
const browser = process.env.BROWSER || "chrome"

const isProduction = env === "production"

if(isProduction) {
  // clear
  execSync("rm -rf ./dist; mkdir ./dist")
}

// copy assets
const assetsPath = [
  "_locales",
  "icons",
  "images",
  "pages",
  "style",
  "template",
]

if(manifestVersion == 2) {
  assetsPath.push("background.html")
}

// 不進外掛的檔案：開發工具在子目錄自動產生的 CLAUDE.md（已經 gitignore，只有本機有，CI 的 checkout 沒有）
const excludedAssets = ["CLAUDE.md"]

for (const path of assetsPath) {
  // 用 Node 內建的複製，不依賴 cp 的旗標：--update=none 要 coreutils 9.3 以上，-n 在新版會印棄用警告。
  // 正式建置一律覆蓋；開發建置不覆蓋 dist 裡已經有的檔案（跟原本的 --update=none 一樣）。
  // dist 裡已經有同名目錄時是合併進去，不會像 cp -R 那樣多出一層 dist/pages/pages。
  fs.cpSync(`biggo/${path}`, `dist/${path}`, {
    recursive: true,
    force: isProduction,
    filter: src => !excludedAssets.includes(src.split(/[\\/]/).pop()),
  })
}

execSync(`rm -rf ./dist/pages/popmenu/script`, {stdio: 'inherit'})
// 中轉頁的原始碼：vite 建置成 relay.rollup.js（要代入網域），原始碼不放進外掛
execSync(`rm -f ./dist/pages/price_history/relay.js`, {stdio: 'inherit'})

// build dist
execSync(`npx cross-env NODE_ENV=${env} MANIFEST_VERSION=${manifestVersion} BROWSER=${browser} node util/vite-build.js`, {stdio: 'inherit'})

const domains = manifestBigGoDomain.map(dn => `https://*.${dn}/*`)

// fix manifest domain
manifestBase.externally_connectable.matches = [
  ...manifestBase.externally_connectable.matches,
  ...domains
]

manifestBase.content_scripts.forEach((list, index) => {
  if(list.js.length === 1 && list.js[0] === "js/iframe/biggo.internal.listener.rollup.js") {
    manifestBase.content_scripts[index].matches = [
      ...manifestBase.content_scripts[index].matches,
      ...domains
    ]
  }
})

manifestV2.permissions = [
  ...manifestV2.permissions,
  ...domains
]

manifestV3.host_permissions = [
  ...manifestV3.host_permissions,
  ...domains
]

// build manifest
let manifest = manifestBase
if(manifestVersion === 3) {
  manifest = {...manifest, ...manifestV3}
}

if(manifestVersion === 2) {
  manifest = {...manifest, ...manifestV2}
}

if(browser === "safari") {
  manifest = {...manifest, ...manifestSafari}
}

manifest.version = pkg.version

const { version } = pkg
let [breakVersion, commonVersion, fixVersion] = version.split(".")

if(manifestVersion === 2) {
  breakVersion = 2
  commonVersion = +commonVersion + 3
  manifest.version = `${breakVersion}.${commonVersion}.${fixVersion}`
}

fs.writeFileSync("dist/manifest.json", JSON.stringify(manifest))
