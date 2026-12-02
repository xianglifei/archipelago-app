import { useState } from 'react'
import { CalendarClock, Trash2 } from 'lucide-react'
import type { Bot, BotTask, OwnerTaskInput, ScheduleKind, TaskSchedule } from '@shared/types'
import { api } from '../api'
import ResidentAvatar from './ResidentAvatar'
import { useTranslation } from '../i18n'

/** 格式化时间戳为 <input type="datetime-local"> 的本地值 YYYY-MM-DDTHH:mm */
function toLocalDateTimeInput(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 应用内二选一确认弹窗(不走系统 confirm) */
export function AutomationConfirmModal({
  message,
  danger,
  onConfirm,
  onClose
}: {
  message: string
  danger?: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal kanban-confirm">
        <p className="kanban-confirm-msg">{message}</p>
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className={`btn ${danger ? 'danger' : 'primary'}`} onClick={onConfirm}>
            {t('automations.confirmAction')}
          </button>
        </div>
      </div>
    </div>
  )
}

const WEEKDAY_KEYS = [
  'automations.weekday1',
  'automations.weekday2',
  'automations.weekday3',
  'automations.weekday4',
  'automations.weekday5',
  'automations.weekday6',
  'automations.weekday0'
] as const

const WEEKDAY_VALUES = [1, 2, 3, 4, 5, 6, 0] as const

export default function AutomationEditorModal({
  bots,
  task,
  defaultBotId,
  onClose,
  onSaved
}: {
  bots: Bot[]
  task: BotTask | null
  defaultBotId?: string | null
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useTranslation()

  const initialBotId = task?.botId ?? defaultBotId ?? bots[0]?.id ?? ''
  const initialTitle = task?.title ?? ''
  const initialPrompt = task?.sourceQuote ?? ''
  const initialKind: ScheduleKind = task?.kind ?? 'remind'
  const initialSchedule: TaskSchedule = task?.schedule ?? 'daily'
  const initialFireAt =
    task?.schedule === 'once' && task.fireAt
      ? toLocalDateTimeInput(task.fireAt)
      : toLocalDateTimeInput(Date.now() + 3600_000)
  const initialTime = task?.scheduleDetail?.time ?? '09:00'
  const initialWeekday = task?.scheduleDetail?.weekday ?? 1
  const initialWeekdaysOnly = task?.scheduleDetail?.weekdaysOnly === true

  const [botId, setBotId] = useState<string>(initialBotId)
  const [title, setTitle] = useState(initialTitle)
  const [sourceQuote, setSourceQuote] = useState(initialPrompt)
  const [kind, setKind] = useState<ScheduleKind>(initialKind)
  const [schedule, setSchedule] = useState<TaskSchedule>(initialSchedule)
  const [fireAt, setFireAt] = useState(initialFireAt)
  const [time, setTime] = useState(initialTime)
  const [weekday, setWeekday] = useState<number>(initialWeekday)
  const [weekdaysOnly, setWeekdaysOnly] = useState<boolean>(initialWeekdaysOnly)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)

  const selectedBot = bots.find((b) => b.id === botId) ?? null
  const needsAutoBlocked = kind === 'act' && !!selectedBot && selectedBot.permission !== 'auto'

  const dirty =
    botId !== initialBotId ||
    title !== initialTitle ||
    sourceQuote !== initialPrompt ||
    kind !== initialKind ||
    schedule !== initialSchedule ||
    (schedule === 'once' && fireAt !== initialFireAt) ||
    ((schedule === 'daily' || schedule === 'weekly') && time !== initialTime) ||
    (schedule === 'weekly' && weekday !== initialWeekday) ||
    (schedule === 'daily' && weekdaysOnly !== initialWeekdaysOnly)

  function requestClose(): void {
    if (dirty) {
      setConfirmClose(true)
      return
    }
    onClose()
  }

  async function handleSave(): Promise<void> {
    if (!botId) {
      setError(t('automations.pickResidentError'))
      return
    }
    if (!title.trim()) {
      setError(t('automations.titleRequiredError'))
      return
    }
    setSaving(true)
    setError(null)
    const input: OwnerTaskInput = {
      botId,
      kind,
      schedule,
      title: title.trim(),
      sourceQuote: sourceQuote.trim() || title.trim(),
      ...(schedule === 'once' ? { fireAt } : {}),
      ...(schedule === 'daily' ? { time, weekdaysOnly } : {}),
      ...(schedule === 'weekly' ? { weekday, time } : {})
    }
    try {
      if (task) await api.taskUpdate(task.id, input)
      else await api.taskCreate(input)
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSaving(false)
    }
  }

  async function handleDelete(): Promise<void> {
    if (!task) return
    setSaving(true)
    setError(null)
    try {
      await api.taskDelete(task.id)
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSaving(false)
      setConfirmDelete(false)
    }
  }

  return (
    <>
      <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && requestClose()}>
        <div className="modal auto-editor">
          <div className="kanban-editor-head">
            <h2>
              <CalendarClock size={18} /> {t(task ? 'automations.editorEditTitle' : 'automations.editorNewTitle')}
            </h2>
          </div>

          <div className="kanban-field">
            <span>{t('automations.fieldResident')}</span>
            <div className="kanban-pick-row">
              {bots.map((bot) => {
                const picked = botId === bot.id
                return (
                  <button
                    key={bot.id}
                    type="button"
                    className={`kanban-chip${picked ? ' on' : ''}`}
                    title={bot.isMain ? t('common.steward') : undefined}
                    onClick={() => setBotId(bot.id)}
                  >
                    <ResidentAvatar
                      appearance={bot.appearance}
                      fallbackName={bot.name}
                      fallbackColor={bot.color}
                      size="small"
                    />
                    {bot.name}
                  </button>
                )
              })}
            </div>
            {bots.length === 0 && <p className="modal-lead">{t('group.noResidents')}</p>}
          </div>

          <label className="kanban-field">
            <span>{t('automations.fieldTitle')}</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t('automations.fieldTitlePlaceholder')}
              maxLength={80}
            />
          </label>

          <label className="kanban-field">
            <span>{t('automations.fieldPrompt')}</span>
            <textarea
              value={sourceQuote}
              onChange={(e) => setSourceQuote(e.target.value)}
              placeholder={t('automations.fieldPromptPlaceholder')}
              rows={3}
            />
          </label>

          <div className="kanban-field">
            <span>{t('automations.fieldKind')}</span>
            <div className="auto-kind-grid">
              <button
                type="button"
                className={`auto-kind-opt${kind === 'remind' ? ' on' : ''}`}
                onClick={() => setKind('remind')}
              >
                <strong>{t('automations.kindRemind')}</strong>
                <small>{t('automations.kindRemindDesc')}</small>
              </button>
              <button
                type="button"
                className={`auto-kind-opt${kind === 'act' ? ' on' : ''}`}
                onClick={() => setKind('act')}
              >
                <strong>{t('automations.kindAct')}</strong>
                <small>{t('automations.kindActDesc')}</small>
              </button>
            </div>
            {needsAutoBlocked && <p className="auto-warn-note">{t('automations.actNeedsAutoWarn')}</p>}
          </div>

          <div className="kanban-field">
            <span>{t('automations.fieldSchedule')}</span>
            <div className="auto-seg-row" role="radiogroup" aria-label={t('automations.fieldSchedule')}>
              {(['daily', 'weekly', 'once', 'hourly'] as TaskSchedule[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={schedule === s}
                  className={`auto-seg-btn${schedule === s ? ' active' : ''}`}
                  onClick={() => setSchedule(s)}
                >
                  {s === 'once'
                    ? t('automations.schedOnce')
                    : s === 'daily'
                      ? t('automations.schedDaily')
                      : s === 'weekly'
                        ? t('automations.schedWeekly')
                        : t('automations.schedHourly')}
                </button>
              ))}
            </div>

            <div className="auto-sched-detail">
              {schedule === 'once' && (
                <label className="auto-inline-field">
                  <span>{t('automations.fieldDateTime')}</span>
                  <input type="datetime-local" value={fireAt} onChange={(e) => setFireAt(e.target.value)} />
                </label>
              )}

              {schedule === 'daily' && (
                <div className="auto-inline-row">
                  <label className="auto-inline-field">
                    <span>{t('automations.fieldTime')}</span>
                    <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                  </label>
                  <label className="auto-check-label">
                    <input
                      type="checkbox"
                      checked={weekdaysOnly}
                      onChange={(e) => setWeekdaysOnly(e.target.checked)}
                    />
                    <span>{t('automations.fieldWeekdaysOnly')}</span>
                  </label>
                </div>
              )}

              {schedule === 'weekly' && (
                <div className="auto-weekly-box">
                  <div className="auto-weekday-row">
                    {WEEKDAY_VALUES.map((val, idx) => {
                      const labelKey = WEEKDAY_KEYS[idx]!
                      return (
                        <button
                          key={val}
                          type="button"
                          className={`auto-weekday-btn${weekday === val ? ' on' : ''}`}
                          onClick={() => setWeekday(val)}
                        >
                          {t(labelKey)}
                        </button>
                      )
                    })}
                  </div>
                  <label className="auto-inline-field">
                    <span>{t('automations.fieldTime')}</span>
                    <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                  </label>
                </div>
              )}

              {schedule === 'hourly' && <p className="auto-hourly-note">{t('automations.hourlyNote')}</p>}
            </div>
          </div>

          {error && <div className="wizard-error">{error}</div>}

          <div className="modal-actions">
            {task && (
              <button
                type="button"
                className="btn ghost danger-ghost"
                disabled={saving}
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={14} /> {t('automations.delete')}
              </button>
            )}
            <div className="modal-actions-spacer" />
            <button type="button" className="btn ghost" disabled={saving} onClick={requestClose}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={saving || !botId || !title.trim() || needsAutoBlocked}
              onClick={() => void handleSave()}
            >
              {saving ? t('automations.saving') : t('automations.save')}
            </button>
          </div>
        </div>
      </div>

      {confirmDelete && task && (
        <AutomationConfirmModal
          danger
          message={t('automations.deleteConfirm', { title: task.title })}
          onConfirm={() => void handleDelete()}
          onClose={() => setConfirmDelete(false)}
        />
      )}

      {confirmClose && (
        <AutomationConfirmModal
          message={t('automations.discardConfirm')}
          onConfirm={() => {
            setConfirmClose(false)
            onClose()
          }}
          onClose={() => setConfirmClose(false)}
        />
      )}
    </>
  )
}
