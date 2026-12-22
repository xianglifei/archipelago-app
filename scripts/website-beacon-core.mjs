// Cloudflare Web Analytics beacon 注入与 CSP 协同放行(纯函数,供 website-deploy.mjs 与单测复用)
//
// 背景:官网 30 页源码的 <meta http-equiv="Content-Security-Policy"> 默认保持最严口径
// (`script-src 'unsafe-inline'; connect-src 'none'`),方便本地离线预览不产生任何外连;
// 部署阶段组装 .site/ 注入 CF Web Analytics 手动 JS snippet 时,必须同步放开
// `https://static.cloudflareinsights.com`(脚本加载)与 `'self' https://cloudflareinsights.com`(RUM 上报),
// 否则现代浏览器会静默拦截 beacon 加载与上报。

export const DEFAULT_CF_BEACON_TOKEN = '6ed43d34957a49fcb90ec8e43f7db523'
export const CF_BEACON_SCRIPT_ORIGIN = 'https://static.cloudflareinsights.com'
export const CF_BEACON_CONNECT_ORIGIN = 'https://cloudflareinsights.com'

const META_CSP_RE = /(<meta\s+http-equiv=["']Content-Security-Policy["']\s+content=")([^"]+)("[^>]*>)/i

function allowCspDirective(policy, directive, tokensToAdd) {
  const dirRe = new RegExp(`(^|;\\s*)(${directive})([^;]*)`, 'i')
  const match = dirRe.exec(policy)
  if (!match) return policy

  const prefix = match[1]
  const name = match[2]
  const rawValues = match[3].trim()
  const existing = rawValues ? rawValues.split(/\s+/).filter(Boolean) : []
  const filtered = existing.filter((t) => t.toLowerCase() !== "'none'")

  for (const token of tokensToAdd) {
    if (!filtered.some((t) => t.toLowerCase() === token.toLowerCase())) {
      filtered.push(token)
    }
  }

  return policy.replace(dirRe, `${prefix}${name} ${filtered.join(' ')}`)
}

export function patchCspForCfBeacon(html) {
  return html.replace(META_CSP_RE, (_, before, content, after) => {
    let next = allowCspDirective(content, 'script-src', [CF_BEACON_SCRIPT_ORIGIN])
    next = allowCspDirective(next, 'connect-src', ["'self'", CF_BEACON_CONNECT_ORIGIN])
    return `${before}${next}${after}`
  })
}

export function buildCfBeaconTag(token = DEFAULT_CF_BEACON_TOKEN) {
  return `<script defer src="${CF_BEACON_SCRIPT_ORIGIN}/beacon.min.js" data-cf-beacon='{"token":"${token}"}'></script>`
}

export function injectCfBeacon(html, token = DEFAULT_CF_BEACON_TOKEN) {
  if (!html.includes('</head>')) {
    throw new Error('HTML 缺少 </head>,无法注入 Cloudflare Web Analytics beacon')
  }
  let next = patchCspForCfBeacon(html)
  if (!next.includes('static.cloudflareinsights.com/beacon.min.js')) {
    next = next.replace('</head>', `${buildCfBeaconTag(token)}\n</head>`)
  }
  return next
}
