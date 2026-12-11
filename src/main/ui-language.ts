// 界面语言(2026-10-30 双语;2026-12-11 五语):机器级文件而非账号库——登录屏/向导在业务库挂载前就要用,
// 且语言是这台机器的偏好,不随账号分区走(与 update-machine-id 同模式)。
// 文件缺失的两种人:全新安装按系统语言自动设一次;存量用户升级一律冻结中文(界面零变化)。
import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { accountsRoot, machineRoot } from './paths'
import { legacyDataExists } from './account-migration'
import type { UiLanguage } from '@shared/types'

export const SUPPORTED_UI_LANGUAGES: readonly UiLanguage[] = ['zh', 'zh-tw', 'en', 'ja', 'ko']
const SUPPORTED_SET = new Set<string>(SUPPORTED_UI_LANGUAGES)

let cached: UiLanguage | null = null
const listeners = new Set<(lang: UiLanguage) => void>()

export function isUiLanguage(value: unknown): value is UiLanguage {
  return typeof value === 'string' && SUPPORTED_SET.has(value)
}

/** 单个 locale 标签命中已支持五语之一则返回对应语言码,未支持语种返回 null(便于继续看下一顺位) */
function matchUiLanguage(locale: string): UiLanguage | null {
  const norm = locale.trim().toLowerCase().replace(/_/g, '-')
  if (!norm) return null
  if (norm === 'zh-tw' || norm === 'zh-hk' || norm === 'zh-mo' || norm.startsWith('zh-hant')) return 'zh-tw'
  if (norm.startsWith('zh')) return 'zh'
  if (norm === 'ja' || norm.startsWith('ja-')) return 'ja'
  if (norm === 'ko' || norm.startsWith('ko-')) return 'ko'
  if (norm === 'en' || norm.startsWith('en-')) return 'en'
  return null
}

/** 按系统首选语言列表(或单个 locale)映射全新安装默认界面语言(与官网 navigator.languages 规则同源) */
export function detectInitialUiLanguage(locales: string | readonly string[]): UiLanguage {
  const list = typeof locales === 'string' ? [locales] : locales
  for (const item of list) {
    const hit = matchUiLanguage(item)
    if (hit) return hit
  }
  return 'en'
}

function readSystemLocales(): string[] {
  const list: string[] = []
  try {
    if (typeof app.getPreferredSystemLanguages === 'function') {
      list.push(...app.getPreferredSystemLanguages())
    }
  } catch {
    // 极端环境读取首选列表失败时降级到 app.getLocale()
  }
  try {
    const fallback = app.getLocale()
    if (fallback) list.push(fallback)
  } catch {
    // 无视,交由 detectInitialUiLanguage 回落 en
  }
  return list
}

function langFile(): string {
  return path.join(machineRoot(), 'ui-language')
}

function persist(lang: UiLanguage): void {
  cached = lang
  try {
    fs.writeFileSync(langFile(), lang, { mode: 0o600 })
  } catch {
    // 写不进只影响跨启动记忆,本会话仍按内存值走
  }
}

export function getUiLanguage(): UiLanguage {
  if (cached) return cached
  try {
    const raw = fs.readFileSync(langFile(), 'utf-8').trim()
    if (isUiLanguage(raw)) {
      cached = raw
      return raw
    }
  } catch {
    // 无文件=首次遇到本功能,走下面的初始化
  }
  const existingUser = fs.existsSync(accountsRoot()) || legacyDataExists(machineRoot())
  const initial: UiLanguage = existingUser ? 'zh' : detectInitialUiLanguage(readSystemLocales())
  persist(initial)
  return initial
}

export function setUiLanguage(lang: UiLanguage): UiLanguage {
  if (!isUiLanguage(lang)) return getUiLanguage()
  if (getUiLanguage() === lang) return lang
  persist(lang)
  for (const fn of listeners) {
    try {
      fn(lang)
    } catch {
      // 单个订阅者失败不拦别人
    }
  }
  return lang
}

/** 主进程侧订阅(应用菜单/About 面板重建等);返回退订函数 */
export function onUiLanguageChanged(fn: (lang: UiLanguage) => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
