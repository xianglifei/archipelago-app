import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..', '..')

/** 取 source 里第一个「以指定 deps 结尾」的 useEffect 整段(含 deps),找不到返回 '' */
function effectWithDeps(source: string, deps: string): string {
  const tail = `}, ${deps})`
  const end = source.indexOf(tail)
  if (end < 0) return ''
  const start = source.lastIndexOf('useEffect(() => {', end)
  return start < 0 ? '' : source.slice(start, end + tail.length)
}

/** 取包含 marker 的那个 useEffect 整段(含 deps),找不到返回 '' */
function effectContaining(source: string, marker: string): string {
  const at = source.indexOf(marker)
  if (at < 0) return ''
  const start = source.lastIndexOf('useEffect(() => {', at)
  const depsAt = source.indexOf('}, [', at)
  if (start < 0 || depsAt < 0) return ''
  return source.slice(start, source.indexOf('])', depsAt) + 2)
}

describe('v3.0 浮岛 UI 回归守卫(静态源码契约)', () => {
  // 2026-12-01 审查修复:抽屉「卸载时冲刷草稿」的 effect 原以 [flushTextDraft] 为依赖,而
  // flushTextDraft → commitPatch → [onChanged, t],MainScreen 传入的 onChanged 是内联箭头函数,
  // 父组件每次重渲染(消息流式输出时每秒多次)都会跑一遍 cleanup → 输入中途把半截名字存进库。
  // 修复 = 经 flushDraftRef 取最新函数 + 依赖数组清空,只在真正卸载时冲刷一次
  const drawer = readFileSync(join(ROOT, 'src/renderer/src/components/BotProfileDrawer.tsx'), 'utf8')

  it('抽屉卸载冲刷:依赖数组为空且经 flushDraftRef 取最新函数', () => {
    const unmount = effectContaining(drawer, 'flushDraftRef.current(false)')
    expect(unmount).not.toBe('')
    expect(unmount.endsWith('}, [])')).toBe(true)
    expect(drawer).not.toContain('}, [flushTextDraft])')
  })

  it('抽屉 flushDraftRef 每次渲染同步最新 flushTextDraft', () => {
    expect(drawer).toContain('flushDraftRef.current = flushTextDraft')
  })

  it('抽屉角色提示词:入口位于性格下方权限上方,点击切侧栏二级页且纳入文本草稿冲刷', () => {
    const archIdx = drawer.indexOf("t('profile.archetype')")
    const navIdx = drawer.indexOf('drawer-sub-entry-btn')
    const permIdx = drawer.indexOf("t('profile.permission')")
    expect(archIdx).toBeGreaterThan(-1)
    expect(navIdx).toBeGreaterThan(archIdx)
    expect(permIdx).toBeGreaterThan(navIdx)
    expect(drawer).toContain("if (subPage === 'persona')")
    expect(drawer).toContain('d.persona.trim() !== s.persona.trim()')
  })

  // 2026-12-01 审查修复:邮局双栏化后输入岛常驻、收件人即当前会话,但草稿整页共享——
  // 给 A 打了一半的信点左侧切到 B 会原样带过去;且 selectedPeer 初始为 null 时当前会话是
  // 「派生的最近一位」,新来信重排会把目标会话在用户脚下换掉。修复 = 钉住当前会话 + 切换即清草稿
  const post = readFileSync(join(ROOT, 'src/renderer/src/components/PostView.tsx'), 'utf8')

  it('邮局:切换会话即清空草稿与附件', () => {
    const clear = effectWithDeps(post, '[activePeer]')
    expect(clear).not.toBe('')
    expect(clear).toContain("setDraft('')")
    expect(clear).toContain('setDraftAtts([])')
  })

  it('邮局:当前会话钉在 selectedPeer 上(不随新来信重排漂移)', () => {
    const pin = effectWithDeps(post, '[selectedPeer, activePeer]')
    expect(pin).not.toBe('')
    expect(pin).toContain('selectedPeer !== activePeer) setSelectedPeer(activePeer)')
  })
})
