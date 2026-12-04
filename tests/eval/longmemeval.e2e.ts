/**
 * LongMemEval (V1, ICLR 2025) 群岛端到端评测脚本
 *
 * 运行方式(不进默认 npm run verify,按需手动跑):
 *   LME_DATASET=oracle LME_PER_TYPE=2 npm run eval:longmemeval:dev
 *   LME_DATASET=s LME_PER_TYPE=10 LME_ABS=6 npm run eval:longmemeval:dev
 *
 * 环境变量:
 *   LME_DATASET=oracle|s           # 数据集(默认 oracle)
 *   LME_DATA_DIR=/tmp/...          # 数据目录(默认 /tmp/archipelago-longmemeval-data)
 *   LME_PER_TYPE=2                 # 6 类题型各抽几题(默认 oracle=2, s=10)
 *   LME_ABS=2                      # 拒答题(_abs)抽几题(默认 oracle=2, s=6)
 *   LME_LIMIT=0                    # 总题数上限(0=不限制)
 *   LME_MAX_ROUNDS=4               # read_own_chat 最大工具轮次(默认 4)
 *   LME_OUT=/tmp/lme-report.json   # 输出结构化 JSON 报告
 *   LME_HYP_OUT=/tmp/lme-hyp.jsonl # 输出官方 evaluate_qa.py 兼容的 hypotheses.jsonl
 *   EVAL_BASE_URL / EVAL_API_KEY / EVAL_MODEL / EVAL_JUDGE_MODEL
 *
 * 未配置 EVAL_BASE_URL / EVAL_API_KEY 时执行干跑校验(验证数据集解析、FTS5 灌库、时间排序),不发外网请求。
 */
import { describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import type { Bot, OfficialSkillCard, SpaceInfo } from '@shared/types'

const DATA_ROOT = '/tmp/qd-longmemeval-e2e'

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  meta: new Map<string, unknown>(),
  catalog: { revision: 1, skills: [] as OfficialSkillCard[] }
}))

vi.mock('electron', () => ({
  app: { on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  Notification: class {},
  net: {},
  powerMonitor: { on: vi.fn() },
  dialog: {},
  nativeImage: {}
}))
vi.mock('../../src/main/store', () => ({
  getDb: () => state.db,
  closeDb: () => undefined,
  metaGet: <T,>(key: string): T | null => (state.meta.has(key) ? (state.meta.get(key) as T) : null),
  metaSet: (key: string, value: unknown) => void state.meta.set(key, value),
  nowIso: () => new Date().toISOString()
}))
vi.mock('../../src/main/auth', () => ({ cloudModelWindow: () => 128000 }))
vi.mock('../../src/main/paths', () => ({ requireDataRoot: () => DATA_ROOT }))
vi.mock('../../src/main/ui-language', () => ({
  getUiLanguage: () => 'en',
  setUiLanguage: (l: string) => l,
  onUiLanguageChanged: () => () => undefined
}))
vi.mock('../../src/main/ui-strings', () => ({ uiStr: (k: string) => k }))
vi.mock('../../src/main/space', () => ({
  getSpace: () => ({ id: 'sp-lme', name: 'Eval Island', ownerName: 'User', createdAt: '2023-01-01T00:00:00Z' })
}))
vi.mock('../../src/main/official-catalog', () => ({
  OFFICIAL_CREATOR_ID: 'official',
  currentCatalog: () => state.catalog,
  isCatalogStale: () => false,
  officialResolve: () => null
}))

import { indexMessageFts, migrateChatFts, migrateEpisodesFts, searchOwnChat } from '../../src/main/chat-search-core'
import { buildContextMessages } from '../../src/main/steward'
import { SKILLS_DDL } from '../../src/main/skills-core'
import { MCP_DDL } from '../../src/main/mcp-core'
import { TASK_THREADS_DDL } from '../../src/main/task-threads'
import { listMessages, type SessionRow } from '../../src/main/sessions'
import { type E2eLlmConfig } from './locomo-e2e-core'
import {
  classifyLongMemEvalFailure,
  extractRecalledMessageIds,
  formatLongMemEvalReport,
  isAbstentionItem,
  judgeLongMemEvalAnswer,
  parseLongMemEvalDate,
  runLongMemEvalLoop,
  sortSessionsChronologically,
  stratifiedSample,
  type LongMemEvalItem,
  type LongMemEvalOutcome
} from './longmemeval-core'

const NOW = '2023-01-01T00:00:00.000Z'
const space: SpaceInfo = { id: 'sp-lme', name: 'Eval Island', ownerName: 'User', createdAt: NOW }
const momo: Bot = {
  id: 'bot-momo',
  name: 'Momo',
  role: 'Island Steward',
  persona: '',
  archetype: 'sunshine',
  providerId: 'archipelago',
  modelId: 'deepseek-flash',
  isMain: true,
  color: '#2f6b63',
  appearance: null,
  permission: 'semi',
  workspacePath: '/tmp/ws-lme-momo',
  createdAt: NOW,
  updatedAt: NOW
}
const ROSTER = [{ name: 'Momo', role: 'Island Steward', archetype: 'Sunshine', isMain: true }]
const botNameOf = (id: string): string => (id === 'bot-momo' ? 'Momo' : 'Resident')

function createEmptyDb(): Database.Database {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE bots (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT '', persona TEXT NOT NULL DEFAULT '',
      provider_id TEXT NOT NULL, model_id TEXT NOT NULL, is_main INTEGER NOT NULL DEFAULT 0,
      color TEXT NOT NULL, permission TEXT NOT NULL DEFAULT 'workspace', workspace_path TEXT,
      appearance TEXT, archetype TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'dm',
      ref TEXT, summary TEXT, cutoff_id INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL,
      content TEXT NOT NULL, reasoning TEXT, created_at TEXT NOT NULL,
      hidden INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL DEFAULT 'chat',
      meta TEXT, exchange_id TEXT, turn_id TEXT, attachments TEXT
    );
    CREATE TABLE groups (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, announcement TEXT NOT NULL DEFAULT '',
      admin_bot_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      summary TEXT, cutoff_id INTEGER
    );
    CREATE TABLE group_members (group_id TEXT NOT NULL, bot_id TEXT NOT NULL, joined_at TEXT NOT NULL, PRIMARY KEY (group_id, bot_id));
    CREATE TABLE group_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL, sender_type TEXT NOT NULL,
      bot_id TEXT, content TEXT NOT NULL, created_at TEXT NOT NULL, attachments TEXT
    );
    CREATE TABLE context_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL
    );
    ${SKILLS_DDL}
    ${MCP_DDL}
    ${TASK_THREADS_DDL}
  `)
  db.exec("ALTER TABLE skills ADD COLUMN origin TEXT NOT NULL DEFAULT 'island'")
  migrateChatFts(db)
  migrateEpisodesFts(db)
  db.prepare(
    `INSERT INTO bots (id, name, role, provider_id, model_id, is_main, color, permission, created_at, updated_at)
     VALUES ('bot-momo', 'Momo', 'Island Steward', 'archipelago', 'deepseek-flash', 1, '#2f6b63', 'semi', ?, ?)`
  ).run(NOW, NOW)
  return db
}

/** 将单道 LongMemEval 题目的全部历史会话按时间升序灌入隔离内存库,并返回答案消息 ID 集合 */
function ingestLongMemEvalItem(item: LongMemEvalItem): {
  db: Database.Database
  session: SessionRow
  memDir: string
  answerMsgIds: number[]
  messageCount: number
} {
  rmSync(DATA_ROOT, { recursive: true, force: true })
  const memDir = join(DATA_ROOT, 'memory')
  mkdirSync(memDir, { recursive: true })
  state.meta.clear()

  const db = createEmptyDb()
  state.db = db

  const sessionId = 's-lme-dm'
  db.prepare(
    `INSERT INTO sessions (id, bot_id, kind, summary, cutoff_id, created_at, updated_at)
     VALUES (?, 'bot-momo', 'dm', ?, 0, ?, ?)`
  ).run(
    sessionId,
    'Earlier conversation history has been archived. Use read_own_chat to search past conversations when recalling specific details, preferences, dates, or previous recommendations.',
    NOW,
    NOW
  )

  const ins = db.prepare(
    `INSERT INTO messages (session_id, role, content, created_at, kind) VALUES (?, ?, ?, ?, 'chat')`
  )
  const ordered = sortSessionsChronologically(item)
  const answerMsgIds: number[] = []
  let maxId = 0
  let messageCount = 0

  const tx = db.transaction(() => {
    for (const sess of ordered) {
      const baseMs = sess.date.getTime()
      for (let i = 0; i < sess.turns.length; i++) {
        const turn = sess.turns[i]!
        const ts = new Date(baseMs + i * 60_000).toISOString()
        const info = ins.run(sessionId, turn.role, turn.content, ts)
        const id = Number(info.lastInsertRowid)
        indexMessageFts(db, id, turn.content)
        maxId = id
        messageCount++
        if (turn.has_answer) answerMsgIds.push(id)
      }
    }
    // 将所有历史会话设为截断点之前,真实考察群岛长期记忆检索(而非直接塞进当前上下文窗口)
    db.prepare('UPDATE sessions SET cutoff_id = ? WHERE id = ?').run(maxId, sessionId)
  })
  tx()

  const session: SessionRow = {
    id: sessionId,
    botId: 'bot-momo',
    kind: 'dm',
    ref: null,
    summary:
      'Earlier conversation history has been archived. Use read_own_chat to search past conversations when recalling specific details, preferences, dates, or previous recommendations.',
    cutoffId: maxId,
    createdAt: NOW,
    updatedAt: NOW
  }
  return { db, session, memDir, answerMsgIds, messageCount }
}

function loadDataset(): { datasetName: string; items: LongMemEvalItem[] } {
  const dataset = (process.env.LME_DATASET || 'oracle').toLowerCase()
  const dataDir = process.env.LME_DATA_DIR || '/tmp/archipelago-longmemeval-data'
  const fileName = dataset === 's' ? 'longmemeval_s_cleaned.json' : 'longmemeval_oracle.json'
  const filePath = join(dataDir, fileName)
  if (!existsSync(filePath)) {
    throw new Error(`数据集不存在: ${filePath}。请先下载 ${fileName} 到 ${dataDir}`)
  }
  const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as LongMemEvalItem[]
  const perTypeDefault = dataset === 's' ? 10 : 2
  const absDefault = dataset === 's' ? 6 : 2
  const perType = Number(process.env.LME_PER_TYPE ?? perTypeDefault)
  const absCount = Number(process.env.LME_ABS ?? absDefault)
  const limit = Number(process.env.LME_LIMIT ?? 0)
  let sampled = stratifiedSample(raw, perType, absCount)
  if (limit > 0) sampled = sampled.slice(0, limit)
  return { datasetName: dataset === 's' ? 'LongMemEval-S' : 'LongMemEval-Oracle', items: sampled }
}

function resolveLlmConfig(): E2eLlmConfig | null {
  const baseUrl = process.env.EVAL_BASE_URL?.trim()
  const apiKey = process.env.EVAL_API_KEY?.trim()
  if (!baseUrl || !apiKey) return null
  return {
    baseUrl,
    apiKey,
    model: process.env.EVAL_MODEL?.trim() || 'deepseek-flash',
    judgeModel: process.env.EVAL_JUDGE_MODEL?.trim() || undefined
  }
}

describe('LongMemEval-V1 群岛端到端记忆评测', () => {
  it('运行分层抽样评测并输出分维度准确率与错因报告', async () => {
    const { datasetName, items } = loadDataset()
    expect(items.length).toBeGreaterThan(0)

    const cfg = resolveLlmConfig()
    if (!cfg) {
      // 干跑:验证第一题的灌库、FTS5 索引、时间锚与上下文组装
      const first = items[0]!
      const { db, session, messageCount } = ingestLongMemEvalItem(first)
      const qDate = parseLongMemEvalDate(first.question_date)
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(qDate)
      try {
        const ctx = buildContextMessages(momo, space, ROSTER, session, listMessages(session.id))
        expect(ctx.length).toBeGreaterThanOrEqual(3)
        expect(messageCount).toBeGreaterThan(0)
        console.log(
          `[LongMemEval 干跑通过] 未配置 EVAL_BASE_URL/EVAL_API_KEY;数据集=${datasetName},抽样=${items.length}题,首题灌入 ${messageCount} 条消息。`
        )
      } finally {
        vi.useRealTimers()
        db.close()
        rmSync(DATA_ROOT, { recursive: true, force: true })
      }
      return
    }

    const maxRounds = Number(process.env.LME_MAX_ROUNDS ?? 4)
    const outcomes: LongMemEvalOutcome[] = []

    for (let i = 0; i < items.length; i++) {
      const item = items[i]!
      const t0 = Date.now()
      const { db, session, memDir, answerMsgIds, messageCount } = ingestLongMemEvalItem(item)
      const qDate = parseLongMemEvalDate(item.question_date)

      // 仅 fake Date 到 question_date,不影响真实 fetch 网络超时与计时
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(qDate)
      let ctx
      try {
        ctx = buildContextMessages(momo, space, ROSTER, session, listMessages(session.id))
      } finally {
        vi.useRealTimers()
      }

      try {
        const { answer, toolCalls } = await runLongMemEvalLoop({
          cfg,
          contextMessages: ctx,
          question: item.question,
          maxRounds,
          executeReadOwnChat: (args) =>
            searchOwnChat(db, 'bot-momo', args.query ?? '', args.limit ?? 5, botNameOf, {
              since: args.since,
              until: args.until,
              offset: args.offset,
              messageId: args.messageId,
              memoryDir: memDir
            })
        })

        const judge = await judgeLongMemEvalAnswer(cfg, item, answer)
        const recalledSet = extractRecalledMessageIds(toolCalls)
        const recalledAnswerMsgIds = answerMsgIds.filter((id) => recalledSet.has(id))
        const toolTriggered = toolCalls.some((t) => t.name === 'read_own_chat')
        const temporalParamUsed = toolCalls.some(
          (t) => t.name === 'read_own_chat' && (Boolean(t.args.since) || Boolean(t.args.until))
        )
        const isAbs = isAbstentionItem(item)
        const failureCause = classifyLongMemEvalFailure({
          passed: judge.pass,
          isAbstention: isAbs,
          toolTriggered,
          answerMsgIds,
          recalledAnswerMsgIds
        })
        const durationMs = Date.now() - t0
        outcomes.push({
          questionId: item.question_id,
          questionType: item.question_type,
          isAbstention: isAbs,
          question: item.question,
          referenceAnswer: String(item.answer),
          hypothesis: answer,
          questionDate: item.question_date,
          sessionCount: item.haystack_sessions.length,
          messageCount,
          answerMsgIds,
          recalledAnswerMsgIds,
          toolCalls,
          toolTriggered,
          temporalParamUsed,
          passed: judge.pass,
          judgeRaw: judge.raw,
          failureCause,
          durationMs
        })

        const tag = judge.pass ? 'PASS' : `FAIL(${failureCause})`
        const recTag = isAbs ? 'abs' : `rec:${recalledAnswerMsgIds.length}/${answerMsgIds.length}`
        console.log(
          `[${i + 1}/${items.length}] ${item.question_id} (${item.question_type}${isAbs ? '/abs' : ''}) ${tag} | tools=${toolCalls.length} ${recTag} | ${(durationMs / 1000).toFixed(1)}s`
        )
      } finally {
        db.close()
        rmSync(DATA_ROOT, { recursive: true, force: true })
      }
    }

    const report = formatLongMemEvalReport(datasetName, cfg.model, outcomes)
    console.log(report.text)

    const outPath = process.env.LME_OUT?.trim()
    if (outPath) {
      writeFileSync(outPath, JSON.stringify({ summary: report.summary, outcomes }, null, 2), 'utf-8')
      console.log(`[LongMemEval] 结构化报告已写入: ${outPath}`)
    }
    const hypPath = process.env.LME_HYP_OUT?.trim()
    if (hypPath) {
      const jsonl = outcomes.map((o) => JSON.stringify({ question_id: o.questionId, hypothesis: o.hypothesis })).join('\n') + '\n'
      writeFileSync(hypPath, jsonl, 'utf-8')
      console.log(`[LongMemEval] 官方兼容 hypotheses.jsonl 已写入: ${hypPath}`)
    }

    expect(outcomes.length).toBe(items.length)
  })
})
