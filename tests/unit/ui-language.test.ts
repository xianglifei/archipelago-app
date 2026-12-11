// 主进程五语基础回归测试:系统 locale 自动识别 + 语言码校验 + ui-strings 五语 parity 与占位符一致
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getLocale: () => 'zh-CN', getPath: () => '/tmp' }
}))

import { detectInitialUiLanguage, isUiLanguage, SUPPORTED_UI_LANGUAGES } from '../../src/main/ui-language'
import { UI_STRING_DICTS } from '../../src/main/ui-strings'

function placeholders(str: string): string[] {
  return [...str.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!).sort()
}

describe('ui-language 五语自动识别与校验', () => {
  it('覆盖简体/繁体/日/韩/英文与其他系统 locale 映射', () => {
    expect(detectInitialUiLanguage('zh-CN')).toBe('zh')
    expect(detectInitialUiLanguage('zh-SG')).toBe('zh')
    expect(detectInitialUiLanguage('zh')).toBe('zh')

    expect(detectInitialUiLanguage('zh-TW')).toBe('zh-tw')
    expect(detectInitialUiLanguage('zh_TW')).toBe('zh-tw')
    expect(detectInitialUiLanguage('zh-HK')).toBe('zh-tw')
    expect(detectInitialUiLanguage('zh-MO')).toBe('zh-tw')
    expect(detectInitialUiLanguage('zh-Hant')).toBe('zh-tw')
    expect(detectInitialUiLanguage('zh-Hant-TW')).toBe('zh-tw')

    expect(detectInitialUiLanguage('ja')).toBe('ja')
    expect(detectInitialUiLanguage('ja-JP')).toBe('ja')

    expect(detectInitialUiLanguage('ko')).toBe('ko')
    expect(detectInitialUiLanguage('ko-KR')).toBe('ko')

    expect(detectInitialUiLanguage('en-US')).toBe('en')
    expect(detectInitialUiLanguage('fr-FR')).toBe('en')
    expect(detectInitialUiLanguage('')).toBe('en')
  })

  it('按系统首选语言列表顺位匹配(未支持语种跳过继续匹配,与官网规则同源)', () => {
    expect(detectInitialUiLanguage(['zh-Hant-HK', 'en-US'])).toBe('zh-tw')
    expect(detectInitialUiLanguage(['fr-FR', 'ja-JP'])).toBe('ja')
    expect(detectInitialUiLanguage(['de-DE', 'ko-KR'])).toBe('ko')
    expect(detectInitialUiLanguage(['es-ES', 'zh-TW'])).toBe('zh-tw')
    expect(detectInitialUiLanguage(['fr-FR', 'zh-CN'])).toBe('zh')
    expect(detectInitialUiLanguage(['en-US', 'zh-CN'])).toBe('en')
    expect(detectInitialUiLanguage(['fr-FR', 'de-DE'])).toBe('en')
    expect(detectInitialUiLanguage([])).toBe('en')
  })

  it('isUiLanguage 只放行支持的 5 种语言码', () => {
    for (const lang of SUPPORTED_UI_LANGUAGES) {
      expect(isUiLanguage(lang)).toBe(true)
    }
    expect(isUiLanguage('zh-TW')).toBe(false)
    expect(isUiLanguage('fr')).toBe(false)
    expect(isUiLanguage('')).toBe(false)
    expect(isUiLanguage(null)).toBe(false)
  })
})

describe('ui-strings 五语词典一致性', () => {
  const zhDict = UI_STRING_DICTS.zh
  const zhKeys = Object.keys(zhDict).sort()

  it('五语 key 集合完全一致、无空值且插值占位符完整保留', () => {
    for (const lang of SUPPORTED_UI_LANGUAGES) {
      const dict = UI_STRING_DICTS[lang]
      expect(Object.keys(dict).sort(), `ui-strings keys mismatch for ${lang}`).toEqual(zhKeys)
      for (const [key, zhVal] of Object.entries(zhDict)) {
        const val = dict[key as keyof typeof zhDict]
        expect(val.trim().length, `empty ui-strings ${lang}.${key}`).toBeGreaterThan(0)
        expect(placeholders(val), `placeholder mismatch at ui-strings ${lang}.${key}`).toEqual(placeholders(zhVal))
      }
    }
  })
})
