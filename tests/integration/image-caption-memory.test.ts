// P2-7 历史图片轻量文字记忆(Caption)集成测试:
// 1. generateImageCaptionsAsync 异步生成 caption 落库并刷新 FTS5 索引;
// 2. 后续历史轮次(attachmentLines)、全文检索(searchOwnChat)与压缩摘要(summarizeDm)都能读到 caption;
// 3. 模型调用失败或无 caption 时优雅降级为原格式,不抛错不阻塞。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import type { Bot, MessageAttachment, OfficialSkillCard } from '@shared/types'

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  reply: '',
  shouldFail: false,
  capturedTranscript: '',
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
  metaGet: () => null,
  metaSet: () => undefined,
  nowIso: () => '2026-11-20T10:00:00.000Z'
}))
vi.mock('../../src/main/auth', () => ({ cloudModelWindow: () => 128000 }))
vi.mock('../../src/main/space', () => ({
  getSpace: () => ({ id: 'sp-1', name: '小岛', ownerName: '阿菲', createdAt: '2026-11-01T00:00:00Z' })
}))
vi.mock('../../src/main/paths', () => ({ requireDataRoot: () => '/tmp/qd-img-caption' }))
vi.mock('../../src/main/ui-language', () => ({
  getUiLanguage: () => 'zh',
  setUiLanguage: (l: string) => l,
  onUiLanguageChanged: () => () => undefined
}))
vi.mock('../../src/main/ui-strings', () => ({ uiStr: (k: string) => k }))
vi.mock('../../src/main/official-catalog', () => ({
  OFFICIAL_CREATOR_ID: 'official',
  currentCatalog: () => state.catalog,
  isCatalogStale: () => false,
  officialResolve: () => null
}))
vi.mock('../../src/main/llm', () => ({
  chatOnce: vi.fn(async (opts: { messages: { role: string; content: unknown }[] }) => {
    if (state.shouldFail) throw new Error('upstream vision error')
    const userMsg = opts.messages.find((m) => m.role === 'user')?.content
    if (typeof userMsg === 'string' && userMsg.includes('【需要压缩的对话】')) {
      state.capturedTranscript = userMsg
    }
    return { content: state.reply, finishReason: 'stop' }
  }),
  llmContentChars: (c: unknown) => (typeof c === 'string' ? c.length : JSON.stringify(c).length),
  llmCredentials: () => ({ baseUrl: 'https://llm.invalid', apiKey: 'synthetic-key' })
}))

import { attachmentLines, parseAttachments } from '@shared/attachments-core'
import { generateImageCaptionsAsync } from '../../src/main/attachments'
import { indexMessageFts, migrateChatFts, migrateEpisodesFts, searchOwnChat } from '../../src/main/chat-search-core'
import { forceCompact } from '../../src/main/steward'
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
  state.reply = ''
  state.shouldFail = false
  state.capturedTranscript = ''
})

describe('P2-7 历史图片轻量文字记忆(caption)', () => {
  it('有 caption 的历史图片:拼入历史标记行、可被 read_own_chat 检索、且进入压缩摘要', async () => {
    const db = state.db!
    db.prepare('INSERT INTO sessions (id, bot_id, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('s-img', momo.id, 'dm', NOW, NOW)

    const imgAtt: MessageAttachment = {
      kind: 'image',
      path: '/tmp/nonexistent-screenshot.png',
      name: '报错截图.png'
    }
    const info = db
      .prepare('INSERT INTO messages (session_id, role, content, created_at, kind, attachments) VALUES (?, ?, ?, ?, ?, ?)')
      .run('s-img', 'user', '帮我看看这张图怎么回事', '2026-11-10T09:00:00Z', 'chat', JSON.stringify([imgAtt]))
    const msgId = Number(info.lastInsertRowid)
    indexMessageFts(db, msgId, '帮我看看这张图怎么回事')

    // 异步生成 caption(本地文件不存在时自动退回从当轮问答提取)
    state.reply = '终端报错截图，显示 SQLITE_BUSY 数据库锁冲突，发生在迁移脚本第 42 行。'
    const ok = await generateImageCaptionsAsync({
      table: 'messages',
      messageId: msgId,
      bot: momo,
      userText: '帮我看看这张图怎么回事',
      assistantText: '这是 SQLITE_BUSY 锁冲突，检查迁移脚本第 42 行。',
      attachments: [imgAtt]
    })
    expect(ok).toBe(true)

    // 1. 后续历史轮次标记行包含画面描述
    const row = db.prepare('SELECT attachments FROM messages WHERE id = ?').get(msgId) as { attachments: string }
    const parsed = parseAttachments(row.attachments)
    expect(attachmentLines(parsed)).toBe(
      '\n[图片] 报错截图.png:/tmp/nonexistent-screenshot.png（画面描述：终端报错截图，显示 SQLITE_BUSY 数据库锁冲突，发生在迁移脚本第 42 行。）'
    )

    // 2. 正文没提「SQLITE_BUSY」或「锁冲突」,但靠 caption 的 FTS 索引可精准检索到
    const hit = searchOwnChat(db, momo.id, 'SQLITE_BUSY', 5, () => 'Momo')
    expect(hit).toContain('帮我看看这张图怎么回事')
    expect(hit).toContain('数据库锁冲突')
    expect(searchOwnChat(db, momo.id, '锁冲突', 5, () => 'Momo')).toContain('报错截图.png')

    // 3. 压缩摘要时 transcript 带入图片画面描述
    const pad = '详'.repeat(450)
    for (let i = 0; i < 5; i++) {
      db.prepare('INSERT INTO messages (session_id, role, content, created_at, kind) VALUES (?, ?, ?, ?, ?)')
        .run('s-img', i % 2 === 0 ? 'assistant' : 'user', `后续排查第${i + 1}条 ${pad}`, `2026-11-10T09:0${i + 1}:00Z`, 'chat')
    }
    state.reply = '(11-10) 排查 SQLITE_BUSY 锁冲突。'
    const session: SessionRow = {
      id: 's-img',
      botId: momo.id,
      kind: 'dm',
      ref: null,
      summary: null,
      cutoffId: null,
      createdAt: NOW,
      updatedAt: NOW
    }
    await forceCompact(momo, session)
    expect(state.capturedTranscript).toContain('（画面描述：终端报错截图，显示 SQLITE_BUSY 数据库锁冲突')
  })

  it('无 caption / 生成失败时优雅降级:不抛错且标记行与现有一致', async () => {
    const db = state.db!
    db.prepare('INSERT INTO sessions (id, bot_id, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('s-fallback', momo.id, 'dm', NOW, NOW)

    const imgAtt: MessageAttachment = {
      kind: 'image',
      path: '/tmp/no-caption.png',
      name: '设计稿.png'
    }
    const info = db
      .prepare('INSERT INTO messages (session_id, role, content, created_at, kind, attachments) VALUES (?, ?, ?, ?, ?, ?)')
      .run('s-fallback', 'user', '看下这张设计稿', '2026-11-11T09:00:00Z', 'chat', JSON.stringify([imgAtt]))
    const msgId = Number(info.lastInsertRowid)

    state.shouldFail = true
    const ok = await generateImageCaptionsAsync({
      table: 'messages',
      messageId: msgId,
      bot: momo,
      userText: '看下这张设计稿',
      assistantText: '整体排版不错。',
      attachments: [imgAtt]
    })
    expect(ok).toBe(false)

    const row = db.prepare('SELECT attachments FROM messages WHERE id = ?').get(msgId) as { attachments: string }
    const parsed = parseAttachments(row.attachments)
    expect(parsed?.[0]?.caption).toBeUndefined()
    expect(attachmentLines(parsed)).toBe('\n[图片] 设计稿.png:/tmp/no-caption.png')
  })
})
