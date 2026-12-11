// 看板卡片(2026-11-19 需求 - 看板:卡片与任务会话联动):CRUD + 执行链 + 回合落定推进 + 启动清理。
// 核心立场:卡片不是第三套任务执行系统——执行体永远是任务会话。「执行」= 建线程(首次)+
// 手改线程标题钉住(手动改名口径永不覆盖,恰好抢在首轮自动起名之前)+ 可选绑定工作目录 +
// 卡片正文作为首条消息开跑;四列归属读时推导(kanban-core statusOf),不落库。
// 回合落定经 chat.ts 的注册制监听回调进本模块(setThreadSettleListener,防 chat↔kanban
// 循环依赖——本模块要用 sendTaskThreadMessage/activeTurnKinds,反向 import 会成环);
// 回调自身全兜异常:看板故障不许影响回合本身(需求 §13-1)。
import { BrowserWindow, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { EV } from '@shared/ipc-channels'
import type { BoardCard, CardActionResult, CardInput, CardsPrefs } from '@shared/types'
import { getDb, metaGet, metaSet, nowIso } from './store'
import { getBot } from './bots'
import { getOrCreateTaskSession, insertMessage } from './sessions'
import { createTaskThread, getTaskThread, renameTaskThread, setThreadCloseListener, setThreadRenameListener } from './task-threads'
import { bindTaskWorkdir, type BindOptions } from './task-workdir'
import { activeTurnKinds, sendTaskThreadMessage, setThreadSettleListener, setThreadStartListener } from './chat'
import { pendingApprovalsByThread } from './approval'
import { uiStr } from './ui-strings'
import { bodyFirstLine, displayTitleOf, statusOf, type CardRow } from './kanban-core'

function broadcastCards(): void {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(EV.CardsChanged)
}

function rowOf(id: string): CardRow | null {
  return (getDb().prepare('SELECT * FROM cards WHERE id = ?').get(id) as CardRow | undefined) ?? null
}

/** 短号分配:结合 meta 持久计数器与表内最大值取 max+1,删掉最新卡后也不会复用旧编号 */
function nextSeq(): number {
  const row = getDb().prepare('SELECT MAX(seq) AS m FROM cards').get() as { m: number | null }
  const stored = metaGet<number>('kanban.lastSeq')
  const next = Math.max(row.m ?? 0, typeof stored === 'number' && Number.isFinite(stored) ? stored : 0) + 1
  metaSet('kanban.lastSeq', next)
  return next
}

interface ThreadSummary {
  title: string
  status: string
  workdirPath: string | null
}

interface BoardCardContext {
  activeKeys: ReturnType<typeof activeTurnKinds>
  pending: ReturnType<typeof pendingApprovalsByThread>
  threads: Map<string, ThreadSummary>
}

/** 批量查线程摘要(供 listCards 消除 N+1 单行查询) */
function threadSummaryMap(threadIds: string[]): Map<string, ThreadSummary> {
  const map = new Map<string, ThreadSummary>()
  if (threadIds.length === 0) return map
  const placeholders = threadIds.map(() => '?').join(',')
  const rows = getDb()
    .prepare(`SELECT id, title, status, workdir_path FROM task_threads WHERE id IN (${placeholders})`)
    .all(...threadIds) as { id: string; title: string; status: string; workdir_path: string | null }[]
  for (const r of rows) map.set(r.id, { title: r.title, status: r.status, workdirPath: r.workdir_path ?? null })
  return map
}

/** 读时聚合:持久行 + 内存快照(回合注册表/挂起审批)+ 线程摘要 → BoardCard */
function toBoardCard(row: CardRow, ctx: BoardCardContext): BoardCard {
  const thread = row.thread_id ? (ctx.threads.get(row.thread_id) ?? null) : null
  const threadActive = !!row.thread_id && ctx.activeKeys.has(`task:${row.thread_id}`)
  const pendingCount = row.thread_id ? (ctx.pending.get(row.thread_id) ?? 0) : 0
  return {
    id: row.id,
    seq: row.seq,
    title: row.title,
    displayTitle: displayTitleOf(row.title, row.body, thread?.title),
    body: row.body,
    botId: row.bot_id,
    threadId: row.thread_id,
    workdirPath: thread?.workdirPath ?? row.workdir_path,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastRunStartedAt: row.last_run_started_at,
    lastRunEndedAt: row.last_run_ended_at,
    doneAt: row.done_at,
    error: row.error,
    status: statusOf(row, { threadActive, pendingApprovals: pendingCount }),
    preparing: !!row.thread_id && !row.last_run_started_at && !row.done_at && !row.error,
    finishing: !!row.finishing_since && !row.done_at,
    awaiting: pendingCount > 0 && !row.done_at,
    threadTitle: thread?.title ? thread.title : null,
    threadArchived: thread ? thread.status !== 'open' : false
  }
}

function boardCardOf(id: string): BoardCard {
  const row = rowOf(id)
  if (!row) throw new Error(uiStr('boardCardNotFound'))
  const thread = row.thread_id ? getTaskThread(row.thread_id) : null
  const threads = new Map<string, ThreadSummary>()
  if (row.thread_id && thread) {
    threads.set(row.thread_id, { title: thread.title, status: thread.status, workdirPath: thread.workdirPath })
  }
  return toBoardCard(row, {
    activeKeys: activeTurnKinds(),
    pending: pendingApprovalsByThread(),
    threads
  })
}

// ---- CRUD ----

export function listCards(): BoardCard[] {
  const rows = getDb().prepare('SELECT * FROM cards ORDER BY seq DESC').all() as CardRow[]
  const threadIds = [...new Set(rows.map((r) => r.thread_id).filter((id): id is string => !!id))]
  const ctx: BoardCardContext = {
    activeKeys: activeTurnKinds(),
    pending: pendingApprovalsByThread(),
    threads: threadSummaryMap(threadIds)
  }
  return rows.map((row) => toBoardCard(row, ctx))
}

export function createCard(input: CardInput): BoardCard {
  const now = nowIso()
  const id = randomUUID()
  getDb()
    .prepare(
      `INSERT INTO cards (id, seq, title, body, bot_id, thread_id, workdir_path, created_at, updated_at,
        last_run_started_at, last_run_ended_at, finishing_since, done_at, error)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, NULL, NULL, NULL, NULL)`
    )
    .run(id, nextSeq(), input.title.trim(), input.body, input.botId, input.workdirPath, now, now)
  broadcastCards()
  return boardCardOf(id)
}

export function updateCard(id: string, input: CardInput): BoardCard {
  const row = rowOf(id)
  if (!row) throw new Error(uiStr('boardCardNotFound'))
  // 护栏(需求 §6.2):执行过的卡禁改正文与工作目录——历史首条消息是正文快照,
  // 绑定是线程资产;标题与指派不受限。换目录走会话头部 chip 既有出口(换绑开新代次)
  if (row.thread_id && (input.body !== row.body || input.workdirPath !== row.workdir_path)) {
    throw new Error(uiStr('boardCardLockedEdit'))
  }
  if (input.botId && !getBot(input.botId)) throw new Error(uiStr('boardBotNotFound'))
  const nextTitle = input.title.trim()
  getDb()
    .prepare('UPDATE cards SET title = ?, body = ?, bot_id = ?, workdir_path = ?, updated_at = ? WHERE id = ?')
    .run(nextTitle, input.body, input.botId, input.workdirPath, nowIso(), id)
  // 已关联线程的卡片改名时同步线程标题(onThreadRenamed 查值相等短路,无循环)
  if (row.thread_id && nextTitle !== row.title) {
    const thread = getTaskThread(row.thread_id)
    if (thread && thread.title !== nextTitle) renameTaskThread(row.thread_id, nextTitle)
  }
  broadcastCards()
  return boardCardOf(id)
}

/** 删卡只删卡(P7):任务会话与聊天记录一律保留,不级联 */
export function deleteCard(id: string): void {
  getDb().prepare('DELETE FROM cards WHERE id = ?').run(id)
  broadcastCards()
}

// ---- 执行链 ----

/** 执行链进行中守卫(防连点/链内重入):链路终态(含失败)必清 */
const runChains = new Set<string>()

/**
 * 执行/再执行:同步段(校验/建线程/钉标题)当场完成并返回;绑定授权(无超时,岛主慢慢看)
 * 与投递正文在后台链推进,进度经 EV.CardsChanged 通知。workdir 卡的绑定授权卡落线程会话,
 * 返回 threadId 供渲染端引导岛主进会话拍板。
 */
export function runCard(id: string, sender?: WebContents, bindOpts?: BindOptions): CardActionResult {
  const row = rowOf(id)
  if (!row) return { ok: false, message: uiStr('boardCardNotFound') }
  if (row.done_at) return { ok: false, message: uiStr('boardCardDoneCannotRun') }
  if (runChains.has(id)) return { ok: false, message: uiStr('boardCardStarting') }
  if (!row.bot_id || !getBot(row.bot_id)) return { ok: false, message: uiStr('boardCardNeedAssignee') }
  let threadId = row.thread_id
  if (!threadId) {
    // 首次执行:建线程 + 手改标题钉住(手动改名永不覆盖,恰好抢在首轮自动起名之前;需求 §6.3)
    const thread = createTaskThread(row.bot_id)
    renameTaskThread(
      thread.id,
      displayTitleOf(row.title, row.body) || bodyFirstLine(row.body) || uiStr('boardCardDefaultThreadTitle')
    )
    getDb().prepare('UPDATE cards SET thread_id = ?, updated_at = ? WHERE id = ?').run(thread.id, nowIso(), id)
    threadId = thread.id
    broadcastCards()
  } else {
    const thread = getTaskThread(threadId)
    if (!thread || thread.status !== 'open') {
      return { ok: false, message: uiStr('boardCardThreadClosed') }
    }
    if (activeTurnKinds().has(`task:${threadId}`)) {
      return { ok: false, message: uiStr('boardCardTurnRunning') }
    }
  }
  runChains.add(id)
  void runChain(id, threadId, sender ?? activeSender(), bindOpts)
  return { ok: true, message: '', threadId }
}

/** 哑 sender:绑定等待期间窗口可能重载销毁——消息照落库、回合照跑,只是没有实时流事件 */
const DUMMY_SENDER = { send: () => undefined } as unknown as WebContents

/** 无显式 sender(如居民工具 open_task 立即启动)时取活跃窗口的 webContents,否则回退哑 sender */
function activeSender(): WebContents {
  for (const win of BrowserWindow.getAllWindows()) {
    const wc = win.webContents
    try {
      if (!wc.isDestroyed()) return wc
    } catch {
      // 测试窗口桩可能未实现 isDestroyed
      return wc
    }
  }
  return DUMMY_SENDER
}

function safeSender(sender: WebContents): WebContents {
  try {
    return sender.isDestroyed() ? DUMMY_SENDER : sender
  } catch {
    return DUMMY_SENDER
  }
}

function failCard(id: string, message: string): void {
  getDb().prepare('UPDATE cards SET error = ?, updated_at = ? WHERE id = ?').run(message, nowIso(), id)
  broadcastCards()
}

/**
 * 后台链:可选绑定(绑定授权卡等待,M8 期间挡回合)→ 投正文开跑。
 * 任何一步失败:线程里落一条可见回执(同 TaskThreadCreate 口径)+ 卡片标「未成」回待过目。
 */
async function runChain(id: string, threadId: string, sender: WebContents, bindOpts?: BindOptions): Promise<void> {
  try {
    const row = rowOf(id)
    if (!row) return
    const bot = row.bot_id ? getBot(row.bot_id) : null
    if (!bot) {
      failCard(id, uiStr('boardBotNotFound'))
      return
    }
    if (row.workdir_path && !getTaskThread(threadId)?.workdirPath) {
      const outcome = await bindTaskWorkdir(bot, threadId, row.workdir_path, { forceDirect: false, ...bindOpts })
      if (!outcome.ok) {
        const session = getOrCreateTaskSession(bot.id, threadId)
        insertMessage(
          session.id,
          'assistant',
          '',
          uiStr('boardCardWorkdirNote', { reason: outcome.message }),
          false,
          'note'
        )
        failCard(id, uiStr('boardCardWorkdirFailed', { reason: outcome.message }))
        return
      }
      // 绑定授权等待期间若卡已被删,不再幽灵启动回合
      if (!rowOf(id)) return
    }
    getDb()
      .prepare('UPDATE cards SET last_run_started_at = ?, error = NULL, updated_at = ? WHERE id = ?')
      .run(nowIso(), nowIso(), id)
    broadcastCards()
    await sendTaskThreadMessage(threadId, row.body, safeSender(sender))
  } catch (err) {
    failCard(id, err instanceof Error ? err.message : String(err))
  } finally {
    runChains.delete(id)
  }
}

// ---- 完成 / 撤销 ----

/**
 * 「完成之后」要发的收尾消息(纯函数,卡档位判定与参数拼装,测试直测):
 * null=直接完成。none 恒 null;prompt=自定义或默认文案;smart=工作树线程(wtBranch/wtPath/
 * workdirPath 齐)拼 dsh mergePrompt 群岛化的合并收尾指令,否则 null。
 */
export function finishMessageOf(
  row: Pick<CardRow, 'title' | 'body'>,
  thread: { status: string; title?: string; wtBranch: string | null; wtPath: string | null; workdirPath: string | null; wtBase: string | null; wtBaseCommit: string | null } | null,
  prefs: CardsPrefs & { finishPromptDefault: string }
): string | null {
  if (!thread || thread.status !== 'open') return null
  if (prefs.finishMode === 'prompt') return prefs.finishPrompt ?? prefs.finishPromptDefault
  if (prefs.finishMode === 'smart' && thread.wtBranch && thread.wtPath && thread.workdirPath) {
    return uiStr('boardFinishSmartPrompt', {
      title: displayTitleOf(row.title, row.body, thread.title) || uiStr('boardCardUntitled'),
      repoRoot: thread.workdirPath,
      branch: thread.wtBranch,
      worktree: thread.wtPath,
      base: thread.wtBase ?? '',
      baseCommit: (thread.wtBaseCommit ?? '').slice(0, 12)
    })
  }
  return null
}

// ---- 偏好与设置(2026-11-19 第二批,meta KV;键集中在 kanban.* 命名空间)----

/** 读偏好;finishMode 缺省时按旧版 finishPrompt 推断(''→none/自定义→prompt/未设置→smart 新默认) */
export function cardsPrefsGet(): CardsPrefs & { finishPromptDefault: string } {
  const mode = metaGet<'none' | 'prompt' | 'smart'>('kanban.finishMode')
  const legacyPrompt = metaGet<string>('kanban.finishPrompt')
  return {
    viewMode: metaGet<'board' | 'list'>('kanban.viewMode') === 'list' ? 'list' : 'board',
    doneCollapsed: metaGet<boolean>('kanban.doneCollapsed') !== false,
    finishMode:
      mode === 'none' || mode === 'prompt' || mode === 'smart'
        ? mode
        : legacyPrompt === ''
          ? 'none'
          : legacyPrompt !== null
            ? 'prompt'
            : 'smart',
    // 旧版空串=关闭两段式,已由 finishMode 承接;存储层纯空白同样归一为 null=默认,防发空消息
    finishPrompt: legacyPrompt === null || legacyPrompt.trim() === '' ? null : legacyPrompt,
    finishPromptDefault: uiStr('boardFinishPromptDefault')
  }
}

/** 改偏好(部分补丁,只动给到的键);finishPrompt 传 null/纯空白=恢复默认(存 null 与未设置同读) */
export function cardsPrefsSet(patch: Partial<CardsPrefs>): CardsPrefs {
  if (patch.viewMode === 'board' || patch.viewMode === 'list') metaSet('kanban.viewMode', patch.viewMode)
  if (typeof patch.doneCollapsed === 'boolean') metaSet('kanban.doneCollapsed', patch.doneCollapsed)
  if (patch.finishMode === 'none' || patch.finishMode === 'prompt' || patch.finishMode === 'smart') {
    metaSet('kanban.finishMode', patch.finishMode)
  }
  if (patch.finishPrompt !== undefined) {
    const normalized = patch.finishPrompt === null || patch.finishPrompt.trim() === '' ? null : patch.finishPrompt
    metaSet('kanban.finishPrompt', normalized)
  }
  const fresh = cardsPrefsGet()
  return { viewMode: fresh.viewMode, doneCollapsed: fresh.doneCollapsed, finishMode: fresh.finishMode, finishPrompt: fresh.finishPrompt }
}

export async function cardDone(id: string, sender: WebContents): Promise<CardActionResult> {
  const row = rowOf(id)
  if (!row) return { ok: false, message: uiStr('boardCardNotFound') }
  if (row.done_at) return { ok: false, message: uiStr('boardCardAlreadyDone') }
  if (runChains.has(id)) return { ok: false, message: uiStr('boardCardStarting') }
  if (row.finishing_since) return { ok: false, message: uiStr('boardCardAlreadyFinishing') }
  const thread = row.thread_id ? getTaskThread(row.thread_id) : null
  // 「完成之后」三档(走查拍板 2026-11-19,对齐 dsh),判定与拼装收口在 finishMessageOf;
  // 无线程/线程已结束/拼不出消息:一律直接完成
  const message = finishMessageOf(row, thread, cardsPrefsGet())
  if (!thread || !message) {
    directDone(id)
    return { ok: true, message: '' }
  }
  if (activeTurnKinds().has(`task:${row.thread_id}`)) {
    return { ok: false, message: uiStr('boardCardWaitTurnToFinish') }
  }
  const bot = getBot(thread.botId)
  if (!bot) {
    directDone(id)
    return { ok: true, message: '' }
  }
  getDb().prepare('UPDATE cards SET finishing_since = ?, updated_at = ? WHERE id = ?').run(nowIso(), nowIso(), id)
  broadcastCards()
  try {
    await sendTaskThreadMessage(thread.id, message, safeSender(sender))
  } catch (err) {
    // 收尾没发出去(任务结束握手中等):回到待过目,不吊在「收尾中」
    const text = err instanceof Error ? err.message : String(err)
    getDb()
      .prepare('UPDATE cards SET finishing_since = NULL, error = ?, updated_at = ? WHERE id = ?')
      .run(text, nowIso(), id)
    broadcastCards()
    return { ok: false, message: text }
  }
  return { ok: true, message: '' }
}

function directDone(id: string): void {
  getDb()
    .prepare('UPDATE cards SET done_at = ?, finishing_since = NULL, updated_at = ? WHERE id = ?')
    .run(nowIso(), nowIso(), id)
  broadcastCards()
}

/** 撤销完成:卡回「待审阅」;线程一律不动(不归档不清工作树,需求 P6) */
export function undoneCard(id: string): BoardCard {
  const row = rowOf(id)
  if (!row) throw new Error(uiStr('boardCardNotFound'))
  getDb().prepare('UPDATE cards SET done_at = NULL, updated_at = ? WHERE id = ?').run(nowIso(), id)
  broadcastCards()
  return boardCardOf(id)
}

// ---- 线程生命周期联动回调(chat.ts / task-threads.ts 注册回调) ----

/**
 * 线程回合开始时同步看板(2026-12-11 双向联动):
 * - 无关联卡(对话页「新建任务」首次发消息):懒建一张卡并立进「进行中」,避免误点空壳污染看板;
 * - 有关联卡(追问 / 已完成卡在会话里继续说话):清 done_at 自动重开、刷新 last_run_started_at 切回进行中
 *   (保留 finishing_since 不动,cardDone 发收尾提示词也会走这里)。
 * 全兜异常——看板故障不许影响回合本身。
 */
function onThreadTurnStarted(threadId: string, userText: string): void {
  try {
    const now = nowIso()
    const row = getDb().prepare('SELECT * FROM cards WHERE thread_id = ?').get(threadId) as CardRow | undefined
    if (!row) {
      const thread = getTaskThread(threadId)
      if (!thread) return
      const id = randomUUID()
      getDb()
        .prepare(
          `INSERT INTO cards (id, seq, title, body, bot_id, thread_id, workdir_path, created_at, updated_at,
            last_run_started_at, last_run_ended_at, finishing_since, done_at, error)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)`
        )
        .run(id, nextSeq(), thread.title, userText, thread.botId, thread.id, thread.workdirPath, now, now, now)
      broadcastCards()
      return
    }
    getDb()
      .prepare(
        'UPDATE cards SET done_at = NULL, last_run_started_at = ?, error = NULL, updated_at = ? WHERE id = ?'
      )
      .run(now, now, row.id)
    broadcastCards()
  } catch (err) {
    console.error('[kanban] 回合开始同步失败:', err)
  }
}

/**
 * 线程回合收口(全路径必经的 finally)时推进卡片:落 last_run_ended_at、清/标 error、
 * 两段式完成在收尾回合正常结束时落 done(被停/失败不落,finishing 清空回待过目,需求 §6.5)。
 * 全兜异常——看板故障不许影响回合本身。
 */
function onThreadTurnSettled(threadId: string, ok: boolean): void {
  try {
    const row = getDb().prepare('SELECT * FROM cards WHERE thread_id = ?').get(threadId) as CardRow | undefined
    if (!row) return
    if (ok && row.finishing_since && !row.done_at) {
      getDb()
        .prepare(
          'UPDATE cards SET done_at = ?, finishing_since = NULL, last_run_ended_at = ?, error = NULL, updated_at = ? WHERE id = ?'
        )
        .run(nowIso(), nowIso(), nowIso(), row.id)
    } else if (ok) {
      getDb()
        .prepare('UPDATE cards SET last_run_ended_at = ?, error = NULL, updated_at = ? WHERE id = ?')
        .run(nowIso(), nowIso(), row.id)
    } else {
      getDb()
        .prepare(
          'UPDATE cards SET last_run_ended_at = ?, error = ?, finishing_since = NULL, updated_at = ? WHERE id = ?'
        )
        .run(nowIso(), uiStr('boardTurnFailed'), nowIso(), row.id)
    }
    broadcastCards()
  } catch (err) {
    console.error('[kanban] 回合落定推进失败:', err)
  }
}

/** 线程改名(侧栏手动改名 / rename_task 工具)时同步关联卡片标题 */
function onThreadRenamed(threadId: string, title: string): void {
  try {
    const row = getDb().prepare('SELECT * FROM cards WHERE thread_id = ?').get(threadId) as CardRow | undefined
    if (!row || row.title === title) return
    getDb().prepare('UPDATE cards SET title = ?, updated_at = ? WHERE id = ?').run(title, nowIso(), row.id)
    broadcastCards()
  } catch (err) {
    console.error('[kanban] 线程改名同步失败:', err)
  }
}

/** 侧栏「结束任务」(归档会话)时自动把未完成卡片标为已完成(直接完成,不发收尾提示词) */
function onThreadClosed(threadId: string): void {
  try {
    const row = getDb().prepare('SELECT * FROM cards WHERE thread_id = ?').get(threadId) as CardRow | undefined
    if (!row || row.done_at) return
    const now = nowIso()
    getDb()
      .prepare('UPDATE cards SET done_at = ?, finishing_since = NULL, error = NULL, updated_at = ? WHERE id = ?')
      .run(now, now, row.id)
    broadcastCards()
  } catch (err) {
    console.error('[kanban] 结束会话同步失败:', err)
  }
}

/**
 * 一次性存量补卡(2026-12-11):把升级前已经发过消息、仍未归档(status='open')、尚未挂卡的
 * 老任务会话补进看板「待审阅」列;已归档老任务与空壳线程不回填。
 * 由 meta 标记守卫只执行一次,保证后续用户手动删卡后重启不会把删掉的卡复活。
 */
function backfillOrphanThreadsOnce(): void {
  if (metaGet<boolean>('kanban.backfilledThreadsV1')) return
  const db = getDb()
  const orphans = db
    .prepare(
      `SELECT t.id, t.bot_id, t.title, t.workdir_path, t.created_at, t.updated_at,
              (SELECT m.content FROM sessions s
               JOIN messages m ON m.session_id = s.id
               WHERE s.kind = 'task' AND s.ref = t.id AND m.kind = 'chat' AND m.role = 'user'
               ORDER BY m.id ASC LIMIT 1) AS first_user_msg
       FROM task_threads t
       WHERE t.status = 'open'
         AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.thread_id = t.id)
         AND EXISTS (
           SELECT 1 FROM sessions s
           JOIN messages m ON m.session_id = s.id
           WHERE s.kind = 'task' AND s.ref = t.id AND m.kind = 'chat' AND m.role = 'user'
         )
       ORDER BY t.created_at ASC`
    )
    .all() as Array<{
    id: string
    bot_id: string
    title: string
    workdir_path: string | null
    created_at: string
    updated_at: string
    first_user_msg: string | null
  }>
  const insert = db.prepare(
    `INSERT INTO cards (id, seq, title, body, bot_id, thread_id, workdir_path, created_at, updated_at,
      last_run_started_at, last_run_ended_at, finishing_since, done_at, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`
  )
  for (const t of orphans) {
    insert.run(
      randomUUID(),
      nextSeq(),
      t.title,
      (t.first_user_msg ?? '').trim(),
      t.bot_id,
      t.id,
      t.workdir_path,
      t.created_at,
      t.updated_at,
      t.updated_at,
      t.updated_at
    )
  }
  metaSet('kanban.backfilledThreadsV1', true)
}

// ---- 初始化(auth.ts 登录挂载后调用) ----

/**
 * 注册回合/线程生命周期监听 + 启动清理 + 一次性存量补卡。幂等:重复挂载(重登)只是重注册同款监听与重跑清理。
 * 清理两项(需求 §6.6):孤儿收尾(收尾提示词发出后应用退出,回合等不到结束事件)与
 * 断链准备(线程已建但首条消息从未发出,典型=绑定授权等待期退出)——读时推导下 running
 * 本就随内存注册表消失,这是仅有的两个持久过渡态。
 */
export function initKanban(): void {
  setThreadStartListener(onThreadTurnStarted)
  setThreadSettleListener(onThreadTurnSettled)
  setThreadRenameListener(onThreadRenamed)
  setThreadCloseListener(onThreadClosed)
  getDb().prepare('UPDATE cards SET finishing_since = NULL WHERE finishing_since IS NOT NULL').run()
  getDb()
    .prepare(
      'UPDATE cards SET error = ? WHERE thread_id IS NOT NULL AND last_run_started_at IS NULL AND done_at IS NULL AND error IS NULL'
    )
    .run(uiStr('boardCardInterrupted'))
  backfillOrphanThreadsOnce()
  broadcastCards()
}
