import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..', '..')

describe('居民抽屉 qmark 浮窗(静态契约,防漂移)', () => {
  // 2026-12-01 修复:浮窗定宽 250px 从图标处向右展开,在 330px 抽屉(内容区约 286px)里
  // 溢出右缘——hover 时被 overflow-y:auto 的滚动容器横向裁掉一段;visibility:hidden 的
  // 隐藏态伪元素仍占滚动溢出区域,常驻撑出一条水平滚动条。修复 = 右缘对齐宿主行右缘
  // 向左展开(图标 static + 宿主行 relative + right: 0 三件套配套),断言缺一即漂移
  const css = readFileSync(join(ROOT, 'src/renderer/src/styles.css'), 'utf8')

  it('抽屉内浮窗右缘对齐宿主行右缘(left 让位 right)', () => {
    const rule = css.slice(css.indexOf('.drawer .qmark::after'), css.indexOf('}', css.indexOf('.drawer .qmark::after')))
    expect(rule).toContain('left: auto')
    expect(rule).toContain('right: 0')
  })

  it('定位祖先换成宿主行:图标 static、宿主行 relative(与右缘对齐配套)', () => {
    const iconRule = css.slice(css.indexOf('.drawer .qmark {'), css.indexOf('}', css.indexOf('.drawer .qmark {')))
    expect(iconRule).toContain('position: static')
    expect(css).toContain('.drawer .field-label:has(> .qmark)')
    expect(css).toContain('.drawer .qmark-host')
  })

  it('qmark-host 在抽屉内撑满行宽(inline-flex 缩成内容宽,右缘对不齐容器右缘)', () => {
    const hostRule = css.slice(css.indexOf('.drawer .qmark-host {'), css.indexOf('}', css.indexOf('.drawer .qmark-host {')))
    expect(hostRule).toContain('display: flex')
  })
})
