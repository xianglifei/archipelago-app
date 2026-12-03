import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileWarning,
  FolderOpen,
  Monitor,
  Pin,
  RefreshCw,
  Smartphone,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import mermaid from 'mermaid'
import type { ArtifactReadResult } from '@shared/types'
import type { ArtifactViewerLoadEvent } from '@shared/ipc-channels'
import {
  ARTIFACT_BRIDGE_FLAG,
  buildArtifactHtmlSrcdoc,
  type ArtifactBridgeMessage,
  type ArtifactKind
} from '@shared/artifact-core'
import { api, onArtifactViewerLoad, onArtifactViewerReload } from '../api'
import { useTranslation } from '../i18n'
import { CodeBlock } from '../components/markdown/CodeBlock'
import { WinControls } from '../components/NavRail'
import { copyText } from '../utils/clipboard'

type ViewTab = 'preview' | 'source'
type ViewportMode = 'desktop' | 'mobile'

type ViewerState =
  | { status: 'empty' }
  | { status: 'loading'; title: string; path?: string; kind: ArtifactKind }
  | {
      status: 'error'
      title: string
      path?: string
      kind: ArtifactKind
      reason: Extract<ArtifactReadResult, { ok: false }>['reason']
    }
  | {
      status: 'ok'
      mode: 'file' | 'inline'
      path?: string
      kind: ArtifactKind
      title: string
      summary?: string
      content: string
    }

interface RuntimeErrorItem {
  message: string
  line?: number
  col?: number
}

const isWin = window.archipelago.platform === 'win32'

let mermaidInited = false
function ensureMermaidInit(): void {
  if (mermaidInited) return
  mermaidInited = true
  // htmlLabels:false 保证纯 SVG <text> 输出,无 foreignObject,canvas 导出 PNG 不会触发跨域污点
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'default',
    htmlLabels: false,
    flowchart: { htmlLabels: false }
  })
}

function fileBaseName(p: string): string {
  const norm = p.replace(/\\/g, '/')
  return norm.slice(norm.lastIndexOf('/') + 1) || norm
}

function safeFileStem(name: string): string {
  const cleaned = name
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim()
  return cleaned || 'artifact'
}

function errorTextKey(reason: Extract<ArtifactReadResult, { ok: false }>['reason']): string {
  switch (reason) {
    case 'not-found':
      return 'artifact.err.notFound'
    case 'no-access':
      return 'artifact.err.noAccess'
    case 'too-large':
      return 'artifact.err.tooLarge'
    case 'binary':
      return 'artifact.err.binary'
    case 'unsupported':
      return 'artifact.err.unsupported'
    case 'read-error':
      return 'artifact.err.readError'
    default:
      return 'artifact.err.badPath'
  }
}

function kindLabelKey(kind: ArtifactKind): string {
  if (kind === 'html') return 'artifact.kind.html'
  if (kind === 'svg') return 'artifact.kind.svg'
  return 'artifact.kind.mermaid'
}

function isBridgeMessage(data: unknown): data is ArtifactBridgeMessage {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as Record<string, unknown>)[ARTIFACT_BRIDGE_FLAG] === true &&
    typeof (data as Record<string, unknown>).type === 'string'
  )
}

/** Convert SVG source to 2x PNG dataURL for export */
function svgToPngDataUrl(svgText: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => {
      try {
        const w = Math.max(img.naturalWidth || 800, 1)
        const h = Math.max(img.naturalHeight || 600, 1)
        const scale = 2
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(w * scale)
        canvas.height = Math.round(h * scale)
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('canvas-2d-unavailable')
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.scale(scale, scale)
        ctx.drawImage(img, 0, 0, w, h)
        const dataUrl = canvas.toDataURL('image/png')
        URL.revokeObjectURL(url)
        resolve(dataUrl)
      } catch (err) {
        URL.revokeObjectURL(url)
        reject(err)
      }
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('svg-load-failed'))
    }
    img.src = url
  })
}

export default function ArtifactViewerApp() {
  const { t } = useTranslation()
  const [state, setState] = useState<ViewerState>({ status: 'empty' })
  const [tab, setTab] = useState<ViewTab>('preview')
  const [viewport, setViewport] = useState<ViewportMode>('desktop')
  const [pinned, setPinned] = useState(false)
  const [zoom, setZoom] = useState(100)
  const [reloadTick, setReloadTick] = useState(0)
  const [reloadedBadge, setReloadedBadge] = useState(false)
  const [runtimeError, setRuntimeError] = useState<RuntimeErrorItem | null>(null)
  const [copiedErr, setCopiedErr] = useState(false)
  const [mermaidSvg, setMermaidSvg] = useState<string | null>(null)
  const [mermaidErr, setMermaidErr] = useState<string | null>(null)
  const [exportNote, setExportNote] = useState<string | null>(null)

  const genRef = useRef(0)
  const currentFileRef = useRef<{ path: string; title?: string; summary?: string; kind: ArtifactKind } | null>(null)
  const badgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const flashReloaded = useCallback(() => {
    setReloadedBadge(true)
    if (badgeTimerRef.current) clearTimeout(badgeTimerRef.current)
    badgeTimerRef.current = setTimeout(() => setReloadedBadge(false), 1600)
  }, [])

  const loadFile = useCallback(
    (path: string, kind: ArtifactKind, title?: string, summary?: string, silentReload = false) => {
      const gen = ++genRef.current
      const displayTitle = title?.trim() || fileBaseName(path)
      currentFileRef.current = { path, title: displayTitle, summary, kind }
      if (!silentReload) {
        setState({ status: 'loading', title: displayTitle, path, kind })
        setTab('preview')
        setZoom(100)
      }
      setRuntimeError(null)
      void api.artifactViewerRead(path).then(
        (res) => {
          if (gen !== genRef.current) return
          if (!res.ok) {
            setState({ status: 'error', title: displayTitle, path, kind, reason: res.reason })
            return
          }
          setState({
            status: 'ok',
            mode: 'file',
            path,
            kind: res.kind,
            title: displayTitle,
            summary,
            content: res.content
          })
          setReloadTick((n) => n + 1)
          if (silentReload) flashReloaded()
        },
        () => {
          if (gen !== genRef.current) return
          setState({ status: 'error', title: displayTitle, path, kind, reason: 'read-error' })
        }
      )
    },
    [flashReloaded]
  )

  const handleLoadEvent = useCallback(
    (ev: ArtifactViewerLoadEvent) => {
      if (ev.mode === 'file') {
        loadFile(ev.path, ev.kind, ev.title, ev.summary, false)
      } else {
        genRef.current++
        currentFileRef.current = null
        setRuntimeError(null)
        setTab('preview')
        setZoom(100)
        setState({
          status: 'ok',
          mode: 'inline',
          kind: ev.kind,
          title: ev.title?.trim() || t('artifact.inlineTitle'),
          content: ev.code
        })
        setReloadTick((n) => n + 1)
      }
    },
    [loadFile, t]
  )

  useEffect(() => onArtifactViewerLoad(handleLoadEvent), [handleLoadEvent])

  useEffect(
    () =>
      onArtifactViewerReload((ev) => {
        const cur = currentFileRef.current
        if (cur && cur.path === ev.path) {
          loadFile(cur.path, cur.kind, cur.title, cur.summary, true)
        }
      }),
    [loadFile]
  )

  // Listen to sandboxed iframe bridge messages (runtime errors + external links)
  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (!isBridgeMessage(ev.data)) return
      if (ev.data.type === 'open-external') {
        void api.artifactViewerOpenExternal(ev.data.url)
      } else if (ev.data.type === 'error') {
        setRuntimeError({ message: ev.data.message, line: ev.data.line, col: ev.data.col })
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [])

  // Offline Mermaid rendering
  useEffect(() => {
    if (state.status !== 'ok' || state.kind !== 'mermaid') {
      setMermaidSvg(null)
      setMermaidErr(null)
      return
    }
    let alive = true
    ensureMermaidInit()
    const renderId = `mmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    void mermaid
      .render(renderId, state.content)
      .then((res) => {
        if (!alive) return
        setMermaidSvg(res.svg)
        setMermaidErr(null)
      })
      .catch((err: unknown) => {
        if (!alive) return
        setMermaidSvg(null)
        setMermaidErr(err instanceof Error ? err.message : String(err))
      })
    return () => {
      alive = false
    }
  }, [state, reloadTick])

  const htmlSrcdoc = useMemo(() => {
    if (state.status !== 'ok' || state.kind !== 'html') return ''
    return buildArtifactHtmlSrcdoc(state.content)
  }, [state])

  // Render SVG and Mermaid output via Blob URL in <img> for script-free zoom & export
  const vectorSvgText = useMemo(() => {
    if (state.status !== 'ok') return null
    if (state.kind === 'svg') return state.content
    if (state.kind === 'mermaid') return mermaidSvg
    return null
  }, [state, mermaidSvg])

  const [vectorBlobUrl, setVectorBlobUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!vectorSvgText) {
      setVectorBlobUrl(null)
      return
    }
    const blob = new Blob([vectorSvgText], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    setVectorBlobUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [vectorSvgText])

  async function togglePin(): Promise<void> {
    const next = await api.artifactViewerSetPin(!pinned)
    setPinned(next)
  }

  async function handleExport(format: 'png' | 'svg'): Promise<void> {
    if (!vectorSvgText || state.status !== 'ok') return
    try {
      const data = format === 'png' ? await svgToPngDataUrl(vectorSvgText) : vectorSvgText
      const res = await api.artifactViewerExport({
        format,
        defaultName: safeFileStem(state.title),
        data
      })
      if (res.ok) {
        setExportNote(t('artifact.exported'))
        setTimeout(() => setExportNote(null), 2000)
      }
    } catch {
      setExportNote(t('artifact.exportFailed'))
      setTimeout(() => setExportNote(null), 2500)
    }
  }

  async function handleCopyRuntimeError(): Promise<void> {
    if (!runtimeError) return
    const loc = runtimeError.line ? ` (line ${runtimeError.line}${runtimeError.col ? `:${runtimeError.col}` : ''})` : ''
    await copyText(`${runtimeError.message}${loc}`)
    setCopiedErr(true)
    setTimeout(() => setCopiedErr(false), 1600)
  }

  const kind = state.status === 'empty' ? null : state.kind
  const isVector = kind === 'svg' || kind === 'mermaid'
  const filePath = state.status === 'ok' || state.status === 'loading' || state.status === 'error' ? state.path : undefined

  return (
    <div className="av-window">
      <header className="av-titlebar">
        {isWin ? <WinControls /> : <div className="av-traffic-spacer" />}

        <div className="av-title-group">
          {kind && <span className={`av-kind-pill av-kind-${kind}`}>{t(kindLabelKey(kind))}</span>}
          <span className="av-title" title={filePath ?? (state.status === 'ok' ? state.title : '')}>
            {state.status === 'empty' ? t('artifact.windowTitle') : state.title}
          </span>
          {reloadedBadge && <span className="av-reloaded-pill">{t('artifact.reloaded')}</span>}
          {exportNote && <span className="av-reloaded-pill">{exportNote}</span>}
        </div>

        {state.status === 'ok' && (
          <div className="av-segmented" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'preview'}
              className={`av-seg-btn${tab === 'preview' ? ' active' : ''}`}
              onClick={() => setTab('preview')}
            >
              <Eye size={13} />
              {t('artifact.tab.preview')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'source'}
              className={`av-seg-btn${tab === 'source' ? ' active' : ''}`}
              onClick={() => setTab('source')}
            >
              <Code2 size={13} />
              {t('artifact.tab.source')}
            </button>
          </div>
        )}

        <div className="av-actions">
          {state.status === 'ok' && tab === 'preview' && kind === 'html' && (
            <div className="av-vp-group">
              <button
                type="button"
                className={`av-icon-btn${viewport === 'desktop' ? ' active' : ''}`}
                title={t('artifact.viewport.desktop')}
                onClick={() => setViewport('desktop')}
              >
                <Monitor size={14} />
              </button>
              <button
                type="button"
                className={`av-icon-btn${viewport === 'mobile' ? ' active' : ''}`}
                title={t('artifact.viewport.mobile')}
                onClick={() => setViewport('mobile')}
              >
                <Smartphone size={14} />
              </button>
            </div>
          )}

          {state.status === 'ok' && tab === 'preview' && isVector && (
            <div className="av-zoom-group">
              <button
                type="button"
                className="av-icon-btn"
                title={t('artifact.zoomOut')}
                onClick={() => setZoom((z) => Math.max(25, z - 25))}
              >
                <ZoomOut size={14} />
              </button>
              <button
                type="button"
                className="av-zoom-pct"
                title={t('artifact.zoomReset')}
                onClick={() => setZoom(100)}
              >
                {zoom}%
              </button>
              <button
                type="button"
                className="av-icon-btn"
                title={t('artifact.zoomIn')}
                onClick={() => setZoom((z) => Math.min(300, z + 25))}
              >
                <ZoomIn size={14} />
              </button>
            </div>
          )}

          {state.status === 'ok' && isVector && vectorSvgText && (
            <>
              <button
                type="button"
                className="av-text-btn"
                title={t('artifact.exportPng')}
                onClick={() => void handleExport('png')}
              >
                <Download size={13} />
                PNG
              </button>
              <button
                type="button"
                className="av-text-btn"
                title={t('artifact.exportSvg')}
                onClick={() => void handleExport('svg')}
              >
                <Download size={13} />
                SVG
              </button>
            </>
          )}

          {filePath && (
            <>
              <button
                type="button"
                className="av-icon-btn"
                title={t('artifact.refresh')}
                onClick={() => {
                  const cur = currentFileRef.current
                  if (cur) loadFile(cur.path, cur.kind, cur.title, cur.summary, false)
                }}
              >
                <RefreshCw size={14} />
              </button>
              <button
                type="button"
                className="av-icon-btn"
                title={t('artifact.reveal')}
                onClick={() => void api.revealInFolder(filePath)}
              >
                <FolderOpen size={14} />
              </button>
              {kind === 'html' && (
                <button
                  type="button"
                  className="av-icon-btn"
                  title={t('artifact.openExternal')}
                  onClick={() => void api.openPath(filePath)}
                >
                  <ExternalLink size={14} />
                </button>
              )}
            </>
          )}

          <button
            type="button"
            className={`av-icon-btn${pinned ? ' active' : ''}`}
            title={pinned ? t('artifact.unpin') : t('artifact.pin')}
            onClick={() => void togglePin()}
          >
            <Pin size={14} />
          </button>
        </div>
      </header>

      <main className="av-body">
        {state.status === 'empty' && <div className="av-hint">{t('artifact.empty')}</div>}

        {state.status === 'loading' && <div className="av-hint">{t('artifact.loading')}</div>}

        {state.status === 'error' && (
          <div className="av-error">
            <FileWarning size={22} />
            <p>{t(errorTextKey(state.reason))}</p>
            {filePath && (
              <button
                type="button"
                className="av-retry-btn"
                onClick={() => loadFile(filePath, state.kind, state.title, undefined, false)}
              >
                <RefreshCw size={13} />
                {t('artifact.retry')}
              </button>
            )}
          </div>
        )}

        {state.status === 'ok' && tab === 'source' && (
          <div className="av-source-wrap">
            <CodeBlock code={state.content} lang={state.kind} />
          </div>
        )}

        {state.status === 'ok' && tab === 'preview' && state.kind === 'html' && (
          <div className={`av-html-stage${viewport === 'mobile' ? ' mobile' : ''}`}>
            <iframe
              key={reloadTick}
              className="av-iframe"
              title={state.title}
              sandbox="allow-scripts"
              srcDoc={htmlSrcdoc}
            />
          </div>
        )}

        {state.status === 'ok' && tab === 'preview' && isVector && (
          <div className="av-vector-stage">
            {state.kind === 'mermaid' && mermaidErr ? (
              <div className="av-error">
                <AlertTriangle size={22} />
                <p>{t('artifact.mermaidErr')}</p>
                <pre className="av-mermaid-err-detail">{mermaidErr}</pre>
                <button type="button" className="av-retry-btn" onClick={() => setTab('source')}>
                  <Code2 size={13} />
                  {t('artifact.viewSource')}
                </button>
              </div>
            ) : vectorBlobUrl ? (
              <div className="av-vector-canvas" style={{ transform: `scale(${zoom / 100})` }}>
                <img src={vectorBlobUrl} alt={state.title} className="av-vector-img" />
              </div>
            ) : (
              <div className="av-hint">{t('artifact.rendering')}</div>
            )}
          </div>
        )}
      </main>

      {runtimeError && (
        <div className="av-runtime-err" role="alert">
          <AlertTriangle size={14} className="av-runtime-err-icon" />
          <span className="av-runtime-err-msg">
            {t('artifact.runtimeErrPrefix')}: {runtimeError.message}
            {runtimeError.line ? ` (L${runtimeError.line})` : ''}
          </span>
          <button type="button" className="av-err-copy" onClick={() => void handleCopyRuntimeError()}>
            {copiedErr ? <Check size={12} /> : <Copy size={12} />}
            {copiedErr ? t('common.copied') : t('artifact.copyError')}
          </button>
          <button type="button" className="av-err-close" onClick={() => setRuntimeError(null)}>
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  )
}
