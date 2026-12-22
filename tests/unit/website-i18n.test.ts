import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'

const ROOT = join(__dirname, '..', '..')
const CORE_PAGE_NAMES = ['index.html', 'pricing.html', 'download.html', 'whatsnew.html']
const ALL_PAGE_NAMES = [...CORE_PAGE_NAMES, 'terms.html', 'privacy.html']

interface LocaleMeta {
  code: string
  prefix: string
  htmlLang: string
  footerBrand: string
  termsLabel: string
  privacyLabel: string
  usesEnScreenshots: boolean
  pricingUsdMarker: string
}

const LOCALES: LocaleMeta[] = [
  {
    code: 'zh',
    prefix: '',
    htmlLang: 'zh-CN',
    footerBrand: '群岛 Archipelago',
    termsLabel: '服务条款',
    privacyLabel: '隐私政策',
    usesEnScreenshots: false,
    pricingUsdMarker: '美元计价',
  },
  {
    code: 'zh-tw',
    prefix: 'zh-tw/',
    htmlLang: 'zh-TW',
    footerBrand: '群島 Archipelago',
    termsLabel: '服務條款',
    privacyLabel: '隱私權政策',
    usesEnScreenshots: false,
    pricingUsdMarker: '美元計價',
  },
  {
    code: 'en',
    prefix: 'en/',
    htmlLang: 'en',
    footerBrand: 'Archipelago',
    termsLabel: 'Terms of Service',
    privacyLabel: 'Privacy Policy',
    usesEnScreenshots: true,
    pricingUsdMarker: 'Priced in USD',
  },
  {
    code: 'ja',
    prefix: 'ja/',
    htmlLang: 'ja',
    footerBrand: 'Archipelago',
    termsLabel: '利用規約',
    privacyLabel: 'プライバシーポリシー',
    usesEnScreenshots: true,
    pricingUsdMarker: 'USD',
  },
  {
    code: 'ko',
    prefix: 'ko/',
    htmlLang: 'ko',
    footerBrand: 'Archipelago',
    termsLabel: '이용약관',
    privacyLabel: '개인정보 처리방침',
    usesEnScreenshots: true,
    pricingUsdMarker: 'USD',
  },
]

const SUBDIR_LOCALES = LOCALES.filter((l) => l.prefix !== '')
const ALL_30_PAGES = LOCALES.flatMap((l) => ALL_PAGE_NAMES.map((p) => `${l.prefix}${p}`))

function readSiteFile(relPath: string): string {
  return readFileSync(join(ROOT, 'website', relPath), 'utf8')
}

function extractHeadScript(html: string): string {
  const headMatch = html.match(/<head>[\s\S]*?<\/head>/)
  if (!headMatch) throw new Error('missing <head>')
  const scriptMatch = headMatch[0].match(/<script>([\s\S]*?)<\/script>/)
  if (!scriptMatch || !scriptMatch[1]) throw new Error('missing <head> inline <script>')
  return scriptMatch[1]
}

interface SimOptions {
  search?: string
  hash?: string
  languages?: string[]
  language?: string
  userAgent?: string
  storedLang?: string | null
  throwStorage?: boolean
  cookie?: string
}

function runHeadScript(file: string, opts: SimOptions = {}) {
  const code = extractHeadScript(readSiteFile(file))
  const store = new Map<string, string>()
  if (opts.storedLang) store.set('qundao-lang', opts.storedLang)

  let cookieStr = opts.cookie ?? ''
  const redirects: string[] = []
  const listeners = new Map<string, Array<(e: unknown) => void>>()

  const sandbox = {
    URLSearchParams,
    localStorage: {
      getItem(k: string) {
        if (opts.throwStorage) throw new Error('storage blocked')
        return store.get(k) ?? null
      },
      setItem(k: string, v: string) {
        if (opts.throwStorage) throw new Error('storage blocked')
        store.set(k, v)
      },
    },
    navigator: {
      userAgent: opts.userAgent ?? 'Mozilla/5.0',
      languages: opts.languages,
      language: opts.language ?? '',
    },
    location: {
      search: opts.search ?? '',
      hash: opts.hash ?? '',
      replace(url: string) {
        redirects.push(url)
      },
    },
    document: {
      get cookie() {
        return cookieStr
      },
      set cookie(val: string) {
        const pair = val.split(';')[0] ?? ''
        const eq = pair.indexOf('=')
        if (eq > 0) {
          const k = pair.slice(0, eq).trim()
          const v = pair.slice(eq + 1).trim()
          const map = new Map<string, string>()
          for (const part of cookieStr.split(';')) {
            const trimmed = part.trim()
            if (!trimmed) continue
            const i = trimmed.indexOf('=')
            if (i > 0) map.set(trimmed.slice(0, i), trimmed.slice(i + 1))
          }
          map.set(k, v)
          cookieStr = [...map.entries()].map(([ek, ev]) => `${ek}=${ev}`).join('; ')
        }
      },
      addEventListener(type: string, fn: (e: unknown) => void) {
        const arr = listeners.get(type) ?? []
        arr.push(fn)
        listeners.set(type, arr)
      },
    },
  }

  vm.runInNewContext(code, sandbox)

  return {
    redirects,
    getStored: () => store.get('qundao-lang') ?? null,
    getCookie: () => cookieStr,
    clickLangSwitch(lang: string) {
      const clickHandlers = listeners.get('click') ?? []
      const fakeAnchor = {
        getAttribute(name: string) {
          return name === 'data-lang-switch' ? lang : null
        },
      }
      const fakeEvent = {
        target: {
          closest(sel: string) {
            return sel === '[data-lang-switch]' ? fakeAnchor : null
          },
        },
      }
      for (const h of clickHandlers) h(fakeEvent)
    },
  }
}

describe('官网五语(简/繁/英/日/韩):静态元数据与资源契约', () => {
  for (const locale of LOCALES) {
    const pages = ALL_PAGE_NAMES.map((p) => `${locale.prefix}${p}`)

    it.each(pages)(`[${locale.code}] %s 声明 lang="${locale.htmlLang}"、CSP 放行内联脚本、含五语 hreflang 与切换菜单`, (file) => {
      const html = readSiteFile(file)
      expect(html).toContain(`<html lang="${locale.htmlLang}"`)
      expect(html).toContain("script-src 'unsafe-inline'")
      for (const hl of ['zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'x-default']) {
        expect(html).toContain(`rel="alternate" hreflang="${hl}"`)
      }
      const nav = html.match(/<nav class="site-page-nav"[\s\S]*?<\/nav>/)?.[0] ?? ''
      for (const code of ['zh', 'zh-tw', 'en', 'ja', 'ko']) {
        expect(nav).toContain(`data-lang-switch="${code}"`)
      }
      expect(nav).toContain('>简体中文</a>')
    })

    it.each(pages)(`[${locale.code}] %s 使用单层页脚：左侧品牌，右侧依次为联系邮箱、条款、隐私`, (file) => {
      const html = readSiteFile(file)
      const footer = html.match(/<footer class="site-footer"[\s\S]*?<\/footer>/)?.[0] ?? ''
      expect(footer).toBeTruthy()
      expect(footer).not.toContain('footer-top')
      expect(footer).not.toContain('footer-meta')
      expect(footer).not.toContain('footer-legal')
      expect(footer).not.toContain('data-lang-switch')
      expect(footer).toContain(`<span>${locale.footerBrand}</span>`)
      const anchors = [...footer.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([^<]+)<\/a>/g)].map((m) => ({
        href: m[1] ?? '',
        label: (m[2] ?? '').trim(),
      }))
      const base = locale.prefix ? `/${locale.prefix}` : '/'
      expect(anchors).toEqual([
        { href: 'mailto:support@qundao.app', label: 'support@qundao.app' },
        { href: `${base}terms`, label: locale.termsLabel },
        { href: `${base}privacy`, label: locale.privacyLabel },
      ])
    })

    it.each(pages)(`[${locale.code}] %s 站内链接与语言跳转表统一使用无 .html 规范路径`, (file) => {
      const html = readSiteFile(file).replace(/<!--[\s\S]*?-->/g, '')
      expect(html).not.toMatch(/href="[^"]*\.html(?:[#?][^"]*)?"/)
      expect(html).not.toMatch(/'\/(?:(?:zh-tw|en|ja|ko)\/)?(?:pricing|download|whatsnew|terms|privacy)\.html'/)
    })
  }

  it.each(SUBDIR_LOCALES.flatMap((l) => ALL_PAGE_NAMES.map((p) => `${l.prefix}${p}`)))(
    '%s 的 ../assets/ 与 ../invite-hero.webp 资源路径全部真实存在且无裸 assets/ 残留',
    (file) => {
      const html = readSiteFile(file)
      const bareAssets = [...html.matchAll(/(?<!\.\.\/)\bassets\/[0-9a-f]+\.(?:webp|png)/g)]
      expect(bareAssets).toEqual([])

      const refs = new Set([
        ...[...html.matchAll(/\.\.\/(assets\/[0-9a-f]+\.(?:webp|png))/g)].map((m) => m[1] ?? ''),
        ...[...html.matchAll(/\.\.\/(invite-hero\.webp)/g)].map((m) => m[1] ?? ''),
      ])
      expect(refs.size).toBeGreaterThan(0)
      for (const rel of refs) {
        expect(existsSync(join(ROOT, 'website', rel)), `missing website/${rel}`).toBe(true)
      }
    },
  )

  it('五语首页的主界面与群聊截图各自使用独立对应语言的 WebP(共 10 张互不复用且全部真实存在)', () => {
    const seen = new Set<string>()
    for (const locale of LOCALES) {
      const file = `${locale.prefix}index.html`
      const html = readSiteFile(file)
      const assetPrefix = locale.prefix ? '\\.\\./' : ''
      const heroSrc = html.match(new RegExp(`<div class="hero-frame">\\s*<img src="${assetPrefix}(assets/[0-9a-f]+\\.webp)"`))?.[1]
      const chap02Src = html.match(
        new RegExp(`<section id="chapter-02"[\\s\\S]*?<div class="shot-mat">\\s*<img src="${assetPrefix}(assets/[0-9a-f]+\\.webp)"`),
      )?.[1]
      expect(heroSrc, `missing hero screenshot in ${file}`).toBeTruthy()
      expect(chap02Src, `missing chapter-02 screenshot in ${file}`).toBeTruthy()
      if (!heroSrc || !chap02Src) throw new Error(`missing screenshot src in ${file}`)

      expect(existsSync(join(ROOT, 'website', heroSrc)), `missing website/${heroSrc}`).toBe(true)
      expect(existsSync(join(ROOT, 'website', chap02Src)), `missing website/${chap02Src}`).toBe(true)
      expect(seen.has(heroSrc), `duplicate hero screenshot ${heroSrc} in ${file}`).toBe(false)
      seen.add(heroSrc)
      expect(seen.has(chap02Src), `duplicate chapter-02 screenshot ${chap02Src} in ${file}`).toBe(false)
      seen.add(chap02Src)
    }
    expect(seen.size).toBe(10)
  })

  it.each(['download.html', 'zh-tw/download.html', 'en/download.html', 'ja/download.html', 'ko/download.html'])(
    'website/%s 保留发版部署脚本(website-deploy.mjs)依赖的 Mac 下载按钮与状态行结构',
    (file) => {
      const html = readSiteFile(file)
      const anchorRe = /(<a class="download-action" href=")[^"]+(" aria-describedby="mac-status">)/
      const statusRe = /(<p id="mac-status" class="availability">)[^<]*(<\/p>)/
      expect(anchorRe.test(html)).toBe(true)
      expect(statusRe.test(html)).toBe(true)
    },
  )

  it.each(ALL_30_PAGES)('%s 的 favicon 与首页一致', (file) => {
    const baseIcon = readSiteFile('index.html').match(/<link rel="icon"[^>]+>/)?.[0]
    expect(baseIcon).toBeTruthy()
    const pageIcon = readSiteFile(file).match(/<link rel="icon"[^>]+>/)?.[0]
    expect(pageIcon).toBe(baseIcon)
  })

  it('五语定价页统一为美元计价($0 / $19 / $49 / $99)与方案 A 积分档位(30/60/90 天)', () => {
    for (const locale of LOCALES) {
      const html = readSiteFile(`${locale.prefix}pricing.html`)
      expect(html).not.toContain('¥')
      expect(html).not.toContain('Priced in CNY')
      for (const price of ['$0', '$19', '$49', '$99']) {
        expect(html).toContain(price)
      }
      for (const expected of ['10,000', '9,500', '500', '27,500', '24,500', '3,000', '60,000', '49,500', '10,500', '30', '60', '90']) {
        expect(html).toContain(expected)
      }
      expect(html.match(/class="pack-base"/g)?.length).toBe(3)
      expect(html.match(/class="pack-bonus"/g)?.length).toBe(3)
      expect(html).toContain(locale.pricingUsdMarker)
    }
  })
})

describe('官网五语自动判断与手动偏好持久化(head 内联脚本)', () => {
  it('简体中文浏览器(zh-CN / zh-SG / [zh-CN, en-US])留在简体中文页', () => {
    for (const langs of [['zh-CN'], ['zh-SG'], ['zh-CN', 'en-US']]) {
      const res = runHeadScript('index.html', { languages: langs })
      expect(res.redirects).toEqual([])
    }
  })

  it('繁体中文浏览器(zh-TW / zh-HK / zh-Hant)自动跳去 /zh-tw/', () => {
    for (const langs of [['zh-TW'], ['zh-HK'], ['zh-MO'], ['zh-Hant-TW']]) {
      const res = runHeadScript('index.html', { languages: langs, search: '?ref=tw', hash: '#top' })
      expect(res.redirects).toEqual(['/zh-tw/?ref=tw#top'])
    }
  })

  it('日语浏览器自动跳去 /ja/,韩语浏览器自动跳去 /ko/', () => {
    expect(runHeadScript('index.html', { languages: ['ja-JP', 'en-US'], search: '?ref=jp' }).redirects).toEqual(['/ja/?ref=jp'])
    expect(runHeadScript('index.html', { languages: ['ko-KR', 'en-US'], hash: '#chapter-01' }).redirects).toEqual(['/ko/#chapter-01'])
  })

  it('英文或未支持语种优先浏览器自动跳去 /en/', () => {
    for (const langs of [['en-US'], ['en-GB'], ['en-US', 'zh-CN'], ['fr-FR'], ['de-DE']]) {
      const res = runHeadScript('index.html', { languages: langs, search: '?ref=gh', hash: '#chapter-02' })
      expect(res.redirects).toEqual(['/en/?ref=gh#chapter-02'])
    }
  })

  it('未支持语种排首位但次选命中已支持语言时优先匹配次选', () => {
    expect(runHeadScript('index.html', { languages: ['fr-FR', 'zh-CN'] }).redirects).toEqual([])
    expect(runHeadScript('index.html', { languages: ['fr-FR', 'ja-JP'] }).redirects).toEqual(['/ja/'])
    expect(runHeadScript('index.html', { languages: ['de-DE', 'ko-KR'] }).redirects).toEqual(['/ko/'])
    expect(runHeadScript('index.html', { languages: ['es-ES', 'zh-TW'] }).redirects).toEqual(['/zh-tw/'])
  })

  it('各子页自动跳转保持对应目标语言子页路径(无 .html 规范路径)', () => {
    expect(runHeadScript('pricing.html', { languages: ['en-US'] }).redirects).toEqual(['/en/pricing'])
    expect(runHeadScript('download.html', { languages: ['ja-JP'] }).redirects).toEqual(['/ja/download'])
    expect(runHeadScript('whatsnew.html', { languages: ['ko-KR'] }).redirects).toEqual(['/ko/whatsnew'])
    expect(runHeadScript('terms.html', { languages: ['zh-TW'] }).redirects).toEqual(['/zh-tw/terms'])
  })

  it('手动保存的偏好(localStorage)优先于浏览器语言', () => {
    expect(runHeadScript('index.html', { languages: ['en-US'], storedLang: 'zh' }).redirects).toEqual([])
    expect(runHeadScript('index.html', { languages: ['zh-CN'], storedLang: 'ja' }).redirects).toEqual(['/ja/'])
    expect(runHeadScript('index.html', { languages: ['zh-CN'], storedLang: 'zh-tw' }).redirects).toEqual(['/zh-tw/'])
    expect(runHeadScript('index.html', { languages: ['zh-CN'], storedLang: 'ko' }).redirects).toEqual(['/ko/'])
  })

  it('localStorage 不可用时回退读取 qd_lang cookie(支持 zh-tw 等带连字符代码)', () => {
    const stay = runHeadScript('index.html', {
      languages: ['en-US'],
      throwStorage: true,
      cookie: 'foo=1; qd_lang=zh',
    })
    expect(stay.redirects).toEqual([])

    const goTw = runHeadScript('index.html', {
      languages: ['zh-CN'],
      throwStorage: true,
      cookie: 'foo=1; qd_lang=zh-tw',
    })
    expect(goTw.redirects).toEqual(['/zh-tw/'])
  })

  it('URL 参数 ?lang= 写入偏好并跳转到目标语言页(剥离 lang 参数但保留其余参数与 hash)', () => {
    const res = runHeadScript('index.html', {
      languages: ['zh-CN'],
      search: '?utm=x&lang=ja',
      hash: '#download',
    })
    expect(res.getStored()).toBe('ja')
    expect(res.getCookie()).toContain('qd_lang=ja')
    expect(res.redirects).toEqual(['/ja/?utm=x#download'])
  })

  it('非简体子目录页直接访问不强制回跳,?lang= 可跨五语切换', () => {
    for (const file of ['en/index.html', 'zh-tw/index.html', 'ja/index.html', 'ko/index.html']) {
      expect(runHeadScript(file, { languages: ['zh-CN'] }).redirects).toEqual([])
    }

    const forced = runHeadScript('ja/pricing.html', {
      languages: ['ja-JP'],
      search: '?lang=ko&tab=1',
      hash: '#faq-title',
    })
    expect(forced.getStored()).toBe('ko')
    expect(forced.getCookie()).toContain('qd_lang=ko')
    expect(forced.redirects).toEqual(['/ko/pricing?tab=1#faq-title'])
  })

  it('点击手动切换链接时把目标语言写入 localStorage 与 cookie', () => {
    const zhPage = runHeadScript('index.html', { languages: ['zh-CN'] })
    zhPage.clickLangSwitch('zh-tw')
    expect(zhPage.getStored()).toBe('zh-tw')
    expect(zhPage.getCookie()).toContain('qd_lang=zh-tw')

    const jaPage = runHeadScript('ja/index.html', { languages: ['ja-JP'] })
    jaPage.clickLangSwitch('zh')
    expect(jaPage.getStored()).toBe('zh')
    expect(jaPage.getCookie()).toContain('qd_lang=zh')
  })

  it('搜索引擎爬虫 UA 不自动重定向', () => {
    const res = runHeadScript('index.html', {
      languages: ['ja-JP'],
      userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    })
    expect(res.redirects).toEqual([])
  })
})
