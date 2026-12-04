// 对话全文检索核(P0-1):零依赖中文预分词(Intl.Segmenter) + FTS5/LIKE 混合查询 + 邻近上下文组装。
// 纯函数与 SQLite 底座集中于此,供 store.ts(迁移与回填)、sessions.ts/groups.ts(写入同步)、
// tools.ts(read_own_chat) 与集成/单测共用,消除 FTS5 unicode61 默认分词器导致中文短词 0 命中的缺陷。

import fs from 'node:fs'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { attachmentCaptionText, parseAttachments } from '@shared/attachments-core'

const zhSegmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })

/** 单条命中/邻近消息的正文截断上限(字符) */
export const CHAT_SEARCH_CLIP = 450
/** 按 message_id 展开单条完整消息时的正文上限(字符) */
export const CHAT_MESSAGE_FULL_CLIP = 6000
/** 每条命中前后各附带的邻近消息条数 */
export const CHAT_SEARCH_NEIGHBORS = 1
/** 存量迁移标记:升级为预分词 FTS5 + 群聊 FTS5 索引 */
export const CHAT_FTS_V2_KEY = 'fts.v2.segmented'
/** 存量迁移标记:分段事件日志表 session_episodes + FTS5 索引 */
export const EPISODES_SCHEMA_KEY = 'episodes.v1.ready'

const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u

/**
 * 用 Node 内置 Intl.Segmenter 对文本做预分词,以空格拼接词元供 FTS5 索引。
 * 保留英文/数字/中文词元,过滤纯空白与标点;零外部依赖。
 */
export function segmentForFts(text: string): string {
  const tokens: string[] = []
  for (const seg of zhSegmenter.segment(text)) {
    if (!seg.isWordLike) continue
    const w = seg.segment.trim().toLowerCase()
    if (w) tokens.push(w)
  }
  return tokens.join(' ')
}

/**
 * 将用户/模型传入的搜索词拆成 AND 语义的词元列表。
 * 先按空白切分,再对每个片段走 Intl.Segmenter 去标点并分词,去重保序。
 */
export function tokenizeQuery(query: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of query.trim().split(/\s+/)) {
    if (!part) continue
    for (const seg of zhSegmenter.segment(part)) {
      if (!seg.isWordLike) continue
      const w = seg.segment.trim().toLowerCase()
      if (w && !seen.has(w)) {
        seen.add(w)
        out.push(w)
      }
    }
  }
  return out
}

/** 是否包含 2 字及以下中文词(此类短词可能被分词器粘进更长词中,需 LIKE 兜底) */
export function hasShortCjkToken(tokens: string[]): boolean {
  return tokens.some((t) => CJK_RE.test(t) && [...t].length <= 2)
}

/** 构造 FTS5 多词 AND 查询表达式(每个词用双引号转义防 FTS 语法字符注入,词间 AND 连接) */
export function buildFtsAndQuery(tokens: string[]): string {
  return tokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' AND ')
}

/** 构造 FTS5 多词 OR 查询表达式(AND 零命中时的降级召回通道) */
export function buildFtsOrQuery(tokens: string[]): string {
  return tokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ')
}

/** 转义 SQLite LIKE 特殊通配符(配合 ESCAPE '\') */
function escapeLike(term: string): string {
  return term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
}

/**
 * 建表/迁移 + 存量回填:
 * - 拆除旧版外部内容表 messages_fts 与三触发器(旧表无预分词,中文短词 0 命中);
 * - 建立新版独立 FTS5 表 messages_fts(segmented, raw UNINDEXED) 与 group_messages_fts(segmented, raw UNINDEXED);
 * - 保留 AFTER DELETE 触发器保证删行同步;
 * - 全量回填既有 messages / group_messages 存量数据。
 */
export function migrateChatFts(database: Database.Database): void {
  const ready = database.prepare('SELECT value FROM meta WHERE key = ?').get(CHAT_FTS_V2_KEY) as
    | { value: string }
    | undefined
  if (ready) return

  database.exec(`
    DROP TRIGGER IF EXISTS messages_fts_ai;
    DROP TRIGGER IF EXISTS messages_fts_ad;
    DROP TRIGGER IF EXISTS messages_fts_au;
    DROP TABLE IF EXISTS messages_fts;

    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(segmented, raw UNINDEXED);
    CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
      DELETE FROM messages_fts WHERE rowid = old.id;
    END;

    CREATE VIRTUAL TABLE IF NOT EXISTS group_messages_fts USING fts5(segmented, raw UNINDEXED);
    CREATE TRIGGER IF NOT EXISTS group_messages_fts_ad AFTER DELETE ON group_messages BEGIN
      DELETE FROM group_messages_fts WHERE rowid = old.id;
    END;
  `)

  const backfill = database.transaction(() => {
    const insMsg = database.prepare('INSERT OR REPLACE INTO messages_fts(rowid, segmented, raw) VALUES (?, ?, ?)')
    const msgs = database.prepare("SELECT id, content FROM messages WHERE content != ''").all() as {
      id: number
      content: string
    }[]
    for (const m of msgs) {
      insMsg.run(m.id, segmentForFts(m.content), m.content)
    }

    const insGrp = database.prepare('INSERT OR REPLACE INTO group_messages_fts(rowid, segmented, raw) VALUES (?, ?, ?)')
    const gmsgs = database.prepare("SELECT id, content FROM group_messages WHERE content != ''").all() as {
      id: number
      content: string
    }[]
    for (const g of gmsgs) {
      insGrp.run(g.id, segmentForFts(g.content), g.content)
    }

    database
      .prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
      .run(CHAT_FTS_V2_KEY, JSON.stringify('1'))
  })
  backfill()
}

/**
 * 分段事件日志(Episodic Memory,P1-5)建表与 FTS5 迁移:
 * - 新建 session_episodes 与 session_episodes_fts(segmented, raw UNINDEXED) + AFTER DELETE 触发器;
 * - 回填策略说明:老版本压缩只保留覆盖式 sessions.summary / groups.summary,无法追溯历史上每一段被压缩的
 *   原始起止边界与独立摘要,因此不伪造历史 episode,本迁移幂等建表后仅对新发生的压缩生效。
 */
export function migrateEpisodesFts(database: Database.Database): void {
  const ready = database.prepare('SELECT value FROM meta WHERE key = ?').get(EPISODES_SCHEMA_KEY) as
    | { value: string }
    | undefined
  if (ready) return

  database.exec(`
    CREATE TABLE IF NOT EXISTS session_episodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope_kind TEXT NOT NULL,
      scope_id TEXT NOT NULL,
      bot_id TEXT,
      start_at TEXT NOT NULL,
      end_at TEXT NOT NULL,
      summary TEXT NOT NULL,
      entities TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_session_episodes_scope ON session_episodes(scope_kind, scope_id, start_at);
    CREATE INDEX IF NOT EXISTS idx_session_episodes_time ON session_episodes(start_at, end_at);

    CREATE VIRTUAL TABLE IF NOT EXISTS session_episodes_fts USING fts5(segmented, raw UNINDEXED);
    CREATE TRIGGER IF NOT EXISTS session_episodes_fts_ad AFTER DELETE ON session_episodes BEGIN
      DELETE FROM session_episodes_fts WHERE rowid = old.id;
    END;
  `)
  database
    .prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
    .run(EPISODES_SCHEMA_KEY, JSON.stringify('1'))
}

export interface NewEpisodeInput {
  scopeKind: 'dm' | 'task' | 'group'
  scopeId: string
  botId: string | null
  startAt: string
  endAt: string
  summary: string
  entities: string
  createdAt: string
}

/** 追加一条分段事件摘要并同步写入 FTS5 索引 */
export function insertSessionEpisode(database: Database.Database, input: NewEpisodeInput): number {
  const info = database
    .prepare(
      `INSERT INTO session_episodes (scope_kind, scope_id, bot_id, start_at, end_at, summary, entities, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.scopeKind,
      input.scopeId,
      input.botId,
      input.startAt,
      input.endAt,
      input.summary,
      input.entities,
      input.createdAt
    )
  const id = Number(info.lastInsertRowid)
  const raw = input.entities ? `${input.summary}\n${input.entities}` : input.summary
  try {
    database
      .prepare('INSERT OR REPLACE INTO session_episodes_fts(rowid, segmented, raw) VALUES (?, ?, ?)')
      .run(id, segmentForFts(raw), raw)
  } catch {
    // FTS 表不存在时静默跳过
  }
  return id
}

/** 单聊/任务消息写入后同步更新 FTS5 索引(可附图片 caption 等扩展检索文本) */
export function indexMessageFts(database: Database.Database, id: number, content: string, extraText = ''): void {
  const combined = extraText.trim() ? (content ? `${content}\n${extraText.trim()}` : extraText.trim()) : content
  if (!combined) return
  try {
    database
      .prepare('INSERT OR REPLACE INTO messages_fts(rowid, segmented, raw) VALUES (?, ?, ?)')
      .run(id, segmentForFts(combined), combined)
  } catch {
    // 部分单测内存库未建 FTS 表,静默跳过不影响消息落库
  }
}

/** 群聊消息写入后同步更新 FTS5 索引(可附图片 caption 等扩展检索文本) */
export function indexGroupMessageFts(database: Database.Database, id: number, content: string, extraText = ''): void {
  const combined = extraText.trim() ? (content ? `${content}\n${extraText.trim()}` : extraText.trim()) : content
  if (!combined) return
  try {
    database
      .prepare('INSERT OR REPLACE INTO group_messages_fts(rowid, segmented, raw) VALUES (?, ?, ?)')
      .run(id, segmentForFts(combined), combined)
  } catch {
    // 部分单测内存库未建 FTS 表,静默跳过不影响群消息落库
  }
}

interface DmHitRow {
  id: number
  session_id: string
  role: string
  content: string
  attachments?: string | null
  created_at: string
  session_kind: string
  task_title: string | null
  rank: number
}

interface GroupHitRow {
  id: number
  group_id: string
  sender_type: string
  bot_id: string | null
  content: string
  attachments?: string | null
  created_at: string
  group_name: string
  rank: number
}

interface DmNeighborRow {
  id: number
  role: string
  content: string
  created_at: string
}

interface GroupNeighborRow {
  id: number
  sender_type: string
  bot_id: string | null
  content: string
  created_at: string
}

interface EpisodeHitRow {
  id: number
  scope_kind: string
  scope_id: string
  start_at: string
  end_at: string
  summary: string
  entities: string
  task_title: string | null
  group_name: string | null
  rank: number
}

function episodeSourceLabel(r: EpisodeHitRow): string {
  if (r.scope_kind === 'group') return `群聊「${r.group_name || '群聊'}」`
  if (r.scope_kind === 'task') return `任务「${r.task_title || '新任务'}」`
  return '单聊'
}

function formatEpisodeHit(r: EpisodeHitRow): string {
  const ent = r.entities.trim() ? ` · 关键实体:${r.entities.trim()}` : ''
  return `[事件摘要 #e${r.id} · ${fmtStamp(r.start_at)} ~ ${fmtStamp(r.end_at)} · ${episodeSourceLabel(r)}${ent}]\n  ${clipText(r.summary)}`
}

function clipText(text: string, budget = CHAT_SEARCH_CLIP): string {
  return text.length > budget ? `${text.slice(0, budget)}…` : text
}

/**
 * 关键词居中摘要:长消息(>budget)时优先围绕命中词元最密集的片段截取窗口,
 * 避免传统头部截断把长回复后半段的关键数字/结论切掉;命中都在前部或无词元时退回头部截取。
 */
export function clipTextForTokens(
  text: string,
  tokens: string[],
  budget = CHAT_SEARCH_CLIP
): { text: string; truncated: boolean } {
  if (text.length <= budget) return { text, truncated: false }
  if (tokens.length === 0) return { text: `${text.slice(0, budget)}…`, truncated: true }

  const lower = text.toLowerCase()
  const positions: number[] = []
  for (const raw of tokens) {
    const t = raw.toLowerCase()
    if (!t) continue
    let idx = lower.indexOf(t)
    let count = 0
    while (idx >= 0 && count < 4) {
      positions.push(idx)
      idx = lower.indexOf(t, idx + t.length)
      count++
    }
  }
  if (positions.length === 0) return { text: `${text.slice(0, budget)}…`, truncated: true }

  const lead = Math.floor(budget * 0.35)
  let bestStart = 0
  let bestScore = -1
  const candidates = new Set<number>([0])
  for (const pos of positions) {
    candidates.add(Math.max(0, Math.min(text.length - budget, pos - lead)))
  }
  for (const start of candidates) {
    const end = start + budget
    const slice = lower.slice(start, end)
    let score = 0
    for (const t of tokens) {
      if (slice.includes(t.toLowerCase())) score++
    }
    if (score > bestScore || (score === bestScore && start < bestStart)) {
      bestScore = score
      bestStart = start
    }
  }
  const start = bestStart
  const end = Math.min(text.length, start + budget)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < text.length ? '…' : ''
  return { text: `${prefix}${text.slice(start, end)}${suffix}`, truncated: true }
}

function clipMessage(
  content: string,
  attachments: string | null | undefined,
  tokens: string[] = []
): { text: string; truncated: boolean } {
  const cap = attachmentCaptionText(parseAttachments(attachments))
  if (!cap) return clipTextForTokens(content, tokens, CHAT_SEARCH_CLIP)
  // 有图片画面描述时优先保证描述不被长正文截断挤掉
  const bodyBudget = Math.max(120, CHAT_SEARCH_CLIP - cap.length - 1)
  const { text: body, truncated } = clipTextForTokens(content, tokens, bodyBudget)
  return { text: body ? `${body} ${cap}` : cap, truncated }
}

function fmtStamp(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ')
}

export interface ChatSearchOptions {
  since?: string
  until?: string
  /** 可选:翻页偏移量(从 0 开始),用于查看超出单页 limit 的更多命中 */
  offset?: number
  /** 可选:按消息 ID 展开单条完整原文(如 "123" / "#123" / "g45" / "#g45") */
  messageId?: string
  /** 可选:记忆目录(含 {botId}.md / shared.md / *.history.md),供检索被预算折叠或已归档的记忆条目 */
  memoryDir?: string
}

interface MemoryFileHit {
  date: string
  startIso: string
  endIso: string
  label: string
  isArchive: boolean
  text: string
  matchedTokens: number
}

const MEMORY_LINE_RE = /^- \[([^\]]+)\] (.*)$/

/** 解析记忆条目的日期或日期区间(YYYY-MM-DD 或 YYYY-MM-DD~YYYY-MM-DD)为起止 ISO 边界 */
function memoryDateBounds(rawDate: string): { startIso: string; endIso: string } | null {
  const parts = rawDate
    .split('~')
    .map((s) => s.trim())
    .filter((s) => DATE_ONLY_RE.test(s))
  if (parts.length === 0) return null
  const min = parts.reduce((a, b) => (a < b ? a : b))
  const max = parts.reduce((a, b) => (a > b ? a : b))
  return { startIso: `${min}T00:00:00`, endIso: `${max}T23:59:59Z` }
}

/** 检索当前居民可见的长期记忆与历史归档文件({botId}.md / shared.md / *.history.md) */
function searchMemoryFiles(
  memoryDir: string,
  callerId: string,
  tokens: string[],
  mode: 'and' | 'or' | 'range',
  sinceIso?: string,
  untilIso?: string
): MemoryFileHit[] {
  const sources: { file: string; label: string; isArchive: boolean }[] = [
    { file: path.join(memoryDir, `${callerId}.md`), label: '私有记忆', isArchive: false },
    { file: path.join(memoryDir, 'shared.md'), label: '集体记忆', isArchive: false },
    { file: path.join(memoryDir, `${callerId}.history.md`), label: '私有归档', isArchive: true },
    { file: path.join(memoryDir, 'shared.history.md'), label: '集体归档', isArchive: true }
  ]
  const hits: MemoryFileHit[] = []
  for (const src of sources) {
    if (!fs.existsSync(src.file)) continue
    let raw: string
    try {
      raw = fs.readFileSync(src.file, 'utf-8')
    } catch {
      continue
    }
    for (const line of raw.split('\n')) {
      const m = line.match(MEMORY_LINE_RE)
      if (!m) continue
      const date = m[1]!.trim()
      const text = m[2]!.trim()
      if (!text) continue
      const bounds = memoryDateBounds(date)
      if (sinceIso && (!bounds || bounds.endIso < sinceIso)) continue
      if (untilIso && (!bounds || bounds.startIso > untilIso)) continue

      let matchedTokens = 0
      if (mode !== 'range') {
        const lower = text.toLowerCase()
        for (const t of tokens) {
          if (lower.includes(t)) matchedTokens++
        }
        if (mode === 'and' && matchedTokens < tokens.length) continue
        if (mode === 'or' && matchedTokens === 0) continue
      }
      hits.push({
        date,
        startIso: bounds?.startIso ?? '',
        endIso: bounds?.endIso ?? '',
        label: src.label,
        isArchive: src.isArchive,
        text,
        matchedTokens
      })
    }
  }
  return hits
}

function formatMemoryHit(h: MemoryFileHit): string {
  const tag = h.isArchive ? '记忆归档' : '记忆笔记'
  return `[${tag} · ${h.date} · ${h.label}] ${clipText(h.text)}`
}

/** 计算文本命中的查询词元个数(用于 OR 降级时的覆盖度排序) */
function countMatchedTokens(text: string, tokens: string[]): number {
  const lower = text.toLowerCase()
  let count = 0
  for (const t of tokens) {
    if (lower.includes(t)) count++
  }
  return count
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
const ISO_PREFIX_RE = /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/

/** 规范化时间边界:YYYY-MM-DD 展开为兼容带/不带毫秒 ISO 串的闭区间端点;无效格式返回 null */
export function normalizeTimeBound(raw: string | undefined, kind: 'since' | 'until'): string | null | undefined {
  if (raw === undefined) return undefined
  const s = raw.trim()
  if (!s) return undefined
  if (DATE_ONLY_RE.test(s)) {
    // ASCII 中 '.'(46) < 'Z'(90):since 用无后缀前缀、until 用 'T23:59:59Z' 可同时覆盖带/不带毫秒的 ISO 串
    return kind === 'since' ? `${s}T00:00:00` : `${s}T23:59:59Z`
  }
  if (!ISO_PREFIX_RE.test(s)) return null
  return s.replace(' ', 'T')
}

/**
 * 检索居民过往对话原文与分段事件日志(单聊 + 任务会话 + 参与过的群聊):
 * - 支持纯关键词、纯时间段(since/until)或关键词+时间段组合;
 * - 主通道:预分词 FTS5 多词 AND 查询;≤2 字中文词或 FTS 不足时走 LIKE 补召回;
 * - 优先返回命中的 session_episodes 概览(按时间线升序),再给带前后邻近上下文的原文(单条截断 450 字)。
 */
/** 按消息 ID 展开单条完整原文(严格校验归属权限:仅限当前居民自己的单聊/任务或已加入的群聊) */
function readMessageById(
  database: Database.Database,
  callerId: string,
  rawId: string,
  botNameOf: (botId: string) => string
): string {
  const cleaned = rawId.trim().replace(/^#/, '')
  const isGroup = /^g\d+$/i.test(cleaned)
  const numId = Number.parseInt(isGroup ? cleaned.slice(1) : cleaned, 10)
  if (!Number.isInteger(numId) || numId <= 0) {
    return 'message_id 格式无效,请使用数字(如 "123")或群消息编号(如 "g45")。'
  }

  if (isGroup) {
    try {
      const row = database
        .prepare(
          `SELECT gm.id, gm.group_id, gm.sender_type, gm.bot_id, gm.content, gm.attachments, gm.created_at, g.name AS group_name
           FROM group_messages gm
           JOIN groups g ON g.id = gm.group_id
           JOIN group_members mem ON mem.group_id = gm.group_id AND mem.bot_id = ?
           WHERE gm.id = ? AND g.deleted_at IS NULL`
        )
        .get(callerId, numId) as Omit<GroupHitRow, 'rank'> | undefined
      if (!row) return '没找到该消息记录(可能不存在或不属于你参与的群聊)。'
      const speaker =
        row.sender_type === 'user' ? '岛主' : row.bot_id === callerId ? '你' : (row.bot_id && botNameOf(row.bot_id)) || '居民'
      const cap = attachmentCaptionText(parseAttachments(row.attachments))
      const body = clipText(row.content, CHAT_MESSAGE_FULL_CLIP)
      const full = cap ? (body ? `${body}\n${cap}` : cap) : body
      return `[#g${row.id} · ${fmtStamp(row.created_at)} · ${speaker} · 群聊「${row.group_name}」 · 完整原文]\n${full}`
    } catch {
      return '没找到该消息记录(可能不存在或不属于你参与的群聊)。'
    }
  }

  const row = database
    .prepare(
      `SELECT m.id, m.session_id, m.role, m.content, m.attachments, m.created_at, s.kind AS session_kind, t.title AS task_title
       FROM messages m
       JOIN sessions s ON s.id = m.session_id
       LEFT JOIN task_threads t ON s.kind = 'task' AND t.id = s.ref
       WHERE m.id = ? AND m.session_id IN (SELECT id FROM sessions WHERE bot_id = ?)
         AND m.kind IN ('chat', 'relation')`
    )
    .get(numId, callerId) as Omit<DmHitRow, 'rank'> | undefined
  if (!row) return '没找到该消息记录(可能不存在或不属于你的会话)。'

  const source = row.session_kind === 'task' ? `任务「${row.task_title || '新任务'}」` : '单聊'
  const cap = attachmentCaptionText(parseAttachments(row.attachments))
  const body = clipText(row.content, CHAT_MESSAGE_FULL_CLIP)
  const full = cap ? (body ? `${body}\n${cap}` : cap) : body
  const prevs = (
    database
      .prepare(
        `SELECT id, role, content, created_at FROM messages
         WHERE session_id = ? AND id < ? AND kind IN ('chat', 'relation')
         ORDER BY id DESC LIMIT ?`
      )
      .all(row.session_id, row.id, CHAT_SEARCH_NEIGHBORS) as DmNeighborRow[]
  ).reverse()
  const nexts = database
    .prepare(
      `SELECT id, role, content, created_at FROM messages
       WHERE session_id = ? AND id > ? AND kind IN ('chat', 'relation')
       ORDER BY id ASC LIMIT ?`
    )
    .all(row.session_id, row.id, CHAT_SEARCH_NEIGHBORS) as DmNeighborRow[]
  const lines: string[] = []
  for (const p of prevs) {
    lines.push(`  [上文 #${p.id} · ${fmtStamp(p.created_at)} · ${p.role === 'user' ? '岛主' : '你'}] ${clipText(p.content)}`)
  }
  lines.push(`[#${row.id} · ${fmtStamp(row.created_at)} · ${row.role === 'user' ? '岛主' : '你'} · ${source} · 完整原文]\n${full}`)
  for (const n of nexts) {
    lines.push(`  [下文 #${n.id} · ${fmtStamp(n.created_at)} · ${n.role === 'user' ? '岛主' : '你'}] ${clipText(n.content)}`)
  }
  return lines.join('\n')
}

export function searchOwnChat(
  database: Database.Database,
  callerId: string,
  rawQuery: string,
  limit: number,
  botNameOf: (botId: string) => string,
  opts: ChatSearchOptions = {}
): string {
  if (opts.messageId?.trim()) {
    return readMessageById(database, callerId, opts.messageId, botNameOf)
  }

  const sinceIso = normalizeTimeBound(opts.since, 'since')
  const untilIso = normalizeTimeBound(opts.until, 'until')
  if (sinceIso === null || untilIso === null) {
    return '时间参数格式无效,请使用 YYYY-MM-DD(如 2026-11-01)。'
  }
  if (sinceIso && untilIso && sinceIso > untilIso) {
    return '时间范围无效:since 不能晚于 until。'
  }

  const offset = Math.max(0, Math.floor(opts.offset ?? 0))
  const fetchLimit = Math.min(offset + limit + 50, 200)

  const query = rawQuery.trim()
  const hasTimeRange = Boolean(sinceIso || untilIso)
  if (!query && !hasTimeRange) return '缺少参数:query(搜索关键词)。'
  const tokens = query ? tokenizeQuery(query) : []
  if (query && tokens.length === 0) return '关键词无效。'

  // 时间条件构造器(闭区间):episode 用区间重叠,消息用单点时间
  const epTimeClauses: string[] = []
  const epTimeParams: string[] = []
  const msgTimeClauses: string[] = []
  const msgTimeParams: string[] = []
  if (sinceIso) {
    epTimeClauses.push('e.end_at >= ?')
    epTimeParams.push(sinceIso)
    msgTimeClauses.push('created_at >= ?')
    msgTimeParams.push(sinceIso)
  }
  if (untilIso) {
    epTimeClauses.push('e.start_at <= ?')
    epTimeParams.push(untilIso)
    msgTimeClauses.push('created_at <= ?')
    msgTimeParams.push(untilIso)
  }
  const epTimeSql = epTimeClauses.length > 0 ? ` AND ${epTimeClauses.join(' AND ')}` : ''
  const dmTimeSql = msgTimeClauses.length > 0 ? ` AND ${msgTimeClauses.map((c) => `m.${c}`).join(' AND ')}` : ''
  const grpTimeSql = msgTimeClauses.length > 0 ? ` AND ${msgTimeClauses.map((c) => `gm.${c}`).join(' AND ')}` : ''

  const epById = new Map<number, EpisodeHitRow>()
  const dmById = new Map<number, DmHitRow>()
  const groupById = new Map<number, GroupHitRow>()
  let memoryHits: MemoryFileHit[] = []
  let usedOrFallback = false

  const runKeywordPass = (mode: 'and' | 'or'): void => {
    const ftsQuery = mode === 'and' ? buildFtsAndQuery(tokens) : buildFtsOrQuery(tokens)
    const likeJoin = mode === 'and' ? ' AND ' : ' OR '
    const needLike = hasShortCjkToken(tokens)

    // ---- 0. 分段事件日志(session_episodes)检索 ----
    try {
      const ftsEpRows = database
        .prepare(
          `SELECT e.id, e.scope_kind, e.scope_id, e.start_at, e.end_at, e.summary, e.entities,
                  t.title AS task_title, g.name AS group_name, bm25(session_episodes_fts) AS rank
           FROM session_episodes_fts
           JOIN session_episodes e ON e.id = session_episodes_fts.rowid
           LEFT JOIN sessions s ON e.scope_kind IN ('dm', 'task') AND s.id = e.scope_id
           LEFT JOIN task_threads t ON e.scope_kind = 'task' AND t.id = s.ref
           LEFT JOIN groups g ON e.scope_kind = 'group' AND g.id = e.scope_id
           WHERE session_episodes_fts MATCH ?
             AND (
               (e.scope_kind IN ('dm', 'task') AND e.bot_id = ?)
               OR (e.scope_kind = 'group' AND g.deleted_at IS NULL
                   AND e.scope_id IN (SELECT group_id FROM group_members WHERE bot_id = ?))
             )${epTimeSql}
           ORDER BY rank LIMIT ?`
        )
        .all(ftsQuery, callerId, callerId, ...epTimeParams, limit) as EpisodeHitRow[]
      for (const r of ftsEpRows) epById.set(r.id, r)
    } catch {
      // 兼容未建 episode 表的旧测试内存库
    }

    if (needLike || epById.size < limit) {
      try {
        const likeConds = tokens.map(() => "(e.summary || ' ' || e.entities) LIKE ? ESCAPE '\\'").join(likeJoin)
        const likeParams = tokens.map((t) => `%${escapeLike(t)}%`)
        const likeEpRows = database
          .prepare(
            `SELECT e.id, e.scope_kind, e.scope_id, e.start_at, e.end_at, e.summary, e.entities,
                    t.title AS task_title, g.name AS group_name, 0 AS rank
             FROM session_episodes e
             LEFT JOIN sessions s ON e.scope_kind IN ('dm', 'task') AND s.id = e.scope_id
             LEFT JOIN task_threads t ON e.scope_kind = 'task' AND t.id = s.ref
             LEFT JOIN groups g ON e.scope_kind = 'group' AND g.id = e.scope_id
             WHERE (
                 (e.scope_kind IN ('dm', 'task') AND e.bot_id = ?)
                 OR (e.scope_kind = 'group' AND g.deleted_at IS NULL
                     AND e.scope_id IN (SELECT group_id FROM group_members WHERE bot_id = ?))
               )${epTimeSql}
               AND (${likeConds})
             ORDER BY e.start_at DESC LIMIT ?`
          )
          .all(callerId, callerId, ...epTimeParams, ...likeParams, limit) as EpisodeHitRow[]
        for (const r of likeEpRows) {
          if (!epById.has(r.id)) epById.set(r.id, r)
        }
      } catch {
        // 兼容未建 episode 表的旧测试内存库
      }
    }

    // ---- 0.5 记忆文件与历史归档检索(兜住预算截断条目与手写记忆) ----
    if (opts.memoryDir) {
      memoryHits = searchMemoryFiles(opts.memoryDir, callerId, tokens, mode, sinceIso, untilIso)
    }

    // ---- 1. 单聊 & 任务会话检索 ----
    try {
      const ftsRows = database
        .prepare(
          `SELECT m.id, m.session_id, m.role, m.content, m.attachments, m.created_at, s.kind AS session_kind, t.title AS task_title, bm25(messages_fts) AS rank
           FROM messages_fts
           JOIN messages m ON m.id = messages_fts.rowid
           JOIN sessions s ON s.id = m.session_id
           LEFT JOIN task_threads t ON s.kind = 'task' AND t.id = s.ref
           WHERE messages_fts MATCH ? AND m.session_id IN (SELECT id FROM sessions WHERE bot_id = ?)
             AND m.kind IN ('chat', 'relation')${dmTimeSql}
           ORDER BY rank LIMIT ?`
        )
        .all(ftsQuery, callerId, ...msgTimeParams, fetchLimit) as DmHitRow[]
      for (const r of ftsRows) dmById.set(r.id, r)
    } catch {
      // FTS 查询异常时退回 LIKE 通道
    }

    if (needLike || dmById.size < fetchLimit) {
      const likeConds = tokens.map(() => "COALESCE(f.raw, m.content) LIKE ? ESCAPE '\\'").join(likeJoin)
      const likeParams = tokens.map((t) => `%${escapeLike(t)}%`)
      const likeRows = database
        .prepare(
          `SELECT m.id, m.session_id, m.role, m.content, m.attachments, m.created_at, s.kind AS session_kind, t.title AS task_title, 0 AS rank
           FROM messages m
           LEFT JOIN messages_fts f ON f.rowid = m.id
           JOIN sessions s ON s.id = m.session_id
           LEFT JOIN task_threads t ON s.kind = 'task' AND t.id = s.ref
           WHERE m.session_id IN (SELECT id FROM sessions WHERE bot_id = ?)
             AND m.kind IN ('chat', 'relation')${dmTimeSql}
             AND (${likeConds})
           ORDER BY m.id DESC LIMIT ?`
        )
        .all(callerId, ...msgTimeParams, ...likeParams, fetchLimit) as DmHitRow[]
      for (const r of likeRows) {
        if (!dmById.has(r.id)) dmById.set(r.id, r)
      }
    }

    // ---- 2. 参与过的群聊检索 ----
    try {
      const ftsGroupRows = database
        .prepare(
          `SELECT gm.id, gm.group_id, gm.sender_type, gm.bot_id, gm.content, gm.attachments, gm.created_at, g.name AS group_name, bm25(group_messages_fts) AS rank
           FROM group_messages_fts
           JOIN group_messages gm ON gm.id = group_messages_fts.rowid
           JOIN groups g ON g.id = gm.group_id
           JOIN group_members mem ON mem.group_id = gm.group_id AND mem.bot_id = ?
           WHERE group_messages_fts MATCH ? AND g.deleted_at IS NULL${grpTimeSql}
           ORDER BY rank LIMIT ?`
        )
        .all(callerId, ftsQuery, ...msgTimeParams, fetchLimit) as GroupHitRow[]
      for (const r of ftsGroupRows) groupById.set(r.id, r)
    } catch {
      // 群聊表或 FTS 缺失时跳过
    }

    if (needLike || groupById.size < fetchLimit) {
      try {
        const likeConds = tokens.map(() => "COALESCE(gf.raw, gm.content) LIKE ? ESCAPE '\\'").join(likeJoin)
        const likeParams = tokens.map((t) => `%${escapeLike(t)}%`)
        const likeGroupRows = database
          .prepare(
            `SELECT gm.id, gm.group_id, gm.sender_type, gm.bot_id, gm.content, gm.attachments, gm.created_at, g.name AS group_name, 0 AS rank
             FROM group_messages gm
             LEFT JOIN group_messages_fts gf ON gf.rowid = gm.id
             JOIN groups g ON g.id = gm.group_id
             JOIN group_members mem ON mem.group_id = gm.group_id AND mem.bot_id = ?
             WHERE g.deleted_at IS NULL${grpTimeSql} AND (${likeConds})
             ORDER BY gm.id DESC LIMIT ?`
          )
          .all(callerId, ...msgTimeParams, ...likeParams, fetchLimit) as GroupHitRow[]
        for (const r of likeGroupRows) {
          if (!groupById.has(r.id)) groupById.set(r.id, r)
        }
      } catch {
        // 群聊表不存在时忽略
      }
    }
  }

  if (tokens.length === 0) {
    // ---- 纯时间段浏览模式:先拉 episode 概览与记忆条目,再拉时间段内原文(均按时间升序) ----
    try {
      const epRows = database
        .prepare(
          `SELECT e.id, e.scope_kind, e.scope_id, e.start_at, e.end_at, e.summary, e.entities,
                  t.title AS task_title, g.name AS group_name, 0 AS rank
           FROM session_episodes e
           LEFT JOIN sessions s ON e.scope_kind IN ('dm', 'task') AND s.id = e.scope_id
           LEFT JOIN task_threads t ON e.scope_kind = 'task' AND t.id = s.ref
           LEFT JOIN groups g ON e.scope_kind = 'group' AND g.id = e.scope_id
           WHERE (
               (e.scope_kind IN ('dm', 'task') AND e.bot_id = ?)
               OR (e.scope_kind = 'group' AND g.deleted_at IS NULL
                   AND e.scope_id IN (SELECT group_id FROM group_members WHERE bot_id = ?))
             )${epTimeSql}
           ORDER BY e.start_at ASC LIMIT ?`
        )
        .all(callerId, callerId, ...epTimeParams, limit) as EpisodeHitRow[]
      for (const r of epRows) epById.set(r.id, r)
    } catch {
      // 兼容未建 episode 表的旧测试内存库
    }

    if (opts.memoryDir) {
      memoryHits = searchMemoryFiles(opts.memoryDir, callerId, [], 'range', sinceIso, untilIso)
    }

    const dmRows = database
      .prepare(
        `SELECT m.id, m.session_id, m.role, m.content, m.attachments, m.created_at, s.kind AS session_kind, t.title AS task_title, 0 AS rank
         FROM messages m
         JOIN sessions s ON s.id = m.session_id
         LEFT JOIN task_threads t ON s.kind = 'task' AND t.id = s.ref
         WHERE m.session_id IN (SELECT id FROM sessions WHERE bot_id = ?)
           AND m.kind IN ('chat', 'relation')${dmTimeSql}
         ORDER BY m.created_at ASC, m.id ASC LIMIT ?`
      )
      .all(callerId, ...msgTimeParams, fetchLimit) as DmHitRow[]
    for (const r of dmRows) dmById.set(r.id, r)

    try {
      const grpRows = database
        .prepare(
          `SELECT gm.id, gm.group_id, gm.sender_type, gm.bot_id, gm.content, gm.attachments, gm.created_at, g.name AS group_name, 0 AS rank
           FROM group_messages gm
           JOIN groups g ON g.id = gm.group_id
           JOIN group_members mem ON mem.group_id = gm.group_id AND mem.bot_id = ?
           WHERE g.deleted_at IS NULL${grpTimeSql}
           ORDER BY gm.created_at ASC, gm.id ASC LIMIT ?`
        )
        .all(callerId, ...msgTimeParams, fetchLimit) as GroupHitRow[]
      for (const r of grpRows) groupById.set(r.id, r)
    } catch {
      // 群聊表不存在时忽略
    }
  } else {
    runKeywordPass('and')
    // 多词 AND 全通道零命中时自动降级到 OR 检索(按词元覆盖度 + 相关度排序),避免查询词稍多即 0 命中
    if (tokens.length >= 2 && epById.size === 0 && memoryHits.length === 0 && dmById.size === 0 && groupById.size === 0) {
      usedOrFallback = true
      runKeywordPass('or')
    }
  }

  // ---- 3. 合并排序并截断至 limit ----
  type UnifiedHit =
    | { kind: 'dm'; createdAt: string; rank: number; matched: number; row: DmHitRow }
    | { kind: 'group'; createdAt: string; rank: number; matched: number; row: GroupHitRow }

  const minOrMatches = usedOrFallback && tokens.length >= 3 ? 2 : 1

  const episodes = [...epById.values()]
    .filter((e) => !usedOrFallback || countMatchedTokens(`${e.summary} ${e.entities}`, tokens) >= minOrMatches)
    .sort((a, b) => {
      if (usedOrFallback) {
        const ma = countMatchedTokens(`${a.summary} ${a.entities}`, tokens)
        const mb = countMatchedTokens(`${b.summary} ${b.entities}`, tokens)
        if (ma !== mb) return mb - ma
      }
      return a.start_at < b.start_at ? -1 : a.start_at > b.start_at ? 1 : a.id - b.id
    })
    .slice(0, limit)

  const pickedMemory = memoryHits
    .filter((h) => !usedOrFallback || h.matchedTokens >= minOrMatches)
    .sort((a, b) => {
      if (usedOrFallback && a.matchedTokens !== b.matchedTokens) return b.matchedTokens - a.matchedTokens
      if (a.isArchive !== b.isArchive) return a.isArchive ? 1 : -1
      if (tokens.length === 0) return a.startIso < b.startIso ? -1 : a.startIso > b.startIso ? 1 : 0
      return a.endIso < b.endIso ? 1 : a.endIso > b.endIso ? -1 : 0
    })
    .slice(0, limit)

  const unified: UnifiedHit[] = [
    ...[...dmById.values()].map((row) => ({
      kind: 'dm' as const,
      createdAt: row.created_at,
      rank: row.rank,
      matched: usedOrFallback ? countMatchedTokens(`${row.content} ${attachmentCaptionText(parseAttachments(row.attachments))}`, tokens) : tokens.length,
      row
    })),
    ...[...groupById.values()].map((row) => ({
      kind: 'group' as const,
      createdAt: row.created_at,
      rank: row.rank,
      matched: usedOrFallback ? countMatchedTokens(`${row.content} ${attachmentCaptionText(parseAttachments(row.attachments))}`, tokens) : tokens.length,
      row
    }))
  ].filter((h) => !usedOrFallback || h.matched >= minOrMatches)
  if (episodes.length === 0 && pickedMemory.length === 0 && unified.length === 0) {
    return '没找到相关记录,可以换一组关键词或调整时间范围再试。'
  }

  // 纯时间段浏览按时间正序还原事件脉络;OR 降级优先按命中词数降序;常规关键词按 FTS 相关度优先、同档按时间倒序
  if (tokens.length === 0) {
    unified.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
  } else {
    unified.sort((a, b) => {
      if (usedOrFallback && a.matched !== b.matched) return b.matched - a.matched
      if (a.rank !== b.rank) return a.rank - b.rank
      return a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0
    })
  }
  const totalHits = unified.length
  const picked = unified.slice(offset, offset + limit)
  if (offset > 0 && picked.length === 0) {
    return `已超出翻页范围(共匹配 ${totalHits} 条对话原文，当前 offset=${offset})。`
  }

  // ---- 4. 为每条命中附带前后邻近上下文(事件摘要 → 记忆笔记/归档 → 原文) ----
  const paginationNote =
    totalHits > picked.length || offset > 0
      ? `[共匹配 ${totalHits}${totalHits >= fetchLimit ? '+' : ''} 条对话原文，当前展示第 ${offset + 1}~${offset + picked.length} 条；${offset + picked.length < totalHits ? `如需查看更多可传入 offset=${offset + picked.length} 翻页` : '已到末页'}]`
      : null
  const blocks: string[] = [
    ...(usedOrFallback
      ? ['[注:未找到同时包含全部关键词的记录，以下为部分词命中结果，按匹配词数排序；若与当前问题无关请直接忽略，不要主动提及无关记录]']
      : []),
    ...(paginationNote ? [paginationNote] : []),
    ...(offset === 0 ? episodes.map(formatEpisodeHit) : []),
    ...(offset === 0 ? pickedMemory.map(formatMemoryHit) : [])
  ]
  const prevDmStmt = database.prepare(
    `SELECT id, role, content, created_at FROM messages
     WHERE session_id = ? AND id < ? AND kind IN ('chat', 'relation')
     ORDER BY id DESC LIMIT ?`
  )
  const nextDmStmt = database.prepare(
    `SELECT id, role, content, created_at FROM messages
     WHERE session_id = ? AND id > ? AND kind IN ('chat', 'relation')
     ORDER BY id ASC LIMIT ?`
  )
  const prevGroupStmt = database.prepare(
    `SELECT id, sender_type, bot_id, content, created_at FROM group_messages
     WHERE group_id = ? AND id < ?
     ORDER BY id DESC LIMIT ?`
  )
  const nextGroupStmt = database.prepare(
    `SELECT id, sender_type, bot_id, content, created_at FROM group_messages
     WHERE group_id = ? AND id > ?
     ORDER BY id ASC LIMIT ?`
  )

  const groupSpeaker = (senderType: string, botId: string | null): string => {
    if (senderType === 'user') return '岛主'
    if (botId === callerId) return '你'
    return (botId && botNameOf(botId)) || '居民'
  }

  // 关键词检索附带前后邻近上下文;纯时间段浏览本就是连续时间线,不再重复展开邻近行
  const includeNeighbors = tokens.length > 0

  for (const hit of picked) {
    const lines: string[] = []
    if (hit.kind === 'dm') {
      const r = hit.row
      const source = r.session_kind === 'task' ? `任务「${r.task_title || '新任务'}」` : '单聊'
      if (includeNeighbors) {
        const prevs = (prevDmStmt.all(r.session_id, r.id, CHAT_SEARCH_NEIGHBORS) as DmNeighborRow[]).reverse()
        for (const p of prevs) {
          lines.push(`  [上文 #${p.id} · ${fmtStamp(p.created_at)} · ${p.role === 'user' ? '岛主' : '你'}] ${clipText(p.content)}`)
        }
      }
      const clipped = clipMessage(r.content, r.attachments, tokens)
      const fullHint = clipped.truncated ? ` (长消息已截断，可用 message_id="${r.id}" 查看完整原文)` : ''
      lines.push(`[#${r.id} · ${fmtStamp(r.created_at)} · ${r.role === 'user' ? '岛主' : '你'} · ${source}] ${clipped.text}${fullHint}`)
      if (includeNeighbors) {
        const nexts = nextDmStmt.all(r.session_id, r.id, CHAT_SEARCH_NEIGHBORS) as DmNeighborRow[]
        for (const n of nexts) {
          lines.push(`  [下文 #${n.id} · ${fmtStamp(n.created_at)} · ${n.role === 'user' ? '岛主' : '你'}] ${clipText(n.content)}`)
        }
      }
    } else {
      const r = hit.row
      const source = `群聊「${r.group_name}」`
      if (includeNeighbors) {
        const prevs = (prevGroupStmt.all(r.group_id, r.id, CHAT_SEARCH_NEIGHBORS) as GroupNeighborRow[]).reverse()
        for (const p of prevs) {
          lines.push(`  [上文 #g${p.id} · ${fmtStamp(p.created_at)} · ${groupSpeaker(p.sender_type, p.bot_id)}] ${clipText(p.content)}`)
        }
      }
      const clipped = clipMessage(r.content, r.attachments, tokens)
      const fullHint = clipped.truncated ? ` (长消息已截断，可用 message_id="g${r.id}" 查看完整原文)` : ''
      lines.push(`[#g${r.id} · ${fmtStamp(r.created_at)} · ${groupSpeaker(r.sender_type, r.bot_id)} · ${source}] ${clipped.text}${fullHint}`)
      if (includeNeighbors) {
        const nexts = nextGroupStmt.all(r.group_id, r.id, CHAT_SEARCH_NEIGHBORS) as GroupNeighborRow[]
        for (const n of nexts) {
          lines.push(`  [下文 #g${n.id} · ${fmtStamp(n.created_at)} · ${groupSpeaker(n.sender_type, n.bot_id)}] ${clipText(n.content)}`)
        }
      }
    }
    blocks.push(lines.join('\n'))
  }

  return blocks.join('\n---\n')
}
