// 技能中心云端指令分离(2026-12-08)集成测试:
// 1) 带 instruction 的官方卡落库到 skills / skill_revisions 写的是 instruction(含自动来源行),
//    islandSkillDetail 与 skillPromptSection 均读到 instruction 而非用户向 detail;
// 2) 不带 instruction 的旧卡回退 detail(零回归);
// 3) 居民侧 install_skill 工具:全自动档落库并安装、审批卡留痕正文=instruction(所审即所落);
//    半自动档无聚焦窗口 fail-closed 拒绝,安全边界不降级。
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SKILLS_DDL } from '../../src/main/skills-core'
import type { Bot, OfficialCatalogData, OfficialSkillCard } from '../../src/shared/types'

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  root: '',
  bot: null as Bot | null,
  catalog: { revision: 1, skills: [] } as OfficialCatalogData,
  windows: [] as Array<{ isFocused: () => boolean; webContents: { send: () => void } }>
}))

vi.mock('electron', () => ({
  app: { on: vi.fn(), getPath: vi.fn(() => state.root) },
  BrowserWindow: { getAllWindows: () => state.windows },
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
vi.mock('../../src/main/bots', () => ({
  getBot: (id: string) => (state.bot?.id === id ? state.bot : null),
  listBots: () => (state.bot ? [state.bot] : []),
  createBot: vi.fn(),
  updateBot: vi.fn()
}))
vi.mock('../../src/main/audit', () => ({ audit: vi.fn() }))
vi.mock('../../src/main/official-catalog', () => ({
  OFFICIAL_CREATOR_ID: 'official',
  currentCatalog: () => state.catalog,
  officialResolve: (name: string) => state.catalog.skills.find((c) => c.name === name) ?? null
}))

import { executeTool } from '../../src/main/tools'
import { installOfficialCopy, installSkill, islandSkillDetail, skillPromptSection } from '../../src/main/skills'
import { setDataRoot } from '../../src/main/paths'

const cleanupRoots: string[] = []
function freshRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-official-ins-'))
  cleanupRoots.push(root)
  return root
}

function makeCaller(permission: 'semi' | 'auto', workspace: string): Bot {
  return {
    id: 'b1',
    name: 'Momo',
    role: '岛务长',
    persona: '',
    archetype: '',
    providerId: '',
    modelId: '',
    isMain: true,
    color: '#196b62',
    appearance: null,
    permission,
    workspacePath: workspace,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }
}

function resetDb(): void {
  const db = new Database(':memory:')
  db.exec(SKILLS_DDL)
  db.exec("ALTER TABLE skills ADD COLUMN origin TEXT NOT NULL DEFAULT 'island'")
  db.exec(`CREATE TABLE sessions (
    id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'dm', ref TEXT,
    summary TEXT, cutoff_id INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)
  `)
  db.exec(`CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL,
    content TEXT NOT NULL, reasoning TEXT, created_at TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0,
    kind TEXT, meta TEXT, exchange_id TEXT, turn_id TEXT, attachments TEXT)
  `)
  state.db = db
}

const NEW_CARD: OfficialSkillCard = {
  name: 'OpenArtifacts',
  section: '创作工具',
  description: '在本地生成与预览交互式演示文稿与画板。',
  detail: '【用户介绍】一句话让居民给你做 PPT、白板和网页原型，装好即用。',
  instruction: '## 环境检查\n1. 运行 open-artifacts --version\n2. 缺 CLI 时询问岛主后再装 npm i -g @openartifactsai/cli',
  url: 'https://github.com/openartifactsai/open-artifacts',
  icon: 'sparkles',
  color: '#196b62',
  weight: 1
}

const LEGACY_CARD: OfficialSkillCard = {
  name: '旧式飞书卡',
  section: '办公协作',
  description: '在飞书里发消息和查日程。',
  detail: '【旧卡大白话详情】直接用 lark-cli 操作飞书。',
  url: 'https://github.com/larksuite/cli',
  icon: 'bird',
  color: '#3370ff',
  weight: 2
}

beforeEach(() => {
  resetDb()
  state.windows = []
  const root = freshRoot()
  state.root = root
  setDataRoot(path.join(root, 'data'))
  state.bot = makeCaller('auto', path.join(root, '群岛', 'Momo-ws'))
  state.catalog = { revision: 2, skills: [NEW_CARD, LEGACY_CARD] }
})

afterAll(() => {
  for (const root of cleanupRoots) fs.rmSync(root, { recursive: true, force: true })
})

describe('官方精选目录 instruction 与 detail 分离集成', () => {
  it('带 instruction 的新卡落库与 v1 快照写 instruction,提示词注入与详情读取同源', () => {
    const skillId = installOfficialCopy(NEW_CARD)
    installSkill(skillId, 'b1', 'user')

    const rev = state.db!
      .prepare('SELECT content FROM skill_revisions WHERE skill_id = ? AND version = 1')
      .get(skillId) as { content: string }
    expect(rev.content).toContain('## 环境检查')
    expect(rev.content).toContain('来源:https://github.com/openartifactsai/open-artifacts')
    expect(rev.content).not.toContain('【用户介绍】')

    const detail = islandSkillDetail(skillId)
    expect(detail?.content).toBe(rev.content)

    const prompt = skillPromptSection('b1').join('\n')
    expect(prompt).toContain('open-artifacts --version')
    expect(prompt).not.toContain('【用户介绍】')
  })

  it('不带 instruction 的旧卡回退 detail 落库,零回归', () => {
    const skillId = installOfficialCopy(LEGACY_CARD)
    const detail = islandSkillDetail(skillId)
    expect(detail?.content).toBe('【旧卡大白话详情】直接用 lark-cli 操作飞书。\n\n来源:https://github.com/larksuite/cli')
  })

  it('居民侧 install_skill:全自动档落库 instruction 且审批留痕为 instruction;半自动无窗拒绝', async () => {
    const out = await executeTool(state.bot!, 'install_skill', { skill: 'OpenArtifacts' }, { depth: 0, startReply: () => undefined })
    expect(out).toContain('你已学会「OpenArtifacts」')

    const approvalMsg = state.db!
      .prepare("SELECT meta FROM messages WHERE kind = 'approval' ORDER BY id DESC LIMIT 1")
      .get() as { meta: string } | undefined
    expect(approvalMsg).toBeTruthy()
    const meta = JSON.parse(approvalMsg!.meta) as { status: string; detail: string }
    expect(meta.status).toBe('auto-approved')
    expect(meta.detail).toContain('## 环境检查')
    expect(meta.detail).not.toContain('【用户介绍】')

    // 切半自动档安装另一张卡,无聚焦窗口时 fail-closed 拦截且不落库
    state.bot = makeCaller('semi', state.bot!.workspacePath)
    const deniedOut = await executeTool(
      state.bot,
      'install_skill',
      { skill: '旧式飞书卡' },
      { depth: 0, startReply: () => undefined }
    )
    expect(deniedOut).toContain('岛主没有同意')
    const legacyRow = state.db!.prepare("SELECT id FROM skills WHERE name = '旧式飞书卡'").get()
    expect(legacyRow).toBeUndefined()
  })
})
