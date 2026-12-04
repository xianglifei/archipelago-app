// 对话全文检索回归测试(P0-1):
// 验证 Intl.Segmenter 预分词 + ≤2 字中文 LIKE 兜底 + 多词 AND + 群聊检索 + 邻近上下文 + 450 字截断 + 旧库迁移回填。
// 特别包含「杭州搜不到」老 bug 的完整复现与迁移后修复验证。
import { beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import {
  CHAT_SEARCH_CLIP,
  indexGroupMessageFts,
  indexMessageFts,
  insertSessionEpisode,
  migrateChatFts,
  migrateEpisodesFts,
  searchOwnChat,
  segmentForFts
} from '../../src/main/chat-search-core'
import { TASK_THREADS_DDL } from '../../src/main/task-threads'

function createBaseDb(): Database.Database {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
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
    ${TASK_THREADS_DDL}
  `)
  return db
}

const BOT_NAMES: Record<string, string> = {
  'bot-momo': 'Momo',
  'bot-ava': 'Ava'
}
const botNameOf = (id: string): string => BOT_NAMES[id] ?? '居民'

describe('P0-1 对话检索(chat-search-core)', () => {
  let db: Database.Database

  beforeEach(() => {
    db = createBaseDb()
    migrateChatFts(db)
    migrateEpisodesFts(db)
  })

  function addSession(id: string, botId: string, kind = 'dm', ref: string | null = null): void {
    db.prepare('INSERT INTO sessions (id, bot_id, kind, ref, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, botId, kind, ref, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')
  }

  function addMsg(sessionId: string, role: 'user' | 'assistant', content: string, createdAt: string, kind = 'chat'): number {
    const info = db
      .prepare('INSERT INTO messages (session_id, role, content, created_at, kind) VALUES (?, ?, ?, ?, ?)')
      .run(sessionId, role, content, createdAt, kind)
    const id = Number(info.lastInsertRowid)
    if (kind === 'chat' || kind === 'relation') indexMessageFts(db, id, content)
    return id
  }

  function addGroup(id: string, name: string, memberBotIds: string[], deletedAt: string | null = null): void {
    db.prepare('INSERT INTO groups (id, name, admin_bot_id, created_at, deleted_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, name, memberBotIds[0] ?? 'bot-momo', '2026-11-01T00:00:00Z', deletedAt)
    for (const botId of memberBotIds) {
      db.prepare('INSERT INTO group_members (group_id, bot_id, added_at) VALUES (?, ?, ?)')
        .run(id, botId, '2026-11-01T00:00:00Z')
    }
  }

  function addGroupMsg(groupId: string, senderType: 'user' | 'bot', botId: string | null, content: string, createdAt: string): number {
    const info = db
      .prepare('INSERT INTO group_messages (group_id, sender_type, bot_id, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(groupId, senderType, botId, content, createdAt)
    const id = Number(info.lastInsertRowid)
    indexGroupMessageFts(db, id, content)
    return id
  }

  it('复现老 bug 并验证存量迁移回填:旧 FTS5 搜「杭州」0 命中,迁移后存量历史立刻命中', () => {
    const legacy = createBaseDb()
    // 1. 按老版本建 unicode61 外部内容表并插入存量消息
    legacy.exec(`
      CREATE VIRTUAL TABLE messages_fts USING fts5(content, content='messages', content_rowid='id');
      CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, content) VALUES (new.id, new.content);
      END;
    `)
    legacy.prepare('INSERT INTO sessions (id, bot_id, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('s-legacy', 'bot-momo', 'dm', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')
    legacy.prepare('INSERT INTO messages (session_id, role, content, created_at, kind) VALUES (?, ?, ?, ?, ?)')
      .run('s-legacy', 'user', '我昨天去了杭州出差顺便买了龙井茶', '2026-11-10T09:00:00Z', 'chat')

    // 复现老 bug:旧表用 MATCH '"杭州"' 确实 0 命中
    const legacyRows = legacy
      .prepare('SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?')
      .all('"杭州"')
    expect(legacyRows).toHaveLength(0)

    // 2. 执行迁移 + 存量回填
    migrateChatFts(legacy)

    // 验证 FTS 表已预分词并保留原文列
    const ftsRow = legacy.prepare('SELECT segmented, raw FROM messages_fts WHERE rowid = 1').get() as {
      segmented: string
      raw: string
    }
    expect(ftsRow.segmented).toContain('杭州')
    expect(ftsRow.raw).toBe('我昨天去了杭州出差顺便买了龙井茶')

    // 迁移后双字词「杭州」立刻命中
    const hit = searchOwnChat(legacy, 'bot-momo', '杭州', 5, botNameOf)
    expect(hit).toContain('我昨天去了杭州出差顺便买了龙井茶')
    expect(hit).toContain('· 单聊]')
  })

  it('单字词、双字词、多词 AND 与整句检索全部命中', () => {
    addSession('s-dm', 'bot-momo')
    addMsg('s-dm', 'user', '我昨天去了杭州出差顺便买了龙井茶', '2026-11-10T09:00:00Z')
    addMsg('s-dm', 'assistant', '好的，收到了', '2026-11-10T09:01:00Z')
    addMsg('s-dm', 'user', '今天天气不错', '2026-11-10T12:00:00Z')
    addMsg('s-dm', 'user', '下周去杭州开架构评审会', '2026-11-11T10:00:00Z')

    // 单字词
    const single = searchOwnChat(db, 'bot-momo', '茶', 5, botNameOf)
    expect(single).toContain('龙井茶')
    expect(single).not.toContain('架构评审会')

    // 双字词(含被粘进「龙井茶」的「龙井」)
    expect(searchOwnChat(db, 'bot-momo', '杭州', 5, botNameOf)).toContain('龙井茶')
    const subWord = searchOwnChat(db, 'bot-momo', '龙井', 5, botNameOf)
    expect(subWord).toContain('龙井茶')
    expect(subWord).not.toContain('架构评审会')

    // 多词 AND:同时含「杭州」与「评审」只命中第四条
    const multiAnd = searchOwnChat(db, 'bot-momo', '杭州 评审', 5, botNameOf)
    expect(multiAnd).toContain('下周去杭州开架构评审会')
    expect(multiAnd).not.toContain('龙井茶')

    // 整句查询
    const sentence = searchOwnChat(db, 'bot-momo', '我昨天去了杭州出差顺便买了龙井茶', 5, botNameOf)
    expect(sentence).toContain('我昨天去了杭州出差顺便买了龙井茶')
  })

  it('群聊命中:可搜到参与过的群聊,不泄露未参与或已删除群聊', () => {
    addGroup('g-joined', '产品讨论群', ['bot-momo', 'bot-ava'])
    addGroup('g-other', '私密群', ['bot-ava'])
    addGroup('g-deleted', '已删群', ['bot-momo'], '2026-11-12T00:00:00Z')

    addGroupMsg('g-joined', 'user', null, '大家觉得新看板要不要支持拖拽排序', '2026-11-10T14:00:00Z')
    addGroupMsg('g-joined', 'bot', 'bot-ava', '支持，我来评估一下看板拖拽的交互', '2026-11-10T14:01:00Z')
    addGroupMsg('g-other', 'user', null, '这个看板秘密方案不要外传', '2026-11-10T14:02:00Z')
    addGroupMsg('g-deleted', 'user', null, '已删群里的看板旧记录', '2026-11-10T14:03:00Z')

    const res = searchOwnChat(db, 'bot-momo', '看板', 5, botNameOf)
    expect(res).toContain('群聊「产品讨论群」')
    expect(res).toContain('拖拽排序')
    expect(res).toContain('Ava')
    expect(res).not.toContain('秘密方案')
    expect(res).not.toContain('已删群里的看板旧记录')
  })

  it('邻近上下文与 450 字截断:命中行附带前后各 1 条对话且跳过 tool 行', () => {
    addSession('s-ctx', 'bot-momo')
    addMsg('s-ctx', 'user', '第一句：我们先定一下发布节奏', '2026-11-10T08:00:00Z')
    addMsg('s-ctx', 'assistant', '工具过程行不应出现', '2026-11-10T08:00:30Z', 'tool')
    const longHit = `核心决定：${'甲'.repeat(300)}，尾巴关键数字9527`
    addMsg('s-ctx', 'assistant', longHit, '2026-11-10T08:01:00Z')
    addMsg('s-ctx', 'user', '好的，那就按这个发布节奏推进', '2026-11-10T08:02:00Z')

    const res = searchOwnChat(db, 'bot-momo', '9527', 5, botNameOf)
    // 邻近上下文完整带出,且跳过 tool 行
    expect(res).toContain('[上文 #1')
    expect(res).toContain('我们先定一下发布节奏')
    expect(res).not.toContain('工具过程行不应出现')
    expect(res).toContain('[下文 #4')
    expect(res).toContain('那就按这个发布节奏推进')
    // 超过旧 200 字上限、在 450 字内完整保留
    expect(longHit.length).toBeGreaterThan(200)
    expect(longHit.length).toBeLessThan(CHAT_SEARCH_CLIP)
    expect(res).toContain('尾巴关键数字9527')
  })

  it('空结果与无效关键词返回友好提示', () => {
    addSession('s-empty', 'bot-momo')
    addMsg('s-empty', 'user', '今天天气真不错', '2026-11-10T09:00:00Z')

    expect(searchOwnChat(db, 'bot-momo', '火星殖民计划', 5, botNameOf)).toBe(
      '没找到相关记录,可以换一组关键词或调整时间范围再试。'
    )
    expect(searchOwnChat(db, 'bot-momo', '   ', 5, botNameOf)).toBe('缺少参数:query(搜索关键词)。')
    expect(searchOwnChat(db, 'bot-momo', '！？。', 5, botNameOf)).toBe('关键词无效。')
    expect(segmentForFts('杭州出差')).toContain('杭州')
  })

  it('P1-6 时间过滤:区间边界、episode 概览优先于原文、与关键词组合查询、无结果与非法参数', () => {
    addSession('s-time', 'bot-momo')
    // 区间外(10-31)
    addMsg('s-time', 'user', '十月底的杭州出差准备', '2026-10-31T23:59:59Z')
    // 区间内边界(11-01 首刻 ~ 11-15 末刻)
    addMsg('s-time', 'user', '十一月初在杭州开立项会', '2026-11-01T00:00:00Z')
    addMsg('s-time', 'user', '十一月中旬杭州客户验收通过', '2026-11-15T23:59:59Z')
    // 区间外(11-16)
    addMsg('s-time', 'user', '十一月十六日返回上海复盘', '2026-11-16T00:00:00Z')

    insertSessionEpisode(db, {
      scopeKind: 'dm',
      scopeId: 's-time',
      botId: 'bot-momo',
      startAt: '2026-11-01T00:00:00Z',
      endAt: '2026-11-10T18:00:00Z',
      summary: '杭州立项与初版评审阶段',
      entities: '杭州,立项会',
      createdAt: '2026-11-11T00:00:00Z'
    })
    insertSessionEpisode(db, {
      scopeKind: 'dm',
      scopeId: 's-time',
      botId: 'bot-momo',
      startAt: '2026-11-20T09:00:00Z',
      endAt: '2026-11-25T18:00:00Z',
      summary: '月底上海复盘阶段',
      entities: '上海,复盘',
      createdAt: '2026-11-26T00:00:00Z'
    })

    // 1. 纯时间段浏览(不传 query):优先返回 episode 概览,再返回区间内原文,且严守闭区间边界
    const rangeOnly = searchOwnChat(db, 'bot-momo', '', 5, botNameOf, {
      since: '2026-11-01',
      until: '2026-11-15'
    })
    expect(rangeOnly).toContain('[事件摘要 #e1')
    expect(rangeOnly).toContain('杭州立项与初版评审阶段')
    expect(rangeOnly).not.toContain('月底上海复盘阶段')
    expect(rangeOnly).toContain('十一月初在杭州开立项会')
    expect(rangeOnly).toContain('十一月中旬杭州客户验收通过')
    expect(rangeOnly).not.toContain('十月底的杭州出差准备')
    // episode 排在原文之前
    expect(rangeOnly.indexOf('[事件摘要 #e1')).toBeLessThan(rangeOnly.indexOf('十一月初在杭州开立项会'))

    // 2. 关键词 + 时间范围组合查询(只命中区间内条目,不把 10-31 当作命中行)
    const combo = searchOwnChat(db, 'bot-momo', '杭州', 5, botNameOf, {
      since: '2026-11-01',
      until: '2026-11-15'
    })
    expect(combo).toContain('[事件摘要 #e1')
    expect(combo).toContain('[#2 · 2026-11-01 00:00')
    expect(combo).not.toContain('[#1 · 2026-10-31 23:59')

    // 3. 无结果的时间段
    expect(
      searchOwnChat(db, 'bot-momo', '', 5, botNameOf, { since: '2026-12-01', until: '2026-12-10' })
    ).toBe('没找到相关记录,可以换一组关键词或调整时间范围再试。')

    // 4. 非法格式与反序区间
    expect(searchOwnChat(db, 'bot-momo', '', 5, botNameOf, { since: '昨天' })).toContain('时间参数格式无效')
    expect(
      searchOwnChat(db, 'bot-momo', '', 5, botNameOf, { since: '2026-11-20', until: '2026-11-01' })
    ).toContain('since 不能晚于 until')
  })

  it('边界 1:多词 AND 零命中时自动降级到 OR 部分词匹配,3 词及以上须至少命中 2 词防泛词串台', () => {
    addSession('s-or', 'bot-momo')
    addMsg('s-or', 'user', '明年杭州分部薪资预算上调', '2026-11-10T09:00:00Z')
    addMsg('s-or', 'user', '在杭州开了架构评审会并签了合同', '2026-11-11T09:00:00Z')

    // 3 词查询「杭州 评审 火星」:AND 零命中 → OR 降级,要求至少命中 2 词,
    // 故命中「杭州+评审」的 #2 返回,仅命中 1 个泛词「杭州」的无关薪资 #1 被过滤
    const res = searchOwnChat(db, 'bot-momo', '杭州 评审 火星', 5, botNameOf)
    expect(res).toContain('以下为部分词命中结果')
    expect(res).toContain('若与当前问题无关请直接忽略')
    expect(res).toContain('架构评审会')
    expect(res).not.toContain('[#1 ·')

    // 4 词查询「火星 殖民 计划 预算」:仅命中单个泛词「预算」(< 2 词)应直接返回无结果,防串台泄露
    const noisy = searchOwnChat(db, 'bot-momo', '火星 殖民 计划 预算', 5, botNameOf)
    expect(noisy).toBe('没找到相关记录,可以换一组关键词或调整时间范围再试。')
  })

  it('边界 2:memoryDir 纳入检索,可找回被预算折叠的手写记忆与历史归档并支持时间过滤', () => {
    const memDir = '/tmp/qd-chat-search-mem'
    rmSync(memDir, { recursive: true, force: true })
    mkdirSync(memDir, { recursive: true })
    writeFileSync(
      join(memDir, 'bot-momo.md'),
      '- [2026-09-12] 岛主手写约定：客户合同模板统一存放在法务云盘\n- [2026-11-18] 最新工作笔记：发布前跑质量闸\n'
    )
    writeFileSync(join(memDir, 'shared.md'), '- [2026-10-05] 全岛统一使用 UTC+8 本地时间汇报\n')
    writeFileSync(
      join(memDir, 'bot-momo.history.md'),
      '- [2026-10-18] 周报每周五发飞书群 → 改写替换(对话实时更新)\n'
    )

    // 无任何聊天原文,仅凭记忆文件即可命中
    const hitPrivate = searchOwnChat(db, 'bot-momo', '法务云盘', 5, botNameOf, { memoryDir: memDir })
    expect(hitPrivate).toContain('[记忆笔记 · 2026-09-12 · 私有记忆]')
    expect(hitPrivate).toContain('法务云盘')

    const hitShared = searchOwnChat(db, 'bot-momo', 'UTC+8', 5, botNameOf, { memoryDir: memDir })
    expect(hitShared).toContain('[记忆笔记 · 2026-10-05 · 集体记忆]')

    const hitArchive = searchOwnChat(db, 'bot-momo', '飞书群', 5, botNameOf, { memoryDir: memDir })
    expect(hitArchive).toContain('[记忆归档 · 2026-10-18 · 私有归档]')

    // 时间过滤对记忆同样生效
    const ranged = searchOwnChat(db, 'bot-momo', '', 5, botNameOf, {
      since: '2026-09-01',
      until: '2026-09-30',
      memoryDir: memDir
    })
    expect(ranged).toContain('法务云盘')
    expect(ranged).not.toContain('发布前跑质量闸')
    rmSync(memDir, { recursive: true, force: true })
  })

  it('长消息关键词居中截断 + message_id 展开完整原文 + 跨 Bot 权限隔离', () => {
    addSession('s-momo-dm', 'bot-momo')
    addSession('s-other-dm', 'bot-ava')
    const padding = '这是一段很长的活动策划背景说明。'.repeat(55) // > 800 字
    const longMsg = `${padding}最终敲定的红人营销预算为 $2,000 美元，分两期支付。${'后续执行细节略。'.repeat(20)}`
    const msgId = addMsg('s-momo-dm', 'assistant', longMsg, '2026-10-20T10:00:00Z')
    const secretId = addMsg('s-other-dm', 'user', '这是别的居民的机密私聊', '2026-10-20T11:00:00Z')

    // 1. 关键词命中位于 800 字之后,居中截断应保留预算金额并提示可用 message_id 展开
    const hit = searchOwnChat(db, 'bot-momo', '红人营销预算', 5, botNameOf)
    expect(hit).toContain('$2,000')
    expect(hit).toContain(`message_id="${msgId}"`)

    // 2. 传入 message_id 可读取完整原文(不受 450 字截断限制)
    const full = searchOwnChat(db, 'bot-momo', '', 5, botNameOf, { messageId: String(msgId) })
    expect(full).toContain('完整原文')
    expect(full).toContain('$2,000')
    expect(full.length).toBeGreaterThan(800)

    // 3. 跨 Bot 权限隔离:bot-momo 无法按 message_id 读 bot-ava 的私聊
    const denied = searchOwnChat(db, 'bot-momo', '', 5, botNameOf, { messageId: String(secretId) })
    expect(denied).toContain('没找到该消息记录')
    expect(denied).not.toContain('机密私聊')
  })

  it('命中总数提示与 offset 翻页:超出单页 limit 时明确告知总数并支持翻页查看后续条目', () => {
    addSession('s-momo-dm', 'bot-momo')
    for (let i = 1; i <= 8; i++) {
      addMsg(
        's-momo-dm',
        'user',
        `二月博物馆打卡记录第 ${i} 次`,
        `2026-02-${String(i).padStart(2, '0')}T10:00:00Z`
      )
    }

    const page1 = searchOwnChat(db, 'bot-momo', '', 3, botNameOf, {
      since: '2026-02-01',
      until: '2026-02-28'
    })
    expect(page1).toContain('共匹配 8 条对话原文')
    expect(page1).toContain('当前展示第 1~3 条')
    expect(page1).toContain('offset=3')
    expect(page1).toContain('第 1 次')
    expect(page1).not.toContain('第 4 次')

    const page2 = searchOwnChat(db, 'bot-momo', '', 3, botNameOf, {
      since: '2026-02-01',
      until: '2026-02-28',
      offset: 3
    })
    expect(page2).toContain('当前展示第 4~6 条')
    expect(page2).toContain('offset=6')
    expect(page2).toContain('第 4 次')
    expect(page2).not.toContain('第 1 次')
  })
})
