import { describe, it, expect } from 'vitest'
import {
  SKILL_CONTENT_MAX,
  SKILL_ROSTER_MAX,
  officialCardContent,
  officialPromptLines,
  validateSkillDraft
} from '../../src/main/skills-core'

// 精选推荐名册注入(2026-11-05 二期):目录里本岛未装的卡进提示词名册,≤10 行+不推销约束;
// 装过的(已复制进岛)不再出现在官方小节(它们会进「岛上还可学的手艺」名册)。
// 口径见 doc/需求 - 技能中心(官方精选与岛上技能) - 2026-10-29.md §3。

function cards(n: number): { name: string; description: string }[] {
  return Array.from({ length: n }, (_, i) => ({ name: `技能${i + 1}`, description: `什么时候用 ${i + 1}` }))
}

describe('officialPromptLines:精选推荐名册', () => {
  it('目录为空或全装过 → 空数组(整节省略)', () => {
    expect(officialPromptLines([], new Set(), 0)).toEqual([])
    const installed = new Set(['飞书'])
    expect(officialPromptLines([{ name: '飞书', description: 'x' }], installed, 0)).toEqual([])
  })

  it('未装的进名册:小节标题 + 每卡一行(名字 —— 一句话)', () => {
    const lines = officialPromptLines(
      [
        { name: '飞书', description: '管飞书' },
        { name: '瑞幸咖啡', description: '点咖啡' }
      ],
      new Set(['瑞幸咖啡']),
      0
    )
    expect(lines[0]).toContain('精选推荐')
    expect(lines[0]).toContain('不要主动推销')
    expect(lines).toContain('◆ 飞书 —— 管飞书')
    expect(lines.join('\n')).not.toContain('瑞幸咖啡')
  })

  it('超过名册上限 10 行截断,并带「不止这些」提示', () => {
    const lines = officialPromptLines(cards(13), new Set(), 0)
    const cardLines = lines.filter((l) => l.startsWith('◆'))
    expect(cardLines.length).toBe(SKILL_ROSTER_MAX)
    expect(lines[lines.length - 1]).toContain('共 13 门')
  })

  it('hidden 提示计入目录侧未下发的余量', () => {
    const lines = officialPromptLines(cards(3), new Set(), 5)
    expect(lines[lines.length - 1]).toContain('共 8 门')
  })
})

describe('officialCardContent:官方目录卡落库正文解析', () => {
  it('提供 instruction 时优先采用 instruction(忽略首尾空白),不用用户向 detail', () => {
    const out = officialCardContent({
      detail: '给用户看的大白话简介',
      instruction: '  1. 运行 foo --version\n2. 执行 bar  ',
      url: 'https://github.com/example/foo'
    })
    expect(out).toContain('1. 运行 foo --version')
    expect(out).toContain('来源:https://github.com/example/foo')
    expect(out).not.toContain('给用户看的大白话简介')
  })

  it('未提供 instruction 或全空白时回退使用 detail(旧卡向下兼容)', () => {
    const out1 = officialCardContent({
      detail: '旧卡大白话详情',
      url: 'https://github.com/example/legacy'
    })
    expect(out1).toBe('旧卡大白话详情\n\n来源:https://github.com/example/legacy')

    const out2 = officialCardContent({
      detail: '旧卡大白话详情',
      instruction: '   \n\t  ',
      url: 'https://github.com/example/legacy'
    })
    expect(out2).toBe('旧卡大白话详情\n\n来源:https://github.com/example/legacy')
  })

  it('正文已包含 url 时不重复附加来源行', () => {
    const out = officialCardContent({
      detail: '简介',
      instruction: '仓库地址: https://github.com/example/foo\n执行 npm i -g foo',
      url: 'https://github.com/example/foo'
    })
    expect(out).toBe('仓库地址: https://github.com/example/foo\n执行 npm i -g foo')
  })

  it('正文长度贴近上限(附加来源会超 10000 字)时不附加来源,保证通过 validateSkillDraft', () => {
    const exact = 'a'.repeat(SKILL_CONTENT_MAX - 5)
    const out = officialCardContent({
      detail: '简介',
      instruction: exact,
      url: 'https://github.com/example/too-long'
    })
    expect(out).toBe(exact)
    expect(validateSkillDraft({ name: '测试卡', description: '用于测试边界', content: out })).toBeNull()
  })

  it('detail 与 instruction 皆空时不拼来源后缀,由校验器拦空正文', () => {
    const out = officialCardContent({
      detail: '',
      instruction: '   ',
      url: 'https://github.com/example/empty'
    })
    expect(out).toBe('')
    expect(validateSkillDraft({ name: '空卡', description: '测试空正文', content: out })).toContain('正文不能为空')
  })
})
