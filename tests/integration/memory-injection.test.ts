// 记忆挂消息侧契约(方案 - Linger 借鉴三件套 2026-11-19,批次②):
// - 消息序:记忆 system 消息在全部逐字历史之后、当前时间行之前——检查点仍在历史前;
// - 缓存契约本体:记忆写入(review 落盘/档案管家/岛主手改)后重建上下文,记忆之前的全部消息
//   逐字节不变,变化只落在末尾——「记忆不打穿历史前缀」的验收(与 tool-cache-contract 的 tools
//   契约互补:tools 排最前、记忆排最后,两轴都稳则全量前缀稳);
// - 群聊路径 buildGroupTurnContext 未导出,以源码契约静态锁「记忆在群转写后、时间行前」。
// 夹具同 prompt-contract(内存库 + electron 五件套 mock),memory 走真实文件读写。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import type { Bot, ChatMessage, OfficialSkillCard, SpaceInfo } from '@shared/types'

const DATA_ROOT = '/tmp/qd-memory-injection'

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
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
  nowIso: () => new Date().toISOString()
}))
vi.mock('../../src/main/paths', () => ({ requireDataRoot: () => DATA_ROOT }))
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

import { buildContextMessages } from '../../src/main/steward'
import {
  OWN_MEMORY_BUDGET,
  SHARED_MEMORY_BUDGET,
  addMemory,
  memoryForPrompt,
  memoryNote,
  ownerAddStatement
} from '../../src/main/memory'
import type { SessionRow } from '../../src/main/sessions'
import type { LlmMessage } from '../../src/main/llm'
import { SKILLS_DDL } from '../../src/main/skills-core'
import { MCP_DDL } from '../../src/main/mcp-core'

/** LlmMessage.content 可能是多模态分段,统一文本化后做 includes 断言 */
const textOf = (m: LlmMessage): string => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))

// ---- 夹具 ----

const NOW = '2026-11-19T00:00:00.000Z'

const momo: Bot = {
  id: 'bot-memo',
  name: 'Momo',
  role: '调度',
  persona: '你做事喜欢先列清单。',
  archetype: 'genki',
  providerId: 'archipelago',
  modelId: 'glm-4.7',
  isMain: true,
  color: '#2f6b63',
  appearance: null,
  permission: 'semi',
  workspacePath: '/tmp/qd-momo-ws',
  createdAt: NOW,
  updatedAt: NOW
}

const space: SpaceInfo = { id: 'sp-1', name: '小岛', ownerName: '阿菲', createdAt: NOW }

const chat = (id: number, role: 'user' | 'assistant', content: string): ChatMessage => ({
  id,
  sessionId: 's-dm',
  role,
  content,
  reasoning: null,
  createdAt: `2026-11-19T09:${String(id).padStart(2, '0')}:00`,
  kind: 'chat'
})

const session = (over: Partial<SessionRow> = {}): SessionRow => ({
  id: 's-dm',
  botId: momo.id,
  kind: 'dm',
  ref: null,
  summary: null,
  cutoffId: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...over
})

function freshDb(): Database.Database {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE bots (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT '', persona TEXT NOT NULL DEFAULT '',
      provider_id TEXT NOT NULL, model_id TEXT NOT NULL, is_main INTEGER NOT NULL DEFAULT 0,
      color TEXT NOT NULL, permission TEXT NOT NULL DEFAULT 'workspace', workspace_path TEXT,
      appearance TEXT, archetype TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
    );
    ${SKILLS_DDL}
  `)
  db.exec("ALTER TABLE skills ADD COLUMN origin TEXT NOT NULL DEFAULT 'island'")
  db.exec(MCP_DDL)
  db.prepare(
    "INSERT INTO bots (id, name, role, persona, provider_id, model_id, is_main, color, permission, workspace_path, archetype, created_at, updated_at) VALUES (?, 'Momo', '调度', '', 'archipelago', 'glm-4.7', 1, '#2f6b63', 'semi', '/tmp/qd-momo-ws', 'genki', ?, ?)"
  ).run(momo.id, NOW, NOW)
  return db
}

beforeEach(() => {
  rmSync(DATA_ROOT, { recursive: true, force: true })
  state.db = freshDb()
  state.catalog = { revision: 1, skills: [] }
})

// ---- 消息序:记忆在历史后、时间行前 ----

describe('记忆注入位置(批次②)', () => {
  it('消息序:S1 → S2 → 检查点 → 历史 → 记忆 → 时间行', () => {
    addMemory(momo.id, '岛主的周报要发到飞书')
    addMemory('shared', '全岛统一用中文写周报')
    const history = [chat(1, 'user', '早'), chat(2, 'assistant', '早呀'), chat(3, 'user', '帮我排下今天的活')]
    const messages = buildContextMessages(
      momo,
      space,
      [],
      session({ summary: '(11-10 至 11-18) 之前聊了立项', cutoffId: 1 }),
      history
    )
    const idx = {
      s1: messages.findIndex((m) => textOf(m).includes('你是「Momo」')),
      s2: messages.findIndex((m) => textOf(m).includes('[当前状态')),
      checkpoint: messages.findIndex((m) => textOf(m).includes('之前聊了立项')),
      memory: messages.findIndex((m) => textOf(m).includes('周报要发到飞书'))
    }
    // 时间行=S1 里也预告过该格式,按「最后一条且以此开头」定位
    const timeIdx = messages.length - 1
    expect(textOf(messages[timeIdx]!).startsWith('[当前时间:')).toBe(true)
    expect(idx.s1).toBe(0)
    expect(idx.s2).toBe(1)
    expect(idx.checkpoint).toBeGreaterThan(idx.s2)
    // 记忆必须排在全部历史角色消息之后、时间行之前
    const lastChatIdx = messages.reduce((acc, m, i) => (m.role === 'user' || m.role === 'assistant' ? i : acc), -1)
    expect(idx.memory).toBeGreaterThan(lastChatIdx)
    expect(idx.memory).toBeLessThan(timeIdx)
  })

  it('缓存契约本体:记忆写入后重建,记忆之前的全部消息逐字节不变', () => {
    const history = [chat(1, 'user', '早'), chat(2, 'assistant', '早呀'), chat(3, 'user', '帮我排下今天的活')]
    const build = () =>
      buildContextMessages(momo, space, [], session({ summary: '旧摘要', cutoffId: 1 }), history)
    addMemory(momo.id, '岛主喜欢早上先看简报')
    const before = build()
    // 回合后 review 落了一条新记忆(memoryNote 变化),再建上下文
    addMemory(momo.id, '岛主的周报要发到飞书')
    const after = build()
    const memBefore = before.findIndex((m) => textOf(m).includes('喜欢早上先看简报'))
    const memAfter = after.findIndex((m) => textOf(m).includes('周报要发到飞书'))
    expect(memBefore).toBeGreaterThan(0)
    expect(memAfter).toBe(memBefore) // 位置不变(都在历史后)
    expect(JSON.stringify(after.slice(0, memAfter))).toBe(JSON.stringify(before.slice(0, memBefore)))
    expect(textOf(after[memAfter]!)).not.toBe(textOf(before[memBefore]!))
  })

  it('无记忆时不注入记忆消息(不产噪音空段)', () => {
    const messages = buildContextMessages(momo, space, [], session(), [chat(1, 'user', '早')])
    expect(messages.some((m) => textOf(m).includes('工作笔记') || textOf(m).includes('集体记忆'))).toBe(false)
  })

  it('P0-2 时间感:memoryForPrompt/memoryNote 保留日期前缀,ownerNote 为近期关注与近期变更项带日期', () => {
    const memDir = join(DATA_ROOT, 'memory')
    mkdirSync(join(memDir, 'owner'), { recursive: true })
    writeFileSync(join(memDir, `${momo.id}.md`), '- [2026-10-12] 语气:说话直接点\n- [2026-11-02~2026-11-18] 周报改为周五发飞书\n')
    writeFileSync(join(memDir, 'shared.md'), '- [2026-11-05] 全岛统一使用全角中文标点\n')
    // 写一份含「陈旧稳定条目 + 近期关注 + 取代变更项」的岛主档案
    writeFileSync(
      join(memDir, 'owner', 'profile.json'),
      JSON.stringify({
        nextId: 4,
        statements: [
          {
            id: 's1',
            section: 'identity',
            text: '岛主是独立开发者',
            sources: [],
            firstSeen: '2025-01-10',
            lastConfirmed: '2025-01-10'
          },
          {
            id: 's2',
            section: 'preference',
            text: '岛主已改喝无咖啡因茶',
            sources: ['o2'],
            firstSeen: '2025-06-01',
            lastConfirmed: '2025-06-01',
            supersedes: 's0'
          }
        ],
        history: []
      })
    )
    ownerAddStatement('attention', '正在冲刺 12 月新版本发布')

    const promptMem = memoryForPrompt(momo.id)
    expect(promptMem.own).toContain('[2026-10-12] 语气:说话直接点')
    expect(promptMem.own).toContain('[2026-11-02~2026-11-18] 周报改为周五发飞书')
    expect(promptMem.shared).toContain('[2026-11-05] 全岛统一使用全角中文标点')

    const note = memoryNote(momo.id) ?? ''
    expect(note).toContain('- [2026-10-12] 说话直接点')
    expect(note).toContain('- [2026-11-02~2026-11-18] 周报改为周五发飞书')
    expect(note).toContain('- [2026-11-05] 全岛统一使用全角中文标点')
    // 近期关注带日期
    expect(note).toMatch(/- \[\d{4}-\d{2}-\d{2}\] 正在冲刺 12 月新版本发布/)
    // 取代过旧条的变更项带日期
    expect(note).toContain('- [2025-06-01] 岛主已改喝无咖啡因茶')
    // 久远且未变更的稳定身份不强加日期噪音
    expect(note).toContain('- 岛主是独立开发者')
    expect(note).not.toContain('[2025-01-10] 岛主是独立开发者')
  })

  it('P0-3 注入预算:shared/own 超预算时优先保留「语气:」与最近条目,并提示用 read_own_chat 回溯', () => {
    const memDir = join(DATA_ROOT, 'memory')
    mkdirSync(memDir, { recursive: true })
    // 构造远超 2500 字的 shared 记忆(旧条在前,新条在后)
    const sharedLines = Array.from(
      { length: 25 },
      (_, i) => `- [2026-11-${String(i + 1).padStart(2, '0')}] 集体约定#${i + 1}:${'约'.repeat(140)}`
    )
    writeFileSync(join(memDir, 'shared.md'), `${sharedLines.join('\n')}\n`)

    // 构造远超 2500 字的 own 记忆:最老的条目是「语气:」,后面是 25 条普通工作笔记
    const ownLines = [
      '- [2026-09-01] 语气:永远保持直白简洁',
      ...Array.from(
        { length: 25 },
        (_, i) => `- [2026-11-${String(i + 1).padStart(2, '0')}] 工作笔记#${i + 1}:${'记'.repeat(140)}`
      )
    ]
    writeFileSync(join(memDir, `${momo.id}.md`), `${ownLines.join('\n')}\n`)

    const note = memoryNote(momo.id) ?? ''
    // 集体记忆:保留最新条目,淘汰最早条目,并提示可用 read_own_chat 回溯
    expect(note).toContain('集体约定#25:')
    expect(note).not.toContain('集体约定#1:')
    expect(note).toContain('较早的集体记忆因预算未展开')
    expect(note).toContain('read_own_chat')

    // 私有记忆:最老的「语气:」依然被优先保留,同时保留最新工作笔记、淘汰最早工作笔记
    expect(note).toContain('永远保持直白简洁')
    expect(note).toContain('工作笔记#25:')
    expect(note).not.toContain('工作笔记#1:')
    expect(note).toContain('较早的工作笔记因预算未展开')

    // 验证整体长度受预算约束(含节标题与提示句留少量余量)
    expect(note.length).toBeLessThan(SHARED_MEMORY_BUDGET + OWN_MEMORY_BUDGET + 500)
  })

  it('岛主档案存在未整理的 pending 观察(未满 5 条)时仍立即可见,消除知识更新盲窗', () => {
    const ownerDir = join(DATA_ROOT, 'memory', 'owner')
    mkdirSync(ownerDir, { recursive: true })
    writeFileSync(
      join(ownerDir, 'profile.json'),
      JSON.stringify({
        nextId: 2,
        statements: [
          {
            id: 's1',
            section: 'identity',
            text: '岛主目前居住在北京',
            sources: ['o1'],
            firstSeen: '2026-10-01',
            lastConfirmed: '2026-10-01'
          }
        ],
        history: []
      })
    )
    writeFileSync(
      join(ownerDir, 'observations.json'),
      JSON.stringify({
        nextId: 3,
        items: [
          {
            id: 'o2',
            date: '2026-11-20',
            botName: 'Momo',
            text: '岛主刚搬去上海工作',
            status: 'pending'
          }
        ]
      })
    )

    const note = memoryNote(momo.id) ?? ''
    expect(note).toContain('岛主目前居住在北京')
    expect(note).toContain('近期新观察(待整理，与旧条冲突时以新为准):')
    expect(note).toContain('[2026-11-20] 岛主刚搬去上海工作')
  })
})

// ---- 群聊路径:源码契约静态锁(buildGroupTurnContext 未导出)----

describe('群聊记忆注入位置(源码契约)', () => {
  it('groups.ts:记忆 push 在群转写循环之后、currentTimeLine 之前', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'src', 'main', 'groups.ts'), 'utf8')
    const loopAt = src.indexOf('for (let i = 0; i < rows.length; i++)')
    const memoryAt = src.indexOf('const memory = memoryNote(bot.id)')
    const timeAt = src.indexOf('context.push({ role: \'user\', content: currentTimeLine() })')
    expect(loopAt).toBeGreaterThanOrEqual(0)
    expect(memoryAt).toBeGreaterThan(loopAt)
    expect(timeAt).toBeGreaterThan(memoryAt)
  })
})
