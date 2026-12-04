// P1-5 分段事件日志(Episodic Memory)集成测试:
// 验证多轮压缩后,即便 sessions.summary / groups.summary 已被后续压缩覆盖,早期里程碑仍完整保存在
// session_episodes 并进 FTS5,可通过 searchOwnChat 按时间线/关键词/实体检索回溯。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import type { Bot, OfficialSkillCard } from '@shared/types'

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  replies: [] as string[],
  callCount: 0,
  catalog: { revision: 1, skills: [] as OfficialSkillCard[] }
}))

vi.mock('electron', () => ({
  app: { on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  Notification: class {},
  net: {},
  powerMonitor: { on: vi.fn() },
  dialog: {}
}))
vi.mock('../../src/main/store', () => ({
  getDb: () => state.db,
  closeDb: () => undefined,
  metaGet: () => null,
  metaSet: () => undefined,
  nowIso: () => '2026-11-25T10:00:00.000Z'
}))
vi.mock('../../src/main/auth', () => ({
  cloudModelWindow: () => 128000
}))
vi.mock('../../src/main/space', () => ({
  getSpace: () => ({ id: 'sp-1', name: '小岛', ownerName: '阿菲', createdAt: '2026-11-01T00:00:00Z' })
}))
vi.mock('../../src/main/paths', () => ({ requireDataRoot: () => '/tmp/qd-episodes-test' }))
vi.mock('../../src/main/ui-language', () => ({
  getUiLanguage: () => 'zh',
  setUiLanguage: (l: string) => l,
  onUiLanguageChanged: () => () => undefined
}))
vi.mock('../../src/main/official-catalog', () => ({
  OFFICIAL_CREATOR_ID: 'official',
  currentCatalog: () => state.catalog,
  isCatalogStale: () => false,
  officialResolve: () => null
}))
vi.mock('../../src/main/llm', () => ({
  chatOnce: vi.fn(async () => {
    state.callCount++
    return {
      content: state.replies.shift() ?? '默认摘要',
      finishReason: 'stop'
    }
  }),
  llmContentChars: (c: unknown) => (typeof c === 'string' ? c.length : JSON.stringify(c).length),
  llmCredentials: () => ({ baseUrl: 'https://llm.invalid', apiKey: 'synthetic-key' })
}))

import { forceCompact, forceCompactGroup, parseCompactionOutput } from '../../src/main/steward'
import { migrateChatFts, migrateEpisodesFts, searchOwnChat } from '../../src/main/chat-search-core'
import { SKILLS_DDL } from '../../src/main/skills-core'
import { MCP_DDL } from '../../src/main/mcp-core'
import { TASK_THREADS_DDL } from '../../src/main/task-threads'
import type { SessionRow } from '../../src/main/sessions'

const NOW = '2026-11-01T00:00:00.000Z'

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

function freshDb(): Database.Database {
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
  db.prepare(
    "INSERT INTO bots (id, name, role, persona, provider_id, model_id, is_main, color, permission, workspace_path, archetype, created_at, updated_at) VALUES (?, 'Momo', '岛务长', '', 'archipelago', 'deepseek-flash', 1, '#2f6b63', 'semi', '/tmp/ws-momo', 'sunshine', ?, ?)"
  ).run(momo.id, NOW, NOW)
  migrateChatFts(db)
  migrateEpisodesFts(db)
  return db
}

beforeEach(() => {
  state.db = freshDb()
  state.replies = []
  state.callCount = 0
})

describe('P1-5 分段事件日志(session_episodes)', () => {
  it('多轮压缩后,覆盖式 summary 已丢掉早期里程碑,但 session_episodes 仍完整可检', async () => {
    const db = state.db!
    const sessionId = 's-dm-1'
    db.prepare('INSERT INTO sessions (id, bot_id, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(sessionId, momo.id, 'dm', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')

    // 第一阶段对话(11-01 ~ 11-02):敲定架构选型(每条足够长以超过 FORCE_KEEP_BUDGET=1200)
    const pad = '详'.repeat(400)
    const round1Msgs: [string, string, string][] = [
      ['user', `我们确定本地存储使用 SQLite WAL 方案，放弃 LevelDB。${pad}`, '2026-11-01T09:00:00Z'],
      ['assistant', `明白，本地存储定为 SQLite WAL。${pad}`, '2026-11-01T09:05:00Z'],
      ['user', `离线检索采用 FTS5 分词底座。${pad}`, '2026-11-02T10:00:00Z'],
      ['assistant', `好的，FTS5 分词底座已确认。${pad}`, '2026-11-02T10:05:00Z'],
      ['user', `先进入开发阶段吧。${pad}`, '2026-11-02T11:00:00Z'],
      ['assistant', `收到，开始推进。${pad}`, '2026-11-02T11:05:00Z']
    ]
    for (const [role, content, ts] of round1Msgs) {
      db.prepare('INSERT INTO messages (session_id, role, content, created_at, kind) VALUES (?, ?, ?, ?, ?)')
        .run(sessionId, role, content, ts, 'chat')
    }

    // 第 1 次压缩:单次结构化输出同时产出检查点 summary 与独立 episode
    state.replies = [
      [
        '【滚动检查点】',
        '(11-01 至 11-02) 确定本地存储使用 SQLite WAL 与 FTS5。',
        '【本段事件】',
        '架构立项：确定本地存储使用 SQLite WAL 方案并放弃 LevelDB，检索采用 FTS5。',
        '【关键实体】',
        'SQLite,WAL,LevelDB,FTS5'
      ].join('\n')
    ]
    const session1: SessionRow = {
      id: sessionId,
      botId: momo.id,
      kind: 'dm',
      ref: null,
      summary: null,
      cutoffId: null,
      createdAt: NOW,
      updatedAt: NOW
    }
    expect(await forceCompact(momo, session1)).toBe(true)
    expect(state.callCount).toBe(1)

    // 读取推进后的 session 行
    const after1 = db.prepare('SELECT summary, cutoff_id FROM sessions WHERE id = ?').get(sessionId) as {
      summary: string
      cutoff_id: number
    }

    // 第二阶段对话(11-15 ~ 11-18):完全不同的话题(发布与官网)
    const round2Msgs: [string, string, string][] = [
      ['user', `官网定在 Cloudflare Pages 部署，域名 qundao.app。${pad}`, '2026-11-15T14:00:00Z'],
      ['assistant', `明白，Cloudflare Pages 上线 qundao.app。${pad}`, '2026-11-15T14:05:00Z'],
      ['user', `发版前要跑完能力版本门禁。${pad}`, '2026-11-18T16:00:00Z'],
      ['assistant', `好的，发版前跑能力门禁。${pad}`, '2026-11-18T16:05:00Z'],
      ['user', `准备打 tag 发版。${pad}`, '2026-11-18T17:00:00Z'],
      ['assistant', `收到。${pad}`, '2026-11-18T17:05:00Z']
    ]
    for (const [role, content, ts] of round2Msgs) {
      db.prepare('INSERT INTO messages (session_id, role, content, created_at, kind) VALUES (?, ?, ?, ?, ?)')
        .run(sessionId, role, content, ts, 'chat')
    }

    // 第 2 次压缩:故意让新 summary 覆盖掉早期 LevelDB 里程碑细节(仍是单次 LLM 调用)
    state.replies = [
      [
        '【滚动检查点】',
        '(11-15 至 11-18) 官网上线 Cloudflare Pages (qundao.app)，准备发版。',
        '【本段事件】',
        '发版与官网：官网部署到 Cloudflare Pages (qundao.app)，发版前执行能力门禁。',
        '【关键实体】',
        'Cloudflare Pages,qundao.app,能力门禁'
      ].join('\n')
    ]
    const session2: SessionRow = { ...session1, summary: after1.summary, cutoffId: after1.cutoff_id }
    expect(await forceCompact(momo, session2)).toBe(true)
    expect(state.callCount).toBe(2)

    // 验证 sessions.summary 已不再包含早期 LevelDB 里程碑
    const finalSession = db.prepare('SELECT summary FROM sessions WHERE id = ?').get(sessionId) as { summary: string }
    expect(finalSession.summary).not.toContain('LevelDB')

    // 但 session_episodes 保存了全部两段独立里程碑
    const eps = db.prepare('SELECT * FROM session_episodes ORDER BY id ASC').all() as {
      start_at: string
      end_at: string
      summary: string
      entities: string
    }[]
    expect(eps).toHaveLength(2)
    expect(eps[0]!.start_at).toBe('2026-11-01T09:00:00Z')
    expect(eps[0]!.entities).toContain('LevelDB')
    expect(eps[1]!.entities).toContain('qundao.app')

    // 通过 searchOwnChat 仍能精准检索到早期里程碑(即便没进 messages_fts!)
    const recall = searchOwnChat(db, momo.id, 'LevelDB', 5, () => 'Momo')
    expect(recall).toContain('[事件摘要 #e1')
    expect(recall).toContain('2026-11-01 09:00 ~')
    expect(recall).toContain('架构立项')
    expect(recall).toContain('关键实体:SQLite,WAL,LevelDB,FTS5')
  })

  it('群聊压缩写入 group episode,仅群成员可检索、非成员不可见', async () => {
    const db = state.db!
    db.prepare('INSERT INTO groups (id, name, admin_bot_id, created_at) VALUES (?, ?, ?, ?)')
      .run('g-1', '架构群', momo.id, NOW)
    db.prepare('INSERT INTO group_members (group_id, bot_id, added_at) VALUES (?, ?, ?)').run('g-1', momo.id, NOW)

    const pad = '群'.repeat(400)
    for (let i = 0; i < 6; i++) {
      db.prepare('INSERT INTO group_messages (group_id, sender_type, bot_id, content, created_at) VALUES (?, ?, ?, ?, ?)')
        .run('g-1', i % 2 === 0 ? 'user' : 'bot', i % 2 === 0 ? null : momo.id, `群讨论第${i + 1}条 ${pad}`, `2026-11-10T0${i + 1}:00:00Z`)
    }

    state.replies = [
      [
        '【滚动检查点】',
        '(11-10) 群内敲定插件市场方案。',
        '【本段事件】',
        '架构群敲定插件市场首版接入规范。',
        '【关键实体】',
        '插件市场,架构群'
      ].join('\n')
    ]
    expect(await forceCompactGroup(momo, 'g-1')).toBe(true)
    expect(state.callCount).toBe(1)

    const memberHit = searchOwnChat(db, momo.id, '插件市场', 5, () => 'Momo')
    expect(memberHit).toContain('[事件摘要 #e1')
    expect(memberHit).toContain('群聊「架构群」')

    const outsiderHit = searchOwnChat(db, 'bot-outsider', '插件市场', 5, () => 'Momo')
    expect(outsiderHit).toBe('没找到相关记录,可以换一组关键词或调整时间范围再试。')
  })

  it('老库迁移幂等:已有覆盖式 summary 的旧库不会伪造历史 episode', () => {
    const db = state.db!
    // 重复调用 migrateEpisodesFts 幂等无副作用
    migrateEpisodesFts(db)
    const count = (db.prepare('SELECT COUNT(*) AS c FROM session_episodes').get() as { c: number }).c
    expect(count).toBe(0)
  })

  it('边界 5 降级解析:模型未输出分段标记时自动退回纯文本检查点并复用为事件摘要', () => {
    const fallback = parseCompactionOutput('(11-01 至 11-05) 纯文本摘要无分段标记。')
    expect(fallback.summary).toBe('(11-01 至 11-05) 纯文本摘要无分段标记。')
    expect(fallback.episodeSummary).toBe('(11-01 至 11-05) 纯文本摘要无分段标记。')
    expect(fallback.entities).toBe('')
  })
})
