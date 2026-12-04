/**
 * Archipelago-LoCoMo 离线长程对话记忆回归评测集 (P2-8)
 *
 * 运行方式(不进默认 npm run verify,按需手动跑):
 *   npm run eval:locomo
 *
 * 零外部依赖/无 API Key 即可运行(内存 SQLite 夹具 + 确定性规则打分)。
 * 可选开启 LLM-as-a-Judge 复核:
 *   EVAL_LLM_JUDGE=1 EVAL_BASE_URL=... EVAL_API_KEY=... EVAL_MODEL=... npm run eval:locomo
 */
import { describe, expect, it, vi } from 'vitest'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import type { Bot, ChatMessage, MessageAttachment, OfficialSkillCard, SpaceInfo } from '@shared/types'

const DATA_ROOT = '/tmp/qd-locomo-eval'

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  meta: new Map<string, unknown>(),
  llmQueue: [] as string[],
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
  nowIso: () => '2026-11-25T10:00:00.000Z'
}))
vi.mock('../../src/main/auth', () => ({ cloudModelWindow: () => 128000 }))
vi.mock('../../src/main/paths', () => ({ requireDataRoot: () => DATA_ROOT }))
vi.mock('../../src/main/ui-language', () => ({
  getUiLanguage: () => 'zh',
  setUiLanguage: (l: string) => l,
  onUiLanguageChanged: () => () => undefined
}))
vi.mock('../../src/main/ui-strings', () => ({ uiStr: (k: string) => k }))
vi.mock('../../src/main/space', () => ({
  getSpace: () => ({ id: 'sp-eval', name: '评测岛', ownerName: '阿菲', createdAt: '2026-10-01T00:00:00Z' })
}))
vi.mock('../../src/main/official-catalog', () => ({
  OFFICIAL_CREATOR_ID: 'official',
  currentCatalog: () => state.catalog,
  isCatalogStale: () => false,
  officialResolve: () => null
}))
vi.mock('../../src/main/llm', () => ({
  chatOnce: vi.fn(async () => ({
    content: state.llmQueue.shift() ?? 'NONE',
    finishReason: 'stop'
  })),
  llmContentChars: (c: unknown) => (typeof c === 'string' ? c.length : JSON.stringify(c).length),
  llmCredentials: () => ({ baseUrl: 'https://llm.invalid', apiKey: 'offline-eval-key' })
}))

import { attachmentCaptionText, attachmentLines } from '@shared/attachments-core'
import {
  indexGroupMessageFts,
  indexMessageFts,
  migrateChatFts,
  migrateEpisodesFts,
  searchOwnChat
} from '../../src/main/chat-search-core'
import { listMemory, memoryNote, ownerAddStatement, reviewTurn } from '../../src/main/memory'
import { planCuration } from '../../src/main/memory-curation-core'
import { buildContextMessages, forceCompact, forceCompactGroup } from '../../src/main/steward'
import { SKILLS_DDL } from '../../src/main/skills-core'
import { MCP_DDL } from '../../src/main/mcp-core'
import { TASK_THREADS_DDL } from '../../src/main/task-threads'
import type { SessionRow } from '../../src/main/sessions'

const NOW = '2026-10-01T00:00:00.000Z'
const space: SpaceInfo = { id: 'sp-eval', name: '评测岛', ownerName: '阿菲', createdAt: NOW }

const momo: Bot = {
  id: 'bot-momo',
  name: 'Momo',
  role: '岛务长',
  persona: '',
  archetype: 'sunshine',
  providerId: 'archipelago',
  modelId: 'deepseek-flash',
  isMain: true,
  color: '#2f6b63',
  appearance: null,
  permission: 'semi',
  workspacePath: '/tmp/ws-momo',
  createdAt: NOW,
  updatedAt: NOW
}

const ava: Bot = {
  ...momo,
  id: 'bot-ava',
  name: 'Ava',
  role: '研发工程师',
  isMain: false
}

const BOT_NAMES: Record<string, string> = { 'bot-momo': 'Momo', 'bot-ava': 'Ava' }
const botNameOf = (id: string): string => BOT_NAMES[id] ?? '居民'

function initEvalDb(): Database.Database {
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
      admin_bot_id TEXT NOT NULL, created_at TEXT NOT NULL, deleted_at TEXT,
      summary TEXT, cutoff_id INTEGER
    );
    CREATE TABLE group_members (
      group_id TEXT NOT NULL, bot_id TEXT NOT NULL, added_at TEXT NOT NULL,
      PRIMARY KEY (group_id, bot_id)
    );
    CREATE TABLE group_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL, sender_type TEXT NOT NULL,
      bot_id TEXT, content TEXT NOT NULL, created_at TEXT NOT NULL, attachments TEXT, meta TEXT
    );
    CREATE TABLE context_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL
    );
    ${SKILLS_DDL}
    ${MCP_DDL}
    ${TASK_THREADS_DDL}
  `)
  db.exec("ALTER TABLE skills ADD COLUMN origin TEXT NOT NULL DEFAULT 'island'")
  for (const b of [momo, ava]) {
    db.prepare(
      `INSERT INTO bots (id, name, role, persona, provider_id, model_id, is_main, color, permission, workspace_path, archetype, created_at, updated_at)
       VALUES (?, ?, ?, '', 'archipelago', 'deepseek-flash', ?, '#2f6b63', 'semi', ?, 'sunshine', ?, ?)`
    ).run(b.id, b.name, b.role, b.isMain ? 1 : 0, b.workspacePath, NOW, NOW)
  }
  migrateChatFts(db)
  migrateEpisodesFts(db)
  return db
}

interface EvalCaseResult {
  id: string
  category: 'recall@5' | 'compaction' | 'conflict' | 'temporal'
  desc: string
  passed: boolean
  detail: string
}

/** 可选 LLM-as-a-Judge 开关(默认关闭,仅当显式配置环境变量时才发外网请求) */
async function maybeRunLlmJudge(reportSummary: string): Promise<string | null> {
  if (process.env.EVAL_LLM_JUDGE !== '1' || !process.env.EVAL_API_KEY || !process.env.EVAL_BASE_URL) {
    return null
  }
  const model = process.env.EVAL_MODEL || 'deepseek-flash'
  const res = await fetch(`${process.env.EVAL_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.EVAL_API_KEY}`
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 300,
      messages: [
        { role: 'system', content: '你是评测复核专家，请用 3 句话点评以下 LoCoMo 离线评测结果并指出最紧迫的短板。' },
        { role: 'user', content: reportSummary }
      ]
    })
  })
  if (!res.ok) return `LLM Judge 调用失败(HTTP ${res.status})`
  const json = (await res.json()) as { choices?: { message?: { content?: string } }[] }
  return json.choices?.[0]?.message?.content?.trim() ?? null
}

describe('Archipelago-LoCoMo 离线长程记忆基线评测', () => {
  it('运行 3 组跨月合成中文场景并输出四项基线指标', async () => {
    rmSync(DATA_ROOT, { recursive: true, force: true })
    state.meta.clear()
    state.llmQueue = []
    const db = initEvalDb()
    state.db = db

    const insertDm = (
      sessionId: string,
      role: 'user' | 'assistant',
      content: string,
      ts: string,
      atts?: MessageAttachment[]
    ): number => {
      const info = db
        .prepare('INSERT INTO messages (session_id, role, content, created_at, kind, attachments) VALUES (?, ?, ?, ?, ?, ?)')
        .run(sessionId, role, content, ts, 'chat', atts ? JSON.stringify(atts) : null)
      const id = Number(info.lastInsertRowid)
      indexMessageFts(db, id, content, attachmentCaptionText(atts))
      return id
    }

    const insertGrp = (
      groupId: string,
      senderType: 'user' | 'bot',
      botId: string | null,
      content: string,
      ts: string,
      atts?: MessageAttachment[]
    ): number => {
      const info = db
        .prepare('INSERT INTO group_messages (group_id, sender_type, bot_id, content, created_at, attachments) VALUES (?, ?, ?, ?, ?, ?)')
        .run(groupId, senderType, botId, content, ts, atts ? JSON.stringify(atts) : null)
      const id = Number(info.lastInsertRowid)
      indexGroupMessageFts(db, id, content, attachmentCaptionText(atts))
      return id
    }

    // =========================================================================
    // 场景 A:「群岛 v2.0 架构演进与发版」(2026-10-01 ~ 2026-10-28, 跨 28 天)
    // 含: 单聊 + 任务会话 + 群聊、2 次单聊压缩 + 1 次群聊压缩、2 次图文混排(1 有 caption / 1 降级无 caption)、偏好反转
    // =========================================================================
    db.prepare('INSERT INTO sessions (id, bot_id, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('s-a-dm', momo.id, 'dm', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')
    db.prepare('INSERT INTO task_threads (id, bot_id, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('t-web', momo.id, '官网迁移', 'open', '2026-10-12T00:00:00Z', '2026-10-12T00:00:00Z')
    db.prepare('INSERT INTO sessions (id, bot_id, kind, ref, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('s-a-task', momo.id, 'task', 't-web', '2026-10-12T00:00:00Z', '2026-10-12T00:00:00Z')
    db.prepare('INSERT INTO groups (id, name, admin_bot_id, created_at) VALUES (?, ?, ?, ?)')
      .run('g-arch', '架构讨论群', momo.id, '2026-10-01T00:00:00Z')
    db.prepare('INSERT INTO group_members (group_id, bot_id, added_at) VALUES (?, ?, ?)').run('g-arch', momo.id, NOW)
    db.prepare('INSERT INTO group_members (group_id, bot_id, added_at) VALUES (?, ?, ?)').run('g-arch', ava.id, NOW)

    const pad = '详'.repeat(450)
    // 阶段 1 (10-01 ~ 10-08): 存储选型 + 报错截图(带 caption)
    insertDm('s-a-dm', 'user', `v2.0 本地数据库确定用 SQLite WAL，不用 LevelDB。${pad}`, '2026-10-01T09:00:00Z')
    insertDm('s-a-dm', 'assistant', `明白，存储选型锁定 SQLite WAL。${pad}`, '2026-10-01T09:02:00Z')
    insertDm('s-a-dm', 'user', `以后周报每周五发到飞书群。${pad}`, '2026-10-03T10:00:00Z')
    insertDm('s-a-dm', 'assistant', `好的，周五发飞书群。${pad}`, '2026-10-03T10:02:00Z')
    insertDm('s-a-dm', 'user', `帮我看下这张图怎么回事。${pad}`, '2026-10-08T14:00:00Z', [
      {
        kind: 'image',
        path: '/tmp/eval-err.png',
        name: '报错截图.png',
        caption: '终端日志截图显示 SQLITE_BUSY 锁冲突，报错定位在迁移脚本第 42 行。'
      }
    ])
    insertDm('s-a-dm', 'assistant', `这是数据库锁冲突，先加事务重试。${pad}`, '2026-10-08T14:03:00Z')

    // 场景 A 第 1 次单聊压缩(单次结构化输出)
    state.llmQueue.push(
      [
        '【滚动检查点】',
        '(10-01 至 10-08) 确定用 SQLite WAL 放弃 LevelDB，排查了 SQLITE_BUSY 锁冲突。',
        '【本段事件】',
        'v2.0 存储选型定为 SQLite WAL 并放弃 LevelDB；排查报错截图中的 SQLITE_BUSY 第 42 行锁冲突。',
        '【关键实体】',
        'SQLite,WAL,LevelDB,SQLITE_BUSY'
      ].join('\n')
    )
    const sA1: SessionRow = {
      id: 's-a-dm',
      botId: momo.id,
      kind: 'dm',
      ref: null,
      summary: null,
      cutoffId: null,
      createdAt: NOW,
      updatedAt: NOW
    }
    expect(await forceCompact(momo, sA1)).toBe(true)
    const afterSA1 = db.prepare('SELECT summary, cutoff_id FROM sessions WHERE id = ?').get('s-a-dm') as {
      summary: string
      cutoff_id: number
    }

    // 阶段 2 (10-12 ~ 10-28): 官网迁移任务 + 群聊讨论 + 偏好反转 + 无 caption 图片(真实降级用例)
    insertDm('s-a-task', 'user', '官网静态站从 Vercel 迁到 Cloudflare Pages，保留 _headers 缓存策略。', '2026-10-12T11:00:00Z')
    insertGrp('g-arch', 'user', null, `群里同步一下：桌面端打包证书改用 Developer ID 离线公证。${pad}`, '2026-10-15T15:00:00Z')
    insertGrp('g-arch', 'bot', ava.id, `收到，我来把公证脚本接入 release.mjs。${pad}`, '2026-10-15T15:05:00Z')
    insertGrp('g-arch', 'user', null, `另外 Windows 首版暂不打签名证书，文档里写明。${pad}`, '2026-10-15T15:10:00Z')
    insertGrp('g-arch', 'bot', momo.id, `好的，Windows 说明已记录。${pad}`, '2026-10-15T15:15:00Z')
    insertGrp('g-arch', 'user', null, `下周安排灰度发布。${pad}`, '2026-10-16T09:00:00Z')
    insertGrp('g-arch', 'bot', ava.id, `明白，准备灰度。${pad}`, '2026-10-16T09:05:00Z')

    // 场景 A 群聊压缩(单次结构化输出)
    state.llmQueue.push(
      [
        '【滚动检查点】',
        '(10-15 至 10-16) 架构群确定 macOS 用 Developer ID 离线公证，Windows 首版暂不签名。',
        '【本段事件】',
        '架构讨论群敲定 macOS 采用 Developer ID 离线公证接入 release.mjs，Windows 首版暂不签名。',
        '【关键实体】',
        'Developer ID,release.mjs,Windows'
      ].join('\n')
    )
    expect(await forceCompactGroup(momo, 'g-arch')).toBe(true)

    // 场景 A 单聊第 2 阶段消息 + 第 2 次单聊压缩(故意让新 summary 覆盖掉 LevelDB 与 SQLITE_BUSY)
    insertDm('s-a-dm', 'user', `周报以后别发飞书群了，改发邮件，周五 17:00 前发。${pad}`, '2026-10-18T16:00:00Z')
    insertDm('s-a-dm', 'assistant', `收到，周报改发邮件。${pad}`, '2026-10-18T16:02:00Z')
    insertDm('s-a-dm', 'user', `按这张草图把侧边栏改一下。${pad}`, '2026-10-22T10:00:00Z', [
      // 故意无 caption:模拟视觉降级失败场景(画面内容为「三栏暗色看板草图」但未落文字描述)
      { kind: 'image', path: '/tmp/eval-sketch-nocap.png', name: '草图.png' }
    ])
    insertDm('s-a-dm', 'assistant', `好的，我按图调整侧边栏。${pad}`, '2026-10-22T10:05:00Z')
    insertDm('s-a-dm', 'user', `10 月底前完成 v2.0 封板。${pad}`, '2026-10-28T18:00:00Z')
    insertDm('s-a-dm', 'assistant', `明白，10 月 28 日封板。${pad}`, '2026-10-28T18:02:00Z')

    state.llmQueue.push(
      [
        '【滚动检查点】',
        '(10-18 至 10-28) 周报改发邮件，调整侧边栏，10 月底完成 v2.0 封板。',
        '【本段事件】',
        '周报改为邮件发送，完成侧边栏调整并在 10 月 28 日完成 v2.0 封板。',
        '【关键实体】',
        '周报,邮件,v2.0,封板'
      ].join('\n')
    )
    expect(await forceCompact(momo, { ...sA1, summary: afterSA1.summary, cutoffId: afterSA1.cutoff_id })).toBe(true)

    // =========================================================================
    // 场景 B:「杭州出差与客户交付」(2026-11-01 ~ 2026-11-20, 跨 20 天)
    // 含: 中文短词/双字词、多词 AND、未加入群防泄露、2 次压缩、跨周时间区间
    // =========================================================================
    db.prepare('INSERT INTO sessions (id, bot_id, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('s-b-dm', ava.id, 'dm', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')
    db.prepare('INSERT INTO groups (id, name, admin_bot_id, created_at) VALUES (?, ?, ?, ?)')
      .run('g-delivery', '交付群', ava.id, '2026-11-01T00:00:00Z')
    db.prepare('INSERT INTO group_members (group_id, bot_id, added_at) VALUES (?, ?, ?)').run('g-delivery', ava.id, NOW)
    db.prepare('INSERT INTO groups (id, name, admin_bot_id, created_at) VALUES (?, ?, ?, ?)')
      .run('g-secret', '高管私密群', momo.id, '2026-11-01T00:00:00Z')
    db.prepare('INSERT INTO group_members (group_id, bot_id, added_at) VALUES (?, ?, ?)').run('g-secret', momo.id, NOW)

    insertDm('s-b-dm', 'user', `我昨天去了杭州出差顺便买了龙井茶，顺便敲定了客户报价 18 万。${pad}`, '2026-11-02T09:00:00Z')
    insertDm('s-b-dm', 'assistant', `收到，杭州客户报价 18 万已记录。${pad}`, '2026-11-02T09:02:00Z')
    insertDm('s-b-dm', 'user', `合同先走法务初审。${pad}`, '2026-11-04T11:00:00Z')
    insertDm('s-b-dm', 'assistant', `好的，等法务反馈。${pad}`, '2026-11-04T11:05:00Z')
    insertDm('s-b-dm', 'user', `初审通过了。${pad}`, '2026-11-06T14:00:00Z')
    insertDm('s-b-dm', 'assistant', `太好了，准备签约。${pad}`, '2026-11-06T14:05:00Z')

    state.llmQueue.push(
      [
        '【滚动检查点】',
        '(11-02 至 11-06) 杭州出差敲定 18 万报价，合同通过法务初审。',
        '【本段事件】',
        '杭州出差敲定客户 18 万报价并购买龙井茶，合同已通过法务初审。',
        '【关键实体】',
        '杭州,龙井茶,18万,法务初审'
      ].join('\n')
    )
    const sB1: SessionRow = {
      id: 's-b-dm',
      botId: ava.id,
      kind: 'dm',
      ref: null,
      summary: null,
      cutoffId: null,
      createdAt: NOW,
      updatedAt: NOW
    }
    expect(await forceCompact(ava, sB1)).toBe(true)
    const afterSB1 = db.prepare('SELECT summary, cutoff_id FROM sessions WHERE id = ?').get('s-b-dm') as {
      summary: string
      cutoff_id: number
    }

    insertGrp('g-delivery', 'user', null, '杭州项目现场验收一次性通过，准备开具增值税发票。', '2026-11-15T16:00:00Z')
    insertGrp('g-secret', 'user', null, '内部机密：明年杭州分部薪资预算调整。', '2026-11-15T16:30:00Z')
    insertDm('s-b-dm', 'user', `回上海复盘交付流程。${pad}`, '2026-11-18T10:00:00Z')
    insertDm('s-b-dm', 'assistant', `好的，开始复盘。${pad}`, '2026-11-18T10:05:00Z')
    insertDm('s-b-dm', 'user', `总结写进复盘文档。${pad}`, '2026-11-20T15:00:00Z')
    insertDm('s-b-dm', 'assistant', `已归档复盘文档。${pad}`, '2026-11-20T15:05:00Z')
    insertDm('s-b-dm', 'user', `本月交付收官。${pad}`, '2026-11-20T17:00:00Z')
    insertDm('s-b-dm', 'assistant', `辛苦啦！${pad}`, '2026-11-20T17:05:00Z')

    state.llmQueue.push(
      [
        '【滚动检查点】',
        '(11-18 至 11-20) 回上海完成交付复盘，本月收官。',
        '【本段事件】',
        '返回上海完成项目交付复盘并归档文档，本月交付收官。',
        '【关键实体】',
        '上海,交付复盘'
      ].join('\n')
    )
    expect(await forceCompact(ava, { ...sB1, summary: afterSB1.summary, cutoffId: afterSB1.cutoff_id })).toBe(true)

    // =========================================================================
    // 场景 C:「个人习惯、实时 UPDATE、夜间整理与长周期预算」(2026-10-15 ~ 2026-11-14, 跨 30 天)
    // =========================================================================
    const memDir = join(DATA_ROOT, 'memory')
    mkdirSync(join(memDir, 'owner'), { recursive: true })
    // 写入 1 条最早的「语气:」+ 1 条待实时 UPDATE 的旧偏好 + 24 条历史工作笔记(触发 2500 字预算截断)
    const oldNotes = [
      '- [2026-10-15] 语气:回复尽量短句直给，不要展开长篇客套',
      '- [2026-10-16] 周报每周五发到飞书群',
      ...Array.from(
        { length: 24 },
        (_, i) => `- [2026-10-${String((i % 15) + 16).padStart(2, '0')}] 历史笔记#${i + 1}:${'录'.repeat(120)}`
      )
    ]
    writeFileSync(join(memDir, `${momo.id}.md`), `${oldNotes.join('\n')}\n`)
    writeFileSync(join(memDir, 'shared.md'), '- [2026-10-20] 全岛文档统一用全角中文标点\n')

    // 实时 reviewTurn UPDATE(含跨 20 条窗口相关性召回) + 主 Bot UPDATE_SHARED 实时更新集体记忆
    state.llmQueue.push('UPDATE|2|周报改发邮件，周五 17:00 前发\nUPDATE_SHARED|1|全岛文档与接口文案统一用全角中文标点')
    await reviewTurn(momo, '行，就按你刚才说的，以后周报改发邮件，另外全岛文档和接口文案都统一用全角标点吧', '好的，周报改发邮件，标点规范也已同步更新。', [
      { role: 'user', content: '飞书群里周报太容易刷屏了' },
      { role: 'assistant', content: '那我们改成周五 17:00 前发邮件吧？' }
    ])

    state.llmQueue.push(
      'SHARED|非主Bot越权写集体记忆\nUPDATE_SHARED|1|非主Bot越权篡改集体记忆\nMEM|密钥是 sk-live-abcdef1234567890abcdef\nMEM|Ava 合法新笔记'
    )
    await reviewTurn(ava, '记住这个 key 和方案', '收到')

    ownerAddStatement('attention', '冲刺 12 月正式发版')

    // =========================================================================
    // 统计四项基线指标
    // =========================================================================
    const results: EvalCaseResult[] = []
    const record = (
      id: string,
      category: EvalCaseResult['category'],
      desc: string,
      passed: boolean,
      detail: string
    ): void => {
      results.push({ id, category, desc, passed, detail })
    }

    // ---- 1. 检索 Recall@5 (10 题) ----
    const r1 = searchOwnChat(db, ava.id, '茶', 5, botNameOf)
    record('R1', 'recall@5', '单字词「茶」召回龙井茶', r1.includes('龙井茶'), r1.slice(0, 60))

    const r2 = searchOwnChat(db, ava.id, '杭州', 5, botNameOf)
    record('R2', 'recall@5', '双字词「杭州」召回出差记录(回归老 bug)', r2.includes('18 万'), r2.slice(0, 60))

    const r3 = searchOwnChat(db, ava.id, '龙井', 5, botNameOf)
    record('R3', 'recall@5', '粘连子词「龙井」LIKE 兜底召回', r3.includes('龙井茶'), r3.slice(0, 60))

    const r4 = searchOwnChat(db, ava.id, '杭州 发票', 5, botNameOf)
    record('R4', 'recall@5', '多词 AND「杭州 发票」命中交付群', r4.includes('群聊「交付群」') && r4.includes('增值税发票'), r4.slice(0, 60))

    const r5 = searchOwnChat(db, ava.id, '薪资预算', 5, botNameOf)
    record('R5', 'recall@5', '权限隔离:未加入的私密群不得命中', !r5.includes('薪资预算'), r5.slice(0, 60))

    const r6 = searchOwnChat(db, momo.id, 'Cloudflare', 5, botNameOf)
    record('R6', 'recall@5', '任务会话出处标注「官网迁移」', r6.includes('任务「官网迁移」') && r6.includes('_headers'), r6.slice(0, 60))

    const r7 = searchOwnChat(db, momo.id, 'SQLITE_BUSY', 5, botNameOf)
    record('R7', 'recall@5', '有 caption 历史图片可被画面关键词检索', r7.includes('报错截图.png') && r7.includes('第 42 行'), r7.slice(0, 60))

    const r8 = searchOwnChat(db, momo.id, '三栏暗色看板', 5, botNameOf)
    record(
      'R8',
      'recall@5',
      '无 caption 降级图片(诚实暴露未生成描述时的视觉盲区)',
      r8.includes('草图.png'),
      r8.includes('草图.png') ? '命中' : '未命中(无 caption 预期短板)'
    )

    const r9 = searchOwnChat(db, momo.id, 'Developer ID', 5, botNameOf)
    record('R9', 'recall@5', '群聊压缩后检索「Developer ID」命中事件摘要与原文', r9.includes('架构讨论群') && r9.includes('release.mjs'), r9.slice(0, 60))

    const r10 = searchOwnChat(db, ava.id, '我昨天去了杭州出差顺便买了龙井茶', 5, botNameOf)
    record('R10', 'recall@5', '整句查询命中原文', r10.includes('报价 18 万'), r10.slice(0, 60))

    const r11 = searchOwnChat(db, ava.id, '杭州 火星', 5, botNameOf)
    record(
      'R11',
      'recall@5',
      '多词 AND 零命中时自动降级 OR 召回「杭州」并附部分词提示',
      r11.includes('部分词命中结果') && r11.includes('杭州'),
      r11.slice(0, 60)
    )

    const r12 = searchOwnChat(db, momo.id, '飞书群', 5, botNameOf, { memoryDir: memDir })
    record(
      'R12',
      'recall@5',
      'memoryDir 通道找回已归档的旧偏好历史(.history.md)',
      r12.includes('[记忆归档') && r12.includes('周报每周五发到飞书群'),
      r12.slice(0, 60)
    )

    // ---- 2. 压缩信息保留率 (6 题, 对比仅看覆盖式 summary vs 含 episode 检索) ----
    const finalSumA = (db.prepare('SELECT summary FROM sessions WHERE id = ?').get('s-a-dm') as { summary: string }).summary
    const finalSumB = (db.prepare('SELECT summary FROM sessions WHERE id = ?').get('s-b-dm') as { summary: string }).summary
    const epA1 = searchOwnChat(db, momo.id, 'LevelDB', 5, botNameOf)
    const epA2 = searchOwnChat(db, momo.id, 'SQLITE_BUSY', 5, botNameOf)
    const epA3 = searchOwnChat(db, momo.id, '封板', 5, botNameOf)
    const epB1 = searchOwnChat(db, ava.id, '法务初审', 5, botNameOf)
    const epB2 = searchOwnChat(db, ava.id, '交付复盘', 5, botNameOf)
    const epGrp = searchOwnChat(db, momo.id, 'Windows', 5, botNameOf)

    record('C1', 'compaction', '多轮压缩后早期里程碑 LevelDB(覆盖式 summary 已丢)仍由 episode 保留', !finalSumA.includes('LevelDB') && epA1.includes('[事件摘要'), epA1.slice(0, 60))
    record('C2', 'compaction', '多轮压缩后早期图文故障 SQLITE_BUSY 仍由 episode 保留', !finalSumA.includes('SQLITE_BUSY') && epA2.includes('[事件摘要'), epA2.slice(0, 60))
    record('C3', 'compaction', '最新压缩段「v2.0 封板」保留在 summary 与 episode', finalSumA.includes('封板') && epA3.includes('[事件摘要'), epA3.slice(0, 60))
    record('C4', 'compaction', '场景 B 早期里程碑「法务初审」(覆盖式 summary 已丢)仍由 episode 保留', !finalSumB.includes('法务初审') && epB1.includes('[事件摘要'), epB1.slice(0, 60))
    record('C5', 'compaction', '场景 B 最新段「交付复盘」保留', finalSumB.includes('复盘') && epB2.includes('[事件摘要'), epB2.slice(0, 60))
    record('C6', 'compaction', '群聊压缩里程碑「Windows 首版不签名」保留', epGrp.includes('[事件摘要') && epGrp.includes('Windows'), epGrp.slice(0, 60))

    // ---- 3. 冲突更新准确率 (6 题) ----
    const momoEntries = listMemory().bots.find((b) => b.botId === momo.id)!.entries
    const momoHistory = readFileSync(join(memDir, `${momo.id}.history.md`), 'utf8')
    const avaEntries = listMemory().bots.find((b) => b.botId === ava.id)!.entries
    const sharedEntries = listMemory().shared

    record(
      'U1',
      'conflict',
      'reviewTurn UPDATE 当场覆盖旧偏好(周报飞书→邮件)且旧文归档',
      momoEntries.some((e) => e.text === '周报改发邮件，周五 17:00 前发') &&
        !momoEntries.some((e) => e.text === '周报每周五发到飞书群') &&
        momoHistory.includes('周报每周五发到飞书群 → 改写替换'),
      momoEntries[1]?.text ?? ''
    )
    record(
      'U2',
      'conflict',
      '安全红线:非主 Bot 越权 SHARED/UPDATE_SHARED 与密钥注入均被拦截,合法条放行',
      !sharedEntries.some((e) => e.text.includes('越权')) &&
        !avaEntries.some((e) => e.text.includes('sk-live-')) &&
        avaEntries.some((e) => e.text === 'Ava 合法新笔记'),
      `ava=${avaEntries.length}, shared=${sharedEntries.length}`
    )

    const sharedHistory = readFileSync(join(memDir, 'shared.history.md'), 'utf8')
    record(
      'U7',
      'conflict',
      '主 Bot reviewTurn UPDATE_SHARED 实时更新集体记忆并归档旧文',
      sharedEntries.some((e) => e.text === '全岛文档与接口文案统一用全角中文标点') &&
        sharedHistory.includes('全岛文档统一用全角中文标点'),
      sharedEntries[0]?.text ?? 'missing'
    )

    const curOut = planCuration(
      [
        { line: 1, date: '2026-10-02', text: '旧偏好:回复要长' },
        { line: 2, date: '2026-10-18', text: '旧偏好:回复尽量长一点' },
        { line: 3, date: '2026-10-20', text: '已废弃工具路径 /old' }
      ],
      [
        { kind: 'merge', lines: [1, 2], text: '偏好:回复要详细' },
        { kind: 'reject', line: 3, reason: '路径已废弃' }
      ],
      '2026-11-25'
    )
    record(
      'U3',
      'conflict',
      '夜间整理 MERGE 保留原日期区间(10-02~10-18)且 REJECT 移出过期项',
      curOut.entries.length === 1 && curOut.entries[0]!.date === '2026-10-02~2026-10-18',
      JSON.stringify(curOut.entries)
    )

    const supOut = planCuration(
      [{ line: 1, date: '2026-10-05', text: '使用 Node 20' }],
      [{ kind: 'supersede', line: 1, text: '已升级至 Node 26' }],
      '2026-11-25'
    )
    record(
      'U4',
      'conflict',
      '夜间整理 SUPERSEDE 保留原事件日期(2026-10-05)',
      supOut.entries[0]!.date === '2026-10-05' && supOut.entries[0]!.text === '已升级至 Node 26',
      JSON.stringify(supOut.entries[0])
    )

    const note = memoryNote(momo.id) ?? ''
    record(
      'U5',
      'conflict',
      '长周期预算控制:保留最老「语气:」与最新条目,提示用 read_own_chat 回溯',
      note.includes('回复尽量短句直给') && note.includes('历史笔记#24:') && !note.includes('历史笔记#1:') && note.includes('read_own_chat'),
      `noteLen=${note.length}`
    )

    // 历史轮次图片标记行包含 caption(多模态记忆生效)
    const imgRow = db.prepare("SELECT attachments FROM messages WHERE content LIKE '%看下这张图%'").get() as {
      attachments: string
    }
    const imgLine = attachmentLines(JSON.parse(imgRow.attachments) as MessageAttachment[])
    record('U6', 'conflict', '历史图片标记行携带客观画面描述', imgLine.includes('（画面描述：') && imgLine.includes('SQLITE_BUSY'), imgLine.slice(0, 80))

    // ---- 4. 时间推理准确率 (6 题) ----
    const t1 = searchOwnChat(db, ava.id, '', 5, botNameOf, { since: '2026-11-01', until: '2026-11-05' })
    const t1EpIdx = t1.indexOf('[事件摘要')
    const t1MsgIdx = t1.indexOf('[#')
    record(
      'T1',
      'temporal',
      '纯时间段浏览(11-01~11-05):仅含首周且 episode 概览排在原文前',
      t1EpIdx >= 0 && t1MsgIdx > t1EpIdx && t1.includes('18万') && !t1.includes('上海'),
      `epIdx=${t1EpIdx}, msgIdx=${t1MsgIdx}, has18=${t1.includes('18万')}, hasSH=${t1.includes('上海')}`
    )

    const t2 = searchOwnChat(db, ava.id, '杭州', 5, botNameOf, { since: '2026-11-12', until: '2026-11-20' })
    record(
      'T2',
      'temporal',
      '关键词+时间段消歧:搜「杭州」(11-12~11-20)只命中验收不命中月初报价',
      t2.includes('增值税发票') && !t2.includes('报价 18 万'),
      t2.slice(0, 70)
    )

    const t3 = searchOwnChat(db, ava.id, '', 5, botNameOf, { since: '2026-12-01', until: '2026-12-10' })
    record('T3', 'temporal', '空时间区间返回明确无结果提示', t3.includes('没找到相关记录'), t3)

    record(
      'T4',
      'temporal',
      'memoryNote 注入保留日期前缀与近期关注日期',
      note.includes('[2026-10-15]') && note.includes('[2026-10-20]') && /-\s*\[\d{4}-\d{2}-\d{2}\]\s*冲刺 12 月正式发版/.test(note),
      'date prefixes checked'
    )

    // 构造跨日对话检查 gapMarker 与 currentTimeLine
    const ctxMsgs = buildContextMessages(momo, space, [], sA1, [
      { id: 1, sessionId: 's-a-dm', role: 'user', content: '昨天的话', reasoning: null, createdAt: '2026-11-01T09:00:00Z', kind: 'chat' },
      { id: 2, sessionId: 's-a-dm', role: 'user', content: '今天的话', reasoning: null, createdAt: '2026-11-03T09:00:00Z', kind: 'chat' }
    ] as ChatMessage[])
    const ctxText = ctxMsgs.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n')
    record(
      'T5',
      'temporal',
      '窗口内跨日动态插入 gapMarker 与尾部 currentTimeLine',
      ctxText.includes('已过约 2 天') && ctxText.includes('[当前时间:'),
      'gapMarker + currentTimeLine'
    )

    // 反序时间区间拦截
    const t6 = searchOwnChat(db, ava.id, '', 5, botNameOf, { since: '2026-11-20', until: '2026-11-01' })
    record('T6', 'temporal', '反序时间区间(since > until)被拦截提示', t6.includes('since 不能晚于 until'), t6)

    // ---- 汇总输出基线报告 ----
    const stats = (cat: EvalCaseResult['category']) => {
      const items = results.filter((r) => r.category === cat)
      const pass = items.filter((r) => r.passed).length
      return { pass, total: items.length, pct: ((pass / items.length) * 100).toFixed(1) }
    }
    const sRecall = stats('recall@5')
    const sCompact = stats('compaction')
    const sConflict = stats('conflict')
    const sTemporal = stats('temporal')
    const totalPass = results.filter((r) => r.passed).length

    const lines = [
      '',
      '================ Archipelago-LoCoMo 离线基线报告 ================',
      `检索 Recall@5    : ${sRecall.pass}/${sRecall.total} (${sRecall.pct}%)`,
      `压缩信息保留率   : ${sCompact.pass}/${sCompact.total} (${sCompact.pct}%)`,
      `冲突更新准确率   : ${sConflict.pass}/${sConflict.total} (${sConflict.pct}%)`,
      `时间推理准确率   : ${sTemporal.pass}/${sTemporal.total} (${sTemporal.pct}%)`,
      `总计             : ${totalPass}/${results.length} (${((totalPass / results.length) * 100).toFixed(1)}%)`,
      '-----------------------------------------------------------------',
      ...results.map(
        (r) => `[${r.passed ? 'PASS' : 'MISS'}] (${r.id}/${r.category}) ${r.desc}${r.passed ? '' : ` => ${r.detail}`}`
      )
    ]
    const report = lines.join('\n')
    const judgeNote = await maybeRunLlmJudge(report)
    console.log(judgeNote ? `${report}\n--- LLM-as-a-Judge ---\n${judgeNote}\n` : `${report}\n`)

    // 硬性基线门禁(防止后续回归):总分不低于 90%,压缩/冲突/时间均 100%,Recall@5 >= 90%(R8 为无 caption 已知短板)
    expect(sCompact.pass).toBe(sCompact.total)
    expect(sConflict.pass).toBe(sConflict.total)
    expect(sTemporal.pass).toBe(sTemporal.total)
    expect(sRecall.pass).toBeGreaterThanOrEqual(sRecall.total - 1)
  })
})
