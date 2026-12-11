import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..', '..')

/**
 * 渲染层 CSP 的源码契约静态断言。
 * 锚点:构建期 Vite 会把体积小的 KaTeX 字体内联成 `data:font/woff2;base64,...`
 * (out/renderer/assets/markdown-*.css),而 CSP 没写 font-src 时回落到 default-src 'self',
 * 生产包里这些字体被直接拦掉——dev 下字体走 URL 不触发,只有预览/打包才复现,属于典型「构建期才暴露」的缺口。
 * 因此 font-src 必须显式放行 'self' 与 data:。
 */
const PAGES = ['index.html', 'md-reader.html', 'img-viewer.html', 'artifact-viewer.html']

describe('渲染层 CSP 契约(静态)', () => {
  for (const page of PAGES) {
    it(`${page}: font-src 显式放行 'self' 与 data:(内联 KaTeX 字体不被拦)`, () => {
      const html = readFileSync(join(ROOT, 'src/renderer', page), 'utf8')
      const m = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)
      expect(m, `${page} 应有 CSP meta`).not.toBeNull()
      const csp = (m as RegExpMatchArray)[1]!
      const fontSrc = csp
        .split(';')
        .map((d) => d.trim())
        .find((d) => d.startsWith('font-src'))
      expect(fontSrc, `${page} 缺 font-src,会回落到 default-src 拦掉 data: 字体`).toBeDefined()
      expect(fontSrc).toContain("'self'")
      expect(fontSrc).toContain('data:')
    })
  }

  it('index.html: img-src 放行 https://sea.qundao.app(技能中心云端品牌图标不被拦)', () => {
    const html = readFileSync(join(ROOT, 'src/renderer/index.html'), 'utf8')
    const m = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)
    expect(m).not.toBeNull()
    const csp = (m as RegExpMatchArray)[1]!
    const imgSrc = csp
      .split(';')
      .map((d) => d.trim())
      .find((d) => d.startsWith('img-src'))
    expect(imgSrc).toBeDefined()
    expect(imgSrc).toContain('https://sea.qundao.app')
  })

  it('artifact-viewer.html: 宿主保持严格 script 边界,frame-src 放行独立非本地沙箱协议 arch-artifact:', () => {
    const html = readFileSync(join(ROOT, 'src/renderer/artifact-viewer.html'), 'utf8')
    const m = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)
    expect(m).not.toBeNull()
    const csp = (m as RegExpMatchArray)[1]!
    const directives = csp.split(';').map((d) => d.trim())
    const defaultSrc = directives.find((d) => d.startsWith('default-src'))
    const scriptSrc = directives.find((d) => d.startsWith('script-src'))
    const frameSrc = directives.find((d) => d.startsWith('frame-src'))

    // 宿主窗不可放宽到 unsafe-inline/unsafe-eval(避免削弱带 preload 窗口的 XSS 防线)
    expect(defaultSrc).toContain("'self'")
    expect(defaultSrc).not.toContain('unsafe-inline')
    expect(scriptSrc).toBeUndefined()
    // 沙箱 iframe 走独立非本地协议 arch-artifact:,不继承宿主 CSP
    expect(frameSrc).toBeDefined()
    expect(frameSrc).toContain('arch-artifact:')
  })
})
