// 时间展示统一入口:库与状态里存的都是 UTC ISO(new Date().toISOString()),
import i18next from 'i18next'
import { currentUiLanguage } from '../i18n/localized'

const p2 = (n: number): string => String(n).padStart(2, '0')

/** 聊天居中时间分割线阈值:相邻两条消息间隔 ≥ 30 分钟或跨天即显示居中时间锚 */
export const CHAT_TIME_GAP_MS = 30 * 60_000

// 直接对字符串切片显示会差出时区(中国 +8 小时);这里解析后按本机时区格式化,
// 解析失败(非 ISO 串)原样返回
export function formatStamp(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const lang = currentUiLanguage()
  if (lang === 'en') {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    }).format(d)
  }
  const sep = lang === 'ja' ? '/' : lang === 'ko' ? '.' : '-'
  return `${p2(d.getMonth() + 1)}${sep}${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`
}

/** 单条消息气泡下方的轻量时刻:zh/zh-tw/ja/ko「14:05」/ en「2:05 PM」 */
export function formatClockTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  if (currentUiLanguage() === 'en') {
    return new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit'
    }).format(d)
  }
  return `${p2(d.getHours())}:${p2(d.getMinutes())}`
}

/** 悬停完整时间戳:zh/zh-tw「2026-12-02 14:05」/ ja「2026/12/02 14:05」/ ko「2026.12.02 14:05」/ en「Dec 2, 2026, 2:05 PM」 */
export function formatFullStamp(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const lang = currentUiLanguage()
  if (lang === 'en') {
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    }).format(d)
  }
  const sep = lang === 'ja' ? '/' : lang === 'ko' ? '.' : '-'
  return `${d.getFullYear()}${sep}${p2(d.getMonth() + 1)}${sep}${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`
}

/** 判断两条相邻消息之间是否需要插居中时间分割线(首条 / 跨天 / 间隔 ≥ 30 分钟) */
export function shouldShowTimeDivider(prevIso: string | null | undefined, currIso: string | null | undefined): boolean {
  if (!currIso) return false
  const curr = new Date(currIso)
  if (Number.isNaN(curr.getTime())) return false
  if (!prevIso) return true
  const prev = new Date(prevIso)
  if (Number.isNaN(prev.getTime())) return true
  if (
    prev.getFullYear() !== curr.getFullYear() ||
    prev.getMonth() !== curr.getMonth() ||
    prev.getDate() !== curr.getDate()
  ) {
    return true
  }
  return curr.getTime() - prev.getTime() >= CHAT_TIME_GAP_MS
}

/** 居中时间分割线文案:今天 14:05 / 昨天 09:15 / 12月1日 18:20 / 2025年12月30日 10:00 */
export function formatChatDivider(iso: string, now = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const time = formatClockTime(iso)
  const startOfDay = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000)

  if (diffDays === 0) return i18next.t('time.today', { time })
  if (diffDays === 1) return i18next.t('time.yesterday', { time })

  if (currentUiLanguage() === 'en') {
    if (d.getFullYear() === now.getFullYear()) {
      const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(d)
      return i18next.t('time.monthDay', { date, time })
    }
    const date = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric' }).format(d)
    return i18next.t('time.fullDate', { date, time })
  }

  if (d.getFullYear() === now.getFullYear()) {
    return i18next.t('time.monthDay', { month: d.getMonth() + 1, day: d.getDate(), time })
  }
  return i18next.t('time.fullDate', {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    time
  })
}
