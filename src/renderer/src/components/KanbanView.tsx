import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Settings, SquareKanban } from 'lucide-react'
import type { BoardCard, Bot, CardActionResult, CardStatus } from '@shared/types'
import { api, onCardsChanged, onThreadsChanged } from '../api'
import ResidentAvatar from './ResidentAvatar'
import KanbanCardEditor from './KanbanCardEditor'
import KanbanSettingsPage from './KanbanSettingsPage'
import { useTranslation } from '../i18n'

// 看板(2026-11-19 需求 - 看板:卡片与任务会话联动):全岛一块四列板(待办/进行中/待审阅/已完成),
// 卡片=未开跑的任务会话预约+进度投影——四列归属由主进程读时推导随 cardsList 下发,本组件零推导;
// 状态刷新走无载荷广播重拉(onCardsChanged/onThreadsChanged,同 PostView 口径)。
// 第二批:看板/列表双视图+点列排序(偏好 meta KV 持久)+齿轮设置(收尾提示词模板+只读诊断)。
// 执行/完成复用任务会话链路:点「执行」主进程建线程+投正文,进度自动流转;不支持拖拽(产品原则)。
// 点卡走查拍板(2026-11-19):待办卡弹编辑器(未执行才有得编辑);进行中/待审阅直接进会话;
// 已完成卡默认折成一行,点哪张展开哪张(整列折叠开关与 doneCollapsed 偏好一并废除)。

/** 当天 HH:mm、跨天 M/D HH:mm(口径同 PostView.formatTime) */
function formatTime(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return sameDay ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

type SortKey = 'seq' | 'title' | 'status' | 'lastRun' | 'created'
const statusRank: Record<CardStatus, number> = {
  todo: 0,
  running: 1,
  review: 2,
  done: 3
}

export default function KanbanView({ bots, onOpenTask }: { bots: Bot[]; onOpenTask: (threadId: string) => void }) {
  const { t } = useTranslation()
  const [cards, setCards] = useState<BoardCard[]>([])
  const [loaded, setLoaded] = useState(false)
  const [viewMode, setViewMode] = useState<'board' | 'list'>('board')
  // 已完成卡逐张展开(2026-11-19 走查):默认全折叠,点哪张展开哪张,互不干扰
  const [expandedDone, setExpandedDone] = useState<Set<string>>(new Set())
  // null=关闭;{card:null}=新建;{card}=编辑
  const [editor, setEditor] = useState<{ card: BoardCard | null } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [sortKey, setSortKey] = useState<SortKey>('seq')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  // 完成时的轻提示(需求 §13-3,不弹窗):几秒自消
  const [hint, setHint] = useState<string | null>(null)
  // 动作进行中的卡片 id(按钮防连点;执行链后半段在主进程后台推进,不占这个位)
  const [busyId, setBusyId] = useState<string | null>(null)

  useEffect(() => {
    if (!hint) return
    const id = setTimeout(() => setHint(null), 5000)
    return () => clearTimeout(id)
  }, [hint])

  // 刷新序号与挂载守卫:防 onCardsChanged+onThreadsChanged 连发时旧响应覆盖新快照,及卸载后 setState
  const refreshSeq = useRef(0)
  const mounted = useRef(true)

  const refresh = (): void => {
    const seq = ++refreshSeq.current
    api
      .cardsList()
      .then((list) => {
        if (!mounted.current || seq !== refreshSeq.current) return
        setCards(list)
        setLoaded(true)
      })
      .catch(console.error)
  }

  useEffect(() => {
    mounted.current = true
    refresh()
    // ThreadsChanged 一起订:线程标题自动生成/结束状态影响卡片摘要展示
    const offs = [onCardsChanged(refresh), onThreadsChanged(refresh)]
    return () => {
      mounted.current = false
      offs.forEach((off) => off())
    }
  }, [])

  // 偏好(meta KV):视图模式随用随存(已完成不再整列折叠,改为逐张展开,旧 doneCollapsed 偏好作废)
  useEffect(() => {
    api
      .cardsPrefsGet()
      .then((p) => {
        setViewMode(p.viewMode)
      })
      .catch(console.error)
  }, [])

  const byCol = useMemo(
    () => ({
      todo: cards.filter((c) => c.status === 'todo'),
      running: cards.filter((c) => c.status === 'running'),
      review: cards.filter((c) => c.status === 'review'),
      done: cards.filter((c) => c.status === 'done')
    }),
    [cards]
  )

  const sorted = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1
    return [...cards].sort((a, b) => {
      let r: number
      if (sortKey === 'seq') r = a.seq - b.seq
      else if (sortKey === 'title') r = (a.displayTitle || a.body).localeCompare(b.displayTitle || b.body)
      else if (sortKey === 'status') r = statusRank[a.status] - statusRank[b.status]
      else if (sortKey === 'lastRun') r = (a.lastRunStartedAt ?? '').localeCompare(b.lastRunStartedAt ?? '')
      else r = a.createdAt.localeCompare(b.createdAt)
      return r * dir
    })
  }, [cards, sortKey, sortDir])

  const botOf = (id: string | null): Bot | null => (id ? (bots.find((b) => b.id === id) ?? null) : null)

  /** 卡片动作统一出口:防连点 + ok=false 人话提示;返回动作是否成功(完成后的轻提示要看它) */
  async function act(id: string, fn: () => Promise<CardActionResult>): Promise<boolean> {
    if (busyId) return false
    setBusyId(id)
    try {
      const r = await fn()
      if (!r.ok) {
        window.alert(r.message)
        return false
      }
      return true
    } catch (err) {
      window.alert(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setBusyId(null)
    }
  }

  /** 完成(两段式/直接):成功且有会话时给一条轻提示——会话治理出口在岛主手里(需求 §13-3) */
  async function doneCard(card: BoardCard): Promise<void> {
    const ok = await act(card.id, () => api.cardDone(card.id))
    if (ok && card.threadId) setHint(t('board.doneHint'))
  }

  /** 已完成卡展开/收起(手风琴单张,互不干扰) */
  function toggleDoneCard(id: string): void {
    setExpandedDone((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function switchView(mode: 'board' | 'list'): void {
    setViewMode(mode)
    void api.cardsPrefsSet({ viewMode: mode }).catch(console.error)
  }

  function renderBadges(card: BoardCard): ReactNode {
    // 角标互斥链:未指派(待办)/ 准备中 > 收尾中;「进行中」三点动画已移到动作排置灰按钮(2026-12-01 走查);
    // 「等你拍板」与「未成」在链外叠加(需求 §6.4)
    const items: {
      key: string
      label: string
      cls?: string
    }[] = []
    if (card.status === 'todo' && !card.botId) items.push({ key: 'unassigned', label: t('board.unassigned') })
    if (card.preparing) items.push({ key: 'preparing', label: t('board.badgePreparing') })
    else if (card.finishing) items.push({ key: 'finishing', label: t('board.badgeFinishing') })
    if (card.awaiting)
      items.push({
        key: 'awaiting',
        label: t('board.badgeAwaiting'),
        cls: 'warn'
      })
    if (card.error)
      items.push({
        key: 'failed',
        label: t('board.badgeFailed'),
        cls: 'danger'
      })
    if (items.length === 0) return null
    return (
      <div className="kanban-badges">
        {items.map((it) => (
          <span key={it.key} className={`kanban-badge${it.cls ? ` ${it.cls}` : ''}`}>
            {it.label}
          </span>
        ))}
      </div>
    )
  }

  /** 状态行内动作簇(看板卡与列表行共用,2026-12-01 走查统一):四列一律两枚等宽——
   *  左=入口(待办=编辑待办;其余三列=打开会话,会话归档后不给),右=各列专属动作
   *  (执行 / 置灰「进行中」动画 / 实心「完成」 / 撤销完成)。点卡片本体一律无动作 */
  function renderActions(card: BoardCard): ReactNode {
    const busy = busyId === card.id
    const openSession =
      card.threadId && !card.threadArchived ? (
        <button
          type="button"
          className="btn sm ghost"
          onClick={() => card.threadId && onOpenTask(card.threadId)}
        >
          {t('board.openSession')}
        </button>
      ) : null
    return (
      <>
        {card.status === 'todo' && (
          <>
            <button type="button" className="btn sm ghost" onClick={() => setEditor({ card })}>
              {t('board.editTodo')}
            </button>
            <button
              type="button"
              className="btn sm ghost"
              disabled={busy || !card.botId}
              title={!card.botId ? t('board.unassigned') : ''}
              onClick={() => void act(card.id, () => api.cardRun(card.id))}
            >
              {t('board.run')}
            </button>
          </>
        )}
        {card.status === 'running' && (
          <>
            {openSession}
            {/* 「进行中」从胶囊角标移来:置灰按钮承接种子动画,与左侧等宽,纯展示不可点 */}
            <button type="button" className="btn sm ghost" disabled aria-label={t('board.colRunning')}>
              {t('board.colRunning')}
              <span className="thinking-dots" aria-hidden>
                <i />
                <i />
                <i />
              </span>
            </button>
          </>
        )}
        {card.status === 'review' && (
          <>
            {openSession}
            <button type="button" className="btn sm primary" disabled={busy} onClick={() => void doneCard(card)}>
              {t('board.done')}
            </button>
          </>
        )}
        {card.status === 'done' && (
          <>
            {openSession}
            <button
              type="button"
              className="btn sm ghost"
              disabled={busy}
              onClick={() =>
                void act(card.id, async () => {
                  await api.cardUndone(card.id)
                  return { ok: true, message: '' }
                })
              }
            >
              {t('board.undone')}
            </button>
          </>
        )}
      </>
    )
  }

  function renderCard(card: BoardCard, doneExpanded = false): ReactNode {
    const bot = botOf(card.botId)
    return (
      <div key={card.id} className="kanban-card">
        <div className="kanban-card-top">
          <span className="kanban-seq">{t('board.cardSeq', { seq: card.seq })}</span>
          {bot ? (
            <span className="kanban-assignee">
              <ResidentAvatar appearance={bot.appearance} fallbackName={bot.name} fallbackColor={bot.color} size="small" />
              {bot.name}
            </span>
          ) : (
            <span className="kanban-assignee none">{t('board.unassigned')}</span>
          )}
        </div>
        <div className="kanban-card-title-row">
          <div className="kanban-card-title">{card.displayTitle || t('board.unnamed')}</div>
          {/* 已完成展开态:标题右侧收起钮(点卡本体无动作,2026-12-01 走查统一) */}
          {doneExpanded && (
            <button
              type="button"
              className="kanban-done-toggle"
              aria-label={t('board.collapseCard')}
              title={t('board.collapseCard')}
              onClick={() => toggleDoneCard(card.id)}
            >
              <ChevronDown size={13} />
            </button>
          )}
        </div>
        {card.body && <p className="kanban-card-body">{card.body}</p>}
        {renderBadges(card)}
        {card.error && <p className="kanban-card-error">{card.error}</p>}
        {card.threadId && card.threadArchived && <p className="kanban-card-note">{t('board.sessionEnded')}</p>}
        <div className="kanban-card-actions">{renderActions(card)}</div>
      </div>
    )
  }

  /** 已完成卡:默认折成一行「展开图标+标题+完成时间」,点图标展开完整卡,展开态标题右侧收起;
   *  点行/卡本体无动作(2026-12-01 走查统一);展开互不干扰 */
  function renderDoneCard(card: BoardCard): ReactNode {
    if (!expandedDone.has(card.id)) {
      return (
        <div key={card.id} className="kanban-done-row" title={card.displayTitle || t('board.unnamed')}>
          <button
            type="button"
            className="kanban-done-toggle"
            aria-label={t('board.expandCard')}
            title={t('board.expandCard')}
            onClick={() => toggleDoneCard(card.id)}
          >
            <ChevronRight size={13} />
          </button>
          <span className="kanban-done-row-title">{card.displayTitle || t('board.unnamed')}</span>
          <span className="kanban-done-row-time">{formatTime(card.doneAt)}</span>
        </div>
      )
    }
    return renderCard(card, true)
  }

  function renderColumn(
    key: 'todo' | 'running' | 'review',
    title: string,
    list: BoardCard[],
    emptyText: string,
    footer?: ReactNode
  ): ReactNode {
    return (
      <section className="kanban-col" key={key}>
        <div className="kanban-col-title">
          <span>{title}</span>
          <span>{list.length}</span>
        </div>
        <div className="kanban-cards">
          {/* 空列虚线框引导(2026-12-01 走查,四列均有各自引导文案) */}
          {list.length === 0 && <div className="kanban-col-empty">{emptyText}</div>}
          {list.map((c) => renderCard(c))}
          {footer}
        </div>
      </section>
    )
  }

  function renderListHead(key: SortKey, label: string): ReactNode {
    const active = sortKey === key
    return (
      // 排序按钮必须包在 th 里:裸 button 挂 tr 会被表格布局塞进匿名单元格,
      // 匿名单元格吃不到 .kanban-list th 的 border-bottom,表头底线就断
      <th>
        <button
          type="button"
          className={`kanban-th${active ? ' on' : ''}`}
          onClick={() => {
            if (active) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
            else {
              setSortKey(key)
              setSortDir('asc')
            }
          }}
        >
          {label}
          {active && (sortDir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
        </button>
      </th>
    )
  }

  const statusLabel = (s: CardStatus): string =>
    s === 'todo' ? t('board.colTodo') : s === 'running' ? t('board.colRunning') : s === 'review' ? t('board.colReview') : t('board.colDone')

  function renderRow(card: BoardCard): ReactNode {
    const bot = botOf(card.botId)
    return (
      <tr key={card.id} className="kanban-row">
        <td className="kanban-seq">{t('board.cardSeq', { seq: card.seq })}</td>
        <td className="kanban-cell-title">
          {card.displayTitle || t('board.unnamed')}
          {card.error && <span className="kanban-badge danger">{t('board.badgeFailed')}</span>}
          {card.awaiting && <span className="kanban-badge warn">{t('board.badgeAwaiting')}</span>}
          {card.threadArchived && <span className="kanban-card-note"> {t('board.sessionEnded')}</span>}
        </td>
        <td>
          {bot ? (
            <span className="kanban-assignee">
              <ResidentAvatar appearance={bot.appearance} fallbackName={bot.name} fallbackColor={bot.color} size="small" />
              {bot.name}
            </span>
          ) : (
            <span className="kanban-assignee none">{t('board.unassigned')}</span>
          )}
        </td>
        <td>{statusLabel(card.status)}</td>
        <td>{formatTime(card.lastRunStartedAt)}</td>
        <td>{formatTime(card.createdAt)}</td>
        <td className="kanban-row-actions">
          <div className="kanban-row-actions-inner">{renderActions(card)}</div>
        </td>
      </tr>
    )
  }

  // 设置为二级页面(2026-11-19 走查拍板):整页替换板面/列表,左上返回、右上保存
  if (settingsOpen) return <KanbanSettingsPage onBack={() => setSettingsOpen(false)} />

  return (
    <div className="kanban-view">
      <div className="kanban-head">
        <h1>{t('board.title')}</h1>
        <span className="kanban-count">{cards.length}</span>
        <span className="kanban-spacer" />
        <div className="kanban-view-toggle">
          <button type="button" className={viewMode === 'board' ? 'on' : ''} onClick={() => switchView('board')}>
            {t('board.tabBoard')}
          </button>
          <button type="button" className={viewMode === 'list' ? 'on' : ''} onClick={() => switchView('list')}>
            {t('board.tabList')}
          </button>
        </div>
        <button type="button" className="btn sm primary" onClick={() => setEditor({ card: null })}>
          {t('board.newCard')}
        </button>
        <button type="button" className="icon-btn sm" title={t('board.settings')} onClick={() => setSettingsOpen(true)}>
          <Settings size={15} />
        </button>
      </div>
      {hint && <div className="kanban-hint">{hint}</div>}

      {loaded && cards.length === 0 ? (
        <div className="kanban-empty">
          <SquareKanban size={32} />
          <p>{t('board.empty')}</p>
          <p className="sub">{t('board.emptyHint')}</p>
        </div>
      ) : viewMode === 'board' ? (
        <div className="kanban-board">
          {renderColumn('todo', t('board.colTodo'), byCol.todo, t('board.emptyTodo'), (
            /* 列底常驻新建(2026-12-01 走查):永远贴在最后一张卡下方,仅待办列 */
            <button type="button" className="kanban-col-add" onClick={() => setEditor({ card: null })}>
              + {t('board.newCard')}
            </button>
          ))}
          {renderColumn('running', t('board.colRunning'), byCol.running, t('board.emptyRunning'))}
          {renderColumn('review', t('board.colReview'), byCol.review, t('board.emptyReview'))}
          <section className="kanban-col">
            {/* 已完成列头与其他三列同款(左标题右数量);卡默认折成一行,点哪张展开哪张(2026-11-19 走查) */}
            <div className="kanban-col-title">
              <span>{t('board.colDone')}</span>
              <span>{byCol.done.length}</span>
            </div>
            <div className="kanban-cards">
              {byCol.done.length === 0 && <div className="kanban-col-empty">{t('board.emptyDone')}</div>}
              {byCol.done.map(renderDoneCard)}
            </div>
          </section>
        </div>
      ) : (
        <div className="kanban-list-wrap">
          <table className="kanban-list">
            <thead>
              <tr>
                {renderListHead('seq', t('board.listSeq'))}
                {renderListHead('title', t('board.listTitle'))}
                <th className="kanban-th-plain">{t('board.listResident')}</th>
                {renderListHead('status', t('board.listStatus'))}
                {renderListHead('lastRun', t('board.listLastRun'))}
                {renderListHead('created', t('board.listCreated'))}
                <th className="kanban-th-blank" />
              </tr>
            </thead>
            <tbody>{sorted.map(renderRow)}</tbody>
          </table>
        </div>
      )}

      {editor && (
        <KanbanCardEditor
          bots={bots}
          card={editor.card}
          onClose={() => setEditor(null)}
          onSaved={() => {
            setEditor(null)
            refresh()
          }}
        />
      )}
    </div>
  )
}
