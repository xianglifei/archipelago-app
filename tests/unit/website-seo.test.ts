import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
// @ts-expect-error scripts/website-beacon-core.mjs 是纯 JS 脚本,无类型声明
import { injectCfBeacon } from '../../scripts/website-beacon-core.mjs'

const ROOT = join(__dirname, '..', '..')
const SITE_DIR = join(ROOT, 'website')
const ORIGIN = 'https://qundao.app'

const LOCALES = [
  { code: 'zh', prefix: '', hreflang: 'zh-CN', ogLocale: 'zh_CN', ogImg: 'assets/og-zh.png' },
  { code: 'zh-tw', prefix: 'zh-tw/', hreflang: 'zh-TW', ogLocale: 'zh_TW', ogImg: 'assets/og-zh-tw.png' },
  { code: 'en', prefix: 'en/', hreflang: 'en', ogLocale: 'en_US', ogImg: 'assets/og-en.png' },
  { code: 'ja', prefix: 'ja/', hreflang: 'ja', ogLocale: 'ja_JP', ogImg: 'assets/og-ja.png' },
  { code: 'ko', prefix: 'ko/', hreflang: 'ko', ogLocale: 'ko_KR', ogImg: 'assets/og-ko.png' },
]

const PAGES = [
  { file: 'index.html', slug: '' },
  { file: 'pricing.html', slug: 'pricing' },
  { file: 'download.html', slug: 'download' },
  { file: 'whatsnew.html', slug: 'whatsnew' },
  { file: 'terms.html', slug: 'terms' },
  { file: 'privacy.html', slug: 'privacy' },
]

function canonicalOf(prefix: string, slug: string): string {
  return slug ? `${ORIGIN}/${prefix}${slug}` : `${ORIGIN}/${prefix}`
}

function readSite(rel: string): string {
  return readFileSync(join(SITE_DIR, rel), 'utf8')
}

describe('官网 SEO 静态契约(canonical / OG / JSON-LD / sitemap / robots)', () => {
  it('共享静态资产 favicon.png 与五语 1200×630 OG 图真实存在且为合法 PNG', () => {
    for (const rel of [
      'assets/favicon.png',
      'assets/og-zh.png',
      'assets/og-zh-tw.png',
      'assets/og-en.png',
      'assets/og-ja.png',
      'assets/og-ko.png',
    ]) {
      const p = join(SITE_DIR, rel)
      expect(existsSync(p), `missing website/${rel}`).toBe(true)
      const buf = readFileSync(p)
      // PNG magic bytes: 89 50 4E 47
      expect([buf[0], buf[1], buf[2], buf[3]]).toEqual([0x89, 0x50, 0x4e, 0x47])
      if (rel.startsWith('assets/og-')) {
        expect(buf.readUInt32BE(16), `${rel} width`).toBe(1200)
        expect(buf.readUInt32BE(20), `${rel} height`).toBe(630)
      }
    }
  })

  for (const locale of LOCALES) {
    for (const page of PAGES) {
      const rel = `${locale.prefix}${page.file}`
      const expectedCanonical = canonicalOf(locale.prefix, page.slug)

      it(`[${locale.code}] ${rel} 具备规范 canonical、OG/Twitter 卡片、外置 favicon 且位于 head 前部`, () => {
        const html = readSite(rel)
        const headEnd = html.indexOf('</head>')
        expect(headEnd).toBeGreaterThan(0)

        // canonical 与 hreflang 一致(无 .html)
        expect(html).toContain(`<link rel="canonical" href="${expectedCanonical}">`)

        // OG & Twitter Card
        expect(html).toContain(`<meta property="og:url" content="${expectedCanonical}">`)
        expect(html).toContain(`<meta property="og:image" content="${ORIGIN}/${locale.ogImg}">`)
        expect(html).toContain(`<meta property="og:locale" content="${locale.ogLocale}">`)
        expect(html).toContain('<meta name="twitter:card" content="summary_large_image">')
        expect(html).toContain(`<meta name="twitter:image" content="${ORIGIN}/${locale.ogImg}">`)

        // 防止 base64 大块把 OG 标签顶出爬虫抓取窗口:所有 OG 结束位置应在 8KB 以内
        const ogEnd = html.indexOf('<!-- seo:end -->')
        expect(ogEnd).toBeGreaterThan(0)
        expect(ogEnd).toBeLessThan(8192)

        // favicon 已外置,不再内联 base64
        expect(html).toContain('<link rel="icon" type="image/png" href="/assets/favicon.png">')
        expect(html).not.toContain('<link rel="icon" href="data:image/')
      })
    }

    it(`[${locale.code}] 首页/下载页/定价页的 JSON-LD 结构化数据完整且可解析`, () => {
      // 首页: Organization + WebSite
      const homeHtml = readSite(`${locale.prefix}index.html`)
      const homeLd = homeHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1]
      expect(homeLd).toBeTruthy()
      const homeJson = JSON.parse(homeLd!) as any
      const types = (homeJson['@graph'] as any[]).map((n) => n['@type'])
      expect(types).toContain('Organization')
      expect(types).toContain('WebSite')

      // 下载页: SoftwareApplication
      const dlHtml = readSite(`${locale.prefix}download.html`)
      const dlLd = dlHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1]
      expect(dlLd).toBeTruthy()
      const dlJson = JSON.parse(dlLd!) as any
      expect(dlJson['@type']).toBe('SoftwareApplication')
      expect(dlJson.offers?.price).toBe('0')
      expect(dlJson.softwareVersion).toMatch(/^\d+\.\d+\.\d+/)

      // 定价页: FAQPage 且题目数与页内真实 FAQ 一致
      const prHtml = readSite(`${locale.prefix}pricing.html`)
      const prLd = prHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1]
      expect(prLd).toBeTruthy()
      const prJson = JSON.parse(prLd!) as any
      const domFaqCount = prHtml.match(/class="faq-q-text"/g)?.length ?? 0
      expect(prJson['@type']).toBe('FAQPage')
      expect(domFaqCount).toBeGreaterThan(0)
      expect(prJson.mainEntity).toHaveLength(domFaqCount)
    })
  }

  it('简体根页语言自动跳转脚本豁免 Google-InspectionTool 与社交抓取器', () => {
    for (const page of PAGES) {
      const html = readSite(page.file)
      expect(html).toContain('google-inspectiontool')
      expect(html).toContain('facebookexternalhit')
    }
  })

  it('robots.txt 存在、屏蔽 /i/ 邀请页并声明 sitemap.xml', () => {
    const robots = readSite('robots.txt')
    expect(robots).toContain('User-agent: *')
    expect(robots).toContain('Disallow: /i/')
    expect(robots).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`)
  })

  it('sitemap.xml 包含全部 30 个无 .html 规范 URL 及多语 xhtml:link 互指', () => {
    const xml = readSite('sitemap.xml')
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])
    expect(locs).toHaveLength(30)
    for (const loc of locs) {
      expect(loc).not.toMatch(/\.html$/)
    }
    for (const locale of LOCALES) {
      for (const page of PAGES) {
        expect(locs).toContain(canonicalOf(locale.prefix, page.slug))
      }
    }
    // 30 个 <url> × 6 条 xhtml:link = 180
    expect(xml.match(/<xhtml:link\b/g)?.length).toBe(180)
  })

  it('部署脚本 website-deploy.mjs 的白名单包含 robots.txt 与 sitemap.xml', () => {
    const deployScript = readFileSync(join(ROOT, 'scripts', 'website-deploy.mjs'), 'utf8')
    expect(deployScript).toContain("'robots.txt'")
    expect(deployScript).toContain("'sitemap.xml'")
  })

  it('注入 CF Web Analytics beacon 时同步放行 30 页 CSP 的 script-src 与 connect-src 且幂等', () => {
    for (const locale of LOCALES) {
      for (const page of PAGES) {
        const rel = `${locale.prefix}${page.file}`
        const raw = readSite(rel)
        const staged = injectCfBeacon(raw) as string
        expect(staged, rel).toContain('https://static.cloudflareinsights.com/beacon.min.js')
        const csp = staged.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i)?.[1]
        expect(csp, `${rel} missing CSP`).toBeTruthy()
        expect(csp, `${rel} script-src`).toMatch(/script-src[^;]*'unsafe-inline'[^;]*https:\/\/static\.cloudflareinsights\.com/)
        expect(csp, `${rel} connect-src`).toMatch(/connect-src[^;]*https:\/\/cloudflareinsights\.com/)
        expect(csp, `${rel} connect-src no none`).not.toMatch(/connect-src[^;]*'none'/)
        // 幂等校验
        expect(injectCfBeacon(staged), `${rel} idempotent`).toBe(staged)
      }
    }
  })

  it('website/_headers 补齐防点击劫持与 Permissions-Policy 安全头', () => {
    const headers = readSite('_headers')
    expect(headers).toContain('X-Frame-Options: DENY')
    expect(headers).toContain("Content-Security-Policy: frame-ancestors 'none'")
    expect(headers).toContain('Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()')
  })

  it('五语首页 head 预加载 coast-bg 与 hero-frame 首屏大图且与正文 src 一致', () => {
    for (const locale of LOCALES) {
      const rel = `${locale.prefix}index.html`
      const html = readSite(rel)
      const head = html.match(/<head>[\s\S]*?<\/head>/)?.[0] ?? ''
      const coastSrc = html.match(/<img class="coast-bg" src="([^"]+)"/)?.[1]
      const heroSrc = html.match(/<div class="hero-frame">\s*<img src="([^"]+)"/)?.[1]
      expect(coastSrc, `${rel} missing coast-bg`).toBeTruthy()
      expect(heroSrc, `${rel} missing hero-frame`).toBeTruthy()
      expect(head, `${rel} preload coast-bg`).toContain(`<link rel="preload" as="image" href="${coastSrc}" fetchpriority="high">`)
      expect(head, `${rel} preload hero-frame`).toContain(`<link rel="preload" as="image" href="${heroSrc}" fetchpriority="high">`)
    }
  })
})
