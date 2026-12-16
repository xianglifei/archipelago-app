// 邀请落地页 Worker(2026-11-03 邀请函重做):qundao.app/i/<code> 由本脚本调 sea 免登录端点渲染;
// 其余路径全部走 static assets(官网五语页面,见 wrangler.jsonc assets 配置)。
// 纯 JS 无构建(与 console/app.js 同纪律:语法错=整页空白,部署链已挂 node --check)。
// 视觉定稿:手机单列/桌面双栏等高+header,hero 图走 assets(定稿原档在内部设计归档,不入公开仓)。
// 注:不直绑 D1——本账号「新建 Worker 绑 D1」被 API 10181 拒(存量 worker 不受影响,平台侧数据不一致),
// 落地页数据改走 sea GET /post/invites/landing(方案 B),同在 CF 边缘,内网互通延迟可忽略。

const CODE_RE = /^\/i\/([23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6})\/?$/
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const SUPPORTED_LANGS = ['zh', 'zh-tw', 'en', 'ja', 'ko']
const LANG_MENU = [
  { code: 'zh', htmlLang: 'zh-CN', label: '简体中文' },
  { code: 'zh-tw', htmlLang: 'zh-TW', label: '繁體中文' },
  { code: 'en', htmlLang: 'en', label: 'English' },
  { code: 'ja', htmlLang: 'ja', label: '日本語' },
  { code: 'ko', htmlLang: 'ko', label: '한국어' },
]

const COPY = {
  zh: {
    htmlLang: 'zh-CN',
    title: '群岛邀请函',
    brand: '群 岛',
    about: '了解群岛',
    heroAlt: '群岛插画',
    heroTitle: '邀请函',
    tagline: '与各有所长的 AI 伙伴一起工作',
    siteHref: 'https://qundao.app',
    dlHref: 'https://qundao.app/download',
    ogLocale: 'zh_CN',
    ogImage: 'https://qundao.app/assets/og-zh.png',
    ogTitleValid: (island, owner) => `${island} · 岛主 ${owner} 邀请你加入群岛`,
    ogDescValid: '点击领取 6 位邀请码，与各有所长的 AI 伙伴一起工作。',
    ogDescDefault: '群岛 Archipelago：与各有所长的 AI 伙伴一起工作。',
    switchLabel: '简体中文',
    switchAria: '切换语言',
    hostText: (island, owner) => `${esc(island)}<i>·</i>岛主 ${esc(owner)}`,
    inviteLine: '邀请你来群岛,成为好友',
    metaValid: (date) => `邀请码 · ${esc(date)}前有效`,
    copyIdle: '复制邀请码',
    copyDonePrefix: '已复制 ',
    dlBtn: '下载群岛客户端(Mac / Windows)',
    dlHint: 'macOS 13+ / Windows 10+ · 免费',
    guide: '已装群岛?打开 <b>群岛 → 邮局 → 邀请函 → 导入邀请函</b>,输入 6 位邀请码,给岛主发一封申请信。',
    unreachTitle: '邀请页暂时打不开',
    unreachDesc: '网络开了一会儿小差<br>请稍后重新扫码打开',
    expiredTitle: '邀请函已过期',
    expiredDesc: '邀请码有效期 7 天<br>请向岛主索取一张新的邀请函',
    goSite: '去官网看看群岛',
    compact: false,
  },
  'zh-tw': {
    htmlLang: 'zh-TW',
    title: '群島邀請函',
    brand: '群 島',
    about: '了解群島',
    heroAlt: '群島插畫',
    heroTitle: '邀請函',
    tagline: '與各有所長的 AI 夥伴一起工作',
    siteHref: 'https://qundao.app/zh-tw/',
    dlHref: 'https://qundao.app/zh-tw/download',
    ogLocale: 'zh_TW',
    ogImage: 'https://qundao.app/assets/og-zh.png',
    ogTitleValid: (island, owner) => `${island} · 島主 ${owner} 邀請你加入群島`,
    ogDescValid: '點擊領取 6 位邀請碼，與各有所長的 AI 夥伴一起工作。',
    ogDescDefault: '群島 Archipelago：與各有所長的 AI 夥伴一起工作。',
    switchLabel: '繁體中文',
    switchAria: '切換語言',
    hostText: (island, owner) => `${esc(island)}<i>·</i>島主 ${esc(owner)}`,
    inviteLine: '邀請你來到群島，成為好友',
    metaValid: (date) => `邀請碼 · ${esc(date)} 前有效`,
    copyIdle: '複製邀請碼',
    copyDonePrefix: '已複製 ',
    dlBtn: '下載群島用戶端（Mac / Windows）',
    dlHint: 'macOS 13+ / Windows 10+ · 免費',
    guide: '已安裝群島？打開 <b>群島 → 郵局 → 邀請函 → 匯入邀請函</b>，輸入 6 位邀請碼，給島主寄一封申請信。',
    unreachTitle: '邀請頁暫時打不開',
    unreachDesc: '網路暫時有點不穩定<br>請稍後重新掃碼開啟',
    expiredTitle: '邀請函已過期',
    expiredDesc: '邀請碼有效期限為 7 天<br>請向島主索取新的邀請函',
    goSite: '前往官網了解群島',
    compact: false,
  },
  en: {
    htmlLang: 'en',
    title: 'Archipelago Invitation',
    brand: 'Archipelago',
    about: 'About Archipelago',
    heroAlt: 'Archipelago illustration',
    heroTitle: 'Invitation',
    tagline: 'Work alongside AI teammates who know their craft',
    siteHref: 'https://qundao.app/en/',
    dlHref: 'https://qundao.app/en/download',
    ogLocale: 'en_US',
    ogImage: 'https://qundao.app/assets/og-en.png',
    ogTitleValid: (island, owner) => `${island} · ${owner} invites you to Archipelago`,
    ogDescValid: 'Open to copy your 6-character invite code and work alongside AI teammates.',
    ogDescDefault: 'Archipelago: work alongside AI teammates who know their craft.',
    switchLabel: 'English',
    switchAria: 'Switch language',
    hostText: (island, owner) => `${esc(island)}<i>·</i>${esc(owner)}`,
    inviteLine: 'invites you to join Archipelago',
    metaValid: (date) => `Invite code · Valid until ${esc(date)}`,
    copyIdle: 'Copy Invite Code',
    copyDonePrefix: 'Copied ',
    dlBtn: 'Download Archipelago (Mac / Windows)',
    dlHint: 'macOS 13+ / Windows 10+ · Free',
    guide: 'Already installed Archipelago? Open <b>Archipelago → Post → Invitations → Import</b> and enter this 6-character code to send an application letter.',
    unreachTitle: 'Invitation Unavailable',
    unreachDesc: 'Network connection hit a brief snag.<br>Please scan and try again shortly.',
    expiredTitle: 'Invitation Expired',
    expiredDesc: 'Invite codes are valid for 7 days.<br>Ask the island host for a new invitation.',
    goSite: 'Visit Archipelago',
    compact: true,
  },
  ja: {
    htmlLang: 'ja',
    title: 'Archipelago 招待状',
    brand: 'Archipelago',
    about: 'Archipelago について',
    heroAlt: 'Archipelago イラスト',
    heroTitle: 'ご招待',
    tagline: 'それぞれの得意を持つ AI チームメイトと一緒に働く',
    siteHref: 'https://qundao.app/ja/',
    dlHref: 'https://qundao.app/ja/download',
    ogLocale: 'ja_JP',
    ogImage: 'https://qundao.app/assets/og-en.png',
    ogTitleValid: (island, owner) => `${island} · ${owner} さんから Archipelago への招待状`,
    ogDescValid: '6 桁の招待コードを受け取って、AI チームメイトと一緒に働きましょう。',
    ogDescDefault: 'Archipelago：それぞれの得意を持つ AI チームメイトと一緒に働く。',
    switchLabel: '日本語',
    switchAria: '言語を切り替え',
    hostText: (island, owner) => `${esc(island)}<i>·</i>${esc(owner)}`,
    inviteLine: 'さんから Archipelago への招待が届いています',
    metaValid: (date) => `招待コード · ${esc(date)} まで有効`,
    copyIdle: '招待コードをコピー',
    copyDonePrefix: 'コピーしました ',
    dlBtn: 'Archipelago をダウンロード（Mac / Windows）',
    dlHint: 'macOS 13+ / Windows 10+ · 無料',
    guide: 'すでにインストール済みですか？<b>Archipelago → 郵便局 → 招待状 → 招待コードを入力</b> から 6 桁のコードを入力し、申請レターを送ってください。',
    unreachTitle: '招待ページを開けませんでした',
    unreachDesc: '一時的なネットワークエラーが発生しました。<br>しばらくしてからもう一度お試しください。',
    expiredTitle: '招待状の有効期限が切れています',
    expiredDesc: '招待コードの有効期限は 7 日間です。<br>島のオーナーに新しい招待状をリクエストしてください。',
    goSite: '公式サイトを見る',
    compact: true,
  },
  ko: {
    htmlLang: 'ko',
    title: 'Archipelago 초대장',
    brand: 'Archipelago',
    about: 'Archipelago 알아보기',
    heroAlt: 'Archipelago 일러스트',
    heroTitle: '초대장',
    tagline: '각자의 강점을 지닌 AI 팀원들과 함께 일하세요',
    siteHref: 'https://qundao.app/ko/',
    dlHref: 'https://qundao.app/ko/download',
    ogLocale: 'ko_KR',
    ogImage: 'https://qundao.app/assets/og-en.png',
    ogTitleValid: (island, owner) => `${island} · ${owner} 님이 Archipelago로 초대했습니다`,
    ogDescValid: '6자리 초대 코드를 복사하고 각자의 강점을 지닌 AI 팀원들과 함께 일하세요.',
    ogDescDefault: 'Archipelago: 각자의 강점을 지닌 AI 팀원들과 함께 일하세요.',
    switchLabel: '한국어',
    switchAria: '언어 전환',
    hostText: (island, owner) => `${esc(island)}<i>·</i>${esc(owner)}`,
    inviteLine: '님이 Archipelago로 초대했습니다',
    metaValid: (date) => `초대 코드 · ${esc(date)}까지 유효`,
    copyIdle: '초대 코드 복사',
    copyDonePrefix: '복사됨 ',
    dlBtn: 'Archipelago 다운로드 (Mac / Windows)',
    dlHint: 'macOS 13+ / Windows 10+ · 무료',
    guide: '이미 설치하셨나요? <b>Archipelago → 우체국 → 초대장 → 초대 코드 입력</b>에서 6자리 코드를 입력해 신청 편지를 보내세요.',
    unreachTitle: '초대 페이지를 열 수 없습니다',
    unreachDesc: '일시적인 네트워크 문제가 발생했습니다.<br>잠시 후 다시 시도해 주세요.',
    expiredTitle: '초대장이 만료되었습니다',
    expiredDesc: '초대 코드는 7일간 유효합니다.<br>섬 주인에게 새 초대장을 요청해 주세요.',
    goSite: '공식 웹사이트 방문',
    compact: true,
  },
}

function matchLangTag(rawTag) {
  const tag = String(rawTag || '').trim().toLowerCase().replace(/_/g, '-')
  if (!tag) return ''
  if (tag === 'zh-tw' || tag === 'zh-hk' || tag === 'zh-mo' || tag.startsWith('zh-hant') || tag.includes('-hant')) {
    return 'zh-tw'
  }
  if (tag.startsWith('zh')) return 'zh'
  if (tag.startsWith('ja')) return 'ja'
  if (tag.startsWith('ko')) return 'ko'
  if (tag.startsWith('en')) return 'en'
  return ''
}

function resolveLang(request, url) {
  const q = url.searchParams.get('lang')
  if (q && SUPPORTED_LANGS.includes(q)) return { lang: q, setCookie: true }

  const cookie = request.headers.get('cookie') || ''
  const cm = cookie.match(/(?:^|;\s*)qd_lang=(zh-tw|zh|en|ja|ko)(?:;|$)/)
  if (cm) return { lang: cm[1], setCookie: false }

  const accept = request.headers.get('accept-language') || ''
  if (accept) {
    const parsed = accept
      .split(',')
      .map((part, idx) => {
        const [rawTag, ...params] = part.trim().split(';')
        const tag = (rawTag || '').trim().toLowerCase()
        let qVal = 1
        for (const p of params) {
          const m = p.trim().match(/^q=([0-9.]+)$/)
          if (m) qVal = Number(m[1])
        }
        return { tag, q: Number.isFinite(qVal) ? qVal : 0, idx }
      })
      .filter((item) => item.tag && item.q > 0)
      .sort((a, b) => (b.q !== a.q ? b.q - a.q : a.idx - b.idx))

    let fallback = ''
    for (const item of parsed) {
      const matched = matchLangTag(item.tag)
      if (matched) return { lang: matched, setCookie: false }
      if (!fallback && item.tag !== '*') fallback = 'en'
    }
    if (fallback) return { lang: fallback, setCookie: false }
  }

  return { lang: 'zh', setCookie: false }
}

export default {
  async fetch(request) {
    const url = new URL(request.url)
    const m = CODE_RE.exec(url.pathname)
    if (!m) return new Response('Not Found', { status: 404 })
    if (request.method !== 'GET') return new Response('Method Not Allowed', { status: 405 })

    const { lang, setCookie } = resolveLang(request, url)
    const code = m[1]
    let invite = null
    let unreachable = false
    try {
      const res = await fetch(`https://sea.qundao.app/post/invites/landing?c=${encodeURIComponent(code)}`, {
        signal: AbortSignal.timeout(4000),
        headers: { 'user-agent': 'qundao-website-invite/1' },
      })
      if (res.ok) {
        const data = await res.json()
        const payload = data && data.data ? data.data : data
        if (payload && payload.found) invite = payload
      } else {
        // B6 修复:sea 非 2xx(5xx/网关错误等)此前会静默落到「已过期」——对用户说谎。
        // sea 对无效码/过期码的预期应答是 200+found:false(见 cloud/src/post.ts /post/invites/landing),
        // 所以任何非 ok 都不是预期路径,一律按「服务暂不可用」诚实态。
        unreachable = true
      }
    } catch {
      unreachable = true // 网络异常/超时/响应体非合法 JSON:诚实提示,不冒充「已过期」
    }

    const html = invite ? renderValid(invite, lang) : unreachable ? renderUnreachable(lang) : renderExpired(lang)
    const headers = new Headers({
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store', // 码 7 天过期且可作废,落地页不做任何缓存
      'vary': 'Accept-Language, Cookie',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
    })
    if (setCookie) {
      headers.set('set-cookie', `qd_lang=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`)
    }
    return new Response(html, { status: 200, headers })
  },
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

function untilLabel(expiresAt, lang) {
  const d = new Date(Number(expiresAt))
  if (lang === 'en') return `${MONTHS_EN[d.getMonth()]} ${d.getDate()}`
  if (lang === 'ja') return `${d.getMonth() + 1}月${d.getDate()}日`
  if (lang === 'ko') return `${d.getMonth() + 1}월 ${d.getDate()}일`
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`
}

function buildLangMenuHtml(lang, className) {
  const c = COPY[lang] || COPY.zh
  const items = LANG_MENU.map((item) => {
    const cur = item.code === lang ? ' aria-current="true"' : ''
    return `<a href="?lang=${item.code}" lang="${item.htmlLang}"${cur}>${item.label}</a>`
  }).join('')
  return `<details class="lang-picker ${className}"><summary aria-label="${c.switchAria}">${c.switchLabel} ▾</summary><div class="lang-menu">${items}</div></details>`
}

function shell({ lang, state, hostLine, bodyHtml, ogTitle, ogDesc }) {
  const c = COPY[lang] || COPY.zh
  const compact = c.compact
  const shareTitle = esc(ogTitle || c.title)
  const shareDesc = esc(ogDesc || c.ogDescDefault)
  return `<!doctype html>
<html lang="${c.htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${shareTitle}</title>
<meta name="description" content="${shareDesc}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(c.brand.replace(/\s+/g, ''))}">
<meta property="og:title" content="${shareTitle}">
<meta property="og:description" content="${shareDesc}">
<meta property="og:image" content="${c.ogImage}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:locale" content="${c.ogLocale}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${shareTitle}">
<meta name="twitter:description" content="${shareDesc}">
<meta name="twitter:image" content="${c.ogImage}">
<link rel="icon" type="image/png" href="/assets/favicon.png">
<style>
  * { box-sizing:border-box; margin:0; }
  body { background:#F7F5EE; font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","PingFang TC","Hiragino Sans","Apple SD Gothic Neo","Microsoft YaHei","Microsoft JhengHei","Malgun Gothic",sans-serif; }
  .page { max-width:430px; margin:0 auto; background:#F7F5EE; min-height:100vh;
    box-shadow:0 0 40px rgba(20,60,55,.18); overflow:hidden; display:flex; flex-direction:column; }
  .hero { position:relative; aspect-ratio:3/4; }
  .hero img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; }
  .expired .hero { filter:grayscale(.75) brightness(1.04); }
  .hero::after { content:""; position:absolute; left:0; right:0; bottom:0; height:110px;
    background:linear-gradient(180deg, rgba(247,245,238,0) 0%, rgba(247,245,238,.55) 55%, #F7F5EE 100%); }
  .hero-title { position:absolute; top:9%; width:100%; text-align:center;
    font-family:"Songti SC","Songti TC","Hiragino Mincho ProN","AppleMyungjo","STSong",Georgia,serif; font-weight:900; font-size:${compact ? '30px' : '40px'}; color:#fff;
    letter-spacing:${compact ? '4px' : '9px'}; text-indent:${compact ? '4px' : '9px'}; text-shadow:0 3px 14px rgba(16,62,62,.45); }
  .hero-title i { display:inline-block; width:${compact ? '18px' : '26px'}; height:2.5px; background:rgba(255,255,255,.92);
    border-radius:2px; vertical-align:${compact ? '7px' : '9px'}; margin:0 ${compact ? '10px' : '13px'}; box-shadow:0 1px 5px rgba(16,62,62,.4); }
  .lang-picker { position:relative; }
  .lang-picker summary { list-style:none; cursor:pointer; user-select:none; white-space:nowrap; }
  .lang-picker summary::-webkit-details-marker { display:none; }
  .lang-menu { position:absolute; right:0; top:calc(100% + 6px); min-width:118px; padding:5px;
    background:rgba(255,253,248,.97); border:1px solid rgba(30,139,133,.18); border-radius:12px;
    box-shadow:0 12px 28px rgba(13,70,70,.22); display:flex; flex-direction:column; gap:2px; z-index:20; }
  .lang-menu a { display:block; padding:6px 10px; border-radius:8px; font-size:12px; font-weight:500;
    color:#2B4540; text-decoration:none; text-align:left; white-space:nowrap; }
  .lang-menu a:hover { background:rgba(30,139,133,.10); }
  .lang-menu a[aria-current="true"] { background:rgba(30,139,133,.14); color:#1E8B85; font-weight:700; }
  .lang-pill { position:absolute; right:14px; top:14px; z-index:4; }
  .lang-pill summary { font-size:12px; font-weight:600; color:#fff; letter-spacing:.4px;
    background:rgba(16,62,62,.38); -webkit-backdrop-filter:blur(8px); backdrop-filter:blur(8px);
    border:1px solid rgba(255,255,255,.65); border-radius:999px; padding:4px 11px; }
  .sheet-wrap { position:relative; margin:-46px 14px 0; }
  .sheet { background:#FCFBF6; border-radius:22px; box-shadow:0 14px 34px rgba(13,70,70,.22);
    padding:30px 24px 26px; text-align:center; }
  .host { font-size:27px; font-weight:600; color:#1E8B85; letter-spacing:${compact ? '0.5px' : '2px'}; }
  .host i { font-style:normal; color:#B9C9C2; margin:0 8px; font-weight:400; }
  .invite-line { margin-top:10px; font-size:${compact ? '17px' : '19px'}; color:#3A5450; letter-spacing:${compact ? '0.3px' : '2px'}; }
  .code-cells { margin-top:24px; display:flex; gap:8px; justify-content:center; }
  .cell { width:46px; height:58px; background:#fff; border:1.5px solid #CBE6F5; border-radius:9px;
    box-shadow:0 4px 9px rgba(30,139,133,.10); display:flex; align-items:center; justify-content:center;
    font-size:30px; font-weight:700; color:#1E8B85; font-variant-numeric:tabular-nums; }
  .meta { margin-top:12px; font-size:12px; color:#7A9B93; letter-spacing:${compact ? '0.3px' : '1px'}; }
  .btn-copy { margin-top:22px; width:100%; min-height:50px; border:none; border-radius:13px;
    background:#1E8B85; color:#fff; font-size:16px; font-weight:500; font-family:inherit;
    display:inline-flex; justify-content:center; align-items:center; cursor:pointer; }
  .btn-copy:active { background:#17706B; }
  .btn-copy.done { background:#5F8F87; }
  .btn-dl { margin-top:12px; width:100%; min-height:50px; border:1.5px solid #1E8B85; border-radius:13px;
    background:#fff; color:#1E8B85; font-size:${compact ? '15px' : '16px'}; font-weight:500; font-family:inherit;
    display:inline-flex; justify-content:center; align-items:center; text-decoration:none; }
  .dl-hint { margin-top:8px; font-size:12px; color:#7A9B93; letter-spacing:${compact ? '0.3px' : '1px'}; }
  .guide { margin-top:18px; background:#EDF5F1; border-radius:12px; padding:13px 14px;
    font-size:13px; line-height:1.72; color:#3A5450; text-align:left; }
  .guide b { color:#1E8B85; font-weight:600; }
  .expired-box { padding:26px 10px 6px; text-align:center; }
  .expired-box .t { font-family:"Songti SC","Songti TC","Hiragino Mincho ProN","AppleMyungjo","STSong",Georgia,serif; font-weight:900; font-size:${compact ? '26px' : '30px'};
    color:#3A5450; letter-spacing:${compact ? '1px' : '5px'}; }
  .expired-box .d { margin-top:12px; font-size:14px; color:#7A9B93; line-height:1.8; }
  .expired-box .go { margin-top:24px; display:inline-flex; min-height:48px; padding:0 26px;
    border:1.5px solid #1E8B85; border-radius:13px; color:#1E8B85; font-size:15px; font-weight:500;
    text-decoration:none; align-items:center; }
  .sea { margin-top:auto; background:linear-gradient(180deg,#54D6CB 0%,#48C9C4 100%);
    padding:12px 16px 16px; text-align:center; }
  .sea .brand { font-size:15px; font-weight:600; color:#fff; letter-spacing:${compact ? '2px' : '4px'};
    text-shadow:0 1px 6px rgba(10,60,60,.35); }
  .sea .site { margin-top:5px; font-size:12px; color:rgba(255,255,255,.85); letter-spacing:${compact ? '0.4px' : '2px'}; }
  .topbar { display:none; position:relative; align-items:center; justify-content:center;
    padding:13px 30px; background:linear-gradient(180deg,#48C9C4 0%,#54D6CB 100%); }
  .topbar .brand { font-size:21px; font-weight:700; color:#fff; letter-spacing:${compact ? '4px' : '10px'}; text-indent:${compact ? '4px' : '10px'};
    text-shadow:0 1px 6px rgba(10,60,60,.35); }
  .topbar-actions { position:absolute; right:30px; top:50%; transform:translateY(-50%);
    display:flex; align-items:center; gap:8px; }
  .topbar .link {
    font-size:12px; color:#fff; text-decoration:none; letter-spacing:${compact ? '0.3px' : '1px'};
    border:1.5px solid rgba(255,255,255,.85); border-radius:9px; padding:5px 14px; }
  .topbar .lang-top summary {
    font-size:12px; font-weight:600; color:#fff; letter-spacing:.4px;
    border:1.5px solid rgba(255,255,255,.72); border-radius:9px; padding:5px 10px;
    background:rgba(255,255,255,.12); }
  .main { display:block; }
  @media (min-width:900px) {
    .page { max-width:920px; }
    .topbar { display:flex; }
    .lang-pill { display:none; }
    .main { display:flex; flex:1; align-items:center; padding:16px 26px; }
    .row { display:flex; gap:26px; align-items:stretch; width:100%; }
    .hero { flex:none; width:44%; aspect-ratio:auto; border-radius:24px; overflow:hidden;
      box-shadow:0 18px 40px rgba(13,70,70,.20); }
    .hero img { position:static; width:100%; height:100%; }
    .hero::after { display:none; }
    .hero-title { top:34px; }
    .sheet-wrap { margin:0; flex:1; display:flex; align-items:stretch; }
    .sheet { width:100%; display:flex; flex-direction:column; justify-content:center;
      box-shadow:0 14px 34px rgba(13,70,70,.10); }
    .sea { margin-top:0; }
  }
</style>
</head>
<body>
<div class="page${state === 'expired' ? ' expired' : ''}">
  <header class="topbar">
    <div class="brand">${c.brand}</div>
    <div class="topbar-actions">
      ${buildLangMenuHtml(lang, 'lang-top')}
      <a class="link" href="${c.siteHref}">${c.about}</a>
    </div>
  </header>
  <div class="main">
  <div class="row">
  <div class="hero">
    <img src="/invite-hero.webp" alt="${c.heroAlt}">
    ${buildLangMenuHtml(lang, 'lang-pill')}
    <div class="hero-title"><i></i>${c.heroTitle}<i></i></div>
  </div>
  <div class="sheet-wrap">
    <div class="sheet">
${bodyHtml}
    </div>
  </div>
  </div>
  </div>
  <div class="sea">
    <div class="brand">${c.brand}</div>
    <div class="site">${c.tagline}</div>
  </div>
</div>
${hostLine}
</body>
</html>`
}

function renderValid(invite, lang) {
  const c = COPY[lang] || COPY.zh
  const cells = String(invite.code)
    .split('')
    .map((ch) => `<div class="cell">${esc(ch)}</div>`)
    .join('')
  const hostText = c.hostText(invite.islandName, invite.ownerName)
  const body = `      <div class="host">${hostText}</div>
      <div class="invite-line">${c.inviteLine}</div>
      <div class="code-cells">${cells}</div>
      <div class="meta">${c.metaValid(untilLabel(invite.expires_at, lang))}</div>
      <button class="btn-copy" type="button" data-code="${esc(invite.code)}">${c.copyIdle}</button>
      <a class="btn-dl" href="${c.dlHref}">${c.dlBtn}</a>
      <div class="dl-hint">${c.dlHint}</div>
      <div class="guide">${c.guide}</div>`
  const hostLine = `<script>
(function () {
  var btn = document.querySelector('.btn-copy');
  btn.addEventListener('click', function () {
    var code = btn.dataset.code;
    function done() {
      btn.classList.add('done'); btn.textContent = ${JSON.stringify(c.copyDonePrefix)} + code;
      setTimeout(function () { btn.classList.remove('done'); btn.textContent = ${JSON.stringify(c.copyIdle)}; }, 2000);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(done, function () { fallback(); });
    } else { fallback(); }
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = code; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); done(); } catch (e) {}
      document.body.removeChild(ta);
    }
  });
})();
</script>`
  return shell({
    lang,
    state: 'valid',
    hostLine,
    bodyHtml: body,
    ogTitle: c.ogTitleValid(invite.islandName, invite.ownerName),
    ogDesc: c.ogDescValid,
  })
}

function renderUnreachable(lang) {
  const c = COPY[lang] || COPY.zh
  const body = `      <div class="expired-box">
        <div class="t">${c.unreachTitle}</div>
        <div class="d">${c.unreachDesc}</div>
        <a class="go" href="${c.siteHref}">${c.goSite}</a>
      </div>`
  return shell({ lang, state: 'expired', hostLine: '', bodyHtml: body })
}

function renderExpired(lang) {
  const c = COPY[lang] || COPY.zh
  const body = `      <div class="expired-box">
        <div class="t">${c.expiredTitle}</div>
        <div class="d">${c.expiredDesc}</div>
        <a class="go" href="${c.siteHref}">${c.goSite}</a>
      </div>`
  return shell({ lang, state: 'expired', hostLine: '', bodyHtml: body })
}
