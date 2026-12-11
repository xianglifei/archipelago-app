import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'

const ROOT = join(__dirname, '..', '..')
const ZH_PAGES = ['index.html', 'pricing.html', 'download.html', 'whatsnew.html']
const EN_PAGES = ['en/index.html', 'en/pricing.html', 'en/download.html', 'en/whatsnew.html']
const ALL_PAGES = [...ZH_PAGES, ...EN_PAGES]
const ALL_ZH_PAGES = [...ZH_PAGES, 'terms.html', 'privacy.html']
const ALL_EN_PAGES = [...EN_PAGES, 'en/terms.html', 'en/privacy.html']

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

describe('官网中英双语:静态元数据与资源契约', () => {
  it.each(ZH_PAGES)('%s 声明 lang="zh-CN"、CSP 放行内联脚本、含 hreflang 与顶栏切换入口', (file) => {
    const html = readSiteFile(file)
    expect(html).toContain('<html lang="zh-CN"')
    expect(html).toContain("script-src 'unsafe-inline'")
    expect(html).toContain('rel="alternate" hreflang="zh-CN"')
    expect(html).toContain('rel="alternate" hreflang="en"')
    expect(html).toContain('rel="alternate" hreflang="x-default"')
    const nav = html.match(/<nav class="site-page-nav"[\s\S]*?<\/nav>/)?.[0] ?? ''
    expect(nav).toContain('data-lang-switch="en"')
  })

  it.each(EN_PAGES)('%s 声明 lang="en"、CSP 放行内联脚本、含 hreflang 与顶栏中文入口', (file) => {
    const html = readSiteFile(file)
    expect(html).toContain('<html lang="en"')
    expect(html).toContain("script-src 'unsafe-inline'")
    expect(html).toContain('rel="alternate" hreflang="zh-CN"')
    expect(html).toContain('rel="alternate" hreflang="en"')
    expect(html).toContain('rel="alternate" hreflang="x-default"')
    const nav = html.match(/<nav class="site-page-nav"[\s\S]*?<\/nav>/)?.[0] ?? ''
    expect(nav).toContain('data-lang-switch="zh"')
  })

  it.each(ALL_ZH_PAGES)('%s 使用单层页脚：左侧图标与群岛中英文名，右侧依次为联系邮箱、服务条款、隐私政策', (file) => {
    const html = readSiteFile(file)
    const footer = html.match(/<footer class="site-footer"[\s\S]*?<\/footer>/)?.[0] ?? ''
    expect(footer).toBeTruthy()
    expect(footer).not.toContain('footer-top')
    expect(footer).not.toContain('footer-meta')
    expect(footer).not.toContain('footer-legal')
    expect(footer).not.toContain('data-lang-switch')
    expect(footer).toContain('<span>群岛 Archipelago</span>')
    const anchors = [...footer.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([^<]+)<\/a>/g)].map((m) => ({
      href: m[1] ?? '',
      label: (m[2] ?? '').trim(),
    }))
    expect(anchors).toEqual([
      { href: 'mailto:support@qundao.app', label: 'support@qundao.app' },
      { href: 'terms.html', label: '服务条款' },
      { href: 'privacy.html', label: '隐私政策' },
    ])
  })

  it.each(ALL_EN_PAGES)('%s uses a single-row footer: brand on left, contact email → Terms → Privacy on right', (file) => {
    const html = readSiteFile(file)
    const footer = html.match(/<footer class="site-footer"[\s\S]*?<\/footer>/)?.[0] ?? ''
    expect(footer).toBeTruthy()
    expect(footer).not.toContain('footer-top')
    expect(footer).not.toContain('footer-meta')
    expect(footer).not.toContain('footer-legal')
    expect(footer).not.toContain('data-lang-switch')
    expect(footer).toContain('<span>Archipelago</span>')
    const anchors = [...footer.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([^<]+)<\/a>/g)].map((m) => ({
      href: m[1] ?? '',
      label: (m[2] ?? '').trim(),
    }))
    expect(anchors).toEqual([
      { href: 'mailto:support@qundao.app', label: 'support@qundao.app' },
      { href: 'terms.html', label: 'Terms of Service' },
      { href: 'privacy.html', label: 'Privacy Policy' },
    ])
  })

  it.each(EN_PAGES)('%s 的 ../assets/ 与 ../invite-hero.webp 资源路径全部真实存在且无裸 assets/ 残留', (file) => {
    const html = readSiteFile(file)
    // 禁止出现不带 ../ 前缀的裸 assets/ 路径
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
  })

  it('website/en/index.html 的主界面与群聊截图使用独立英文版 WebP，不复用中文界面截图', () => {
    const zhHtml = readSiteFile('index.html')
    const enHtml = readSiteFile('en/index.html')

    // 中文版保留原中文界面截图
    expect(zhHtml).toContain('assets/dabaf56d392013d7.webp')
    expect(zhHtml).toContain('assets/5159ed3b19e8ba88.webp')

    // 英文版禁止复用带中文软件界面的两张截图
    expect(enHtml).not.toContain('dabaf56d392013d7.webp')
    expect(enHtml).not.toContain('5159ed3b19e8ba88.webp')

    const heroSrc = enHtml.match(/<div class="hero-frame">\s*<img src="\.\.\/(assets\/[0-9a-f]+\.webp)"/)?.[1]
    const chap02Src = enHtml.match(/<section id="chapter-02"[\s\S]*?<div class="shot-mat">\s*<img src="\.\.\/(assets\/[0-9a-f]+\.webp)"/)?.[1]
    expect(heroSrc).toBeTruthy()
    expect(chap02Src).toBeTruthy()
    if (!heroSrc || !chap02Src) throw new Error('missing EN screenshot src')
    expect(heroSrc).not.toBe(chap02Src)
    expect(existsSync(join(ROOT, 'website', heroSrc)), `missing website/${heroSrc}`).toBe(true)
    expect(existsSync(join(ROOT, 'website', chap02Src)), `missing website/${chap02Src}`).toBe(true)
  })

  it('website/en/download.html 保留发版部署脚本(website-deploy.mjs)依赖的 Mac 下载按钮与状态行结构', () => {
    const html = readSiteFile('en/download.html')
    const anchorRe = /(<a class="download-action" href=")[^"]+(" aria-describedby="mac-status">)/
    const statusRe = /(<p id="mac-status" class="availability">)[^<]*(<\/p>)/
    expect(anchorRe.test(html)).toBe(true)
    expect(statusRe.test(html)).toBe(true)
  })

  it.each(ALL_PAGES)('%s 的 favicon 与首页一致', (file) => {
    const baseIcon = readSiteFile('index.html').match(/<link rel="icon"[^>]+>/)?.[0]
    expect(baseIcon).toBeTruthy()
    const pageIcon = readSiteFile(file).match(/<link rel="icon"[^>]+>/)?.[0]
    expect(pageIcon).toBe(baseIcon)
  })

  it('中英文定价页统一为美元计价($0 / $19 / $49 / $99)与方案 A 积分档位(30/60/90 天)', () => {
    const zhPricing = readSiteFile('pricing.html')
    const enPricing = readSiteFile('en/pricing.html')

    for (const html of [zhPricing, enPricing]) {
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
    }
    expect(zhPricing).toContain('美元计价')
    expect(enPricing).toContain('Priced in USD')
  })
})

describe('官网语言自动判断与手动偏好持久化(head 内联脚本)', () => {
  it('中文浏览器(zh-CN / zh-TW / [zh-CN, en-US])留在中文页', () => {
    for (const langs of [['zh-CN'], ['zh-TW'], ['zh-CN', 'en-US']]) {
      const res = runHeadScript('index.html', { languages: langs })
      expect(res.redirects).toEqual([])
    }
  })

  it('英文或非中文优先浏览器自动跳去 /en/', () => {
    for (const langs of [['en-US'], ['en-GB'], ['en-US', 'zh-CN'], ['ja-JP', 'en-US'], ['fr-FR']]) {
      const res = runHeadScript('index.html', { languages: langs, search: '?ref=gh', hash: '#chapter-02' })
      expect(res.redirects).toEqual(['/en/?ref=gh#chapter-02'])
    }
  })

  it('非中文排首位但次选为中文([fr-FR, zh-CN])时优先匹配中文,不跳转', () => {
    const res = runHeadScript('index.html', { languages: ['fr-FR', 'zh-CN'] })
    expect(res.redirects).toEqual([])
  })

  it('各子页自动跳转保持对应英文子页路径', () => {
    expect(runHeadScript('pricing.html', { languages: ['en-US'] }).redirects).toEqual(['/en/pricing.html'])
    expect(runHeadScript('download.html', { languages: ['en-US'] }).redirects).toEqual(['/en/download.html'])
    expect(runHeadScript('whatsnew.html', { languages: ['en-US'] }).redirects).toEqual(['/en/whatsnew.html'])
  })

  it('手动保存的偏好(localStorage)优先于浏览器语言', () => {
    // 英文浏览器但手动选过中文 → 留在中文页
    expect(runHeadScript('index.html', { languages: ['en-US'], storedLang: 'zh' }).redirects).toEqual([])
    // 中文浏览器但手动选过英文 → 跳去英文页
    expect(runHeadScript('index.html', { languages: ['zh-CN'], storedLang: 'en' }).redirects).toEqual(['/en/'])
  })

  it('localStorage 不可用时回退读取 qd_lang cookie', () => {
    const res = runHeadScript('index.html', {
      languages: ['en-US'],
      throwStorage: true,
      cookie: 'foo=1; qd_lang=zh',
    })
    expect(res.redirects).toEqual([])
  })

  it('URL 参数 ?lang=en 写入偏好并跳转到 /en/(剥离 lang 参数但保留其余参数与 hash)', () => {
    const res = runHeadScript('index.html', {
      languages: ['zh-CN'],
      search: '?utm=x&lang=en',
      hash: '#download',
    })
    expect(res.getStored()).toBe('en')
    expect(res.getCookie()).toContain('qd_lang=en')
    expect(res.redirects).toEqual(['/en/?utm=x#download'])
  })

  it('英文页 ?lang=zh 写入偏好并跳回中文页,直接访问 /en/ 不强制回跳', () => {
    const direct = runHeadScript('en/index.html', { languages: ['zh-CN'] })
    expect(direct.redirects).toEqual([])

    const forced = runHeadScript('en/pricing.html', {
      languages: ['en-US'],
      search: '?lang=zh&tab=1',
      hash: '#faq-title',
    })
    expect(forced.getStored()).toBe('zh')
    expect(forced.getCookie()).toContain('qd_lang=zh')
    expect(forced.redirects).toEqual(['/pricing.html?tab=1#faq-title'])
  })

  it('点击手动切换链接时把目标语言写入 localStorage 与 cookie', () => {
    const zhPage = runHeadScript('index.html', { languages: ['zh-CN'] })
    zhPage.clickLangSwitch('en')
    expect(zhPage.getStored()).toBe('en')
    expect(zhPage.getCookie()).toContain('qd_lang=en')

    const enPage = runHeadScript('en/index.html', { languages: ['en-US'] })
    enPage.clickLangSwitch('zh')
    expect(enPage.getStored()).toBe('zh')
    expect(enPage.getCookie()).toContain('qd_lang=zh')
  })

  it('搜索引擎爬虫 UA 不自动重定向', () => {
    const res = runHeadScript('index.html', {
      languages: ['en-US'],
      userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    })
    expect(res.redirects).toEqual([])
  })
})
