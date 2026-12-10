import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  createDeepLinkQueue,
  extractDeepLinkFromArgv,
  normalizePackSku,
  parseDeepLink,
  validateCheckoutUrl
} from '../../src/main/deep-link-core'
import { REQUIRED_CAPABILITIES } from '../../src/shared/cloud-capabilities'
import { hasCreditsArrived, sourceLabel } from '../../src/renderer/src/utils/credits-helpers'
import type { CreditsSnapshot, DeepLinkAction } from '../../src/shared/types'

const ROOT = join(__dirname, '..', '..')

describe('Deep Link 解析与队列(archipelago://)', () => {
  it('解析 pay/return 合法路径与参数(含非法 order 剔除)', () => {
    expect(parseDeepLink('archipelago://pay/return?status=success&order=PO_abc123')).toEqual({
      kind: 'pay-return',
      status: 'success',
      orderId: 'PO_abc123'
    })
    expect(parseDeepLink('ARCHIPELAGO://pay/return/?status=cancel')).toEqual({
      kind: 'pay-return',
      status: 'cancel',
      orderId: null
    })
    expect(parseDeepLink('archipelago://pay/return?status=success&order=../../evil')).toEqual({
      kind: 'pay-return',
      status: 'success',
      orderId: null
    })
  })

  it('解析 credits/buy 并归一化简写/全称 sku', () => {
    expect(parseDeepLink('archipelago://credits/buy?sku=starter')).toEqual({
      kind: 'credits-buy',
      sku: 'credits-starter'
    })
    expect(parseDeepLink('archipelago://credits/buy?sku=credits-pro')).toEqual({
      kind: 'credits-buy',
      sku: 'credits-pro'
    })
    expect(parseDeepLink('archipelago://credits/buy?sku=unknown')).toEqual({
      kind: 'credits-buy',
      sku: null
    })
    expect(normalizePackSku('standard')).toBe('credits-standard')
    expect(normalizePackSku('bad')).toBeNull()
  })

  it('拒绝非本协议、未知路径或畸形 URL', () => {
    expect(parseDeepLink('https://qundao.app/pay/return')).toBeNull()
    expect(parseDeepLink('javascript:alert(1)')).toBeNull()
    expect(parseDeepLink('archipelago://unknown/path')).toBeNull()
    expect(parseDeepLink('not a url')).toBeNull()
  })

  it('extractDeepLinkFromArgv 提取 Windows 冷启动/第二实例协议参数', () => {
    expect(
      extractDeepLinkFromArgv(['C:\\Program Files\\Archipelago\\群岛.exe', '--allow-file-access', 'archipelago://pay/return?status=success'])
    ).toBe('archipelago://pay/return?status=success')
    expect(extractDeepLinkFromArgv(['/app/electron', '.'])).toBeNull()
  })

  it('createDeepLinkQueue 冷启动暂存直到 consume，之后实时直派', () => {
    const dispatched: DeepLinkAction[] = []
    const q = createDeepLinkQueue((a) => dispatched.push(a))

    const a1: DeepLinkAction = { kind: 'pay-return', status: 'success', orderId: 'PO_1' }
    const a2: DeepLinkAction = { kind: 'credits-buy', sku: 'credits-standard' }

    q.push(a1)
    expect(dispatched).toEqual([])
    expect(q.consume()).toEqual(a1)
    expect(q.consume()).toBeNull()

    q.push(a2)
    expect(dispatched).toEqual([a2])

    q.resetReady()
    q.push(a1)
    expect(dispatched).toEqual([a2])
    expect(q.consume()).toEqual(a1)
  })
})

describe('收银台 URL 白名单校验', () => {
  it('放行 Waffo 官方 https 收银台链接', () => {
    expect(validateCheckoutUrl('https://pancake.waffo.ai/checkout/cs_123#token=abc')).toBe(
      'https://pancake.waffo.ai/checkout/cs_123#token=abc'
    )
    expect(validateCheckoutUrl('https://waffo.ai/pay/1')).toBe('https://waffo.ai/pay/1')
  })

  it('拒绝非 https 或非 Waffo 域名的跳转链接', () => {
    expect(() => validateCheckoutUrl('http://pancake.waffo.ai/checkout/cs_1')).toThrow()
    expect(() => validateCheckoutUrl('javascript:alert(1)')).toThrow()
    expect(() => validateCheckoutUrl('file:///etc/passwd')).toThrow()
    expect(() => validateCheckoutUrl('https://evil.example.com/checkout')).toThrow()
    expect(() => validateCheckoutUrl('https://waffo.ai.evil.com/checkout')).toThrow()
  })
})

describe('CreditsTab 到账收敛判定与来源映射', () => {
  it('余额增长或批次数增长即判定已到账', () => {
    const baseSnap: CreditsSnapshot = { balanceMilli: 500_000, batches: [], events: [], daily: [] }
    expect(hasCreditsArrived(baseSnap, { balanceMilli: 500_000, batchesCount: 0 })).toBe(false)
    expect(hasCreditsArrived({ ...baseSnap, balanceMilli: 10_500_000 }, { balanceMilli: 500_000, batchesCount: 0 })).toBe(true)
    expect(
      hasCreditsArrived(
        {
          ...baseSnap,
          batches: [{ amountMilli: 10_000_000, remainingMilli: 10_000_000, source: 'purchase', expiresAt: 1, createdAt: 1 }]
        },
        { balanceMilli: 500_000, batchesCount: 0 }
      )
    ).toBe(true)
  })

  it('sourceLabel 正确映射 purchase 来源(不裸显英文枚举)', () => {
    const fakeT = (k: string): string => (k === 'credits.srcPurchase' ? '在线购买' : k)
    expect(sourceLabel(fakeT, 'purchase')).toBe('在线购买')
  })
})

describe('客户端支付与 Deep Link 契约静态防漂移', () => {
  it('REQUIRED_CAPABILITIES 已登记 billing.checkout 门禁能力', () => {
    expect(REQUIRED_CAPABILITIES['billing.checkout']).toBe(1)
  })

  it('package.json build.protocols 已登记 archipelago scheme', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      build?: { protocols?: Array<{ schemes?: string[] }> }
    }
    const schemes = (pkg.build?.protocols ?? []).flatMap((p) => p.schemes ?? [])
    expect(schemes).toContain('archipelago')
  })

  it('main/index.ts 在 whenReady 之前注册 open-url，并同时处理首实例与 second-instance argv', () => {
    const src = readFileSync(join(ROOT, 'src/main/index.ts'), 'utf8')
    const openUrlPos = src.indexOf("app.on('open-url'")
    const whenReadyPos = src.indexOf('app.whenReady()')
    expect(openUrlPos).toBeGreaterThan(-1)
    expect(whenReadyPos).toBeGreaterThan(openUrlPos)
    expect(src).toContain('extractDeepLinkFromArgv(process.argv)')
    expect(src).toContain('extractDeepLinkFromArgv(argv)')
  })

  it('SettingsModal 响应 initialTab 与 navSeq 变更(已打开在其他页签也能切回 credits)', () => {
    const src = readFileSync(join(ROOT, 'src/renderer/src/components/SettingsModal.tsx'), 'utf8')
    expect(src).toContain('setTab(initialTab)')
    expect(src).toContain('[initialTab, navSeq]')
  })
})
