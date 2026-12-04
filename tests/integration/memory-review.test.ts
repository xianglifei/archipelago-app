// P1-4 记忆管家升级回归测试:
// 1. 附带最近 2~3 轮前文对话用于跨轮指代消解;
// 2. 附带当前工作笔记并支持 UPDATE|行号|新内容 当场原地更新(旧文进 history,保留日期区间);
// 3. 安全红线:非主 Bot 越权 SHARED 拒收、密钥/私钥程序级拦截、单轮最多 3 条操作上限、越界行号忽略。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Bot } from '@shared/types'

const DATA_ROOT = '/tmp/qd-memory-review'

const state = vi.hoisted(() => ({
  meta: new Map<string, unknown>(),
  reply: 'NONE',
  lastMessages: [] as { role: string; content: string }[],
  sentEvents: [] as string[]
}))

vi.mock('electron', () => ({
  app: { on: vi.fn() },
  BrowserWindow: {
    getAllWindows: () => [{ webContents: { send: (ch: string) => void state.sentEvents.push(ch) } }]
  },
  Notification: class {},
  net: {},
  powerMonitor: { on: vi.fn() },
  dialog: {}
}))
vi.mock('../../src/main/store', () => ({
  getDb: () => null,
  closeDb: () => undefined,
  metaGet: <T,>(key: string): T | null => (state.meta.has(key) ? (state.meta.get(key) as T) : null),
  metaSet: (key: string, value: unknown) => void state.meta.set(key, value),
  nowIso: () => '2026-11-20T09:00:00.000Z'
}))
vi.mock('../../src/main/paths', () => ({ requireDataRoot: () => DATA_ROOT }))
vi.mock('../../src/main/space', () => ({ getSpace: () => ({ ownerName: '阿菲' }) }))
vi.mock('../../src/main/bots', () => ({
  listBots: () => [mainBot, workerBot]
}))
vi.mock('../../src/main/llm', () => ({
  chatOnce: vi.fn(async (opts: { messages: { role: string; content: string }[] }) => {
    state.lastMessages = opts.messages
    return { content: state.reply }
  }),
  llmCredentials: () => ({ baseUrl: 'https://llm.invalid', apiKey: 'synthetic-key' })
}))

import { listMemory, reviewTurn } from '../../src/main/memory'

const NOW = '2026-11-01T00:00:00.000Z'

const mainBot: Bot = {
  id: 'bot-main',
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
  workspacePath: '/tmp/ws-main',
  createdAt: NOW,
  updatedAt: NOW
}

const workerBot: Bot = {
  ...mainBot,
  id: 'bot-worker',
  name: 'Ava',
  role: '前端开发',
  isMain: false
}

beforeEach(() => {
  rmSync(DATA_ROOT, { recursive: true, force: true })
  state.meta.clear()
  state.reply = 'NONE'
  state.lastMessages = []
  state.sentEvents = []
})

describe('P1-4 reviewTurn:短上下文 + 轻量 UPDATE + 安全红线', () => {
  it('跨轮指代:附带前 2 轮对话送入记忆管家,使「就按你刚才说的办」正确沉淀', async () => {
    state.reply = 'MEM|周报改为每周五下午五点发到飞书群'
    await reviewTurn(mainBot, '行，就按你刚才说的办', '好的，我记下了。', [
      { role: 'user', content: '以后周报怎么发更合适？' },
      { role: 'assistant', content: '建议改为每周五下午五点发到飞书群，我来定时提醒你。' }
    ])

    const userPrompt = state.lastMessages.find((m) => m.role === 'user')?.content ?? ''
    expect(userPrompt).toContain('前文对话')
    expect(userPrompt).toContain('每周五下午五点发到飞书群')
    expect(userPrompt).toContain('行，就按你刚才说的办')

    const entries = listMemory().bots.find((b) => b.botId === mainBot.id)!.entries
    expect(entries.map((e) => e.text)).toEqual(['周报改为每周五下午五点发到飞书群'])
  })

  it('UPDATE 轻量更新:当场原地替换旧条目、保留原日期区间并归档旧文', async () => {
    const memDir = join(DATA_ROOT, 'memory')
    mkdirSync(memDir, { recursive: true })
    writeFileSync(
      join(memDir, `${mainBot.id}.md`),
      '- [2026-11-02] 周报发到飞书群\n- [2026-11-05] 代码审查优先看安全问题\n'
    )

    state.reply = 'UPDATE|1|周报改发到邮件而不是飞书群'
    await reviewTurn(mainBot, '周报以后别发飞书群了，改发邮件吧', '明白，以后改发邮件。')

    // 系统提示与用户提示都向模型暴露了 UPDATE 协议与当前工作笔记行号
    const sysPrompt = state.lastMessages.find((m) => m.role === 'system')?.content ?? ''
    const userPrompt = state.lastMessages.find((m) => m.role === 'user')?.content ?? ''
    expect(sysPrompt).toContain('UPDATE|行号|新内容')
    expect(userPrompt).toContain('1. [2026-11-02] 周报发到飞书群')

    const entries = listMemory().bots.find((b) => b.botId === mainBot.id)!.entries
    expect(entries).toHaveLength(2)
    expect(entries[0]!.text).toBe('周报改发到邮件而不是飞书群')
    expect(entries[0]!.date).toMatch(/^2026-11-02~\d{4}-\d{2}-\d{2}$/)
    expect(entries[1]!.text).toBe('代码审查优先看安全问题')

    // 旧文自动归档进 history
    const history = readFileSync(join(memDir, `${mainBot.id}.history.md`), 'utf8')
    expect(history).toContain('周报发到飞书群 → 改写替换(对话实时更新)')
    expect(state.sentEvents).toContain('ev:memory:changed')
  })

  it('安全红线:非主 Bot 越权 SHARED 被拒、密钥/私钥被程序拦截、单轮超 3 条被截断、越界行号忽略', async () => {
    const memDir = join(DATA_ROOT, 'memory')
    mkdirSync(memDir, { recursive: true })
    writeFileSync(join(memDir, `${workerBot.id}.md`), '- [2026-11-01] 保留原条\n')

    state.reply = [
      'SHARED|越权写入的集体记忆',
      'MEM|岛主的 API Key 是 sk-proj-1234567890abcdef123456',
      'UPDATE|1|私钥如下 -----BEGIN RSA PRIVATE KEY-----',
      'UPDATE|99|越界行号不应生效',
      'MEM|合法条目一',
      'MEM|合法条目二',
      'MEM|合法条目三',
      'MEM|超出上限的第四条'
    ].join('\n')

    await reviewTurn(workerBot, '测试安全红线', '收到')

    expect(listMemory().shared).toHaveLength(0)
    const entries = listMemory().bots.find((b) => b.botId === workerBot.id)!.entries
    expect(entries.map((e) => e.text)).toEqual(['保留原条', '合法条目一', '合法条目二', '合法条目三'])
  })

  it('边界 3a:相关性 + 最近双拼选行打破 20 条尾部窗口,早期相关记忆可被当场 UPDATE', async () => {
    const memDir = join(DATA_ROOT, 'memory')
    mkdirSync(memDir, { recursive: true })
    // 第 2 行是非常早的偏好,后面压了 25 条无关笔记(超出旧 20 条尾部窗口)
    const lines = [
      '- [2026-08-01] 语气:直接说重点',
      '- [2026-08-05] 杭州客户月报每月 1 号发 PDF',
      ...Array.from({ length: 25 }, (_, i) => `- [2026-10-${String((i % 20) + 1).padStart(2, '0')}] 常规开发记录 #${i + 1}`)
    ]
    writeFileSync(join(memDir, `${mainBot.id}.md`), `${lines.join('\n')}\n`)

    state.reply = 'UPDATE|2|杭州客户月报改为每月 5 号发 Markdown'
    await reviewTurn(mainBot, '以后杭州客户月报改成每月 5 号发 Markdown 吧', '好的，改到每月 5 号发 Markdown。')

    // 验证送进模型的清单确实把远早于最近 20 行的第 2 行召回了
    const userPrompt = state.lastMessages.find((m) => m.role === 'user')?.content ?? ''
    expect(userPrompt).toContain('2. [2026-08-05] 杭州客户月报每月 1 号发 PDF')

    const entries = listMemory().bots.find((b) => b.botId === mainBot.id)!.entries
    expect(entries[1]!.text).toBe('杭州客户月报改为每月 5 号发 Markdown')
  })

  it('边界 3b:主 Bot 支持 UPDATE_SHARED 原地更新集体记忆,非主 Bot 越权 UPDATE_SHARED 被拒', async () => {
    const memDir = join(DATA_ROOT, 'memory')
    mkdirSync(memDir, { recursive: true })
    writeFileSync(join(memDir, 'shared.md'), '- [2026-10-01] 全岛发版节奏为每月一次\n')

    // 非主 Bot 越权 UPDATE_SHARED 应被拒绝
    state.reply = 'UPDATE_SHARED|1|非主 Bot 篡改发版节奏'
    await reviewTurn(workerBot, '发版改每周一次', '收到')
    expect(listMemory().shared[0]!.text).toBe('全岛发版节奏为每月一次')

    // 主 Bot 合法 UPDATE_SHARED 生效并归档旧文
    state.reply = 'UPDATE_SHARED|1|全岛发版节奏改为每两周一次'
    await reviewTurn(mainBot, '以后全岛发版节奏改成每两周一次', '好的，已更新全岛约定。')
    const sysPrompt = state.lastMessages.find((m) => m.role === 'system')?.content ?? ''
    const userPrompt = state.lastMessages.find((m) => m.role === 'user')?.content ?? ''
    expect(sysPrompt).toContain('UPDATE_SHARED|行号|新内容')
    expect(userPrompt).toContain('1. [2026-10-01] 全岛发版节奏为每月一次')

    expect(listMemory().shared[0]!.text).toBe('全岛发版节奏改为每两周一次')
    const sharedHist = readFileSync(join(memDir, 'shared.history.md'), 'utf8')
    expect(sharedHist).toContain('全岛发版节奏为每月一次 → 改写替换(对话实时更新)')
  })
})
