import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CalendarClock,
  Check,
  ChevronDown,
  CircleHelp,
  Clock,
  History,
  MessageCircle,
  Pencil,
  Play,
  Plus,
  Trash2,
  Users
} from 'lucide-react'
import type { Bot, BotTask, TaskStatus } from '@shared/types'
import { api, onTasksChanged } from '../api'
import ResidentAvatar from './ResidentAvatar'
import AutomationEditorModal, { AutomationConfirmModal } from './AutomationEditorModal'
import AutomationDetailPage from './AutomationDetailPage'
import { useTranslation } from '../i18n'

function formatTimestamp(ms: number | null): string {
  if (!ms) return '—'
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return '—'
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return sameDay ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

function isLiveTabStatus(status: TaskStatus): boolean {
  return status === 'pending' || status === 'active' || status === 'paused'
}

/** 带居民小头像的筛选下拉(替代简陋的原生 select) */
function ResidentFilterDropdown({
  bots,
  value,
  onChange
}: {
  bots: Bot[]
  value: string
  onChange: (next: string) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const selectedBot = value === 'all' ? null : (bots.find((b) => b.id === value) ?? null)

  return (
    <div className="auto-bot-filter" ref={rootRef}>
      <button
        type="button"
        className={`auto-bot-filter-btn${open ? ' open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {selectedBot ? (
          <ResidentAvatar
            appearance={selectedBot.appearance}
            fallbackName={selectedBot.name}
            fallbackColor={selectedBot.color}
            size="small"
            className="auto-filter-avatar"
          />
        ) : (
          <span className="auto-filter-all-icon" aria-hidden="true">
            <Users size={13} />
          </span>
        )}
        <span className="auto-bot-filter-label">
          {selectedBot ? selectedBot.name : t('automations.filterAllBots')}
        </span>
        <ChevronDown size={13} className={`auto-bot-filter-caret${open ? ' open' : ''}`} />
      </button>

      {open && (
        <div className="auto-bot-filter-menu" role="listbox" aria-label={t('automations.filterAllBots')}>
          <button
            type="button"
            role="option"
            aria-selected={value === 'all'}
            className={`auto-bot-filter-item${value === 'all' ? ' selected' : ''}`}
            onClick={() => {
              onChange('all')
              setOpen(false)
            }}
          >
            <span className="auto-filter-all-icon" aria-hidden="true">
              <Users size={13} />
            </span>
            <span className="auto-bot-filter-item-name">{t('automations.filterAllBots')}</span>
            {value === 'all' && <Check size={13} className="auto-bot-filter-check" />}
          </button>

          {bots.length > 0 && <div className="auto-bot-filter-sep" />}

          {bots.map((bot) => {
            const active = value === bot.id
            return (
              <button
                key={bot.id}
                type="button"
                role="option"
                aria-selected={active}
                className={`auto-bot-filter-item${active ? ' selected' : ''}`}
                onClick={() => {
                  onChange(bot.id)
                  setOpen(false)
                }}
              >
                <ResidentAvatar
                  appearance={bot.appearance}
                  fallbackName={bot.name}
                  fallbackColor={bot.color}
                  size="small"
                  className="auto-filter-avatar"
                />
                <span className="auto-bot-filter-item-name">{bot.name}</span>
                {active && <Check size={13} className="auto-bot-filter-check" />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default function AutomationsView({
  bots,
  onOpenBot
}: {
  bots: Bot[]
  onOpenBot: (botId: string) => void
}) {
  const { t } = useTranslation()
  const [tasks, setTasks] = useState<BotTask[]>([])
  const [loaded, setLoaded] = useState(false)
  const [filterBotId, setFilterBotId] = useState<string>('all')
  const [detailTaskId, setDetailTaskId] = useState<string | null>(null)
  const [editor, setEditor] = useState<{ task: BotTask | null } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<BotTask | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [hint, setHint] = useState<{ text: string; isError?: boolean } | null>(null)

  const refreshSeq = useRef(0)
  const mounted = useRef(true)

  useEffect(() => {
    if (!hint) return
    const timer = setTimeout(() => setHint(null), 5000)
    return () => clearTimeout(timer)
  }, [hint])

  const refresh = (): void => {
    const seq = ++refreshSeq.current
    api
      .tasksListAll()
      .then((rows) => {
        if (!mounted.current || seq !== refreshSeq.current) return
        setTasks(rows)
        setLoaded(true)
      })
      .catch(console.error)
  }

  useEffect(() => {
    mounted.current = true
    refresh()
    const off = onTasksChanged(refresh)
    return () => {
      mounted.current = false
      off()
    }
  }, [])

  const botMap = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots])

  const activeCount = useMemo(
    () => tasks.filter((x) => x.status === 'pending' || x.status === 'active').length,
    [tasks]
  )
  const pausedCount = useMemo(() => tasks.filter((x) => x.status === 'paused').length, [tasks])
  const liveTasks = useMemo(() => tasks.filter((x) => isLiveTabStatus(x.status)), [tasks])

  const detailTask = useMemo(
    () => (detailTaskId ? (tasks.find((x) => x.id === detailTaskId) ?? null) : null),
    [detailTaskId, tasks]
  )

  const visibleTasks = useMemo(() => {
    if (filterBotId === 'all') return liveTasks
    return liveTasks.filter((item) => item.botId === filterBotId)
  }, [liveTasks, filterBotId])

  function statusLabel(task: BotTask): string {
    switch (task.status) {
      case 'active':
        return t('automations.statusActive')
      case 'pending':
        return t('automations.statusPending')
      case 'paused':
        return t('automations.statusPaused')
      case 'done':
        return t('automations.statusDone')
      case 'missed':
        return t('automations.statusMissed')
      case 'canceled':
        return t('automations.statusCanceled')
      case 'failed': {
        const reason =
          task.failReason === 'credits'
            ? t('profile.taskReasonCredits')
            : task.failReason === 'context'
              ? t('profile.taskReasonContext')
              : task.failReason === 'aborted'
                ? t('profile.taskReasonAborted')
                : task.failReason === 'error'
                  ? t('profile.taskReasonError')
                  : t('profile.taskReasonUnknown')
        return `${t('automations.statusFailed')} · ${reason}`
      }
    }
  }

  function lastRunSummary(task: BotTask): string {
    const latest = task.runs[0]
    if (!latest) return t('automations.neverRan')
    const when = formatTimestamp(latest.ranAt ?? latest.scheduledAt)
    if (latest.status === 'ok') return t('automations.lastRunOk', { when })
    if (latest.status === 'missed') return t('automations.lastRunMissed', { when })
    return t('automations.lastRunFailed', { when })
  }

  async function togglePaused(task: BotTask): Promise<void> {
    if (busyId) return
    setBusyId(task.id)
    try {
      await api.taskSetPaused(task.id, task.status !== 'paused')
      refresh()
    } catch (err) {
      setHint({ text: err instanceof Error ? err.message : String(err), isError: true })
    } finally {
      setBusyId(null)
    }
  }

  async function runNow(task: BotTask): Promise<void> {
    if (busyId) return
    setBusyId(task.id)
    try {
      await api.taskRunNow(task.id)
      setHint({ text: t('automations.runNowTriggered', { title: task.title }) })
    } catch (err) {
      setHint({ text: err instanceof Error ? err.message : String(err), isError: true })
    } finally {
      setBusyId(null)
    }
  }

  async function confirmDeleteTask(): Promise<void> {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    setBusyId(target.id)
    try {
      await api.taskDelete(target.id)
      if (detailTaskId === target.id) setDetailTaskId(null)
      refresh()
    } catch (err) {
      setHint({ text: err instanceof Error ? err.message : String(err), isError: true })
    } finally {
      setBusyId(null)
    }
  }

  const modals = (
    <>
      {editor && (
        <AutomationEditorModal
          bots={bots}
          task={editor.task}
          defaultBotId={filterBotId !== 'all' ? filterBotId : null}
          onClose={() => setEditor(null)}
          onSaved={() => {
            setEditor(null)
            refresh()
          }}
        />
      )}

      {deleteTarget && (
        <AutomationConfirmModal
          danger
          message={t('automations.deleteConfirm', { title: deleteTarget.title })}
          onConfirm={() => void confirmDeleteTask()}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </>
  )

  // 二级详情页:查看单条任务的完整配置、执行指令与最近 10 次触发记录
  if (detailTask) {
    return (
      <>
        <AutomationDetailPage
          task={detailTask}
          bot={botMap.get(detailTask.botId) ?? null}
          statusLabel={statusLabel(detailTask)}
          busy={busyId === detailTask.id}
          onBack={() => setDetailTaskId(null)}
          onOpenBot={onOpenBot}
          onTogglePaused={() => void togglePaused(detailTask)}
          onRunNow={() => void runNow(detailTask)}
          onEdit={() => setEditor({ task: detailTask })}
          onDelete={() => setDeleteTarget(detailTask)}
        />
        {modals}
      </>
    )
  }

  return (
    <div className="auto-view">
      <header className="auto-head">
        <div className="auto-head-left">
          <CalendarClock size={18} className="auto-head-icon" />
          <h1>{t('automations.title')}</h1>
          <span
            className="qmark qmark-down"
            data-tip={t('automations.tip')}
            tabIndex={0}
            aria-label={t('automations.tip')}
          >
            <CircleHelp size={13} />
          </span>
          <span className="auto-summary">
            {t('automations.summary', { active: activeCount, paused: pausedCount })}
          </span>
        </div>

        <div className="auto-head-right">
          <ResidentFilterDropdown bots={bots} value={filterBotId} onChange={setFilterBotId} />
          <button
            type="button"
            className="btn sm primary"
            onClick={() => setEditor({ task: null })}
            disabled={bots.length === 0}
          >
            <Plus size={14} /> {t('automations.newTask')}
          </button>
        </div>
      </header>

      {hint && (
        <div className={`auto-hint${hint.isError ? ' error' : ''}`} role={hint.isError ? 'alert' : 'status'}>
          {hint.text}
        </div>
      )}

      <main className="auto-body">
        <div className="auto-container">
          {!loaded ? (
            <div className="auto-empty">
              <p>{t('common.loading')}</p>
            </div>
          ) : visibleTasks.length === 0 ? (
            <div className="auto-empty">
              <div className="auto-empty-icon">
                <CalendarClock size={22} />
              </div>
              <p className="auto-empty-title">
                {filterBotId !== 'all' ? t('automations.emptyFilter') : t('automations.emptyActive')}
              </p>
              {filterBotId === 'all' && <span className="sub">{t('automations.emptyActiveSub')}</span>}
            </div>
          ) : (
            <div className="auto-list">
              {visibleTasks.map((task) => {
                const bot = botMap.get(task.botId) ?? null
                const isPaused = task.status === 'paused'
                const latest = task.runs[0]
                return (
                  <article key={task.id} className={`auto-card${isPaused ? ' paused' : ''}`}>
                    <div className="auto-card-header">
                      <div className="auto-card-title-wrap">
                        <span className="auto-card-title" title={task.title}>
                          {task.title}
                        </span>
                        <div className="auto-card-tags">
                          <span className={`auto-kind-tag kind-${task.kind}`}>
                            {task.kind === 'remind' ? t('automations.kindRemind') : t('automations.kindAct')}
                          </span>
                          {isPaused && (
                            <span className="auto-status-badge status-paused">{statusLabel(task)}</span>
                          )}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        className="switch"
                        checked={!isPaused}
                        disabled={!bot || busyId === task.id}
                        title={isPaused ? t('automations.resume') : t('automations.pause')}
                        aria-label={isPaused ? t('automations.resume') : t('automations.pause')}
                        onChange={() => void togglePaused(task)}
                      />
                    </div>

                    <div className="auto-card-body">
                      <div className="auto-card-schedule">
                        <Clock size={13} />
                        <span>{task.scheduleText}</span>
                        {!isPaused && task.nextFireAt && (
                          <span className="auto-meta-sep">
                            {t('automations.nextFire', { when: formatTimestamp(task.nextFireAt) })}
                          </span>
                        )}
                      </div>
                      <div
                        className={`auto-card-lastrun${
                          latest?.status === 'failed' ? ' failed' : latest?.status === 'missed' ? ' missed' : ''
                        }`}
                      >
                        {lastRunSummary(task)}
                      </div>
                    </div>

                    <div className="auto-card-footer">
                      {bot ? (
                        <button
                          type="button"
                          className="auto-bot-chip"
                          title={t('automations.openChat')}
                          onClick={() => onOpenBot(bot.id)}
                        >
                          <ResidentAvatar
                            appearance={bot.appearance}
                            fallbackName={bot.name}
                            fallbackColor={bot.color}
                            size="small"
                          />
                          <span>{bot.name}</span>
                          <MessageCircle size={12} className="auto-bot-chat-icon" />
                        </button>
                      ) : (
                        <span className="auto-bot-chip departed">{t('automations.departedBot')}</span>
                      )}

                      <div className="auto-card-actions">
                        <button
                          type="button"
                          className="icon-btn sm"
                          title={t('automations.detailsToggle')}
                          onClick={() => setDetailTaskId(task.id)}
                        >
                          <History size={14} />
                        </button>
                        {bot && (
                          <button
                            type="button"
                            className="icon-btn sm"
                            title={t('automations.runNow')}
                            disabled={busyId === task.id}
                            onClick={() => void runNow(task)}
                          >
                            <Play size={13} />
                          </button>
                        )}
                        {bot && (
                          <button
                            type="button"
                            className="icon-btn sm"
                            title={t('automations.edit')}
                            disabled={busyId === task.id}
                            onClick={() => setEditor({ task })}
                          >
                            <Pencil size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-btn sm danger-icon"
                          title={t('automations.delete')}
                          disabled={busyId === task.id}
                          onClick={() => setDeleteTarget(task)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </div>
      </main>

      {modals}
    </div>
  )
}
