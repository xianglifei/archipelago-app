// 五语 locale 映射与共享目录(性格八型/头像造型与眼型/邮局去信状态)的本地化取值入口
// 中文底稿同时是居民工具的输入协议,保留在 shared 不动;渲染层展示文案统一收口到 i18n 词典
import i18next, { type TFunction } from 'i18next'
import type { PostLetterStatus, UiLanguage } from '@shared/types'
import type { Archetype } from '@shared/archetypes'

const HTML_LANG_MAP: Record<UiLanguage, string> = {
  zh: 'zh-CN',
  'zh-tw': 'zh-TW',
  en: 'en',
  ja: 'ja',
  ko: 'ko'
}

const INTL_LOCALE_MAP: Record<UiLanguage, string> = {
  zh: 'zh-CN',
  'zh-tw': 'zh-TW',
  en: 'en-US',
  ja: 'ja-JP',
  ko: 'ko-KR'
}

export function normalizeUiLanguage(lang: string | undefined): UiLanguage {
  if (lang === 'zh-tw' || lang === 'en' || lang === 'ja' || lang === 'ko') return lang
  return 'zh'
}

export function currentUiLanguage(): UiLanguage {
  return normalizeUiLanguage(i18next.language)
}

export function htmlLangOf(lang: UiLanguage): string {
  return HTML_LANG_MAP[lang]
}

/** 数字格式化 locale(toLocaleString 用):zh-CN / zh-TW / en-US / ja-JP / ko-KR */
export function i18nLang(): string {
  return INTL_LOCALE_MAP[currentUiLanguage()]
}

export function archetypeDisplayName(t: TFunction, a: Archetype): string {
  return t(`archetypes.${a.id}.name`, { defaultValue: a.name })
}

export function archetypeBlurb(t: TFunction, a: Archetype): string {
  return t(`archetypes.${a.id}.blurb`, { defaultValue: a.blurb })
}

export function archetypeShortBlurb(t: TFunction, a: Archetype): string {
  return t(`archetypes.${a.id}.shortBlurb`, { defaultValue: a.shortBlurb })
}

export function avatarShapeName(t: TFunction, s: { id: number; name: string }): string {
  return t(`avatar.shapes.s${s.id}`, { defaultValue: s.name })
}

export function avatarEyeName(t: TFunction, e: { id: string; name: string }): string {
  return t(`avatar.eyes.${e.id}`, { defaultValue: e.name })
}

export function postOutboundStatus(t: TFunction, status: PostLetterStatus): string {
  switch (status) {
    case 'sending':
      return t('post.status.sending')
    case 'sent':
      return t('post.status.sent')
    case 'delivered':
      return t('post.status.delivered')
    case 'read':
      return t('post.status.read')
    case 'failed':
      return t('post.status.failed')
    default:
      return ''
  }
}
