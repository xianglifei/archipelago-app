import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ARTIFACT_BRIDGE_FLAG,
  ARTIFACT_COMMENT_NOTE_MAX,
  ARTIFACT_COMMENTS_MAX_COUNT,
  ARTIFACT_HTML_CSP,
  ARTIFACT_SANDBOX_SCHEME,
  ARTIFACT_SELECTOR_MAX,
  ARTIFACT_SNIPPET_MAX,
  buildArtifactHtmlSrcdoc,
  buildArtifactSandboxDocument,
  buildArtifactSandboxUrl,
  buildArtifactSvgSrcdoc,
  detectArtifactKindFromLang,
  detectArtifactKindFromPath,
  formatArtifactFeedbackPrompt,
  formatArtifactRuntimeErrorPrompt,
  isArtifactPath,
  parseArtifactSandboxToken,
  sanitizeArtifactComments,
  sanitizePickedElement
} from '../../src/shared/artifact-core'
import { collectTurnArtifacts } from '../../src/renderer/src/utils/turn-artifacts'
import type { TimelineItem } from '../../src/renderer/src/utils/turn-display'
import type { ChatMessage } from '../../src/shared/types'

function toolItem(id: number, meta: ChatMessage['meta']): TimelineItem {
  return {
    sortId: id,
    kind: 'tool',
    message: {
      id,
      sessionId: 's1',
      role: 'assistant',
      content: '',
      reasoning: null,
      createdAt: '2026-12-03T00:00:00Z',
      kind: 'tool',
      meta
    }
  }
}

describe('artifact-core', () => {
  it('只识别 HTML / SVG / Mermaid,与 md-reader 和 img-viewer 严格分离', () => {
    expect(detectArtifactKindFromPath('/tmp/demo.html')).toBe('html')
    expect(detectArtifactKindFromPath('/tmp/DEMO.HTM')).toBe('html')
    expect(detectArtifactKindFromPath('/tmp/chart.svg')).toBe('svg')
    expect(detectArtifactKindFromPath('/tmp/flow.mmd')).toBe('mermaid')
    expect(detectArtifactKindFromPath('/tmp/flow.mermaid')).toBe('mermaid')

    expect(isArtifactPath('/tmp/notes.md')).toBe(false)
    expect(isArtifactPath('/tmp/notes.markdown')).toBe(false)
    expect(isArtifactPath('/tmp/pic.png')).toBe(false)
    expect(isArtifactPath('/tmp/pic.jpg')).toBe(false)
    expect(isArtifactPath('/tmp/app.ts')).toBe(false)
  })

  it('代码块语言标签判定', () => {
    expect(detectArtifactKindFromLang('html')).toBe('html')
    expect(detectArtifactKindFromLang('SVG')).toBe('svg')
    expect(detectArtifactKindFromLang('mermaid')).toBe('mermaid')
    expect(detectArtifactKindFromLang('mmd')).toBe('mermaid')
    expect(detectArtifactKindFromLang('markdown')).toBeNull()
    expect(detectArtifactKindFromLang('typescript')).toBeNull()
  })

  it('HTML srcdoc 注入 P2-A CSP(禁外发与表单)与报错/外链桥接脚本', () => {
    expect(ARTIFACT_HTML_CSP).toContain("connect-src 'none'")
    expect(ARTIFACT_HTML_CSP).toContain("form-action 'none'")

    const fullDoc = buildArtifactHtmlSrcdoc('<!doctype html><html><head><title>T</title></head><body>Hi</body></html>')
    expect(fullDoc).toContain(ARTIFACT_HTML_CSP)
    expect(fullDoc).toContain(ARTIFACT_BRIDGE_FLAG)
    expect(fullDoc.indexOf(ARTIFACT_HTML_CSP)).toBeLessThan(fullDoc.indexOf('<title>T</title>'))

    const fragment = buildArtifactHtmlSrcdoc('<div>Hello</div>')
    expect(fragment).toContain('<!doctype html>')
    expect(fragment).toContain(ARTIFACT_HTML_CSP)
    expect(fragment).toContain('<div>Hello</div>')
    expect(fragment).toContain('set-annotate')
    expect(fragment).toContain('element-picked')
  })

  it('SVG 批注沙箱壳包含 CSP 与双向桥接协议且不外发', () => {
    const svgDoc = buildArtifactSvgSrcdoc('<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>')
    expect(svgDoc).toContain(ARTIFACT_HTML_CSP)
    expect(svgDoc).toContain('set-annotate')
    expect(svgDoc).toContain('element-picked')
    expect(svgDoc).toContain('<circle cx="50" cy="50" r="40"/>')
  })

  it('独立沙箱协议 URL 拼装与校验严格收口,拒绝非法协议/主机/路径/查询串', () => {
    const token = 'a1b2c3d4e5f60708'
    const url = buildArtifactSandboxUrl(token)
    expect(url).toBe(`${ARTIFACT_SANDBOX_SCHEME}://sandbox/${token}`)
    expect(parseArtifactSandboxToken(url)).toBe(token)

    expect(parseArtifactSandboxToken('https://sandbox/a1b2c3d4e5f60708')).toBeNull()
    expect(parseArtifactSandboxToken(`${ARTIFACT_SANDBOX_SCHEME}://other/${token}`)).toBeNull()
    expect(parseArtifactSandboxToken(`${ARTIFACT_SANDBOX_SCHEME}://sandbox/${token}?x=1`)).toBeNull()
    expect(parseArtifactSandboxToken(`${ARTIFACT_SANDBOX_SCHEME}://sandbox/${token}#hash`)).toBeNull()
    expect(parseArtifactSandboxToken(`${ARTIFACT_SANDBOX_SCHEME}://sandbox/a/b`)).toBeNull()
    expect(parseArtifactSandboxToken(`${ARTIFACT_SANDBOX_SCHEME}://sandbox/short`)).toBeNull()
    expect(() => buildArtifactSandboxUrl('../escape')).toThrow()

    expect(buildArtifactSandboxDocument('html', '<p>Hi</p>')).toContain(ARTIFACT_BRIDGE_FLAG)
    expect(buildArtifactSandboxDocument('svg', '<svg/>')).toContain(ARTIFACT_BRIDGE_FLAG)
  })

  it('源码契约:预览窗通过独立沙箱协议 src 加载 iframe(禁止回退到继承宿主 CSP 的 srcDoc)', () => {
    const root = join(__dirname, '..', '..')
    const viewerSrc = readFileSync(join(root, 'src/renderer/src/artifact-viewer/ArtifactViewerApp.tsx'), 'utf8')
    const mainViewerSrc = readFileSync(join(root, 'src/main/artifact-viewer.ts'), 'utf8')
    const mainIndexSrc = readFileSync(join(root, 'src/main/index.ts'), 'utf8')

    expect(viewerSrc).not.toContain('srcDoc=')
    expect(viewerSrc).toContain('artifactViewerStageFrame')
    expect(viewerSrc).toContain('sandbox="allow-scripts"')

    expect(mainViewerSrc).toContain("'Content-Security-Policy': ARTIFACT_HTML_CSP")
    expect(mainViewerSrc).toContain('will-frame-navigate')
    expect(mainIndexSrc).toContain('registerArtifactSandboxScheme()')
    expect(mainIndexSrc).toContain('registerArtifactSandboxProtocol()')
  })

  it('sanitizePickedElement 与 sanitizeArtifactComments 对控制字符与超长输入进行消毒截断', () => {
    expect(sanitizePickedElement(null)).toBeUndefined()
    expect(sanitizePickedElement({ tagName: '', selector: '', textSnippet: '' })).toBeUndefined()

    const picked = sanitizePickedElement({
      tagName: 'H1\n',
      selector: `header > ${'div.'.repeat(50)}title`,
      textSnippet: `  你好\u0007\n  ${'字'.repeat(120)}`
    })
    expect(picked?.tagName).toBe('h1')
    expect(picked?.selector.length).toBeLessThanOrEqual(ARTIFACT_SELECTOR_MAX)
    expect(picked?.textSnippet.length).toBeLessThanOrEqual(ARTIFACT_SNIPPET_MAX)
    expect(picked?.textSnippet).not.toContain('\u0007')

    const rawList = Array.from({ length: ARTIFACT_COMMENTS_MAX_COUNT + 5 }, (_, i) => ({
      id: `id-${i}`,
      note: i === 0 ? '   ' : `意见 ${i}\u0007 ${'x'.repeat(ARTIFACT_COMMENT_NOTE_MAX + 50)}`,
      target: picked
    }))
    const clean = sanitizeArtifactComments(rawList)
    expect(clean.length).toBe(ARTIFACT_COMMENTS_MAX_COUNT)
    expect(clean[0]?.id).toBe('id-1')
    expect(clean[0]?.note.length).toBe(ARTIFACT_COMMENT_NOTE_MAX)
    expect(clean[0]?.note).not.toContain('\u0007')
  })

  it('formatArtifactFeedbackPrompt 与 formatArtifactRuntimeErrorPrompt 正确区分文件/内联/群聊格式', () => {
    const filePrompt = formatArtifactFeedbackPrompt({
      title: 'Q3 看板',
      kind: 'html',
      path: '/ws/dash.html',
      comments: [
        {
          id: 'c1',
          target: { tagName: 'h1', selector: 'header > h1', textSnippet: 'Q3 Sales' },
          note: '标题改短一点'
        },
        { id: 'c2', note: '整体留白再紧一些' }
      ]
    })
    expect(filePrompt).toContain('关于作品「Q3 看板」（`/ws/dash.html`）')
    expect(filePrompt).toContain('1. [元素 `header > h1` · "Q3 Sales"] 标题改短一点')
    expect(filePrompt).toContain('2. [整体意见] 整体留白再紧一些')

    const groupInlinePrompt = formatArtifactFeedbackPrompt({
      title: '架构图',
      kind: 'mermaid',
      mentionBotName: 'Kai',
      comments: [{ id: 'c3', note: '补上重试分支' }]
    })
    expect(groupInlinePrompt.startsWith('@Kai ')).toBe(true)
    expect(groupInlinePrompt).toContain('MERMAID 代码片段')

    const errPrompt = formatArtifactRuntimeErrorPrompt({
      title: 'Q3 看板',
      kind: 'html',
      path: '/ws/dash.html',
      error: { message: 'ReferenceError: x is not defined', line: 42, col: 8 }
    })
    expect(errPrompt).toContain('`/ws/dash.html`')
    expect(errPrompt).toContain('第 42 行:8')
    expect(errPrompt).toContain('ReferenceError: x is not defined')
  })
})

describe('collectTurnArtifacts', () => {
  it('聚合已完成的 present_artifact 条目,同路径去重保最新标题/摘要,忽略运行中与失败', () => {
    const timeline: TimelineItem[] = [
      toolItem(1, { toolName: 'write_file', status: 'done', path: '/w/a.html' }),
      toolItem(2, {
        toolName: 'present_artifact',
        status: 'running',
        path: '/w/pending.html',
        artifactKind: 'html',
        artifactTitle: '未完成'
      }),
      toolItem(3, {
        toolName: 'present_artifact',
        status: 'failed',
        path: '/w/fail.html',
        artifactKind: 'html',
        artifactTitle: '失败'
      }),
      toolItem(4, {
        toolName: 'present_artifact',
        status: 'done',
        path: '/w/dash.html',
        artifactKind: 'html',
        artifactTitle: '看板 v1',
        artifactSummary: '初版'
      }),
      toolItem(5, {
        toolName: 'present_artifact',
        status: 'done',
        path: '/w/arch.mmd',
        artifactKind: 'mermaid',
        artifactTitle: '架构图'
      }),
      toolItem(6, {
        toolName: 'present_artifact',
        status: 'done',
        path: '/w/dash.html',
        artifactKind: 'html',
        artifactTitle: '看板 v2',
        artifactSummary: '新版配色'
      })
    ]

    const list = collectTurnArtifacts(timeline)
    expect(list).toHaveLength(2)
    expect(list[0]).toEqual({
      path: '/w/dash.html',
      fileName: 'dash.html',
      kind: 'html',
      title: '看板 v2',
      summary: '新版配色'
    })
    expect(list[1]).toEqual({
      path: '/w/arch.mmd',
      fileName: 'arch.mmd',
      kind: 'mermaid',
      title: '架构图',
      summary: undefined
    })
  })
})
