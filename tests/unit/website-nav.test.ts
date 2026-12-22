import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..', '..')

const CORE_PAGES = ['index.html', 'pricing.html', 'download.html', 'whatsnew.html']

interface LocaleNavSpec {
  code: string
  prefix: string
  label: string
  labels: [string, string, string, string, string, string]
  docsUrl: string
}

const LOCALE_SPECS: LocaleNavSpec[] = [
  {
    code: 'zh',
    prefix: '',
    label: '简体中文',
    labels: ['首页', '新功能', '定价', '文档', '开源仓库', '下载'],
    docsUrl: 'https://docs.qundao.app/docs',
  },
  {
    code: 'zh-tw',
    prefix: 'zh-tw/',
    label: '繁體中文',
    labels: ['首頁', '新功能', '定價', '文件', '開源倉庫', '下載'],
    docsUrl: 'https://docs.qundao.app/docs',
  },
  {
    code: 'en',
    prefix: 'en/',
    label: 'English',
    labels: ['Home', "What's New", 'Pricing', 'Docs', 'GitHub', 'Download'],
    docsUrl: 'https://docs.qundao.app/docs/en',
  },
  {
    code: 'ja',
    prefix: 'ja/',
    label: '日本語',
    labels: ['ホーム', '新機能', '料金', 'ドキュメント', 'GitHub', 'ダウンロード'],
    docsUrl: 'https://docs.qundao.app/docs/en',
  },
  {
    code: 'ko',
    prefix: 'ko/',
    label: '한국어',
    labels: ['홈', '새 기능', '요금제', '문서', 'GitHub', '다운로드'],
    docsUrl: 'https://docs.qundao.app/docs/en',
  },
]

const ALL_CORE_PAGES = LOCALE_SPECS.flatMap((spec) =>
  CORE_PAGES.map((page) => ({ file: `${spec.prefix}${page}`, page, spec })),
)

const ALL_LANG_CODES = [
  { code: 'zh', prefix: '', hreflang: 'zh-CN', label: '简体中文' },
  { code: 'zh-tw', prefix: '/zh-tw', hreflang: 'zh-TW', label: '繁體中文' },
  { code: 'en', prefix: '/en', hreflang: 'en', label: 'English' },
  { code: 'ja', prefix: '/ja', hreflang: 'ja', label: '日本語' },
  { code: 'ko', prefix: '/ko', hreflang: 'ko', label: '한국어' },
]

/**
 * 文档入口的源码契约:各语言主页(index/pricing/download/whatsnew)共享同源六项主导航顺序:
 * 首页 → 新功能 → 定价 → 文档 → 开源仓库 → 下载。
 * 外链(文档/开源仓库)统一新标签页打开(target="_blank" rel="noopener noreferrer")、永不挂 aria-current,
 * 并以 CSS ::after 斜向上小箭头区分站内外;≤720px 窄屏收进纯 CSS 下拉菜单。
 * 五语化后,语言下拉切换器(.lang-picker)常驻「下载/Download」左侧,不属于六项主导航。
 */
function pageNav(file: string): string {
  const html = readFileSync(join(ROOT, 'website', file), 'utf8')
  const m = html.match(/<nav class="site-page-nav"[\s\S]*?<\/nav>/)
  if (!m) throw new Error(`website/${file} 里找不到 header 导航(.site-page-nav)`)
  return m[0]
}

interface NavItem {
  label: string
  href: string
}

function navItems(nav: string): NavItem[] {
  // 排除语言切换下拉菜单(.lang-picker)内的链接,仅提取六项主导航
  const withoutPicker = nav.replace(/<details class="lang-picker"[\s\S]*?<\/details>/, '')
  return [...withoutPicker.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([^<]+)<\/a>/g)].map((m) => ({
    href: m[1] ?? '',
    label: (m[2] ?? '').trim(),
  }))
}

describe('官网 header 导航:文档入口与五语同构(静态契约)', () => {
  for (const spec of LOCALE_SPECS) {
    const pages = CORE_PAGES.map((p) => `${spec.prefix}${p}`)

    it.each(pages)(`[${spec.code}] %s 的主导航顺序、站内/外链口径与外链箭头样式一致`, (file) => {
      const html = readFileSync(join(ROOT, 'website', file), 'utf8')
      const nav = pageNav(file)
      const items = navItems(nav)
      const labels = items.map((i) => i.label)
      expect(labels).toEqual(spec.labels)

      const [homeLabel, whatsnewLabel, pricingLabel, docsLabel, githubLabel, downloadLabel] = spec.labels
      const base = spec.prefix ? `/${spec.prefix}` : '/'
      expect(items.find((i) => i.label === homeLabel)?.href).toBe(base)
      expect(items.find((i) => i.label === whatsnewLabel)?.href).toBe(`${base}whatsnew`)
      expect(items.find((i) => i.label === pricingLabel)?.href).toBe(`${base}pricing`)
      expect(items.find((i) => i.label === docsLabel)?.href).toBe(spec.docsUrl)
      expect(items.find((i) => i.label === githubLabel)?.href).toBe('https://github.com/xianglifei/archipelago-app')
      expect(items.find((i) => i.label === downloadLabel)?.href).toBe(`${base}download`)

      for (const extLabel of [docsLabel, githubLabel]) {
        const tag = nav.match(new RegExp(`<a\\b[^>]*>\\s*${extLabel}\\s*<\\/a>`))?.[0] ?? ''
        expect(tag).toContain('target="_blank"')
        expect(tag).toContain('rel="noopener noreferrer"')
        expect(tag).not.toContain('aria-current')
      }
      expect(html).toContain('.site-page-nav a[href^="https://"]::after')
    })
  }

  // 6 项导航在窄屏硬压内边距极易溢出且误触:≤720px 收进纯 CSS 下拉菜单,
  // 顶栏仅保留 Logo + 五语切换器(.lang-picker) + 下载(nav-cta) + ☰ 按钮。
  it.each(ALL_CORE_PAGES)('$file 保留 ≤720px 窄屏折叠菜单与五语下拉切换器且留在菜单外侧', ({ file, page, spec }) => {
    const html = readFileSync(join(ROOT, 'website', file), 'utf8')
    const nav = pageNav(file)
    expect(html).toContain('id="nav-toggle"')
    expect(html).toContain('@media (max-width: 720px)')
    expect(nav).toContain('class="nav-menu"')
    expect(nav).toContain('class="nav-toggle"')

    const menuHtml = nav.match(/<div class="nav-menu"[\s\S]*?<\/div>/)?.[0] ?? ''
    expect(menuHtml).not.toContain('nav-cta')
    expect(menuHtml).not.toContain('lang-picker')
    expect(menuHtml).not.toContain('lang-switch')

    const pickerHtml = nav.match(/<details class="lang-picker"[\s\S]*?<\/details>/)?.[0] ?? ''
    expect(pickerHtml).toBeTruthy()
    expect(pickerHtml).toContain(`<span>${spec.label}</span>`)

    for (const target of ALL_LANG_CODES) {
      const slug = page === 'index.html' ? '' : page.replace(/\.html$/, '')
      const expectedHref = slug ? `${target.prefix}/${slug}` : (target.prefix ? `${target.prefix}/` : '/')
      expect(pickerHtml).toContain(`href="${expectedHref}"`)
      expect(pickerHtml).toContain(`data-lang-switch="${target.code}"`)
      expect(pickerHtml).toContain(`hreflang="${target.hreflang}"`)
      expect(pickerHtml).toContain(`>${target.label}</a>`)
    }
  })
})
