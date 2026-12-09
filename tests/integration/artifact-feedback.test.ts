// Artifacts 2.0 阶段一集成测试:验证从预览窗派发修改批注/报错修复回到来源会话(单聊/任务会话/群聊),
// 后台切会话(不抢焦点)、回合防忙互斥、归档/缺失会话降级、以及回传结算广播。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EV } from '../../src/shared/ipc-channels'
import type { Bot, GroupInfo, TaskThreadInfo } from '../../src/shared/types'

const state = vi.hoisted(() => ({
  mainWc: { send: vi.fn() } as { send: ReturnType<typeof vi.fn> } | null,
  bots: new Map<string, Bot>(),
  groups: new Map<string, GroupInfo>(),
  threads: new Map<string, TaskThreadInfo>(),
  activeBots: new Set<string>(),
  activeThreads: new Set<string>(),
  closingThreads: new Set<string>(),
  busyGroups: new Set<string>(),
  sendMessage: vi.fn(async () => {}),
  sendTaskThreadMessage: vi.fn(async () => {}),
  groupSend: vi.fn(),
  notifySettled: vi.fn()
}))

vi.mock('../../src/main/main-window', () => ({
  getMainWebContents: () => state.mainWc
}))
vi.mock('../../src/main/bots', () => ({
  getBot: (id: string) => state.bots.get(id) ?? null
}))
vi.mock('../../src/main/chat', () => ({
  isTurnActive: (botId: string) => state.activeBots.has(botId),
  isTaskThreadTurnActive: (threadId: string) => state.activeThreads.has(threadId),
  isTaskThreadClosing: (threadId: string) => state.closingThreads.has(threadId),
  sendMessage: state.sendMessage,
  sendTaskThreadMessage: state.sendTaskThreadMessage
}))
vi.mock('../../src/main/groups', () => ({
  getGroup: (id: string) => state.groups.get(id) ?? null,
  busyGroupIds: () => state.busyGroups,
  groupSend: state.groupSend
}))
vi.mock('../../src/main/task-threads', () => ({
  getTaskThread: (id: string) => state.threads.get(id) ?? null
}))
vi.mock('../../src/main/artifact-viewer', () => ({
  notifyArtifactFeedbackSettled: state.notifySettled
}))

import { dispatchArtifactFeedback } from '../../src/main/artifact-feedback'

function makeBot(id: string, name: string): Bot {
  return {
    id,
    name,
    role: '助手',
    persona: '',
    archetype: '',
    providerId: 'archipelago',
    modelId: 'm1',
    isMain: id === 'b1',
    color: '#2f6b63',
    appearance: null,
    permission: 'semi',
    workspacePath: '/tmp/ws',
    createdAt: '2026-12-08T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z'
  }
}

function makeThread(id: string, botId: string, title: string, status: 'open' | 'archived'): TaskThreadInfo {
  return {
    id,
    botId,
    title,
    status,
    createdAt: '2026-12-08T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z',
    workdirPath: null,
    bindingSource: null,
    bindingGeneration: 0,
    wtState: 'none',
    wtPath: null,
    wtBranch: null,
    wtBase: null,
    wtBaseCommit: null,
    leftoverSeq: 0,
    wtError: null
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  state.mainWc = { send: vi.fn() }
  state.bots.clear()
  state.groups.clear()
  state.threads.clear()
  state.activeBots.clear()
  state.activeThreads.clear()
  state.closingThreads.clear()
  state.busyGroups.clear()

  const momo = makeBot('b1', 'Momo')
  const kai = makeBot('b2', 'Kai')
  state.bots.set(momo.id, momo)
  state.bots.set(kai.id, kai)
  state.groups.set('g1', {
    id: 'g1',
    name: '设计组',
    announcement: '',
    adminBotId: 'b1',
    createdAt: '2026-12-08T00:00:00Z',
    members: [momo, kai]
  })
  state.threads.set('t1', makeThread('t1', 'b1', '落地方案', 'open'))
  state.threads.set('t-arch', makeThread('t-arch', 'b1', '已归档', 'archived'))
})

describe('dispatchArtifactFeedback 双向反馈派发', () => {
  it('单聊回传:后台发送 FocusBot、调 sendMessage 并于回合结束通知 settled', async () => {
    const res = dispatchArtifactFeedback({
      source: { botId: 'b1', botName: 'Momo' },
      title: '产品页',
      kind: 'html',
      path: '/tmp/ws/page.html',
      comments: [{ id: 'c1', target: { tagName: 'h1', selector: 'h1.hero', textSnippet: '标题' }, note: '放大字号' }]
    })

    expect(res).toEqual({ ok: true })
    expect(state.mainWc?.send).toHaveBeenCalledWith(EV.FocusBot, { botId: 'b1' })
    expect(state.sendMessage).toHaveBeenCalledTimes(1)
    expect(state.sendMessage).toHaveBeenCalledWith(
      'b1',
      expect.stringContaining('[元素 `h1.hero` · "标题"] 放大字号'),
      state.mainWc
    )
    await Promise.resolve()
    await Promise.resolve()
    expect(state.notifySettled).toHaveBeenCalledWith('b1')
  })

  it('任务会话回传:开放线程正常派发;已归档或忙中安全拦截', () => {
    const ok = dispatchArtifactFeedback({
      source: { botId: 'b1', botName: 'Momo', threadId: 't1' },
      title: '产品页',
      kind: 'html',
      path: '/tmp/ws/page.html',
      comments: [{ id: 'c1', note: '底部加按钮' }]
    })
    expect(ok).toEqual({ ok: true })
    expect(state.mainWc?.send).toHaveBeenCalledWith(EV.FocusBot, { botId: 'b1', threadId: 't1' })
    expect(state.sendTaskThreadMessage).toHaveBeenCalledTimes(1)

    const archived = dispatchArtifactFeedback({
      source: { botId: 'b1', botName: 'Momo', threadId: 't-arch' },
      title: '产品页',
      kind: 'html',
      comments: [{ id: 'c1', note: '修改' }]
    })
    expect(archived).toEqual({ ok: false, reason: 'target-missing' })

    state.activeThreads.add('t1')
    const busy = dispatchArtifactFeedback({
      source: { botId: 'b1', botName: 'Momo', threadId: 't1' },
      title: '产品页',
      kind: 'html',
      comments: [{ id: 'c1', note: '修改' }]
    })
    expect(busy).toEqual({ ok: false, reason: 'busy' })
    expect(state.sendTaskThreadMessage).toHaveBeenCalledTimes(1)
  })

  it('群聊回传:后台切群聊并前置 @居民名;群忙时拒绝', () => {
    const ok = dispatchArtifactFeedback({
      source: { botId: 'b2', botName: 'Kai', groupId: 'g1' },
      title: '架构图',
      kind: 'mermaid',
      path: '/tmp/ws/arch.mmd',
      comments: [{ id: 'c1', note: '把网关放到最左' }]
    })
    expect(ok).toEqual({ ok: true })
    expect(state.mainWc?.send).toHaveBeenCalledWith(EV.FocusBot, { botId: 'b2', groupId: 'g1' })
    expect(state.groupSend).toHaveBeenCalledWith('g1', expect.stringMatching(/^@Kai /), state.mainWc)

    state.busyGroups.add('g1')
    const busy = dispatchArtifactFeedback({
      source: { botId: 'b2', botName: 'Kai', groupId: 'g1' },
      title: '架构图',
      kind: 'mermaid',
      comments: [{ id: 'c1', note: '再改' }]
    })
    expect(busy).toEqual({ ok: false, reason: 'busy' })
  })

  it('运行时报错修复、空载荷与无主窗口分支', () => {
    const empty = dispatchArtifactFeedback({
      source: { botId: 'b1', botName: 'Momo' },
      title: '产品页',
      kind: 'html',
      comments: [{ id: 'c1', note: '   ' }]
    })
    expect(empty).toEqual({ ok: false, reason: 'empty' })

    const errRes = dispatchArtifactFeedback({
      source: { botId: 'b1', botName: 'Momo' },
      title: '产品页',
      kind: 'html',
      path: '/tmp/ws/page.html',
      runtimeError: { message: 'TypeError: boom', line: 12, col: 4 }
    })
    expect(errRes).toEqual({ ok: true })
    expect(state.sendMessage).toHaveBeenCalledWith(
      'b1',
      expect.stringContaining('TypeError: boom'),
      state.mainWc
    )

    state.mainWc = null
    const noMain = dispatchArtifactFeedback({
      source: { botId: 'b1', botName: 'Momo' },
      title: '产品页',
      kind: 'html',
      comments: [{ id: 'c1', note: '改标题' }]
    })
    expect(noMain).toEqual({ ok: false, reason: 'no-main-window' })
  })
})
