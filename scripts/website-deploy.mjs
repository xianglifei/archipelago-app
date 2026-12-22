// 官网部署 + 下载地址同步(qundao.app / www.qundao.app,Workers static assets)
//
// 做三件事:
//   1. 确定最新正式版 DMG 直链(--url 优先;否则按 package.json 版本从更新源推导),HEAD 探活——
//      不允许把官网下载按钮指向 404
//   2. 把 website/{,zh-tw/,en/,ja/,ko/}download.html 五份下载页的 Mac 下载按钮 href 指到该直链,
//      并同步按钮下方状态行的版本号标注「v<版本> · Apple Silicon」(版本从 DMG 文件名解析,
//      Windows 先占号时也比 package.json 权威);设计稿激活态标记已在,若设计稿重建把按钮
//      还原成「待配置」态,这里会响亮报错并给出恢复指引
//   3. 组装 website/.site/(五语六页/_headers/assets/invite-hero.webp)并 wrangler deploy,
//      部署后按域探活(见第 6 节口径)并校验线上五语下载页已含目标直链、新功能页与定价页已上最新内容
//
// 用法:
//   npm run website:deploy                      # 按 package.json 版本推导直链
//   node scripts/website-deploy.mjs --url <url> # 发版链/release.mjs 用:传刚上传的直链
//   node scripts/website-deploy.mjs --no-write  # 只部署不改仓库文件(要求当前 href 已是目标直链)
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DEFAULT_CF_BEACON_TOKEN, injectCfBeacon } from './website-beacon-core.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const siteDir = path.join(root, 'website')
const stageDir = path.join(siteDir, '.site')

function fail(msg) {
  console.error(`✗ ${msg}`)
  process.exit(1)
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : undefined
}

// curl 多通道:直连 → 本机代理 → 公共解析(1.1.1.1)+ --resolve 兜底
// (本机/代理节点 resolver 不稳或负缓存时,借 1.1.1.1 拿边缘 IP 直连,验证的是我们真正负责的 CF 边缘链路)
function curlCode(url, extra = []) {
  const r = spawnSync('curl', ['-sI', '-m', '8', '-o', '/dev/null', '-w', '%{http_code}', ...extra, url], { encoding: 'utf8' })
  return r.stdout
}
function viaProxy(url) {
  return curlCode(url, ['-x', 'http://127.0.0.1:7897'])
}
function resolveAny(url) {
  const m = url.match(/^https:\/\/([a-z0-9.]+)\//)
  if (!m) return '000'
  for (const host of [m[1], 'www.qundao.app']) {
    const dig = spawnSync('dig', ['@1.1.1.1', '+short', '+time=2', '+tries=1', host, 'A'], { encoding: 'utf8' })
    const ip = (dig.stdout || '').split('\n').map((l) => l.trim()).filter((l) => /^\d+\./.test(l))[0]
    if (ip) {
      const c = curlCode(url, ['--resolve', `${m[1]}:443:${ip}`])
      if (c && c !== '000') return c
    }
  }
  return '000'
}
function codeAny(url) {
  return [curlCode(url), viaProxy(url), resolveAny(url)].find((c) => c && c !== '000') ?? '000'
}
function fetchAny(url) {
  for (const extra of [[], ['-x', 'http://127.0.0.1:7897']]) {
    const r = spawnSync('curl', ['-sL', '-m', '10', ...extra, url], { encoding: 'utf8' })
    if (r.stdout) return r.stdout
  }
  const m = url.match(/^https:\/\/([a-z0-9.]+)\//)
  if (m) {
    for (const host of [m[1], 'www.qundao.app']) {
      const dig = spawnSync('dig', ['@1.1.1.1', '+short', '+time=2', '+tries=1', host, 'A'], { encoding: 'utf8' })
      const ip = (dig.stdout || '').split('\n').map((l) => l.trim()).filter((l) => /^\d+\./.test(l))[0]
      if (ip) {
        const r = spawnSync('curl', ['-sL', '-m', '10', '--resolve', `${m[1]}:443:${ip}`, url], { encoding: 'utf8' })
        if (r.stdout) return r.stdout
      }
    }
  }
  return ''
}

// ---- 1. 目标直链 ----
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const feed = pkg.build?.publish?.[0]?.url
if (!feed) fail('package.json 的 build.publish 未配置更新源 URL,无法推导 DMG 直链')
const dmgUrl = arg('url') ?? new URL(`Archipelago-${pkg.version}-arm64.dmg`, feed).toString()
if (!/^https:\/\//.test(dmgUrl)) fail(`DMG 直链必须是 HTTPS:${dmgUrl}`)
console.log(`· 目标下载直链:${dmgUrl}`)

// ---- 2. 探活直链 ----
if (codeAny(dmgUrl) !== '200') fail(`DMG 直链探活失败(非 200):${dmgUrl}——不允许把官网指向不可下载的地址`)
console.log('✓ 直链探活 200')

// ---- 3. 同步下载按钮 href + 状态行版本号(五语下载页同步) ----
const dmgName = dmgUrl.split('/').pop() ?? ''
const verMatch = dmgName.match(/^Archipelago-(.+)-arm64\.dmg$/)
if (!verMatch) fail(`无法从 DMG 文件名解析版本号:${dmgName}(期望 Archipelago-<版本>-arm64.dmg)`)
const macVersion = verMatch[1]
const macStatusLabel = `v${macVersion} · Apple Silicon`
const anchorRe = /(<a class="download-action" href=")[^"]+(" aria-describedby="mac-status">)/
const statusRe = /(<p id="mac-status" class="availability">)[^<]*(<\/p>)/
const ldVersionRe = /("softwareVersion":")[^"]+(")/
const LOCALE_DIRS = ['zh-tw', 'en', 'ja', 'ko']
const dlTargets = ['download.html', ...LOCALE_DIRS.map((d) => `${d}/download.html`)]

for (const relPath of dlTargets) {
  const dlPath = path.join(siteDir, relPath)
  const html = fs.readFileSync(dlPath, 'utf8')
  if (!anchorRe.test(html)) {
    fail(
      `website/${relPath} 里找不到激活态 Mac 下载按钮(<a class="download-action" href=…>)。` +
        '多半是设计稿重建(build_site.py)把按钮还原成了「待配置」disabled 态——' +
        // (视觉定稿激活态标记已在 download.html;若被还原为「待配置」disabled 态,按上方报错恢复后重试。原设计归档在内部设计库,不在本公开仓。)
        '状态行文字随意恢复,本脚本会自动重写为「v<版本> · Apple Silicon」。'
    )
  }
  if (!statusRe.test(html)) {
    fail(`website/${relPath} 里找不到 Mac 状态行(<p id="mac-status" class="availability">)——检查文件结构是否被改动。`)
  }
  if (process.argv.includes('--no-write')) {
    console.log(`已指定 --no-write,跳过写入 website/${relPath}(要求当前 href 已是目标直链、状态行已是最新版本号)`)
    if (!html.includes(dmgUrl)) fail(`--no-write 但 website/${relPath} 当前 href 不是目标直链 ${dmgUrl}`)
    if (!html.includes(macStatusLabel)) fail(`--no-write 但 website/${relPath} Mac 状态行不是「${macStatusLabel}」`)
  } else {
    let next = html
      .replace(anchorRe, `$1${dmgUrl}$2`)
      .replace(statusRe, `$1${macStatusLabel}$2`)
    if (ldVersionRe.test(next)) {
      next = next.replace(ldVersionRe, `$1${macVersion}$2`)
    }
    if (next !== html) {
      fs.writeFileSync(dlPath, next)
      console.log(`✓ 下载按钮 href 与状态行版本号已更新并写回 website/${relPath}(记得随收尾提交)`)
    } else {
      console.log(`· website/${relPath} 下载按钮 href 与状态行版本号已是最新,无需改动`)
    }
  }
}

// ---- 4. 组装部署目录(五语六页 + _headers + robots.txt + sitemap.xml + assets/ 外置图 + 落地页插画;
//      README/wrangler.jsonc 不部署;whatsnew-archive.html 档案页刻意不上线——「更多版本历史」入口隐藏期,线上不可达) ----
const SITE_PAGES = ['index.html', 'pricing.html', 'download.html', 'whatsnew.html', 'terms.html', 'privacy.html']
fs.rmSync(stageDir, { recursive: true, force: true })
fs.mkdirSync(stageDir)
// llms.txt(2026-12-21):llmstxt.org 规范的 AI 入口文件——只放稳定锚点(定位/开源/仓库/入口),
// 易变信息(定价/积分包/对比页)刻意不写;docs 站的 llms.txt 由 fumadocs 自动生成,与本文件互链。
for (const name of [...SITE_PAGES, '_headers', 'robots.txt', 'sitemap.xml', 'llms.txt', 'invite-hero.webp']) {
  fs.copyFileSync(path.join(siteDir, name), path.join(stageDir, name))
}
for (const dir of LOCALE_DIRS) {
  fs.mkdirSync(path.join(stageDir, dir))
  for (const name of SITE_PAGES) {
    fs.copyFileSync(path.join(siteDir, dir, name), path.join(stageDir, dir, name))
  }
}
// 图片资源目录(2026-11-05 起三页图片外置,scripts/website-extract-assets.mjs 维护)
fs.cpSync(path.join(siteDir, 'assets'), path.join(stageDir, 'assets'), { recursive: true })

// ---- 4.5 注入 Cloudflare Web Analytics beacon(2026-12-19) ----
// 背景:账号 Web Analytics 里 qundao.app 是 Automatic setup(zone 级自动),但对 Workers 静态资产站
// 收不到数据(面板 visits/page views 恒 0,实测)——必须手动装 JS beacon 才有 PV/UV。
// token 注意:不是面板 URL 里的 siteTag!真 token 在 Web analytics → 站点 Actions → Manage site
// 页面的 JS Snippet 里(2026-12-19 实测 siteTag 当 token 用会静默丢数据,面板恒 0);
// 且站点 RUM 模式须选「Enable with JS Snippet installation」(自动注入对 Workers 静态资产站不生效)。
// 无 cookie、不违隐私承诺(privacy.html 无第三方追踪声明冲突)。
// 注入在组装环节做:源文件保持干净,只在 .site 产物里出现;只插 </head> 前,幂等可重跑。
// 同时放开 .site 产物里 <meta http-equiv="Content-Security-Policy"> 的 script-src 与 connect-src
// (放行 static.cloudflareinsights.com 与 cloudflareinsights.com),避免浏览器拦截 beacon 加载与上报。
let beaconCount = 0
for (const f of fs.readdirSync(stageDir, { recursive: true, withFileTypes: true })) {
  if (!f.isFile() || !f.name.endsWith('.html')) continue
  const abs = path.join(f.parentPath ?? f.path, f.name)
  const html = fs.readFileSync(abs, 'utf8')
  let next
  try {
    next = injectCfBeacon(html, DEFAULT_CF_BEACON_TOKEN)
  } catch (err) {
    fail(`.website 产物 ${f.parentPath ?? f.path}/${f.name} 注入 beacon 失败: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (next !== html) {
    fs.writeFileSync(abs, next)
    beaconCount++
  }
}
console.log(`✓ CF Web Analytics beacon 与对应 CSP 放行已注入 ${beaconCount} 个 HTML`)

// ---- 5. 部署 ----
// 落地页 worker 纯 JS:语法错=落地页整页空白(2026-10-26 usage 事故同类红线),部署前必检
const check = spawnSync('node', ['--check', 'website/invite-landing.js'], { cwd: root, encoding: 'utf-8' })
if (check.status !== 0) fail(`website/invite-landing.js 语法检查失败:\n${check.stderr || check.stdout}`)
const r = spawnSync('npx', ['wrangler', 'deploy', '-c', 'website/wrangler.jsonc'], { cwd: root, stdio: 'inherit' })
if (r.status !== 0) fail('wrangler deploy 失败(website/wrangler.jsonc:assets=website/.site,双 Custom Domain)')

// ---- 6. 探活 ----
// 页面(apex/www/下载页):必须 200(任何通道)。
// sea/api/usage:对齐 cloud postflight 口径——拿到非 5xx 的 HTTP 响应即算活(根路径 404 是 worker 正常应答);
// 它们不通=存量域受影响,必须立即回查 cloud。
const SLUGS = ['', 'pricing', 'download', 'whatsnew', 'terms', 'privacy']
const pages = [
  ...SLUGS.map((s) => `https://qundao.app/${s}`),
  ...LOCALE_DIRS.flatMap((d) => SLUGS.map((s) => `https://qundao.app/${d}/${s}`)),
  'https://qundao.app/robots.txt',
  'https://qundao.app/sitemap.xml',
  'https://qundao.app/llms.txt',
  'https://qundao.app/assets/og-zh.png',
  'https://qundao.app/assets/og-zh-tw.png',
  'https://qundao.app/assets/og-en.png',
  'https://qundao.app/assets/og-ja.png',
  'https://qundao.app/assets/og-ko.png',
]
const wwwUrl = 'https://www.qundao.app/'
const siblings = ['https://sea.qundao.app/', 'https://api.qundao.app/', 'https://usage.qundao.app/']
function pageOk(u) {
  return codeAny(u) === '200'
}
function wwwOk(u) {
  // www 既可同内容 200,也可配置 CF Redirect Rule 301/308 收口到 apex
  const c = codeAny(u)
  return c === '200' || c === '301' || c === '308'
}
function siblingOk(u) {
  const c = codeAny(u)
  return c !== '000' && !c.startsWith('5')
}
for (let attempt = 1; attempt <= 3; attempt++) {
  const badPages = [...pages.filter((u) => !pageOk(u)), ...(wwwOk(wwwUrl) ? [] : [wwwUrl])]
  const badSib = siblings.filter((u) => !siblingOk(u))
  console.log(`· 探活:${badPages.length + badSib.length === 0 ? '全通' : '未全通'}(attempt ${attempt}/3,新域名证书就绪可能需几分钟)`)
  if (badPages.length + badSib.length === 0) break
  if (attempt === 3) {
    if (badSib.length) fail(`存量域探活未通:${badSib.join(' ')}——sea/api/usage 受影响,立即回查 cloud 部署与 DNS!`)
    fail(`官网探活未通:${badPages.join(' ')}(新域名证书就绪可能需几分钟;稍后手动复查 https://qundao.app/ )`)
  }
  await new Promise((res) => setTimeout(res, 20000))
}

// ---- 7. 线上内容校验:五语下载页必须已含目标直链;各语定价/新功能/条款/隐私页必须已上最新内容 ----
const contentChecks = [
  { prefix: '', pricingText: '免费上岛，按需补给', whatsnewText: '新功能', termsText: '北京飞行无界科技有限公司' },
  { prefix: 'zh-tw/', pricingText: '免費上島，按需補給', whatsnewText: '新功能', termsText: '北京飛行無界科技有限公司' },
  { prefix: 'en/', pricingText: 'Free to start, top up as you go', whatsnewText: "What's New", termsText: 'Beijing Feixing Wujie Technology Co., Ltd.' },
  { prefix: 'ja/', pricingText: '無料ではじめて、必要な分だけチャージ', whatsnewText: '新機能・アップデート履歴', termsText: 'Beijing Feixing Wujie Technology Co., Ltd.' },
  { prefix: 'ko/', pricingText: '무료로 시작하고, 필요한 만큼만 충전하세요', whatsnewText: '새 기능', termsText: 'Beijing Feixing Wujie Technology Co., Ltd.' },
]
for (const chk of contentChecks) {
  const dl = fetchAny(`https://qundao.app/${chk.prefix}download`) || fetchAny(`https://www.qundao.app/${chk.prefix}download.html`)
  if (!dl.includes(dmgUrl)) fail(`线上 ${chk.prefix}download.html 未包含目标直链(可能吃到 CDN 旧缓存,等 max-age=300 过期后复查)`)
  if (!dl.includes(macStatusLabel)) fail(`线上 ${chk.prefix}download.html 未包含 Mac 版本号标注「${macStatusLabel}」(可能吃到 CDN 旧缓存,等 max-age=300 过期后复查)`)
  const wn = fetchAny(`https://qundao.app/${chk.prefix}whatsnew`) || fetchAny(`https://www.qundao.app/${chk.prefix}whatsnew.html`)
  if (!wn.includes(chk.whatsnewText)) fail(`线上 ${chk.prefix}whatsnew 页未包含预期内容(可能吃到 CDN 旧缓存,等 max-age=300 过期后复查)`)
  const pr = fetchAny(`https://qundao.app/${chk.prefix}pricing`) || fetchAny(`https://www.qundao.app/${chk.prefix}pricing.html`)
  if (!pr.includes(chk.pricingText)) fail(`线上 ${chk.prefix}pricing 页未包含预期内容(可能吃到 CDN 旧缓存,等 max-age=300 过期后复查)`)
  const tm = fetchAny(`https://qundao.app/${chk.prefix}terms`) || fetchAny(`https://www.qundao.app/${chk.prefix}terms.html`)
  if (!tm.includes(chk.termsText)) fail(`线上 ${chk.prefix}terms 页未包含预期内容(可能吃到 CDN 旧缓存,等 max-age=300 过期后复查)`)
  const pv = fetchAny(`https://qundao.app/${chk.prefix}privacy`) || fetchAny(`https://www.qundao.app/${chk.prefix}privacy.html`)
  if (!pv.includes('Waffo Pancake')) fail(`线上 ${chk.prefix}privacy 页未包含预期内容(可能吃到 CDN 旧缓存,等 max-age=300 过期后复查)`)
}
console.log(`✓ 官网部署完成:qundao.app / www.qundao.app 五语(简/繁/英/日/韩)全通,下载页已指向最新 DMG(标注 ${macStatusLabel})`)
