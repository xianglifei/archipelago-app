import { ArrowLeft, MessageCircle, Pencil, Play, Trash2 } from 'lucide-react'
import type { Bot, BotTask } from '@shared/types'
import ResidentAvatar from './ResidentAvatar'
import { useTranslation } from '../i18n'

function formatFullTime(ms: number | null): string {
  if (!ms) return '—'
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return '—'
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 自动化二级详情页(2026-12-02 走查):沿用设置页设计规范总纲(.card-section-title + .settings-card 发丝线分组),
 *  集中展示基本配置、执行指令原文与最近 10 次触发记录;顶部提供返回与快捷编辑/运行/删除 */
export default function AutomationDetailPage({
  task,
  bot,
  statusLabel,
  busy,
  onBack,
  onOpenBot,
  onTogglePaused,
  onRunNow,
  onEdit,
  onDelete
}: {
  task: BotTask
  bot: Bot | null
  statusLabel: string
  busy: boolean
  onBack: () => void
  onOpenBot: (botId: string) => void
  onTogglePaused: () => void
  onRunNow: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const { t } = useTranslation()
  const isLive = task.status === 'pending' || task.status === 'active' || task.status === 'paused'
  const isPaused = task.status === 'paused'

  return (
    <div className="auto-view">
      <header className="auto-head">
        <div className="auto-head-left">
          <button type="button" className="icon-btn sm" title={t('common.back')} onClick={onBack}>
            <ArrowLeft size={16} />
          </button>
          <h1 className="auto-detail-title">{task.title}</h1>
        </div>
        <div className="auto-head-right">
          {bot && (
            <button type="button" className="btn sm ghost" disabled={busy} onClick={onRunNow}>
              <Play size={13} /> {t('automations.runNow')}
            </button>
          )}
          {bot && (
            <button type="button" className="btn sm ghost" disabled={busy} onClick={onEdit}>
              <Pencil size={13} /> {t('automations.edit')}
            </button>
          )}
          <button type="button" className="btn sm ghost danger-ghost" disabled={busy} onClick={onDelete}>
            <Trash2 size={13} /> {t('automations.delete')}
          </button>
        </div>
      </header>

      <main className="auto-body">
        <div className="auto-detail-page">
          <label className="field-label card-section-title">{t('automations.detailInfoTitle')}</label>
          <div className="settings-card">
            <div className="settings-card-row">
              <span className="auto-kv-label">{t('automations.fieldResident')}</span>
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
                <span className="auto-kv-val muted">{t('automations.departedBot')}</span>
              )}
            </div>

            <div className="settings-card-row">
              <span className="auto-kv-label">{t('automations.fieldKind')}</span>
              <span className="auto-kv-val">
                {task.kind === 'remind' ? t('automations.kindRemind') : t('automations.kindAct')}
              </span>
            </div>

            <div className="settings-card-row">
              <span className="auto-kv-label">{t('automations.fieldSchedule')}</span>
              <span className="auto-kv-val">{task.scheduleText}</span>
            </div>

            {isLive && (
              <div className="settings-card-row">
                <span className="auto-kv-label">{t('automations.detailNextFireLabel')}</span>
                <span className="auto-kv-val">{isPaused ? '—' : formatFullTime(task.nextFireAt)}</span>
              </div>
            )}

            <div className="settings-card-row">
              <span className="auto-kv-label">{t('automations.detailStatusLabel')}</span>
              <div className="auto-kv-status">
                <span className={`auto-status-badge status-${task.status}`}>{statusLabel}</span>
                {isLive && (
                  <input
                    type="checkbox"
                    className="switch"
                    checked={!isPaused}
                    disabled={!bot || busy}
                    title={isPaused ? t('automations.resume') : t('automations.pause')}
                    aria-label={isPaused ? t('automations.resume') : t('automations.pause')}
                    onChange={onTogglePaused}
                  />
                )}
              </div>
            </div>
          </div>

          <label className="field-label card-section-title">{t('automations.sourceQuoteLabel')}</label>
          <div className="settings-card pad">
            <p className="auto-detail-quote">{task.sourceQuote}</p>
          </div>

          <label className="field-label card-section-title">{t('automations.runsLabel')}</label>
          <div className="settings-card pad">
            {task.runs.length === 0 ? (
              <p className="auto-runs-empty">{t('automations.runsEmpty')}</p>
            ) : (
              <ul className="auto-runs-list">
                {task.runs.map((run) => (
                  <li key={run.id} className={`auto-run-row run-${run.status}`}>
                    <span className="auto-run-dot" aria-hidden="true" />
                    <span className="auto-run-status">
                      {run.status === 'ok'
                        ? t('automations.runStatusOk')
                        : run.status === 'failed'
                          ? t('automations.runStatusFailed')
                          : t('automations.runStatusMissed')}
                    </span>
                    <span className="auto-run-time">{formatFullTime(run.ranAt ?? run.scheduledAt)}</span>
                    {run.note && <span className="auto-run-note">{run.note}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </main>
    </div>
  )
}
