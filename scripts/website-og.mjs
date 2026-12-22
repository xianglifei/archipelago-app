// 离线程序化生成五语 1200×630 OpenGraph 社交卡片(website/assets/og-{zh,zh-tw,en,ja,ko}.png)
//
// 复用官网真实海岛背景图(coast-bg)、品牌图标(9487356e64c5720c.png)与各语种首页主界面截图,
// 经本机无头 Chrome 离线渲染(零外部网络请求)并内置标题防溢出自动缩字号校验。
//
// 用法:
//   npm run website:og
//   node scripts/website-og.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser } from './lib/cdp-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const assetsDir = path.join(root, 'website', 'assets')

function dataUri(relPath, mime) {
  const bytes = fs.readFileSync(path.join(assetsDir, relPath))
  return `data:${mime};base64,${bytes.toString('base64')}`
}

const COAST_BG = dataUri('aab78af3ccf44d03.webp', 'image/webp')
const BRAND_ICON = dataUri('9487356e64c5720c.png', 'image/png')

const CARDS = [
  {
    code: 'zh',
    htmlLang: 'zh-CN',
    out: 'og-zh.png',
    brand: '群岛',
    badge: 'Apache-2.0 开源',
    titleLines: ['一座属于你的岛，', '住着你的 AI 团队'],
    subtitle: '多 Agent 分工协作 · 定时巡检运转',
    pills: ['Mac & Windows', '本地优先', '自带 Key / 积分包'],
    screenshot: 'dabaf56d392013d7.webp',
    cjk: true,
  },
  {
    code: 'zh-tw',
    htmlLang: 'zh-TW',
    out: 'og-zh-tw.png',
    brand: '群島',
    badge: 'Apache-2.0 開源',
    titleLines: ['一座屬於你的島，', '住著你的 AI 團隊'],
    subtitle: '多 Agent 分工協作 · 排程自動運轉',
    pills: ['Mac & Windows', '本機優先', '自備 Key / 積分包'],
    screenshot: '395ac17ccd736ed2.webp',
    cjk: true,
  },
  {
    code: 'en',
    htmlLang: 'en',
    out: 'og-en.png',
    brand: 'Archipelago',
    badge: 'Open Source',
    titleLines: ['A local island', 'for your AI team.'],
    subtitle: 'Multi-agent teammates · Scheduled runs',
    pills: ['macOS & Windows', 'Local-First', 'BYOK Ready'],
    screenshot: '99811c7ac4236959.webp',
    cjk: false,
  },
  {
    code: 'ja',
    htmlLang: 'ja',
    out: 'og-ja.png',
    brand: 'Archipelago',
    badge: 'オープンソース',
    titleLines: ['あなただけの島に、', 'AI チームが暮らす。'],
    subtitle: 'マルチエージェント協働 · 定期タスク自動実行',
    pills: ['macOS & Windows', 'ローカル優先', 'BYOK 対応'],
    screenshot: 'b6298fb0f653164f.webp',
    cjk: true,
  },
  {
    code: 'ko',
    htmlLang: 'ko',
    out: 'og-ko.png',
    brand: 'Archipelago',
    badge: '오픈소스',
    titleLines: ['나만의 섬에 사는', 'AI 에이전트 팀.'],
    subtitle: '멀티 에이전트 협업 · 예약 작업 자동 실행',
    pills: ['macOS & Windows', '로컬 우선', 'BYOK 지원'],
    screenshot: '4cd5b30dd98a5a7b.webp',
    cjk: true,
  },
]

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

function buildCardHtml(card) {
  const shotUri = dataUri(card.screenshot, 'image/webp')
  const titleHtml = card.titleLines.map((line) => `<span>${esc(line)}</span>`).join('<br>')
  const pillsHtml = card.pills.map((p) => `<span class="pill">${esc(p)}</span>`).join('')
  const fontStack = card.cjk
    ? '-apple-system,BlinkMacSystemFont,"PingFang SC","PingFang TC","Hiragino Sans","Apple SD Gothic Neo","Microsoft YaHei","Malgun Gothic",sans-serif'
    : '-apple-system,BlinkMacSystemFont,"SF Pro Display","Segoe UI",system-ui,sans-serif'
  const titleSize = card.code === 'ja' ? 50 : card.cjk ? 54 : 56

  return `<!doctype html>
<html lang="${card.htmlLang}">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; }
  html, body { width: 1200px; height: 630px; overflow: hidden; }
  body {
    position: relative;
    background: #FAF6EE;
    color: #17302A;
    font-family: ${fontStack};
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
  .bg {
    position: absolute;
    inset: 0;
    width: 1200px;
    height: 630px;
    object-fit: cover;
    object-position: center 72%;
  }
  .veil {
    position: absolute;
    inset: 0;
    background:
      linear-gradient(96deg, rgba(250,246,238,0.97) 0%, rgba(250,246,238,0.94) 44%, rgba(250,246,238,0.72) 60%, rgba(250,246,238,0.18) 84%, rgba(250,246,238,0.06) 100%),
      linear-gradient(180deg, rgba(250,246,238,0.72) 0%, rgba(250,246,238,0.18) 42%, rgba(250,246,238,0.0) 76%);
  }
  .left {
    position: absolute;
    left: 64px;
    top: 66px;
    bottom: 56px;
    width: 530px;
    display: flex;
    flex-direction: column;
    z-index: 2;
  }
  .brand-row {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .brand-icon {
    width: 56px;
    height: 56px;
    border-radius: 14px;
    box-shadow: 0 6px 16px rgba(23,48,42,0.14);
    flex: none;
  }
  .brand-name {
    font-size: 30px;
    font-weight: 700;
    color: #17302A;
    letter-spacing: ${card.cjk ? '0.03em' : '-0.02em'};
  }
  .badge {
    margin-left: 4px;
    padding: 5px 14px;
    border-radius: 999px;
    background: rgba(234,244,241,0.88);
    border: 1px solid rgba(35,91,82,0.22);
    color: #235B52;
    font-size: 16px;
    font-weight: 600;
    white-space: nowrap;
  }
  h1 {
    margin-top: 56px;
    font-size: ${titleSize}px;
    line-height: ${card.cjk ? '1.26' : '1.14'};
    font-weight: 800;
    letter-spacing: ${card.cjk ? '-0.01em' : '-0.03em'};
    color: #17302A;
    white-space: nowrap;
  }
  .subtitle {
    margin-top: 22px;
    font-size: 23px;
    line-height: 1.45;
    font-weight: 500;
    color: #486159;
  }
  .pills {
    margin-top: 24px;
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }
  .pill {
    padding: 7px 15px;
    border-radius: 10px;
    background: rgba(255,254,250,0.82);
    border: 1px solid rgba(23,48,42,0.16);
    color: #2B453E;
    font-size: 16px;
    font-weight: 500;
    white-space: nowrap;
  }
  .domain {
    margin-top: auto;
    align-self: flex-start;
    padding: 10px 26px;
    border-radius: 999px;
    background: #1F574E;
    color: #FFFFFF;
    font-size: 20px;
    font-weight: 600;
    letter-spacing: 0.01em;
    box-shadow: 0 8px 20px rgba(31,87,78,0.24);
  }
  .stage {
    position: absolute;
    left: 618px;
    top: 122px;
    width: 650px;
    height: 416px;
    padding: 10px;
    border-radius: 22px;
    background: rgba(255,254,250,0.92);
    border: 1px solid rgba(255,255,255,0.95);
    box-shadow: 0 24px 54px rgba(17,48,42,0.20), 0 4px 12px rgba(17,48,42,0.08);
    z-index: 2;
  }
  .stage img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: left top;
    border-radius: 14px;
    display: block;
    border: 1px solid rgba(23,48,42,0.08);
  }
</style>
</head>
<body>
  <img class="bg" src="${COAST_BG}" alt="">
  <div class="veil"></div>
  <div class="left">
    <div class="brand-row">
      <img class="brand-icon" src="${BRAND_ICON}" alt="">
      <span class="brand-name">${esc(card.brand)}</span>
      <span class="badge">${esc(card.badge)}</span>
    </div>
    <h1 id="og-title">${titleHtml}</h1>
    <p class="subtitle" id="og-sub">${esc(card.subtitle)}</p>
    <div class="pills">${pillsHtml}</div>
    <div class="domain">qundao.app</div>
  </div>
  <div class="stage">
    <img src="${shotUri}" alt="">
  </div>
</body>
</html>`
}

const browser = await launchBrowser()
try {
  const page = await browser.newPage()
  await page.setViewport(1200, 630, 1)

  for (const card of CARDS) {
    await page.setContent(buildCardHtml(card))
    const fit = await page.evaluate(() => {
      const doc = globalThis.document
      const styleOf = globalThis.getComputedStyle
      const h1 = doc.getElementById('og-title')
      const sub = doc.getElementById('og-sub')
      let size = parseFloat(styleOf(h1).fontSize)
      while (h1.scrollWidth > 530 && size > 34) {
        size -= 2
        h1.style.fontSize = `${size}px`
      }
      let subSize = parseFloat(styleOf(sub).fontSize)
      while (sub.scrollWidth > 530 && subSize > 16) {
        subSize -= 1
        sub.style.fontSize = `${subSize}px`
      }
      return {
        titleWidth: Math.round(h1.scrollWidth),
        titleSize: size,
        subWidth: Math.round(sub.scrollWidth),
        subSize,
      }
    })
    if (fit.titleWidth > 535 || fit.subWidth > 535) {
      throw new Error(`OG 卡片文案溢出(${card.code}): ${JSON.stringify(fit)}`)
    }
    const png = await page.screenshot({ format: 'png' })
    const outPath = path.join(assetsDir, card.out)
    fs.writeFileSync(outPath, png)
    console.log(
      `✓ ${card.out} (${(png.byteLength / 1024).toFixed(1)} KB, h1=${fit.titleSize}px/${fit.titleWidth}px, sub=${fit.subSize}px)`,
    )
  }

  await page.close()
} finally {
  await browser.close()
}
