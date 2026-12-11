// 渲染层五语词典契约测试:key 完整度、无空串、插值占位符、Trans 标签、语言自指名、locale 映射与时间格式化
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import i18next from 'i18next'
import { zh } from '../../src/renderer/src/i18n/zh'
import { zhTw } from '../../src/renderer/src/i18n/zh-tw'
import { en } from '../../src/renderer/src/i18n/en'
import { ja } from '../../src/renderer/src/i18n/ja'
import { ko } from '../../src/renderer/src/i18n/ko'
import { htmlLangOf, i18nLang, normalizeUiLanguage } from '../../src/renderer/src/i18n/localized'
import { formatChatDivider, formatClockTime, formatFullStamp, formatStamp } from '../../src/renderer/src/utils/time'
import type { UiLanguage } from '@shared/types'

const DICTS: Record<UiLanguage, typeof zh> = {
  zh,
  'zh-tw': zhTw,
  en,
  ja,
  ko
}

function flatten(obj: Record<string, unknown>, prefix = ''): Map<string, string | string[]> {
  const out = new Map<string, string | string[]>()
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (Array.isArray(v)) {
      out.set(key, v as string[])
    } else if (v && typeof v === 'object') {
      for (const [ck, cv] of flatten(v as Record<string, unknown>, key)) out.set(ck, cv)
    } else {
      out.set(key, String(v))
    }
  }
  return out
}

function placeholders(str: string): string[] {
  return [...str.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!).sort()
}

describe('渲染层五语词典 parity 与占位符契约', () => {
  const zhMap = flatten(zh as unknown as Record<string, unknown>)
  const zhKeys = [...zhMap.keys()].sort()

  it('五语 key 集合完全一致、无空串且数组长度一致', () => {
    for (const [lang, dict] of Object.entries(DICTS) as [UiLanguage, typeof zh][]) {
      const map = flatten(dict as unknown as Record<string, unknown>)
      expect([...map.keys()].sort(), `keys mismatch for ${lang}`).toEqual(zhKeys)
      for (const [key, zhVal] of zhMap) {
        const val = map.get(key)
        if (Array.isArray(zhVal)) {
          expect(Array.isArray(val), `${lang}.${key} should be array`).toBe(true)
          expect((val as string[]).length, `${lang}.${key} array length`).toBe(zhVal.length)
          for (const item of val as string[]) {
            expect(item.trim().length, `empty array item in ${lang}.${key}`).toBeGreaterThan(0)
          }
        } else {
          expect(typeof val, `${lang}.${key} should be string`).toBe('string')
          // en.post.monthUnit / dayUnit 刻意为空串(英文日期无「月/日」后缀)
          if (lang === 'en' && (key === 'post.monthUnit' || key === 'post.dayUnit')) continue
          expect((val as string).trim().length, `empty string in ${lang}.${key}`).toBeGreaterThan(0)
        }
      }
    }
  })

  it('插值占位符 {{var}} 与源词典一致(en 的 time.monthDay/fullDate 走 Intl date 例外)', () => {
    for (const [lang, dict] of Object.entries(DICTS) as [UiLanguage, typeof zh][]) {
      if (lang === 'zh') continue
      const map = flatten(dict as unknown as Record<string, unknown>)
      for (const [key, zhVal] of zhMap) {
        if (Array.isArray(zhVal)) continue
        const val = map.get(key) as string
        if (lang === 'en' && (key === 'time.monthDay' || key === 'time.fullDate')) {
          expect(placeholders(val), `en.${key} placeholders`).toEqual(['date', 'time'])
          continue
        }
        expect(placeholders(val), `placeholder mismatch at ${lang}.${key}`).toEqual(placeholders(zhVal))
      }
    }
  })

  it('Trans 富文本词条保留 <b>...</b> 标签,语言自指名保持一致', () => {
    for (const [lang, dict] of Object.entries(DICTS) as [UiLanguage, typeof zh][]) {
      expect(dict.login.sentTo, `${lang}.login.sentTo`).toMatch(/<b>.*\{\{email\}\}.*<\/b>/)
      expect(dict.login.claimStrong, `${lang}.login.claimStrong`).toContain('{{island}}')
      expect(dict.login.claimStrong, `${lang}.login.claimStrong`).toMatch(/<b>.*\{\{email\}\}.*<\/b>/)
      expect((dict.login.claimStrong.match(/<b>/g) ?? []).length, `${lang}.login.claimStrong <b> count`).toBe(2)

      expect(dict.settings.langZh).toBe('简体中文')
      expect(dict.settings.langZhTw).toBe('繁體中文')
      expect(dict.settings.langEn).toBe('English')
      expect(dict.settings.langJa).toBe('日本語')
      expect(dict.settings.langKo).toBe('한국어')
    }
  })

  it('htmlLangOf 与 normalizeUiLanguage 映射正确', () => {
    expect(htmlLangOf('zh')).toBe('zh-CN')
    expect(htmlLangOf('zh-tw')).toBe('zh-TW')
    expect(htmlLangOf('en')).toBe('en')
    expect(htmlLangOf('ja')).toBe('ja')
    expect(htmlLangOf('ko')).toBe('ko')

    expect(normalizeUiLanguage('zh-tw')).toBe('zh-tw')
    expect(normalizeUiLanguage('ja')).toBe('ja')
    expect(normalizeUiLanguage('ko')).toBe('ko')
    expect(normalizeUiLanguage('unknown')).toBe('zh')
  })
})

describe('五语时间与 locale 格式化', () => {
  beforeAll(async () => {
    await i18next.init({
      lng: 'zh',
      lowerCaseLng: true,
      fallbackLng: {
        'zh-tw': ['zh'],
        ja: ['en', 'zh'],
        ko: ['en', 'zh'],
        default: ['zh']
      },
      resources: {
        zh: { translation: zh },
        'zh-tw': { translation: zhTw },
        en: { translation: en },
        ja: { translation: ja },
        ko: { translation: ko }
      },
      interpolation: { escapeValue: false }
    })
  })

  it('五语运行时 t() 精准命中各自词典(含带连字符的 zh-tw,防回落简体)', async () => {
    const indexSrc = fs.readFileSync(path.resolve(__dirname, '../../src/renderer/src/i18n/index.ts'), 'utf-8')
    expect(indexSrc).toContain('lowerCaseLng: true')

    const expected: Record<UiLanguage, { title: string; credits: string }> = {
      zh: { title: zh.settings.title, credits: zh.settings.tabCredits },
      'zh-tw': { title: zhTw.settings.title, credits: zhTw.settings.tabCredits },
      en: { title: en.settings.title, credits: en.settings.tabCredits },
      ja: { title: ja.settings.title, credits: ja.settings.tabCredits },
      ko: { title: ko.settings.title, credits: ko.settings.tabCredits }
    }
    expect(zhTw.settings.title).not.toBe(zh.settings.title)

    for (const [lang, exp] of Object.entries(expected) as [UiLanguage, { title: string; credits: string }][]) {
      await i18next.changeLanguage(lang)
      expect(i18next.t('settings.title'), `t(settings.title) for ${lang}`).toBe(exp.title)
      expect(i18next.t('settings.tabCredits'), `t(settings.tabCredits) for ${lang}`).toBe(exp.credits)
    }
  })

  it('五语 formatStamp / formatFullStamp / formatChatDivider / i18nLang 按语言输出', async () => {
    const sample = new Date(2026, 11, 1, 14, 5, 0) // 2026-12-01 14:05 local
    const now = new Date(2026, 11, 11, 18, 0, 0) // 2026-12-11 18:00 local
    const iso = sample.toISOString()

    await i18next.changeLanguage('zh')
    expect(i18nLang()).toBe('zh-CN')
    expect(formatStamp(iso)).toBe('12-01 14:05')
    expect(formatFullStamp(iso)).toBe('2026-12-01 14:05')
    expect(formatClockTime(iso)).toBe('14:05')
    expect(formatChatDivider(iso, now)).toBe('12月1日 14:05')

    await i18next.changeLanguage('zh-tw')
    expect(i18nLang()).toBe('zh-TW')
    expect(formatStamp(iso)).toBe('12-01 14:05')
    expect(formatChatDivider(iso, now)).toBe('12月1日 14:05')

    await i18next.changeLanguage('ja')
    expect(i18nLang()).toBe('ja-JP')
    expect(formatStamp(iso)).toBe('12/01 14:05')
    expect(formatFullStamp(iso)).toBe('2026/12/01 14:05')
    expect(formatChatDivider(iso, now)).toBe('12月1日 14:05')

    await i18next.changeLanguage('ko')
    expect(i18nLang()).toBe('ko-KR')
    expect(formatStamp(iso)).toBe('12.01 14:05')
    expect(formatFullStamp(iso)).toBe('2026.12.01 14:05')
    expect(formatChatDivider(iso, now)).toBe('12월 1일 14:05')

    await i18next.changeLanguage('en')
    expect(i18nLang()).toBe('en-US')
    expect(formatStamp(iso)).toContain('Dec 1')
    expect(formatClockTime(iso)).toContain('2:05')
    expect(formatChatDivider(iso, now)).toContain('Dec 1')
  })
})
