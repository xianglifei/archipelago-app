// 自动化页(2026-12-02 需求 - 全岛定时任务集中管理)回归:
// 跨居民聚合排序 / 岛主新建 / 岛主编辑(含满配额编辑自身、改派居民权限校验、历史复活) /
// 暂停与恢复 / 彻底删除级联清 task_runs / 清空历史不误删活跃与暂停任务。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  bots: new Map<string, { id: string; name: string; permission: 'auto' | 'semi' }>(),
  broadcasts: [] as Array<{ channel: string; payload: unknown }>
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [
      {
        webContents: {
          send: (channel: string, payload: unknown) => {
            state.broadcasts.push({ channel, payload })
          }
        }
      }
    ]
  }
}))

vi.mock('../../src/main/store', () => ({
  getDb: () => state.db,
  nowIso: () => new Date().toISOString()
}))

vi.mock('../../src/main/bots', () => ({
  getBot: (id: string) => state.bots.get(id) ?? null
}))

vi.mock('../../src/main/chat', () => ({
  runTurn: vi.fn(async () => undefined),
  isTurnActive: () => false
}))

vi.mock('../../src/main/audit', () => ({
  audit: vi.fn()
}))

import {
  cancelTaskByOwner,
  clearArchivedTasksByOwner,
  createTaskByOwner,
  deleteTaskByOwner,
  listAllTaskEntries,
  setTaskPausedByOwner,
  TASKS_DDL,
  updateTaskByOwner
} from '../../src/main/tasks'
import { statusTextOf, TASK_ACTIVE_LIMIT } from '../../src/main/tasks-core'

describe('automations (全岛定时任务集中管理)', () => {
  beforeEach(() => {
    state.db = new Database(':memory:')
    state.db.exec(TASKS_DDL)
    state.bots.clear()
    state.bots.set('bot-auto', { id: 'bot-auto', name: 'Momo', permission: 'auto' })
    state.bots.set('bot-semi', { id: 'bot-semi', name: 'Kai', permission: 'semi' })
    state.broadcasts.length = 0
  })

  it('跨居民聚合 listAllTaskEntries 按生效中(nextFireAt升序) -> 已暂停 -> 历史排序', () => {
    const tLate = createTaskByOwner({
      botId: 'bot-auto',
      kind: 'act',
      schedule: 'once',
      fireAt: new Date(Date.now() + 7200_000).toISOString(),
      title: '两小时后汇报',
      sourceQuote: '两小时后汇报进展'
    })
    const tSoon = createTaskByOwner({
      botId: 'bot-semi',
      kind: 'remind',
      schedule: 'once',
      fireAt: new Date(Date.now() + 1800_000).toISOString(),
      title: '半小时后提醒',
      sourceQuote: '半小时后叫我喝水'
    })
    const tPaused = createTaskByOwner({
      botId: 'bot-auto',
      kind: 'remind',
      schedule: 'daily',
      time: '09:00',
      title: '每日天气',
      sourceQuote: '查北京天气'
    })
    setTaskPausedByOwner(tPaused.id, true)

    const tCanceled = createTaskByOwner({
      botId: 'bot-semi',
      kind: 'remind',
      schedule: 'daily',
      time: '20:00',
      title: '已取消的任务',
      sourceQuote: '晚上提醒'
    })
    cancelTaskByOwner(tCanceled.id, 'bot-semi')

    const all = listAllTaskEntries()
    expect(all.map((t) => t.id)).toEqual([tSoon.id, tLate.id, tPaused.id, tCanceled.id])
    expect(statusTextOf('paused', null)).toBe('已暂停')
  })

  it('新建与改派严格校验全自动权限档位', () => {
    expect(() =>
      createTaskByOwner({
        botId: 'bot-semi',
        kind: 'act',
        schedule: 'daily',
        time: '09:00',
        title: '自动跑脚本',
        sourceQuote: '每天帮我跑检查脚本'
      })
    ).toThrow(/全自动/)

    const actTask = createTaskByOwner({
      botId: 'bot-auto',
      kind: 'act',
      schedule: 'daily',
      time: '09:00',
      title: '查北京天气',
      sourceQuote: '每天查北京天气'
    })

    // 改派给半自动居民应被拦截
    expect(() =>
      updateTaskByOwner(actTask.id, {
        botId: 'bot-semi',
        kind: 'act',
        schedule: 'daily',
        time: '08:30',
        title: '查北京天气',
        sourceQuote: '每天查北京天气'
      })
    ).toThrow(/全自动/)

    // 改成 remind 后改派给半自动居民应放行并持久化
    const updated = updateTaskByOwner(actTask.id, {
      botId: 'bot-semi',
      kind: 'remind',
      schedule: 'weekly',
      weekday: 1,
      time: '08:30',
      title: '周一天气提醒',
      sourceQuote: '每周一提醒我看北京天气'
    })
    expect(updated.botId).toBe('bot-semi')
    expect(updated.kind).toBe('remind')
    expect(updated.schedule).toBe('weekly')
    expect(updated.scheduleDetail).toEqual({ weekday: 1, time: '08:30' })
    expect(updated.sourceQuote).toBe('每周一提醒我看北京天气')
  })

  it('已有 10 条生效任务时，编辑其中 1 条不应被配额上限误拦截', () => {
    let firstId = ''
    for (let i = 0; i < TASK_ACTIVE_LIMIT; i++) {
      const created = createTaskByOwner({
        botId: 'bot-auto',
        kind: 'remind',
        schedule: 'daily',
        time: `0${i}:00`.slice(-5),
        title: `任务 ${i}`,
        sourceQuote: `指令 ${i}`
      })
      if (i === 0) firstId = created.id
    }

    // 第 11 条新建会被拦截
    expect(() =>
      createTaskByOwner({
        botId: 'bot-auto',
        kind: 'remind',
        schedule: 'daily',
        time: '22:00',
        title: '超限任务',
        sourceQuote: '超限'
      })
    ).toThrow(/上限/)

    // 编辑已有任务应成功
    const edited = updateTaskByOwner(firstId, {
      botId: 'bot-auto',
      kind: 'remind',
      schedule: 'daily',
      time: '08:15',
      weekdaysOnly: true,
      title: '任务 0（已改）',
      sourceQuote: '新指令'
    })
    expect(edited.title).toBe('任务 0（已改）')
    expect(edited.scheduleDetail).toEqual({ time: '08:15', weekdaysOnly: true })
  })

  it('暂停与恢复正确维护 nextFireAt，过期一次性任务恢复时拒绝', () => {
    const daily = createTaskByOwner({
      botId: 'bot-auto',
      kind: 'remind',
      schedule: 'daily',
      time: '09:00',
      title: '晨报',
      sourceQuote: '早安'
    })
    const paused = setTaskPausedByOwner(daily.id, true)
    expect(paused.status).toBe('paused')
    expect(paused.nextFireAt).toBeNull()

    const resumed = setTaskPausedByOwner(daily.id, false)
    expect(resumed.status).toBe('active')
    expect(resumed.nextFireAt).toBeGreaterThan(Date.now())

    // 一次性任务若预定时间已过，恢复时提示编辑新时间
    const once = createTaskByOwner({
      botId: 'bot-auto',
      kind: 'remind',
      schedule: 'once',
      fireAt: new Date(Date.now() + 600_000).toISOString(),
      title: '一次性提醒',
      sourceQuote: '待会儿提醒我'
    })
    setTaskPausedByOwner(once.id, true)
    state.db!.prepare('UPDATE tasks SET fire_at = ? WHERE id = ?').run(Date.now() - 60_000, once.id)
    expect(() => setTaskPausedByOwner(once.id, false)).toThrow(/已过/)
  })

  it('彻底删除会级联清理 task_runs；清空历史只删终态不误删生效与暂停任务', () => {
    const keepActive = createTaskByOwner({
      botId: 'bot-auto',
      kind: 'remind',
      schedule: 'daily',
      time: '09:00',
      title: '保留-生效中',
      sourceQuote: '保持生效'
    })
    const keepPaused = createTaskByOwner({
      botId: 'bot-auto',
      kind: 'remind',
      schedule: 'daily',
      time: '10:00',
      title: '保留-已暂停',
      sourceQuote: '保持暂停'
    })
    setTaskPausedByOwner(keepPaused.id, true)

    const toDelete = createTaskByOwner({
      botId: 'bot-auto',
      kind: 'remind',
      schedule: 'daily',
      time: '11:00',
      title: '将被单条删除',
      sourceQuote: '删除我'
    })
    state.db!
      .prepare("INSERT INTO task_runs (task_id, scheduled_at, ran_at, status, note) VALUES (?, ?, ?, 'ok', NULL)")
      .run(toDelete.id, Date.now(), Date.now())

    deleteTaskByOwner(toDelete.id)
    const leftRuns = state.db!.prepare('SELECT COUNT(*) AS n FROM task_runs WHERE task_id = ?').get(toDelete.id) as {
      n: number
    }
    expect(leftRuns.n).toBe(0)

    const archived = createTaskByOwner({
      botId: 'bot-semi',
      kind: 'remind',
      schedule: 'daily',
      time: '12:00',
      title: '历史任务',
      sourceQuote: '取消后进历史'
    })
    cancelTaskByOwner(archived.id, 'bot-semi')

    const cleared = clearArchivedTasksByOwner()
    expect(cleared).toBe(1)
    expect(listAllTaskEntries().map((t) => t.id).sort()).toEqual([keepActive.id, keepPaused.id].sort())
  })
})
