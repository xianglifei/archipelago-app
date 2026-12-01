import { useState } from 'react'
import { Folder, FolderOpen, SquareKanban, X } from 'lucide-react'
import type { BoardCard, Bot } from '@shared/types'
import { api } from '../api'
import ResidentAvatar from './ResidentAvatar'
import { useTranslation } from '../i18n'

/** 应用内确认弹窗(走查拍板):删卡/放弃未保存改动等二选一确认,不再用系统 confirm */
function KanbanConfirm({
  message,
  danger,
  onConfirm,
  onClose
}: {
  message: string
  /** 危险动作:确认键红底(删卡) */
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
          <button className="btn ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className={`btn ${danger ? 'danger' : 'primary'}`} onClick={onConfirm}>
            {t('board.confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}

// 新建/编辑卡弹窗:与 TaskModal 同壳(居民单选列表 + 工作目录行),正文/目录随 textarea 手填;
// 只有待办卡与新建走这里(开跑过的卡点卡直接进会话,2026-11-19 走查),故不再有「打开会话」出口
export default function KanbanCardEditor({
  bots,
  card,
  onClose,
  onSaved
}: {
  bots: Bot[]
  card: BoardCard | null
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const [title, setTitle] = useState(card?.title ?? '')
  const [body, setBody] = useState(card?.body ?? '')
  const [botId, setBotId] = useState<string | null>(card?.botId ?? null)
  const [workdir, setWorkdir] = useState<string | null>(card?.workdirPath ?? null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 删除确认(走查拍板:删卡入口收进编辑器,应用内弹窗确认)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const locked = !!card?.threadId

  // 未保存确认(需求 §6.2):编辑比初始值有变 / 新建已填任一字段,关闭前确认一次(应用内弹窗)
  const [confirmClose, setConfirmClose] = useState(false)
  const dirty = card
    ? title !== card.title || body !== card.body || botId !== card.botId || workdir !== card.workdirPath
    : title.trim() !== '' || body.trim() !== '' || botId !== null || workdir !== null

  function requestClose(): void {
    if (dirty) {
      setConfirmClose(true)
      return
    }
    onClose()
  }

  async function pickWorkdir(): Promise<void> {
    const dir = await api.pickDirectory()
    if (dir && !locked) setWorkdir(dir)
  }

  async function save(): Promise<void> {
    setSaving(true)
    setError(null)
    const input = { title, body, botId, workdirPath: workdir }
    try {
      if (card) await api.cardUpdate(card.id, input)
      else await api.cardCreate(input)
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSaving(false)
    }
  }

  function removeCard(): void {
    if (!card) return
    api
      .cardDelete(card.id)
      .then(() => onSaved())
      .catch((err) => window.alert(err instanceof Error ? err.message : String(err)))
  }

  return (
    <>
      <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && requestClose()}>
        <div className="modal kanban-editor">
          <div className="kanban-editor-head">
            <h2>
              <SquareKanban size={18} /> {t(card ? 'board.editorTitleEdit' : 'board.editorTitleNew')}
            </h2>
          </div>

          <label className="kanban-field">
            <span>{t('board.fieldTitle')}</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} />
          </label>

          <label className="kanban-field">
            <span>{t('board.fieldBody')}</span>
            <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} disabled={locked} />
            {locked && <p className="kanban-locked-note">{t('board.bodyLocked')}</p>}
          </label>

          <div className="kanban-field">
            <span>{t('board.fieldAssignee')}</span>
            {/* 居民单选:横向换行 chips(走查拍板,弃纵向滚动列表) */}
            <div className="kanban-pick-row">
              {bots.map((bot) => {
                const picked = botId === bot.id
                return (
                  <button
                    key={bot.id}
                    type="button"
                    className={`kanban-chip${picked ? ' on' : ''}`}
                    title={bot.isMain ? t('common.steward') : undefined}
                    onClick={() => setBotId(picked ? null : bot.id)}
                  >
                    <ResidentAvatar appearance={bot.appearance} fallbackName={bot.name} fallbackColor={bot.color} size="small" />
                    {bot.name}
                  </button>
                )
              })}
            </div>
            {bots.length === 0 && <p className="modal-lead">{t('group.noResidents')}</p>}
          </div>

          <div className="kanban-field">
            <span>{t('board.fieldWorkdir')}</span>
            <div className="task-workdir-row">
              {workdir ? (
                <>
                  <FolderOpen size={15} />
                  <span className="task-workdir-path" title={workdir}>
                    {workdir}
                  </span>
                  {!locked && (
                    <button type="button" className="icon-btn sm" title={t('common.cancel')} onClick={() => setWorkdir(null)}>
                      <X size={13} />
                    </button>
                  )}
                </>
              ) : (
                !locked && (
                  <>
                    <Folder size={15} />
                    <button type="button" className="btn sm ghost" disabled={locked} onClick={() => void pickWorkdir()}>
                      {t('task.workdirPick')}
                    </button>
                  </>
                )
              )}
            </div>
          </div>

          {error && <div className="wizard-error">{error}</div>}

          <div className="modal-actions">
            {card && (
              <button className="btn ghost danger-ghost" disabled={saving} onClick={() => setConfirmDelete(true)}>
                {t('board.delete')}
              </button>
            )}
            <button className="btn ghost" disabled={saving} onClick={requestClose}>
              {t('common.cancel')}
            </button>
            <button className="btn primary" disabled={saving} onClick={() => void save()}>
              {saving ? t('common.loading') : t('board.save')}
            </button>
          </div>
        </div>
      </div>
      {confirmClose && <KanbanConfirm message={t('board.unsavedConfirm')} onConfirm={onClose} onClose={() => setConfirmClose(false)} />}
      {confirmDelete && card && (
        <KanbanConfirm
          danger
          message={t('board.deleteConfirm', { title: card.displayTitle || t('board.unnamed') })}
          onConfirm={() => removeCard()}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </>
  )
}
