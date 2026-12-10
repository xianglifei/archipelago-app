import { useCallback, useEffect, useRef, useState } from 'react'
import { CircleHelp, Coins, ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import type { CreditPackSku, CreditsSnapshot, DeepLinkAction } from '@shared/types'
import { api } from '../api'
import { useTranslation } from '../i18n'
import { i18nLang } from '../i18n/localized'
import { hasCreditsArrived, sourceLabel, type PayPollBaseline } from '../utils/credits-helpers'

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function fmtMilli(milli: number): string {
  return (milli / 1000).toLocaleString('zh-CN', { maximumFractionDigits: 2 })
}
function fmtDate(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
function fmtTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

interface PackCardItem {
  sku: CreditPackSku
  nameKey: string
  badgeKey?: string
  price: string
  total: number
  base: number
  bonus: number
  days: number
  primary?: boolean
}

const CREDIT_PACKS: readonly PackCardItem[] = [
  {
    sku: 'credits-starter',
    nameKey: 'credits.packStarterName',
    price: '$19',
    total: 10000,
    base: 9500,
    bonus: 500,
    days: 30
  },
  {
    sku: 'credits-standard',
    nameKey: 'credits.packStandardName',
    badgeKey: 'credits.packRecommended',
    price: '$49',
    total: 27500,
    base: 24500,
    bonus: 3000,
    days: 60,
    primary: true
  },
  {
    sku: 'credits-pro',
    nameKey: 'credits.packProName',
    badgeKey: 'credits.packBestValue',
    price: '$99',
    total: 60000,
    base: 49500,
    bonus: 10500,
    days: 90
  }
]

const POLL_INTERVAL_MS = 2000
const POLL_MAX_ATTEMPTS = 15

type PayNotice =
  | { kind: 'waiting' | 'polling' | 'canceled' | 'timeout' }
  | { kind: 'arrived'; deltaMilli: number }
  | null

/**
 * 设置「套餐与积分」页签:
 * ① 余额 + 批次到期提示(低余额预警条)
 * ② 购买积分包(Waffo Pancake 在线支付 + 回跳/聚焦自动轮询到账)
 * ③ 兑换码充值(线下渠道兜底保留)
 * ④ 近 7 天消耗(柱状图)
 * ⑤ 获取记录(按时间倒序)
 */
export default function CreditsTab({
  providerId,
  onOpenModelSource,
  deepLinkSignal
}: {
  /** 当前模型来源(2026-11-13 BYOK):archipelago=群岛通道(积分计费),其余=自备 Key(不花积分) */
  providerId?: string
  onOpenModelSource?: () => void
  /** Deep Link 触发信号(archipelago://pay/return 或 archipelago://credits/buy) */
  deepLinkSignal?: { seq: number; action: DeepLinkAction } | null
}): React.ReactNode {
  const { t } = useTranslation()
  const [snap, setSnap] = useState<CreditsSnapshot | null>(null)
  const snapRef = useRef<CreditsSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [code, setCode] = useState('')
  // 低余额「去充值」直达购买区(滚动定位)
  const buyRef = useRef<HTMLDivElement>(null)
  const [redeeming, setRedeeming] = useState(false)
  const [redeemOk, setRedeemOk] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  // 在线购买状态:当前发起中的 sku、冷却锁(防双击开两个收银台)、回跳高亮 sku、到账提示
  const [buyingSku, setBuyingSku] = useState<CreditPackSku | null>(null)
  const [buyCooldown, setBuyCooldown] = useState(false)
  const [highlightSku, setHighlightSku] = useState<CreditPackSku | null>(null)
  const [payNotice, setPayNotice] = useState<PayNotice>(null)
  const [buyError, setBuyError] = useState<string | null>(null)

  const pendingPayRef = useRef<PayPollBaseline | null>(null)
  const pollingRef = useRef(false)
  const pollTimerRef = useRef<number | null>(null)
  const cooldownTimerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)

  const stopPolling = useCallback((): void => {
    pollingRef.current = false
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  // quiet=true:后台静默拉新失败不报错——屏上已有缓存数据时不打扰(0.9.2 自走查 A5)
  const load = useCallback((force: boolean, quiet = false): void => {
    api
      .creditsGet(force)
      .then((s) => {
        if (!mountedRef.current) return
        snapRef.current = s
        setSnap(s)
        setError(null)
      })
      .catch((err) => {
        if (!mountedRef.current) return
        if (!quiet) setError(errMsg(err))
      })
  }, [])

  const startArrivalPoll = useCallback(
    (baseline: PayPollBaseline): void => {
      stopPolling()
      pollingRef.current = true
      setPayNotice({ kind: 'polling' })
      setBuyError(null)

      let attempts = 0
      const step = (): void => {
        if (!mountedRef.current || !pollingRef.current) return
        attempts += 1
        api
          .creditsGet(true)
          .then((s) => {
            if (!mountedRef.current || !pollingRef.current) return
            snapRef.current = s
            setSnap(s)
            setError(null)
            if (hasCreditsArrived(s, baseline)) {
              stopPolling()
              pendingPayRef.current = null
              const delta = Math.max(0, s.balanceMilli - baseline.balanceMilli)
              setPayNotice({ kind: 'arrived', deltaMilli: delta })
              return
            }
            if (attempts >= POLL_MAX_ATTEMPTS) {
              stopPolling()
              pendingPayRef.current = null
              setPayNotice({ kind: 'timeout' })
              return
            }
            pollTimerRef.current = window.setTimeout(step, POLL_INTERVAL_MS)
          })
          .catch(() => {
            if (!mountedRef.current || !pollingRef.current) return
            if (attempts >= POLL_MAX_ATTEMPTS) {
              stopPolling()
              pendingPayRef.current = null
              setPayNotice({ kind: 'timeout' })
              return
            }
            pollTimerRef.current = window.setTimeout(step, POLL_INTERVAL_MS)
          })
      }
      step()
    },
    [stopPolling]
  )

  function manualRefresh(): void {
    setRefreshing(true)
    api
      .creditsGet(true)
      .then((s) => {
        if (!mountedRef.current) return
        snapRef.current = s
        setSnap(s)
        setError(null)
      })
      .catch((err) => {
        if (mountedRef.current) setError(errMsg(err))
      })
      .finally(() => {
        if (mountedRef.current) setRefreshing(false)
      })
  }

  useEffect(() => {
    mountedRef.current = true
    load(false)
    load(true, true)
    return () => {
      mountedRef.current = false
      stopPolling()
      if (cooldownTimerRef.current !== null) {
        window.clearTimeout(cooldownTimerRef.current)
        cooldownTimerRef.current = null
      }
    }
  }, [load, stopPolling])

  // 窗口重新 focus 兜底:用户关掉浏览器或取消自定义协议弹窗手动切回群岛时自动触发到账轮询
  useEffect(() => {
    const onFocus = (): void => {
      const baseline = pendingPayRef.current
      if (baseline && !pollingRef.current) {
        startArrivalPoll(baseline)
      }
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [startArrivalPoll])

  // 处理来自 Deep Link 的支付回跳或官网唤起选包
  useEffect(() => {
    if (!deepLinkSignal) return
    const { action } = deepLinkSignal
    if (action.kind === 'pay-return') {
      if (action.status === 'cancel') {
        stopPolling()
        pendingPayRef.current = null
        setPayNotice({ kind: 'canceled' })
      } else {
        const baseline = pendingPayRef.current ?? {
          balanceMilli: snapRef.current?.balanceMilli ?? 0,
          batchesCount: snapRef.current?.batches.length ?? 0
        }
        pendingPayRef.current = baseline
        startArrivalPoll(baseline)
      }
    } else if (action.kind === 'credits-buy') {
      setHighlightSku(action.sku)
      buyRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [deepLinkSignal, startArrivalPoll, stopPolling])

  async function startCheckout(sku: CreditPackSku): Promise<void> {
    if (buyingSku || buyCooldown) return
    setBuyingSku(sku)
    setBuyError(null)
    setRedeemOk(null)
    const baseline: PayPollBaseline = {
      balanceMilli: snapRef.current?.balanceMilli ?? 0,
      batchesCount: snapRef.current?.batches.length ?? 0
    }
    try {
      await api.creditsCheckout(sku)
      if (!mountedRef.current) return
      pendingPayRef.current = baseline
      setPayNotice({ kind: 'waiting' })
      setBuyCooldown(true)
      cooldownTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setBuyCooldown(false)
      }, 1500)
    } catch (err) {
      if (mountedRef.current) setBuyError(errMsg(err))
    } finally {
      if (mountedRef.current) setBuyingSku(null)
    }
  }

  async function redeem(): Promise<void> {
    const trimmed = code.trim().toUpperCase()
    if (!trimmed) return
    setRedeeming(true)
    setRedeemOk(null)
    setError(null)
    try {
      const result = await api.creditsRedeem(trimmed)
      setRedeemOk(
        t('credits.redeemOk', {
          amount: result.creditedCredits.toLocaleString(i18nLang()),
          days: result.grantDays
        })
      )
      setCode('')
      load(true)
    } catch (err) {
      setError(errMsg(err))
    } finally {
      setRedeeming(false)
    }
  }

  // 冷启动/会话内缓存已过期:页面中间转圈加载
  if (!snap && !error) {
    return (
      <div className="credits-loading">
        <Loader2 size={18} className="spin" />
        {t('common.loading')}
      </div>
    )
  }
  if (!snap) return <p className="modal-lead">{error}</p>

  const balance = snap.balanceMilli
  const byok = !!providerId && providerId !== 'archipelago'
  const low = !byok && balance > 0 && balance < 200_000 // <200 积分且未用尽
  const exhausted = !byok && balance <= 0
  const activeBatches = snap.batches.filter((b) => b.remainingMilli > 0)
  const nearest = activeBatches.length
    ? activeBatches.reduce((a, b) => (a.expiresAt < b.expiresAt ? a : b))
    : null
  const nearestSum = nearest
    ? activeBatches.filter((b) => b.expiresAt === nearest.expiresAt).reduce((s, b) => s + b.remainingMilli, 0)
    : 0
  const recordRows = snap.batches
    .map((b, i) => ({
      key: `b${i}`,
      at: b.createdAt,
      amountMilli: b.amountMilli,
      expiresAt: b.expiresAt,
      label: sourceLabel(t, b.source)
    }))
    .sort((a, b) => b.at - a.at)
  const daily = snap.daily ?? []
  const firstCostIdx = daily.findIndex((d) => d.costMilli > 0)
  const chartDays = firstCostIdx >= 0 ? daily.slice(firstCostIdx) : []
  const maxCost = Math.max(1, ...chartDays.map((d) => d.costMilli))
  const locale = i18nLang()

  return (
    <div className="credits-tab">
      {byok ? (
        <div className="credits-warnbar byok">
          {t('credits.byokNotice')}
          {onOpenModelSource && (
            <button className="link-btn" onClick={onOpenModelSource}>
              {t('credits.byokSwitch')}
            </button>
          )}
        </div>
      ) : (
        (low || exhausted) && (
          <div className="credits-warnbar">
            {exhausted ? t('credits.warnExhausted') : t('credits.warnLow')}
            <button
              className="link-btn"
              onClick={() => {
                buyRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
              }}
            >
              {t('credits.goTopUp')}
            </button>
          </div>
        )
      )}

      <label className="field-label card-section-title">{t('credits.balanceTitle')}</label>
      <div className="credits-hero settings-card pad">
        <Coins size={22} />
        <b className="num">{fmtMilli(balance)}</b>
        <span className="hint">
          {t('credits.unit')}
          {nearest && nearestSum > 0
            ? t('credits.expiryPart', { amount: fmtMilli(nearestSum), date: fmtDate(nearest.expiresAt) })
            : ''}
        </span>
        <button
          className="icon-btn ghost-btn sm credits-refresh"
          title={t('credits.refresh')}
          disabled={refreshing}
          onClick={manualRefresh}
        >
          <RefreshCw size={14} className={refreshing ? 'spin' : ''} />
        </button>
      </div>

      {/* 在线购买积分包(Waffo Pancake) */}
      <label className="field-label card-section-title qmark-host">
        {t('credits.buyTitle')}
        <span
          className="qmark"
          data-tip={t('credits.buyHint')}
          tabIndex={0}
          aria-label={t('credits.buyHint')}
        >
          <CircleHelp size={13} />
        </span>
      </label>
      <div ref={buyRef} className="settings-card pad">
        <div className="credits-packs">
          {CREDIT_PACKS.map((p) => {
            const isBuying = buyingSku === p.sku
            const isHighlighted = highlightSku === p.sku
            return (
              <div
                key={p.sku}
                className={`credits-pack${p.primary ? ' recommended' : ''}${isHighlighted ? ' highlighted' : ''}`}
              >
                <div className="credits-pack-top">
                  <span className="credits-pack-name">{t(p.nameKey)}</span>
                  {p.badgeKey && <span className="credits-pack-pill">{t(p.badgeKey)}</span>}
                </div>
                <div className="credits-pack-price num">{p.price}</div>
                <div className="credits-pack-credits num">
                  {t('credits.packCredits', { amount: p.total.toLocaleString(locale) })}
                </div>
                <div className="credits-pack-meta">
                  <span>
                    {t('credits.packBreakdown', {
                      base: p.base.toLocaleString(locale),
                      bonus: p.bonus.toLocaleString(locale)
                    })}
                  </span>
                  <span>{t('credits.packValidDays', { days: p.days })}</span>
                </div>
                <button
                  type="button"
                  className={`btn sm${p.primary ? ' primary' : ''} credits-pack-btn`}
                  disabled={buyingSku !== null || buyCooldown}
                  onClick={() => void startCheckout(p.sku)}
                >
                  {isBuying ? <Loader2 size={13} className="spin" /> : <ExternalLink size={13} />}
                  {isBuying ? t('credits.buying') : t('credits.buyBtn')}
                </button>
              </div>
            )
          })}
        </div>
        <p className="hint credits-buy-foot">{t('credits.buyFoot')}</p>
        {payNotice && (
          <div className={`credits-pay-status ${payNotice.kind}`}>
            {(payNotice.kind === 'waiting' || payNotice.kind === 'polling') && <Loader2 size={13} className="spin" />}
            <span>
              {payNotice.kind === 'waiting'
                ? t('credits.payWaiting')
                : payNotice.kind === 'polling'
                  ? t('credits.payPolling')
                  : payNotice.kind === 'arrived'
                    ? t('credits.payArrived', {
                        amount: (payNotice.deltaMilli / 1000).toLocaleString(locale, { maximumFractionDigits: 2 })
                      })
                    : payNotice.kind === 'canceled'
                      ? t('credits.payCanceled')
                      : t('credits.payTimeout')}
            </span>
          </div>
        )}
        {buyError && <div className="wizard-error">{buyError}</div>}
      </div>

      <label className="field-label card-section-title qmark-host">
        {t('credits.redeemTitle')}
        <span
          className="qmark"
          data-tip={t('credits.redeemHint')}
          tabIndex={0}
          aria-label={t('credits.redeemHint')}
        >
          <CircleHelp size={13} />
        </span>
      </label>
      <div className="settings-card pad">
        <div className="credits-redeem">
          <span className="toggle-title">{t('credits.codeLabel')}</span>
          <input
            className="input"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder={t('credits.codePlaceholder')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void redeem()
            }}
          />
          <button className="btn primary" disabled={redeeming || !code.trim()} onClick={() => void redeem()}>
            {redeeming ? <Loader2 size={14} className="spin" /> : null}
            {redeeming ? t('credits.redeeming') : t('credits.redeem')}
          </button>
        </div>
        {redeemOk && <div className="credits-redeem-ok">{redeemOk}</div>}
        {error && <div className="wizard-error">{error}</div>}
      </div>

      <label className="field-label card-section-title">{t('credits.chartTitle')}</label>
      <div className="settings-card pad">
        {chartDays.length === 0 ? (
          <p className="hint credits-chart-empty">{t('credits.chartEmpty')}</p>
        ) : (
          <div className="credits-chart">
            {chartDays.map((d, i) => {
              const pct = d.costMilli > 0 ? (d.costMilli / maxCost) * 100 : 0
              return (
                <div
                  key={d.date}
                  className="credits-chart-col"
                  title={t('credits.chartTip', { date: d.date, amount: fmtMilli(d.costMilli) })}
                >
                  <div className="credits-chart-plot">
                    <span className="credits-chart-val num" style={{ bottom: `calc(${pct}% + 3px)` }}>
                      {fmtMilli(d.costMilli)}
                    </span>
                    <div
                      className="credits-chart-bar"
                      data-zero={d.costMilli <= 0 || undefined}
                      style={d.costMilli > 0 ? { height: `${pct}%` } : undefined}
                    />
                  </div>
                  <span className="credits-chart-date num" data-today={i === chartDays.length - 1 || undefined}>
                    {i === chartDays.length - 1 ? t('credits.today') : d.date.slice(5)}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <label className="field-label card-section-title">{t('credits.ledgerTitle')}</label>
      <div className="settings-card pad">
        {recordRows.length === 0 ? (
          <p className="hint credits-chart-empty">{t('credits.ledgerEmpty')}</p>
        ) : (
          <div className="credits-ledger">
            {recordRows.map((r) => (
              <div key={r.key} className="credits-ledger-row">
                <span className="credits-ledger-pill">{r.label}</span>
                <span className="credits-ledger-time num">{fmtTime(r.at)}</span>
                <span className="credits-ledger-amount num">+{fmtMilli(r.amountMilli)}</span>
                <span className="credits-ledger-exp num">{t('credits.ledgerExpiry', { date: fmtDate(r.expiresAt) })}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
