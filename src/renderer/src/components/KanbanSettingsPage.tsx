import { Fragment, useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { api } from '../api'
import { useTranslation } from '../i18n'

// 看板设置·二级页面(2026-11-19 第二批;走查两轮拍板:页化+删诊断+即时保存):
// 即时保存与全局设置页 2026-11-09 走查统一——档位点击即存,提示词停顿 600ms 自动落库(离开冲刷),
// 无保存按钮、无未保存确认。顺序:智能 > 什么都不做 > 发送提示词;提示词文本域内联在选项正下方。
// 内容沿用设置页设计规范总纲(小节标题灰常规体/内容进 .settings-card);不进全局设置页。
export default function KanbanSettingsPage({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation()
  const [mode, setMode] = useState<'none' | 'prompt' | 'smart'>('smart')
  const [text, setText] = useState('')
  const [defaults, setDefaults] = useState<string>('')
  const [customized, setCustomized] = useState(false)
  const [savedFlash, setSavedFlash] = useState(false)
  const [loaded, setLoaded] = useState(false)
  // 即时保存的家伙什:600ms 停顿定时器 + 最新输入(ref 供卸载冲刷,闭包不陈)
  const saveTimer = useRef<number | null>(null)
  const settingsMounted = useRef(true)
  const latest = useRef({
    text: '',
    mode: 'smart' as 'none' | 'prompt' | 'smart',
    defaults: '',
    loaded: false
  })
  latest.current = { text, mode, defaults, loaded }

  useEffect(() => {
    settingsMounted.current = true
    api
      .cardsPrefsGet()
      .then((p) => {
        if (!settingsMounted.current) return
        setDefaults(p.finishPromptDefault)
        setMode(p.finishMode)
        const effective = p.finishPrompt ?? p.finishPromptDefault
        setText(effective)
        setCustomized(p.finishPrompt !== null)
        setLoaded(true)
      })
      .catch(console.error)
    return () => {
      settingsMounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!savedFlash) return
    const id = setTimeout(() => setSavedFlash(false), 1500)
    return () => clearTimeout(id)
  }, [savedFlash])

  async function flushSave(): Promise<void> {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    const s = latest.current
    if (!s.loaded || s.mode !== 'prompt') return
    // 空/纯空白/等于默认文案 → null(用默认);其余=自定义
    const next = s.text.trim() === '' || s.text === s.defaults ? null : s.text
    try {
      const p = await api.cardsPrefsSet({ finishPrompt: next })
      if (!settingsMounted.current) return
      setCustomized(p.finishPrompt !== null)
      setSavedFlash(true)
    } catch (err) {
      console.error(err)
    }
  }

  function pickMode(next: 'none' | 'prompt' | 'smart'): void {
    setMode(next)
    if (!loaded) return
    void api.cardsPrefsSet({ finishMode: next }).catch(console.error)
  }

  function onTextChange(raw: string): void {
    setText(raw)
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => void flushSave(), 600)
  }

  // 离开页面(返回/切视图卸载)冲刷未落库的输入
  useEffect(
    () => () => {
      if (saveTimer.current !== null) void flushSave()
    },
    []
  )

  const choices: {
    key: 'none' | 'prompt' | 'smart'
    name: string
    desc: string
  }[] = [
    {
      key: 'smart',
      name: t('board.finishSmart'),
      desc: t('board.finishSmartDesc')
    },
    {
      key: 'none',
      name: t('board.finishNone'),
      desc: t('board.finishNoneDesc')
    },
    {
      key: 'prompt',
      name: t('board.finishPromptLabel'),
      desc: t('board.finishPromptDesc')
    }
  ]

  return (
    <div className="kanban-view">
      <div className="kanban-head">
        <button type="button" className="icon-btn sm" title={t('common.back')} onClick={onBack}>
          <ArrowLeft size={16} />
        </button>
        <h1>{t('board.settings')}</h1>
      </div>

      <div className="kanban-settings">
        <label className="field-label card-section-title">{t('board.finishTitle')}</label>
        <div className="settings-card pad kanban-choices">
          {choices.map((c) => (
            <Fragment key={c.key}>
              <button type="button" className={`kanban-choice${mode === c.key ? ' on' : ''}`} onClick={() => pickMode(c.key)}>
                <span className="kanban-choice-dot" aria-hidden />
                <span className="kanban-choice-text">
                  <span className="kanban-choice-name">{c.name}</span>
                  <span className="kanban-choice-desc">{c.desc}</span>
                </span>
              </button>
              {/* 提示词文本域内联在选项正下方(走查拍板),不再是下方独立卡 */}
              {c.key === 'prompt' && mode === 'prompt' && (
                <div className="kanban-prompt-inline">
                  <textarea value={text} onChange={(e) => onTextChange(e.target.value)} rows={4} />
                  <div className="kanban-prompt-tools">
                    <button type="button" className="btn sm ghost" onClick={() => onTextChange(defaults)}>
                      {t('board.settingsReset')}
                    </button>
                    {savedFlash && <span className="kanban-saved">{t('board.saved')}</span>}
                  </div>
                  <p className="kanban-locked-note">
                    {t('board.finishPromptEmpty')} ·{' '}
                    {t('board.settingsFinishState', {
                      state: customized ? t('board.settingsStateCustom') : t('board.settingsStateDefault')
                    })}
                  </p>
                </div>
              )}
            </Fragment>
          ))}
        </div>
      </div>
    </div>
  )
}
