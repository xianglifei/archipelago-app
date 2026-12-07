import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..', '..')

/** 官网中文四页(website/README.md:四页 header 导航共享同源口径,改导航须四页同步) */
const ZH_PAGES = ['index.html', 'pricing.html', 'download.html', 'whatsnew.html']
/** 官网英文四页(与中文四页同源结构) */
const EN_PAGES = ['en/index.html', 'en/pricing.html', 'en/download.html', 'en/whatsnew.html']
const ALL_PAGES = [...ZH_PAGES, ...EN_PAGES]

const EXPECTED_SWITCH: Record<string, { href: string; target: string; hreflang: string }> = {
  'index.html': { href: '/en/', target: 'en', hreflang: 'en' },
  'pricing.html': { href: '/en/pricing.html', target: 'en', hreflang: 'en' },
  'download.html': { href: '/en/download.html', target: 'en', hreflang: 'en' },
  'whatsnew.html': { href: '/en/whatsnew.html', target: 'en', hreflang: 'en' },
  'en/index.html': { href: '/', target: 'zh', hreflang: 'zh-CN' },
  'en/pricing.html': { href: '/pricing.html', target: 'zh', hreflang: 'zh-CN' },
  'en/download.html': { href: '/download.html', target: 'zh', hreflang: 'zh-CN' },
  'en/whatsnew.html': { href: '/whatsnew.html', target: 'zh', hreflang: 'zh-CN' },
}

/**
 * 文档入口的源码契约(2026-11-13 需求):三页导航都在「新功能」与「下载」之间挂「文档」,
 * 点了跳去文档站。断言三页同构 + 相邻顺序 + 目标地址,防止以后只改一页,
 * 或把地址退回 docs.qundao.app 根路径(根路径是 301 → /docs,白吃一跳)。
 * 2026-12-01 五项版(6a8cc74):「开源仓库」外链夹在「文档」与「下载」之间,
 * 外链永不挂 aria-current。
 * 2026-12-04:外链(文档/开源仓库)统一新标签页打开(target="_blank" rel="noopener noreferrer")
 * 并以 CSS ::after 斜向上小箭头区分站内外;≤720px 窄屏收进纯 CSS 下拉菜单(顶栏保留 Logo + 下载 + ☰)。
 * 双语化后,语言切换按钮(.lang-switch)常驻「下载/Download」左侧,不属于六项主导航。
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
  return [...nav.matchAll(/<a\b(?![^>]*class="lang-switch")[^>]*href="([^"]*)"[^>]*>([^<]+)<\/a>/g)].map((m) => ({
    href: m[1] ?? '',
    label: (m[2] ?? '').trim(),
  }))
}

describe('官网 header 导航:文档入口与双语同构(静态契约)', () => {
  it.each(ZH_PAGES)('%s 的导航顺序是 首页 → 新功能 → 定价 → 文档 → 开源仓库 → 下载', (file) => {
    const labels = navItems(pageNav(file)).map((i) => i.label)
    expect(labels).toEqual(['首页', '新功能', '定价', '文档', '开源仓库', '下载'])
  })

  it.each(ZH_PAGES)('%s 的「定价」指向 pricing.html', (file) => {
    const pricing = navItems(pageNav(file)).find((i) => i.label === '定价')
    expect(pricing?.href).toBe('pricing.html')
  })

  it.each(ZH_PAGES)('%s 的「文档」指向文档站文章首页,不绕 301', (file) => {
    const doc = navItems(pageNav(file)).find((i) => i.label === '文档')
    expect(doc?.href).toBe('https://docs.qundao.app/docs')
  })

  it.each(ZH_PAGES)('%s 的「定价」紧跟「新功能」,「文档」紧跟「定价」,「开源仓库」夹在「文档」和「下载」之间', (file) => {
    const items = navItems(pageNav(file))
    const labels = items.map((i) => i.label)
    expect(labels.indexOf('定价')).toBe(labels.indexOf('新功能') + 1)
    expect(labels.indexOf('文档')).toBe(labels.indexOf('定价') + 1)
    expect(labels.indexOf('开源仓库')).toBe(labels.indexOf('文档') + 1)
    expect(labels.indexOf('开源仓库')).toBe(labels.indexOf('下载') - 1)
    expect(items.find((i) => i.label === '开源仓库')?.href).toBe('https://github.com/xianglifei/archipelago-app')
    // 外链永不挂 aria-current(6a8cc74 口径:当前页高亮只留给站内页)
    const ossTag = pageNav(file).match(/<a\b[^>]*>\s*开源仓库\s*<\/a>/)?.[0] ?? ''
    expect(ossTag).not.toContain('aria-current')
  })

  it.each(ZH_PAGES)('%s 的外链(文档/开源仓库)均新标签页打开并带斜向上箭头样式', (file) => {
    const html = readFileSync(join(ROOT, 'website', file), 'utf8')
    const nav = pageNav(file)
    for (const label of ['文档', '开源仓库']) {
      const tag = nav.match(new RegExp(`<a\\b[^>]*>\\s*${label}\\s*<\\/a>`))?.[0] ?? ''
      expect(tag).toContain('target="_blank"')
      expect(tag).toContain('rel="noopener noreferrer"')
      expect(tag).not.toContain('aria-current')
    }
    expect(html).toContain('.site-page-nav a[href^="https://"]::after')
  })

  it.each(EN_PAGES)('%s 的英文导航顺序是 Home → What\'s New → Pricing → Docs → GitHub → Download', (file) => {
    const labels = navItems(pageNav(file)).map((i) => i.label)
    expect(labels).toEqual(['Home', "What's New", 'Pricing', 'Docs', 'GitHub', 'Download'])
  })

  it.each(EN_PAGES)('%s 的英文站内链接与外链口径正确', (file) => {
    const html = readFileSync(join(ROOT, 'website', file), 'utf8')
    const nav = pageNav(file)
    const items = navItems(nav)
    expect(items.find((i) => i.label === 'Pricing')?.href).toBe('pricing.html')
    expect(items.find((i) => i.label === 'Docs')?.href).toBe('https://docs.qundao.app/docs')
    expect(items.find((i) => i.label === 'GitHub')?.href).toBe('https://github.com/xianglifei/archipelago-app')
    for (const label of ['Docs', 'GitHub']) {
      const tag = nav.match(new RegExp(`<a\\b[^>]*>\\s*${label}\\s*<\\/a>`))?.[0] ?? ''
      expect(tag).toContain('target="_blank"')
      expect(tag).toContain('rel="noopener noreferrer"')
      expect(tag).not.toContain('aria-current')
    }
    expect(html).toContain('.site-page-nav a[href^="https://"]::after')
  })

  // 6 项导航在窄屏硬压内边距极易溢出且误触:≤720px 收进纯 CSS 下拉菜单(零 JS,兼容窄屏展开),
  // 顶栏仅保留 Logo + 语言切换(.lang-switch) + 下载(nav-cta) + ☰ 按钮。防止归档重建(build_site.py)抹掉该结构。
  it.each(ALL_PAGES)('%s 保留 ≤720px 窄屏折叠菜单结构且「下载」与语言切换留在菜单外侧', (file) => {
    const html = readFileSync(join(ROOT, 'website', file), 'utf8')
    const nav = pageNav(file)
    expect(html).toContain('id="nav-toggle"')
    expect(html).toContain('@media (max-width: 720px)')
    expect(nav).toContain('class="nav-menu"')
    expect(nav).toContain('class="nav-toggle"')
    const menuHtml = nav.match(/<div class="nav-menu"[\s\S]*?<\/div>/)?.[0] ?? ''
    expect(menuHtml).not.toContain('nav-cta')
    expect(menuHtml).not.toContain('lang-switch')

    const expected = EXPECTED_SWITCH[file]
    if (!expected) throw new Error(`未配置 EXPECTED_SWITCH[${file}]`)
    const switchTag = nav.match(/<a class="lang-switch"[\s\S]*?<\/a>/)?.[0] ?? ''
    expect(switchTag).toContain(`href="${expected.href}"`)
    expect(switchTag).toContain(`data-lang-switch="${expected.target}"`)
    expect(switchTag).toContain(`hreflang="${expected.hreflang}"`)
  })
})
