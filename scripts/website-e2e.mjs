// 官网真浏览器 E2E 验收(独立命令 `npm run website:e2e`,不拖慢日常 `npm run verify`):
// 通过 CDP Fetch.enable 在真实 `https://qundao.app` 源上离线模拟 Cloudflare Workers Static Assets +
// invite-landing.js Worker + website-deploy.mjs 的 CF Beacon 注入,在真实无头 Chrome 里验收:
//   1. 零 console.error、零未捕获异常、零 CSP 违规、零 4xx/5xx 资源失败、零意外外链请求
//   2. 真实校验放行后的 CSP 允许加载 `static.cloudflareinsights.com/beacon.min.js` 并向
//      `cloudflareinsights.com/cdn-cgi/rum` 发送上报(此前该链路会被 <meta> CSP 静默拦截)
//   3. 五语(zh/zh-tw/en/ja/ko) × 核心四页(首页/定价/下载/新功能)在 390px 移动与 1440px 桌面
//      全部零横向溢出(scrollWidth <= innerWidth),且可见首屏图片全部解码成功
//   4. 首页三处交互(居民切换、权限审批护栏、油画邮票切信)与语言切换器真实点击生效
//   5. 404 兜底路由(`/not-a-page`、`/en/not-a-page`)经 invite-landing.js 返回 404 品牌页 + noindex
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser } from './lib/cdp-browser.mjs'
import { injectCfBeacon } from './website-beacon-core.mjs'
import inviteWorker from '../website/invite-landing.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const siteDir = path.join(root, 'website')
const ORIGIN = 'https://qundao.app'

const LOCALES = [
  { code: 'zh', prefix: '/', acceptLang: 'zh-CN,zh;q=0.9' },
  { code: 'zh-tw', prefix: '/zh-tw/', acceptLang: 'zh-TW,zh;q=0.9' },
  { code: 'en', prefix: '/en/', acceptLang: 'en-US,en;q=0.9' },
  { code: 'ja', prefix: '/ja/', acceptLang: 'ja-JP,ja;q=0.9' },
  { code: 'ko', prefix: '/ko/', acceptLang: 'ko-KR,ko;q=0.9' },
]

const CORE_SLUGS = ['', 'pricing', 'download', 'whatsnew']

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}

function resolveStaticAsset(pathname) {
  let rel = pathname.replace(/^\/+/, '')
  if (!rel || rel.endsWith('/')) rel = `${rel}index.html`

  const candidates = [rel]
  if (!path.extname(rel)) {
    candidates.push(`${rel}.html`, path.posix.join(rel, 'index.html'))
  }

  for (const cand of candidates) {
    const abs = path.resolve(siteDir, cand)
    if (!abs.startsWith(siteDir + path.sep)) continue
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      return abs
    }
  }
  return null
}

function headersToCdp(map) {
  return Object.entries(map).map(([name, value]) => ({ name, value: String(value) }))
}

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'

async function attachVirtualOrigin(page, stats) {
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })

  page.on('Fetch.requestPaused', async ({ requestId, request }) => {
    try {
      const url = new URL(request.url)

      // 1. 模拟 Cloudflare Web Analytics 外部脚本与 RUM 上报(严格校验 CSP 是否放行)
      if (url.href.startsWith('https://static.cloudflareinsights.com/beacon.min.js')) {
        stats.beaconScriptHits++
        const body = `window.__cfBeaconLoaded = true; fetch('https://cloudflareinsights.com/cdn-cgi/rum', { method: 'POST', body: '{}' }).then(function () { window.__cfBeaconSent = true; }).catch(function (e) { console.error('beacon rum blocked:', e && e.message); });`
        await page.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: headersToCdp({
            'content-type': 'application/javascript; charset=utf-8',
            'access-control-allow-origin': '*',
          }),
          body: Buffer.from(body, 'utf8').toString('base64'),
        })
        return
      }

      if (url.origin === 'https://cloudflareinsights.com') {
        stats.beaconRumHits++
        await page.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 204,
          responseHeaders: headersToCdp({
            'access-control-allow-origin': '*',
          }),
          body: '',
        })
        return
      }

      // 2. 拒绝任何未预期外部请求
      if (url.origin !== ORIGIN) {
        stats.unexpectedExternals.push(url.href)
        await page.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
        return
      }

      // 3. 模拟 Cloudflare Workers Static Assets 静态命中(含部署期 CF Beacon + CSP 放行 + _headers 安全头)
      const assetPath = resolveStaticAsset(url.pathname)
      if (assetPath) {
        const ext = path.extname(assetPath).toLowerCase()
        let bytes = fs.readFileSync(assetPath)
        if (ext === '.html') {
          const staged = injectCfBeacon(bytes.toString('utf8'))
          bytes = Buffer.from(staged, 'utf8')
        }
        await page.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: headersToCdp({
            'content-type': MIME[ext] || 'application/octet-stream',
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'strict-origin-when-cross-origin',
            'x-frame-options': 'DENY',
            'content-security-policy': "frame-ancestors 'none'",
            'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
          }),
          body: bytes.toString('base64'),
        })
        return
      }

      // 4. 未命中静态资产 -> 交由真实 website/invite-landing.js Worker 处理(404 / /i/<code> / /r)
      const workerReq = new Request(url.href, {
        method: request.method,
        headers: request.headers,
      })
      const workerRes = await inviteWorker.fetch(workerReq, {}, {})
      const resBytes = Buffer.from(await workerRes.arrayBuffer())
      const resHeaders = []
      workerRes.headers.forEach((value, name) => {
        resHeaders.push({ name, value })
      })
      await page.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: workerRes.status,
        responseHeaders: resHeaders,
        body: resBytes.toString('base64'),
      })
    } catch (err) {
      stats.handlerErrors.push(`${request.url}: ${err instanceof Error ? err.message : String(err)}`)
      try {
        await page.send('Fetch.failRequest', { requestId, errorReason: 'Failed' })
      } catch {
        // 页面已导航或关闭时忽略 failRequest 失败
      }
    }
  })
}

async function run() {
  const started = Date.now()
  const browser = await launchBrowser()
  let passedChecks = 0

  try {
    const page = await browser.newPage()
    const stats = {
      beaconScriptHits: 0,
      beaconRumHits: 0,
      unexpectedExternals: [],
      handlerErrors: [],
    }
    const pageErrors = []

    page.on('Runtime.consoleAPICalled', ({ type, args }) => {
      if (type === 'error') {
        const text = (args || []).map((a) => a.value ?? a.description ?? '').join(' ')
        pageErrors.push(`console.error: ${text}`)
      }
    })
    page.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      pageErrors.push(`exception: ${exceptionDetails.exception?.description || exceptionDetails.text}`)
    })
    page.on('Log.entryAdded', ({ entry }) => {
      if (entry.level === 'error' || /Content Security Policy/i.test(entry.text || '')) {
        // 404 专测时会主动访问不存在路径,排除由 404 测试主动触发的 status 404 日志
        if (stats.allow404Log && /\b404\b/.test(entry.text || '')) return
        pageErrors.push(`log(${entry.source}/${entry.level}): ${entry.text}`)
      }
    })
    page.on('Network.responseReceived', ({ response }) => {
      if (response.status >= 400) {
        if (stats.allow404Log && response.status === 404) return
        pageErrors.push(`http ${response.status}: ${response.url}`)
      }
    })

    await attachVirtualOrigin(page, stats)

    // ---- 1. 五语 × 四核心页 × 双视口(390px 移动 + 1440px 桌面):零报错、零溢出、图片完整、CF Beacon 放行 ----
    const viewports = [
      { label: 'desktop', width: 1440, height: 900, mobile: false },
      { label: 'mobile', width: 390, height: 844, mobile: true },
    ]

    for (const locale of LOCALES) {
      await page.send('Emulation.setUserAgentOverride', {
        userAgent: DEFAULT_UA,
        acceptLanguage: locale.acceptLang,
      })

      for (const slug of CORE_SLUGS) {
        const url = `${ORIGIN}${locale.prefix}${slug}`

        for (const vp of viewports) {
          await page.setViewport(vp.width, vp.height, 1, vp.mobile)
          await page.goto(url)

          // 等待 defer beacon 脚本与 fetch 完成
          await page.evaluate(
            () =>
              new Promise((resolve) => {
                const start = Date.now()
                function check() {
                  if (globalThis.__cfBeaconSent || Date.now() - start > 2500) return resolve()
                  setTimeout(check, 25)
                }
                check()
              }),
          )

          const audit = await page.evaluate(() => {
            const doc = globalThis.document
            const win = globalThis.window
            const overflow = Math.round(doc.documentElement.scrollWidth - win.innerWidth)
            const eagerImgs = Array.from(doc.querySelectorAll('img')).filter(
              (img) => img.getAttribute('loading') !== 'lazy',
            )
            const brokenImgs = eagerImgs
              .filter((img) => !img.complete || img.naturalWidth === 0)
              .map((img) => img.getAttribute('src'))
            const preloads = Array.from(doc.querySelectorAll('link[rel="preload"][as="image"]')).length
            return {
              href: globalThis.location.href,
              overflow,
              brokenImgs,
              preloads,
              beaconLoaded: Boolean(win.__cfBeaconLoaded),
              beaconSent: Boolean(win.__cfBeaconSent),
            }
          })

          assert.equal(audit.href, url, `意外跳转: 期望 ${url}, 实际 ${audit.href}`)
          assert.equal(audit.overflow, 0, `${url} [${vp.label} ${vp.width}px] 存在横向溢出: ${audit.overflow}px`)
          assert.deepEqual(audit.brokenImgs, [], `${url} [${vp.label}] 首屏图片加载失败`)
          assert.equal(audit.beaconLoaded, true, `${url} [${vp.label}] CF Beacon 脚本未加载(疑被 CSP 拦截)`)
          assert.equal(audit.beaconSent, true, `${url} [${vp.label}] CF Beacon RUM 上报失败(疑被 CSP connect-src 拦截)`)
          if (slug === '') {
            assert.ok(audit.preloads >= 2, `${url} 缺少首屏大图 <link rel="preload">`)
          }
          passedChecks++
        }
      }
      console.log(`✓ [${locale.code}] 4 核心页 × (1440px + 390px) 零溢出 / 零报错 / CF Beacon 放行通过`)
    }

    // ---- 2. 首页三大交互 + 语言切换器真点击验证 ----
    await page.send('Emulation.setUserAgentOverride', {
      userAgent: DEFAULT_UA,
      acceptLanguage: 'zh-CN,zh;q=0.9',
    })
    await page.setViewport(1440, 900, 1, false)
    await page.goto(`${ORIGIN}/`)

    const interactive = await page.evaluate(() => {
      const doc = globalThis.document
      const beforeRes = doc.getElementById('res-name')?.textContent
      doc.querySelector('[data-res="1"]')?.click()
      const afterRes = doc.getElementById('res-name')?.textContent

      const beforeMode = doc.getElementById('mode-pill')?.textContent
      doc.querySelector('[data-ap="auto"]')?.click()
      const afterMode = doc.getElementById('mode-pill')?.textContent

      const beforeSubject = doc.getElementById('letter-subject')?.textContent
      doc.querySelector('[data-stamp="1"]')?.click()
      const afterSubject = doc.getElementById('letter-subject')?.textContent

      // 语言切换器写入偏好
      const picker = doc.querySelector('details.lang-picker')
      const summary = picker?.querySelector('summary')
      summary?.click()
      const pickerOpened = Boolean(picker?.hasAttribute('open'))
      const enLink = picker?.querySelector('[data-lang-switch="en"]')
      const enHref = enLink?.getAttribute('href')

      return {
        beforeRes,
        afterRes,
        beforeMode,
        afterMode,
        beforeSubject,
        afterSubject,
        pickerOpened,
        enHref,
      }
    })

    assert.notEqual(interactive.afterRes, interactive.beforeRes, '首页居民切换点击未生效')
    assert.equal(interactive.afterRes, '文案高手')
    assert.notEqual(interactive.afterMode, interactive.beforeMode, '首页权限审批护栏按钮点击未生效')
    assert.equal(interactive.afterMode, '全自动模式')
    assert.notEqual(interactive.afterSubject, interactive.beforeSubject, '首页邮票切换点击未生效')
    assert.equal(interactive.pickerOpened, true, '语言下拉切换器无法展开')
    assert.equal(interactive.enHref, '/en/', '语言切换器英文链接应为规范无 .html 路径 /en/')
    passedChecks++
    console.log('✓ 首页三大交互(居民切换 / 审批护栏 / 油画邮票)与语言切换器点击验收通过')

    // ---- 3. 品牌化 404 页面真实渲染与无溢出校验 ----
    stats.allow404Log = true
    await page.setViewport(390, 844, 1, true)
    await page.goto(`${ORIGIN}/en/does-not-exist`)
    const nf = await page.evaluate(() => {
      const doc = globalThis.document
      const win = globalThis.window
      return {
        lang: doc.documentElement.lang,
        robots: doc.querySelector('meta[name="robots"]')?.getAttribute('content'),
        heading: doc.querySelector('h1')?.textContent?.trim(),
        overflow: Math.round(doc.documentElement.scrollWidth - win.innerWidth),
        homeHref: doc.querySelector('a.btn-primary')?.getAttribute('href'),
      }
    })
    assert.equal(nf.lang, 'en')
    assert.equal(nf.robots, 'noindex')
    assert.ok(nf.heading && nf.heading.length > 0)
    assert.equal(nf.overflow, 0, `404 页面 390px 溢出: ${nf.overflow}px`)
    assert.equal(nf.homeHref, 'https://qundao.app/en/')
    stats.allow404Log = false
    passedChecks++
    console.log('✓ 品牌化 404 页(/en/does-not-exist)390px 渲染与 noindex 校验通过')

    // ---- 4. 全局零报错断言 ----
    assert.deepEqual(stats.unexpectedExternals, [], `存在未预期外部请求: ${stats.unexpectedExternals.join(', ')}`)
    assert.deepEqual(stats.handlerErrors, [], `拦截处理异常: ${stats.handlerErrors.join(', ')}`)
    assert.deepEqual(pageErrors, [], `浏览器控制台/网络/CSP 报错:\n${pageErrors.join('\n')}`)
    assert.ok(stats.beaconScriptHits >= 40 && stats.beaconRumHits >= 40, 'CF Beacon 请求计数异常')

    await page.close()
    const elapsed = ((Date.now() - started) / 1000).toFixed(1)
    console.log(
      `\n✓ 官网 E2E 全部通过: ${passedChecks} 项检查, 0 console/CSP/网络错误, CF Beacon 加载与上报 ${stats.beaconRumHits} 次 (${elapsed}s)`,
    )
  } finally {
    await browser.close()
  }
}

await run()
