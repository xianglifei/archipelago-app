import type { CreditsSnapshot } from '@shared/types'

export interface PayPollBaseline {
  balanceMilli: number
  batchesCount: number
}

/** 判定最新快照是否已反映新入账(余额增加或批次数增加) */
export function hasCreditsArrived(snap: CreditsSnapshot, baseline: PayPollBaseline): boolean {
  return snap.balanceMilli > baseline.balanceMilli || snap.batches.length > baseline.batchesCount
}

/** 积分批次来源枚举 → 展示标签(未识别枚举回退原值) */
export function sourceLabel(t: (k: string) => string, source: string): string {
  const map: Record<string, string> = {
    code: t('credits.srcCode'),
    purchase: t('credits.srcPurchase'),
    signup: t('credits.srcSignup'),
    grant: t('credits.srcGrant'),
    campaign: t('credits.srcCampaign')
  }
  return map[source] ?? source
}
