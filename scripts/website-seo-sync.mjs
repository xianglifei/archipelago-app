// 官网五语 SEO 同步与站点地图生成工具(幂等):
//   1. 更新五语 30 页的 <title> 与 <meta name="description">
//   2. 把 30 页内嵌的 50KB base64 favicon 统一外置到 /assets/favicon.png(降低首屏阻塞并避免截断 OG)
//   3. 注入/刷新规范区块(<!-- seo:start --> ... <!-- seo:end -->):canonical、Open Graph、Twitter Card、JSON-LD
//   4. 补强简体中文根页语言跳转脚本的爬虫豁免清单(加入 google-inspectiontool / facebookexternalhit 等)
//   5. 生成 website/robots.txt 与多语互指的 website/sitemap.xml(30 个无 .html 规范 URL)
//
// 用法:
//   node scripts/website-seo-sync.mjs
//   node scripts/website-seo-sync.mjs --version 1.12.0   # 发版链调用时显式指定下载页 JSON-LD 版本号
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const siteDir = path.join(root, 'website')
const ORIGIN = 'https://qundao.app'

const LOCALES = [
  {
    code: 'zh',
    prefix: '',
    hreflang: 'zh-CN',
    ogLocale: 'zh_CN',
    siteName: '群岛 Archipelago',
    ogImage: `${ORIGIN}/assets/og-zh.png`,
    ogImageAlt: '群岛 Archipelago — 开源本地 AI Agent 团队桌面客户端',
  },
  {
    code: 'zh-tw',
    prefix: 'zh-tw/',
    hreflang: 'zh-TW',
    ogLocale: 'zh_TW',
    siteName: '群島 Archipelago',
    ogImage: `${ORIGIN}/assets/og-zh-tw.png`,
    ogImageAlt: '群島 Archipelago — 開源本機 AI Agent 團隊桌面用戶端',
  },
  {
    code: 'en',
    prefix: 'en/',
    hreflang: 'en',
    ogLocale: 'en_US',
    siteName: 'Archipelago',
    ogImage: `${ORIGIN}/assets/og-en.png`,
    ogImageAlt: 'Archipelago — Open-Source Local AI Agent Team Desktop App',
  },
  {
    code: 'ja',
    prefix: 'ja/',
    hreflang: 'ja',
    ogLocale: 'ja_JP',
    siteName: 'Archipelago',
    ogImage: `${ORIGIN}/assets/og-ja.png`,
    ogImageAlt: 'Archipelago — オープンソースのローカル AI エージェントチームアプリ',
  },
  {
    code: 'ko',
    prefix: 'ko/',
    hreflang: 'ko',
    ogLocale: 'ko_KR',
    siteName: 'Archipelago',
    ogImage: `${ORIGIN}/assets/og-ko.png`,
    ogImageAlt: 'Archipelago — 오픈소스 로컬 AI 에이전트 팀 데스크톱 앱',
  },
]

const PAGES = [
  { file: 'index.html', slug: '', priority: '1.0', changefreq: 'weekly' },
  { file: 'download.html', slug: 'download', priority: '0.9', changefreq: 'weekly' },
  { file: 'pricing.html', slug: 'pricing', priority: '0.8', changefreq: 'monthly' },
  { file: 'whatsnew.html', slug: 'whatsnew', priority: '0.8', changefreq: 'weekly' },
  { file: 'terms.html', slug: 'terms', priority: '0.3', changefreq: 'yearly' },
  { file: 'privacy.html', slug: 'privacy', priority: '0.3', changefreq: 'yearly' },
]

// 五语各页标题与描述(terms/privacy 的 description 已较完整,不覆盖,留 null 复用页面现有文案)
const PAGE_META = {
  zh: {
    'index.html': {
      title: '群岛 Archipelago — 开源本地 AI Agent 团队桌面客户端',
      description: '群岛 Archipelago 是一款开源、本地优先的 AI Agent 团队桌面客户端（macOS / Windows）。创建各具性格与分工的 Agent 居民，在看板与定时任务中协同完成真实工作，支持自带 API Key 永久免费。',
    },
    'download.html': {
      title: '下载客户端（Mac / Windows）· 群岛 Archipelago',
      description: '免费下载群岛 Archipelago 开源桌面客户端（支持 macOS Apple Silicon 与 Windows）。自带 DeepSeek API Key 永久免费使用，也可按需购买积分包开箱即用。',
    },
    'pricing.html': {
      title: '定价与积分包 · 群岛 Archipelago',
      description: '群岛 Archipelago 定价方案：核心功能永久免费，支持自带 DeepSeek API Key 本地直连；也可按需购买群岛积分包，无月费订阅，零配置开箱即用。',
    },
    'whatsnew.html': {
      title: '新功能与更新日志 · 群岛 Archipelago',
      description: '查看群岛 Archipelago 桌面客户端最新版本的全部新功能、体验优化与发布记录，持续跟进多 Agent 协作、技能卡、看板与定时任务演进。',
    },
    'terms.html': { title: '服务条款 · 群岛 Archipelago', description: null },
    'privacy.html': { title: '隐私政策 · 群岛 Archipelago', description: null },
  },
  'zh-tw': {
    'index.html': {
      title: '群島 Archipelago — 開源本機 AI Agent 團隊桌面用戶端',
      description: '群島 Archipelago 是一款開源、本機優先的 AI Agent 團隊桌面用戶端（macOS / Windows）。建立各具性格與分工的 Agent 居民，在看板與排程任務中協同完成真實工作，支援自備 API Key 永久免費。',
    },
    'download.html': {
      title: '下載用戶端（Mac / Windows）· 群島 Archipelago',
      description: '免費下載群島 Archipelago 開源桌面用戶端（支援 macOS Apple Silicon 與 Windows）。自備 DeepSeek API Key 永久免費使用，也可按需購買積分包開箱即用。',
    },
    'pricing.html': {
      title: '定價與積分包 · 群島 Archipelago',
      description: '群島 Archipelago 定價方案：核心功能永久免費，支援自備 DeepSeek API Key 本機直連；也可按需購買群島積分包，無月費訂閱，零設定開箱即用。',
    },
    'whatsnew.html': {
      title: '新功能與更新日誌 · 群島 Archipelago',
      description: '查看群島 Archipelago 桌面用戶端最新版本的全部新功能、體驗優化與發佈紀錄，持續追蹤多 Agent 協作、技能卡、看板與排程任務演進。',
    },
    'terms.html': { title: '服務條款 · 群島 Archipelago', description: null },
    'privacy.html': { title: '隱私權政策 · 群島 Archipelago', description: null },
  },
  en: {
    'index.html': {
      title: 'Archipelago — Open-Source Local AI Agent Team Desktop App',
      description: 'Archipelago is an open-source, local-first AI agent team desktop app for macOS and Windows. Build custom AI teammates with distinct roles, kanban boards, and scheduled runs—free forever with your own API key.',
    },
    'download.html': {
      title: 'Download for Mac & Windows · Archipelago AI Desktop App',
      description: 'Download Archipelago, the open-source local AI agent team desktop app for macOS (Apple Silicon) and Windows. Free forever with your own DeepSeek API key or zero-setup credit packs.',
    },
    'pricing.html': {
      title: 'Pricing & Credit Packs · Archipelago AI Desktop App',
      description: 'Archipelago pricing: every feature is free forever with your own DeepSeek API key (BYOK), or choose pay-as-you-go credit packs with no monthly subscription and zero setup.',
    },
    'whatsnew.html': {
      title: "What's New & Release Notes · Archipelago",
      description: 'Explore the latest features, improvements, and release notes for Archipelago—the open-source desktop app for multi-agent teams, skills, kanban boards, and scheduled automation.',
    },
    'terms.html': { title: 'Terms of Service · Archipelago', description: null },
    'privacy.html': { title: 'Privacy Policy · Archipelago', description: null },
  },
  ja: {
    'index.html': {
      title: 'Archipelago — オープンソースのローカル AI エージェントチームアプリ',
      description: 'Archipelago は macOS・Windows 対応のオープンソース・ローカルファースト AI エージェントチームデスクトップアプリです。役割の異なる AI 住民とカンバンや定期タスクで協働し、API キー持参でずっと無料で使えます。',
    },
    'download.html': {
      title: 'ダウンロード（Mac / Windows）· Archipelago',
      description: 'macOS（Apple Silicon）・Windows 対応のオープンソース AI エージェントチームアプリ Archipelago を無料ダウンロード。DeepSeek API キー持参でずっと無料、設定不要のクレジットパックにも対応。',
    },
    'pricing.html': {
      title: '料金プラン・クレジットパック · Archipelago',
      description: 'Archipelago の料金プラン：お手持ちの DeepSeek API キーを使えばすべての機能がずっと無料。月額サブスクリプション不要、設定なしで始められる従量制クレジットパックもご用意しています。',
    },
    'whatsnew.html': {
      title: '新機能・アップデート履歴 · Archipelago',
      description: 'Archipelago デスクトップアプリの最新バージョンの新機能、改善点、リリースノート一覧。マルチエージェント協働やスキルカード、定期タスクの最新アップデートをご確認いただけます。',
    },
    'terms.html': { title: '利用規約 · Archipelago', description: null },
    'privacy.html': { title: 'プライバシーポリシー · Archipelago', description: null },
  },
  ko: {
    'index.html': {
      title: 'Archipelago — 오픈소스 로컬 AI 에이전트 팀 데스크톱 앱',
      description: 'Archipelago는 macOS·Windows용 오픈소스 로컬 우선 AI 에이전트 팀 데스크톱 앱입니다. 각기 다른 역할의 AI 주민과 칸반 보드, 예약 작업으로 협업하고 개인 API 키를 연결해 평생 무료로 이용하세요.',
    },
    'download.html': {
      title: '다운로드 (Mac / Windows) · Archipelago',
      description: 'macOS(Apple Silicon) 및 Windows용 오픈소스 로컬 AI 에이전트 팀 앱 Archipelago를 무료로 다운로드하세요. DeepSeek API 키 연동 시 평생 무료이며 별도 설정 없는 크레딧 팩도 제공합니다.',
    },
    'pricing.html': {
      title: '요금제 및 크레딧 팩 · Archipelago',
      description: 'Archipelago 요금제: 개인 DeepSeek API 키를 연결하면 모든 핵심 기능을 평생 무료로 사용할 수 있으며, 월정액 구독 없이 바로 쓰는 종량제 크레딧 팩도 선택할 수 있습니다.',
    },
    'whatsnew.html': {
      title: '새 기능 및 업데이트 내역 · Archipelago',
      description: 'Archipelago 데스크톱 앱 최신 버전의 새로운 기능, 개선 사항 및 릴리스 노트를 확인하세요. 멀티 에이전트 협업, 스킬 카드, 칸반 보드와 예약 작업의 변화를 한눈에 볼 수 있습니다.',
    },
    'terms.html': { title: '이용약관 · Archipelago', description: null },
    'privacy.html': { title: '개인정보 처리방침 · Archipelago', description: null },
  },
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : undefined
}

function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function unescAttr(s) {
  return String(s).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

function escHtmlText(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function canonicalUrl(prefix, slug) {
  if (!slug) return `${ORIGIN}/${prefix}`
  return `${ORIGIN}/${prefix}${slug}`
}

function resolveAppVersion() {
  const explicit = arg('version')
  if (explicit) return explicit
  const dl = fs.readFileSync(path.join(siteDir, 'download.html'), 'utf8')
  const m = dl.match(/id="mac-status"[^>]*>v([0-9]+\.[0-9]+\.[0-9]+[^·<\s]*)/)
  if (m && m[1]) return m[1].trim()
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  return pkg.version
}

function extractFaqPairs(html) {
  const pairs = []
  const re = /<span class="faq-q-text">([\s\S]*?)<\/span>[\s\S]*?<div class="faq-a"[^>]*>([\s\S]*?)<\/div>/g
  for (const m of html.matchAll(re)) {
    const q = m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
    const a = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
    if (q && a) pairs.push({ q, a })
  }
  return pairs
}

function buildJsonLd(locale, page, title, description, html, appVersion) {
  const url = canonicalUrl(locale.prefix, page.slug)
  if (page.file === 'index.html') {
    return {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'Organization',
          '@id': `${ORIGIN}/#organization`,
          name: '群岛 Archipelago',
          url: `${ORIGIN}/`,
          logo: `${ORIGIN}/assets/favicon.png`,
          sameAs: [
            'https://github.com/xianglifei/archipelago-app',
            'https://docs.qundao.app/docs',
          ],
        },
        {
          '@type': 'WebSite',
          '@id': `${ORIGIN}/#website`,
          url,
          name: locale.siteName,
          description,
          inLanguage: locale.hreflang,
          publisher: { '@id': `${ORIGIN}/#organization` },
        },
      ],
    }
  }
  if (page.file === 'download.html') {
    return {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: locale.siteName,
      description,
      url,
      applicationCategory: 'ProductivityApplication',
      operatingSystem: 'macOS 13+ (Apple Silicon), Windows 10+',
      softwareVersion: appVersion,
      license: 'https://www.apache.org/licenses/LICENSE-2.0',
      downloadUrl: url,
      image: locale.ogImage,
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
      publisher: {
        '@type': 'Organization',
        name: '群岛 Archipelago',
        url: `${ORIGIN}/`,
      },
    }
  }
  if (page.file === 'pricing.html') {
    const faqs = extractFaqPairs(html)
    if (faqs.length === 0) return null
    return {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      inLanguage: locale.hreflang,
      mainEntity: faqs.map(({ q, a }) => ({
        '@type': 'Question',
        name: q,
        acceptedAnswer: {
          '@type': 'Answer',
          text: a,
        },
      })),
    }
  }
  return null
}

function buildSeoBlock(locale, page, title, description, html, appVersion) {
  const url = canonicalUrl(locale.prefix, page.slug)
  const altLocales = LOCALES.filter((l) => l.code !== locale.code)
    .map((l) => `<meta property="og:locale:alternate" content="${l.ogLocale}">`)
    .join('\n')

  const ld = buildJsonLd(locale, page, title, description, html, appVersion)
  const ldTag = ld
    ? `\n<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`
    : ''

  return [
    '<!-- seo:start -->',
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${escAttr(locale.siteName)}">`,
    `<meta property="og:title" content="${escAttr(title)}">`,
    `<meta property="og:description" content="${escAttr(description)}">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:image" content="${locale.ogImage}">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="${escAttr(locale.ogImageAlt)}">`,
    `<meta property="og:locale" content="${locale.ogLocale}">`,
    altLocales,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${escAttr(title)}">`,
    `<meta name="twitter:description" content="${escAttr(description)}">`,
    `<meta name="twitter:image" content="${locale.ogImage}">`,
    `<meta name="twitter:image:alt" content="${escAttr(locale.ogImageAlt)}">${ldTag}`,
    '<!-- seo:end -->',
  ].join('\n')
}

const OLD_BOT_RE = '/bot|crawl|spider|slurp|archiver/'
const NEW_BOT_RE = '/bot|crawl|spider|slurp|archiver|google-inspectiontool|facebookexternalhit|lighthouse|headlesschrome/'

function syncPages(appVersion) {
  let updated = 0
  for (const locale of LOCALES) {
    for (const page of PAGES) {
      const rel = `${locale.prefix}${page.file}`
      const fullPath = path.join(siteDir, rel)
      const before = fs.readFileSync(fullPath, 'utf8')
      let html = before

      const spec = PAGE_META[locale.code][page.file]
      const existingDescMatch = html.match(/<meta name="description" content="([^"]*)">/)
      const description = spec.description ?? (existingDescMatch ? unescAttr(existingDescMatch[1]) : '')
      const title = spec.title

      // 1. 更新 title 与 description
      html = html.replace(/<title>[^<]*<\/title>/, `<title>${escHtmlText(title)}</title>`)
      html = html.replace(
        /<meta name="description" content="[^"]*">/,
        `<meta name="description" content="${escAttr(description)}">`,
      )

      // 2. 外置 favicon(同时支持从 data URL 替换或幂等保留)
      html = html.replace(
        /<link rel="icon"[^>]+>/,
        '<link rel="icon" type="image/png" href="/assets/favicon.png">',
      )

      // 3. 写入或刷新 <!-- seo:start --> ... <!-- seo:end --> 区块(放在 hreflang 之后、<link rel="icon"> 之前)
      const seoBlock = buildSeoBlock(locale, page, title, description, html, appVersion)
      if (/<!-- seo:start -->[\s\S]*?<!-- seo:end -->/.test(html)) {
        html = html.replace(/<!-- seo:start -->[\s\S]*?<!-- seo:end -->/, seoBlock)
      } else {
        html = html.replace(
          /(<link rel="alternate" hreflang="x-default"[^>]+>\r?\n)/,
          `$1${seoBlock}\n`,
        )
      }

      // 4. 补强语言自动跳转的爬虫 UA 豁免清单(仅简体根页含此脚本)
      if (html.includes(OLD_BOT_RE)) {
        html = html.replace(OLD_BOT_RE, NEW_BOT_RE)
      }

      if (html !== before) {
        fs.writeFileSync(fullPath, html)
        updated++
      }
    }
  }
  console.log(`✓ 五语 30 页 SEO 元数据同步完成(更新 ${updated} 个文件,当前软件版本 v${appVersion})`)
}

function writeRobotsAndSitemap() {
  const robots = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /i/',
    '',
    `Sitemap: ${ORIGIN}/sitemap.xml`,
    '',
  ].join('\n')
  fs.writeFileSync(path.join(siteDir, 'robots.txt'), robots)

  const today = new Date().toISOString().slice(0, 10)
  const urlEntries = []
  for (const page of PAGES) {
    const alternates = [
      ...LOCALES.map(
        (l) => `    <xhtml:link rel="alternate" hreflang="${l.hreflang}" href="${canonicalUrl(l.prefix, page.slug)}"/>`,
      ),
      `    <xhtml:link rel="alternate" hreflang="x-default" href="${canonicalUrl('', page.slug)}"/>`,
    ].join('\n')

    for (const locale of LOCALES) {
      const loc = canonicalUrl(locale.prefix, page.slug)
      urlEntries.push(
        [
          '  <url>',
          `    <loc>${loc}</loc>`,
          `    <lastmod>${today}</lastmod>`,
          `    <changefreq>${page.changefreq}</changefreq>`,
          `    <priority>${page.priority}</priority>`,
          alternates,
          '  </url>',
        ].join('\n'),
      )
    }
  }

  const sitemap = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...urlEntries,
    '</urlset>',
    '',
  ].join('\n')
  fs.writeFileSync(path.join(siteDir, 'sitemap.xml'), sitemap)
  console.log(`✓ 已生成 website/robots.txt 与 website/sitemap.xml(${urlEntries.length} 条规范 URL)`)
}

const appVersion = resolveAppVersion()
syncPages(appVersion)
writeRobotsAndSitemap()
