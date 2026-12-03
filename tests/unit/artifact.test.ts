import { describe, expect, it } from 'vitest'
import {
  ARTIFACT_BRIDGE_FLAG,
  ARTIFACT_HTML_CSP,
  buildArtifactHtmlSrcdoc,
  detectArtifactKindFromLang,
  detectArtifactKindFromPath,
  isArtifactPath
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
