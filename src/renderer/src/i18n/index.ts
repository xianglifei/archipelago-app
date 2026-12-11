// 界面语言运行时(2026-10-30 双语;2026-12-11 五语):启动时向主进程取一次机器级语言再初始化,
// 之后订阅 EV.LanguageChanged 即时切换(useTranslation 触发全量重渲染,无需重启)。
// 词典 key 五语 parity 由各语言文件的 `typeof zh` 在 typecheck 强制。
import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { EV } from '@shared/ipc-channels'
import type { UiLanguage } from '@shared/types'
import { api } from '../api'
import { htmlLangOf, normalizeUiLanguage } from './localized'
import { zh } from './zh'
import { zhTw } from './zh-tw'
import { en } from './en'
import { ja } from './ja'
import { ko } from './ko'

export async function initI18n(): Promise<void> {
  let lng: UiLanguage = 'zh'
  try {
    lng = normalizeUiLanguage(await api.uiLanguageGet())
  } catch {
    // 主进程不可达按中文兜底,不阻塞首屏
  }
  await i18next.use(initReactI18next).init({
    lng,
    // 必须开启:i18next 默认把带连字符的 'zh-tw' 规范化成 'zh-TW' 查表,会错过小写键 'zh-tw' 而回落简体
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
    interpolation: { escapeValue: false }, // React 已防注入
    returnEmptyString: false
  })
  document.documentElement.lang = htmlLangOf(lng)
  api.on(EV.LanguageChanged, (data) => {
    const lang = normalizeUiLanguage((data as { lang: UiLanguage }).lang)
    void i18next.changeLanguage(lang)
    document.documentElement.lang = htmlLangOf(lang)
  })
}

export { useTranslation } from 'react-i18next'
export { i18next }
