// Deep Link 与收银台 URL 纯逻辑核心(零 Electron 依赖,便于直接单测)。
// 协议 scheme: archipelago://
//   - archipelago://pay/return?status=success|cancel&order=<id>
//   - archipelago://credits/buy?sku=starter|standard|pro

import type { CreditPackSku, DeepLinkAction } from '@shared/types'

export const DEEP_LINK_SCHEME = 'archipelago'

const ORDER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

const SKU_MAP: Record<string, CreditPackSku> = {
  starter: 'credits-starter',
  'credits-starter': 'credits-starter',
  standard: 'credits-standard',
  'credits-standard': 'credits-standard',
  pro: 'credits-pro',
  'credits-pro': 'credits-pro'
}

export function normalizePackSku(raw: string | null | undefined): CreditPackSku | null {
  if (!raw) return null
  return SKU_MAP[raw.trim().toLowerCase()] ?? null
}

/** 解析并校验自定义协议 URL;非本协议或未登记路径一律返回 null */
export function parseDeepLink(rawUrl: string): DeepLinkAction | null {
  let u: URL
  try {
    u = new URL(rawUrl.trim())
  } catch {
    return null
  }
  if (u.protocol.toLowerCase() !== `${DEEP_LINK_SCHEME}:`) return null

  // archipelago://pay/return → host='pay', pathname='/return'
  const host = u.hostname.toLowerCase()
  const path = u.pathname.replace(/\/+$/, '').toLowerCase()
  const route = `${host}${path}`

  if (route === 'pay/return') {
    const statusRaw = (u.searchParams.get('status') ?? '').trim().toLowerCase()
    const status: 'success' | 'cancel' = statusRaw === 'cancel' ? 'cancel' : 'success'
    const orderRaw = (u.searchParams.get('order') ?? '').trim()
    const orderId = ORDER_ID_RE.test(orderRaw) ? orderRaw : null
    return { kind: 'pay-return', status, orderId }
  }

  if (route === 'credits/buy') {
    const sku = normalizePackSku(u.searchParams.get('sku'))
    return { kind: 'credits-buy', sku }
  }

  return null
}

/** 从进程启动/第二实例 argv 中提取第一条 archipelago:// URL(Windows 冷启动与 second-instance 共用) */
export function extractDeepLinkFromArgv(argv: readonly string[]): string | null {
  const prefix = `${DEEP_LINK_SCHEME}://`
  for (const arg of argv) {
    if (typeof arg === 'string' && arg.toLowerCase().startsWith(prefix)) {
      return arg
    }
  }
  return null
}

/** 校验服务端返回的收银台链接:仅允许 https 的 Waffo 官方域(防开放重定向/任意协议执行) */
export function validateCheckoutUrl(rawUrl: string): string {
  let u: URL
  try {
    u = new URL(rawUrl)
  } catch {
    throw new Error('支付链接格式无效')
  }
  if (u.protocol !== 'https:') {
    throw new Error('支付链接协议不安全')
  }
  const host = u.hostname.toLowerCase()
  const allowed = host === 'waffo.ai' || host.endsWith('.waffo.ai') || host === 'waffo.com' || host.endsWith('.waffo.com')
  if (!allowed) {
    throw new Error('支付链接域名不在允许列表中')
  }
  return u.toString()
}

export interface DeepLinkQueue {
  /** 入队或立即派发(渲染端未就绪时暂存最新一条,冷启动不丢事件) */
  push(action: DeepLinkAction): void
  /** 渲染端挂载监听后调用:标记就绪并取出暂存动作(消费即清空) */
  consume(): DeepLinkAction | null
  /** 窗口重置/重载前重置就绪态 */
  resetReady(): void
}

export function createDeepLinkQueue(onDispatch: (action: DeepLinkAction) => void): DeepLinkQueue {
  let ready = false
  let pending: DeepLinkAction | null = null
  return {
    push(action) {
      if (ready) {
        onDispatch(action)
      } else {
        pending = action
      }
    },
    consume() {
      ready = true
      const next = pending
      pending = null
      return next
    },
    resetReady() {
      ready = false
    }
  }
}
