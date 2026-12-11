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
  Loader2,
  MessageSquarePlus,
  Monitor,
  Pencil,
  Pin,
  RefreshCw,
  Send,
  Smartphone,
  Trash2,
  Wrench,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import mermaid from 'mermaid'
import type { ArtifactReadResult, ArtifactSource, Bot } from '@shared/types'
import type { ArtifactViewerLoadEvent } from '@shared/ipc-channels'
import {
  ARTIFACT_BRIDGE_FLAG,
  formatArtifactFeedbackPrompt,
  sanitizePickedElement,
  type ArtifactBridgeMessage,
  type ArtifactComment,
  type ArtifactHostToFrameMessage,
  type ArtifactKind,
  type ArtifactPickedElement
} from '@shared/artifact-core'
import { api, onArtifactViewerFeedbackSettled, onArtifactViewerLoad, onArtifactViewerReload } from '../api'
import { useTranslation } from '../i18n'
import { CodeBlock } from '../components/markdown/CodeBlock'
import { WinControls } from '../components/NavRail'
import { copyText } from '../utils/clipboard'

type ViewTab = 'preview' | 'source'
type ViewportMode = 'desktop' | 'mobile'
type ReloadKind = 'normal' | 'feedback'

type ViewerState =
  | { status: 'empty' }
  | { status: 'loading'; title: string; path?: string; kind: ArtifactKind; source?: ArtifactSource }
  | {
      status: 'error'
      title: string
      path?: string
      kind: ArtifactKind
      source?: ArtifactSource
      reason: Extract<ArtifactReadResult, { ok: false }>['reason']
    }
  | {
      status: 'ok'
      mode: 'file' | 'inline'
      path?: string
      kind: ArtifactKind
      title: string
      summary?: string
      source?: ArtifactSource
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
    .replace(/[\\/:*?<>|\x22]/g, '_')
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
  const [reloadedKind, setReloadedKind] = useState<ReloadKind | null>(null)
  const [runtimeError, setRuntimeError] = useState<RuntimeErrorItem | null>(null)
  const [copiedErr, setCopiedErr] = useState(false)
  const [mermaidSvg, setMermaidSvg] = useState<string | null>(null)
  const [mermaidErr, setMermaidErr] = useState<string | null>(null)
  const [exportNote, setExportNote] = useState<string | null>(null)
  const [stagedFrame, setStagedFrame] = useState<{ kind: 'html' | 'svg'; url: string } | null>(null)
  const [stageErrReason, setStageErrReason] = useState<'too-large' | 'read-error' | null>(null)

  // Artifacts 2.0 阶段一:双向批注协作与回传状态
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [pickedTarget, setPickedTarget] = useState<ArtifactPickedElement | null>(null)
  const [draftNote, setDraftNote] = useState('')
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null)
  const [commentsByKey, setCommentsByKey] = useState<Record<string, ArtifactComment[]>>({})
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null)
  const [sendingFeedback, setSendingFeedback] = useState(false)
  const [workingBotName, setWorkingBotName] = useState<string | null>(null)
  const [fallbackBots, setFallbackBots] = useState<Bot[]>([])
  const [selectedFallbackBotId, setSelectedFallbackBotId] = useState('')
  const [sourceInvalidated, setSourceInvalidated] = useState(false)

  const genRef = useRef(0)
  const commentSeqRef = useRef(0)
  const currentFileRef = useRef<{
    path: string
    title?: string
    summary?: string
    kind: ArtifactKind
    source?: ArtifactSource
  } | null>(null)
  const badgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const awaitingFeedbackReloadRef = useRef(false)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const workKey = useMemo(() => {
    if (state.status !== 'ok') return null
    return state.mode === 'file' && state.path ? `file:${state.path}` : `inline:${state.kind}:${state.title}`
  }, [state])

  const comments = useMemo(
    () => (workKey ? (commentsByKey[workKey] ?? []) : []),
    [commentsByKey, workKey]
  )

  const canPickElement = state.status === 'ok' && tab === 'preview' && (state.kind === 'html' || state.kind === 'svg')
  const elementPickActive = drawerOpen && canPickElement
  const elementPickActiveRef = useRef(elementPickActive)
  elementPickActiveRef.current = elementPickActive

  const flashReloaded = useCallback((kind: ReloadKind = 'normal') => {
    setReloadedKind(kind)
    if (badgeTimerRef.current) clearTimeout(badgeTimerRef.current)
    badgeTimerRef.current = setTimeout(() => setReloadedKind(null), 1800)
  }, [])

  const showFeedbackNotice = useCallback((msg: string) => {
    setFeedbackNotice(msg)
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = setTimeout(() => setFeedbackNotice(null), 2600)
  }, [])

  useEffect(() => {
    let alive = true
    void api
      .botsList()
      .then((list) => {
        if (!alive) return
        setFallbackBots(list)
        const def = list.find((b) => b.isMain) ?? list[0]
        if (def) setSelectedFallbackBotId((cur) => cur || def.id)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  const loadFile = useCallback(
    (
      path: string,
      kind: ArtifactKind,
      title?: string,
      summary?: string,
      source?: ArtifactSource,
      silentReload = false
    ) => {
      const gen = ++genRef.current
      const displayTitle = title?.trim() || fileBaseName(path)
      const resolvedSource = source ?? currentFileRef.current?.source
      currentFileRef.current = { path, title: displayTitle, summary, kind, source: resolvedSource }
      if (!silentReload) {
        setState({ status: 'loading', title: displayTitle, path, kind, source: resolvedSource })
        setTab('preview')
        setZoom(100)
      }
      setRuntimeError(null)
      void api.artifactViewerRead(path).then(
        (res) => {
          if (gen !== genRef.current) return
          if (!res.ok) {
            setState({ status: 'error', title: displayTitle, path, kind, source: resolvedSource, reason: res.reason })
            return
          }
          setState({
            status: 'ok',
            mode: 'file',
            path,
            kind: res.kind,
            title: displayTitle,
            summary,
            source: resolvedSource,
            content: res.content
          })
          setReloadTick((n) => n + 1)
          if (silentReload) {
            if (awaitingFeedbackReloadRef.current) {
              awaitingFeedbackReloadRef.current = false
              setWorkingBotName(null)
              flashReloaded('feedback')
            } else {
              flashReloaded('normal')
            }
          }
        },
        () => {
          if (gen !== genRef.current) return
          setState({ status: 'error', title: displayTitle, path, kind, source: resolvedSource, reason: 'read-error' })
        }
      )
    },
    [flashReloaded]
  )

  const handleLoadEvent = useCallback(
    (ev: ArtifactViewerLoadEvent) => {
      if (ev.source) setSourceInvalidated(false)
      if (ev.mode === 'file') {
        const sameFile = currentFileRef.current?.path === ev.path
        if (!sameFile) {
          awaitingFeedbackReloadRef.current = false
          setWorkingBotName(null)
          setPickedTarget(null)
          setDraftNote('')
          setEditingCommentId(null)
          setFeedbackNotice(null)
          currentFileRef.current = null
        } else if (!ev.source && currentFileRef.current?.source) {
          // 保留同文件的既有来源上下文
        } else {
          setSourceInvalidated(false)
        }
        const silent = sameFile && awaitingFeedbackReloadRef.current
        loadFile(ev.path, ev.kind, ev.title, ev.summary, ev.source, silent)
      } else {
        genRef.current++
        currentFileRef.current = null
        awaitingFeedbackReloadRef.current = false
        setWorkingBotName(null)
        setPickedTarget(null)
        setDraftNote('')
        setEditingCommentId(null)
        setFeedbackNotice(null)
        setRuntimeError(null)
        setTab('preview')
        setZoom(100)
        setState({
          status: 'ok',
          mode: 'inline',
          kind: ev.kind,
          title: ev.title?.trim() || t('artifact.inlineTitle'),
          source: ev.source,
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
          loadFile(cur.path, cur.kind, cur.title, cur.summary, cur.source, true)
        }
      }),
    [loadFile]
  )

  useEffect(
    () =>
      onArtifactViewerFeedbackSettled(() => {
        setWorkingBotName(null)
        awaitingFeedbackReloadRef.current = false
      }),
    []
  )

  const postAnnotateState = useCallback((enabled: boolean) => {
    const win = iframeRef.current?.contentWindow
    if (!win) return
    const msg: ArtifactHostToFrameMessage = {
      [ARTIFACT_BRIDGE_FLAG]: true,
      type: 'set-annotate',
      enabled
    }
    win.postMessage(msg, '*')
  }, [])

  useEffect(() => {
    postAnnotateState(elementPickActive)
  }, [postAnnotateState, elementPickActive, reloadTick, state, stagedFrame])

  // Listen to sandboxed iframe bridge messages (runtime errors + external links + annotate element picks)
  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (!isBridgeMessage(ev.data)) return
      if (ev.data.type === 'open-external') {
        void api.artifactViewerOpenExternal(ev.data.url)
      } else if (ev.data.type === 'error') {
        setRuntimeError({ message: ev.data.message, line: ev.data.line, col: ev.data.col })
      } else if (ev.data.type === 'ready') {
        postAnnotateState(elementPickActiveRef.current)
      } else if (ev.data.type === 'element-picked') {
        const picked = sanitizePickedElement(ev.data)
        if (picked) {
          setPickedTarget(picked)
          requestAnimationFrame(() => textareaRef.current?.focus())
        }
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [postAnnotateState])

  // Keyboard shortcuts for annotation drawer (c to toggle when not typing, Esc to clear selection / close drawer)
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (state.status !== 'ok') return
      const activeEl = document.activeElement
      const typing =
        activeEl instanceof HTMLInputElement ||
        activeEl instanceof HTMLTextAreaElement ||
        activeEl instanceof HTMLSelectElement
      if (ev.key === 'Escape') {
        if (editingCommentId) {
          setEditingCommentId(null)
          setDraftNote('')
        } else if (pickedTarget) {
          setPickedTarget(null)
        } else if (drawerOpen) {
          setDrawerOpen(false)
        }
        return
      }
      if (!typing && !ev.metaKey && !ev.ctrlKey && !ev.altKey && (ev.key === 'c' || ev.key === 'C')) {
        ev.preventDefault()
        setDrawerOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [state.status, drawerOpen, pickedTarget, editingCommentId])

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

  // 通过独立非本地协议 arch-artifact:// 暂存并加载 HTML/SVG 沙箱帧,彻底规避 <iframe srcdoc> 继承宿主 CSP 拦截内联/桥接脚本
  const needsSandboxedFrame =
    state.status === 'ok' &&
    tab === 'preview' &&
    (state.kind === 'html' || (state.kind === 'svg' && elementPickActive))
  const sandboxFrameKind = needsSandboxedFrame ? (state.kind as 'html' | 'svg') : null
  const sandboxFrameContent = needsSandboxedFrame ? state.content : null

  useEffect(() => {
    if (!sandboxFrameKind || sandboxFrameContent === null) {
      setStagedFrame(null)
      setStageErrReason(null)
      return
    }
    let alive = true
    setStageErrReason(null)
    void api
      .artifactViewerStageFrame({ kind: sandboxFrameKind, content: sandboxFrameContent })
      .then((res) => {
        if (!alive) return
        if (res.ok) {
          setStagedFrame({ kind: sandboxFrameKind, url: res.url })
          setStageErrReason(null)
        } else {
          setStagedFrame(null)
          setStageErrReason(res.reason === 'too-large' ? 'too-large' : 'read-error')
        }
      })
      .catch(() => {
        if (alive) {
          setStagedFrame(null)
          setStageErrReason('read-error')
        }
      })
    return () => {
      alive = false
    }
  }, [sandboxFrameKind, sandboxFrameContent, reloadTick])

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

  const hasValidRecordedSource = state.status === 'ok' && !!state.source && !sourceInvalidated
  const effectiveSource = useMemo<ArtifactSource | null>(() => {
    if (state.status === 'ok' && state.source && !sourceInvalidated) {
      return state.source
    }
    if (fallbackBots.length === 0) return null
    const chosen = fallbackBots.find((b) => b.id === selectedFallbackBotId) ?? fallbackBots[0]
    return chosen ? { botId: chosen.id, botName: chosen.name } : null
  }, [state, sourceInvalidated, fallbackBots, selectedFallbackBotId])

  const updateCurrentComments = useCallback(
    (updater: (prev: ArtifactComment[]) => ArtifactComment[]) => {
      if (!workKey) return
      setCommentsByKey((prev) => ({
        ...prev,
        [workKey]: updater(prev[workKey] ?? [])
      }))
    },
    [workKey]
  )

  const submitDraftComment = useCallback((): void => {
    const note = draftNote.trim()
    if (!note || !workKey) return
    if (editingCommentId) {
      updateCurrentComments((prev) => prev.map((c) => (c.id === editingCommentId ? { ...c, note } : c)))
      setEditingCommentId(null)
      setDraftNote('')
      return
    }
    commentSeqRef.current += 1
    const item: ArtifactComment = {
      id: `cmt-${commentSeqRef.current}`,
      ...(pickedTarget ? { target: pickedTarget } : {}),
      note
    }
    updateCurrentComments((prev) => [...prev, item])
    setDraftNote('')
    setPickedTarget(null)
  }, [draftNote, workKey, editingCommentId, pickedTarget, updateCurrentComments])

  const buildMergedCommentsForSend = useCallback((): ArtifactComment[] => {
    const trimmed = draftNote.trim()
    if (editingCommentId) {
      return trimmed
        ? comments.map((c) => (c.id === editingCommentId ? { ...c, note: trimmed } : c))
        : comments
    }
    if (trimmed) {
      commentSeqRef.current += 1
      return [
        ...comments,
        {
          id: `cmt-${commentSeqRef.current}`,
          ...(pickedTarget ? { target: pickedTarget } : {}),
          note: trimmed
        }
      ]
    }
    return comments
  }, [comments, draftNote, editingCommentId, pickedTarget])

  async function handleSendComments(): Promise<void> {
    if (state.status !== 'ok' || !workKey || sendingFeedback) return
    const toSend = buildMergedCommentsForSend()
    if (toSend.length === 0) return

    if (!effectiveSource) {
      const formatted = formatArtifactFeedbackPrompt({
        title: state.title,
        kind: state.kind,
        path: state.path,
        comments: toSend
      })
      await copyText(formatted)
      showFeedbackNotice(t('artifact.copiedComments'))
      return
    }

    setSendingFeedback(true)
    try {
      const res = await api.artifactViewerSendFeedback({
        source: effectiveSource,
        title: state.title,
        kind: state.kind,
        path: state.path,
        comments: toSend
      })
      if (res.ok) {
        setCommentsByKey((prev) => ({ ...prev, [workKey]: [] }))
        setDraftNote('')
        setPickedTarget(null)
        setEditingCommentId(null)
        awaitingFeedbackReloadRef.current = true
        setWorkingBotName(effectiveSource.botName)
        showFeedbackNotice(t('artifact.feedbackSent', { name: effectiveSource.botName }))
      } else if (res.reason === 'no-main-window') {
        const formatted = formatArtifactFeedbackPrompt({
          title: state.title,
          kind: state.kind,
          path: state.path,
          comments: toSend
        })
        await copyText(formatted)
        showFeedbackNotice(t('artifact.feedbackNoMain'))
      } else if (res.reason === 'busy') {
        showFeedbackNotice(t('artifact.feedbackBusy', { name: effectiveSource.botName }))
      } else if (res.reason === 'target-missing') {
        setSourceInvalidated(true)
        showFeedbackNotice(t('artifact.feedbackTargetMissing'))
      }
    } finally {
      setSendingFeedback(false)
    }
  }

  async function handleCopyComments(): Promise<void> {
    if (state.status !== 'ok') return
    const toCopy = buildMergedCommentsForSend()
    if (toCopy.length === 0) return
    const text = formatArtifactFeedbackPrompt({
      title: state.title,
      kind: state.kind,
      path: state.path,
      comments: toCopy,
      mentionBotName: effectiveSource?.groupId ? effectiveSource.botName : undefined
    })
    if (!text) return
    await copyText(text)
    showFeedbackNotice(t('artifact.copiedComments'))
  }

  async function handleFixRuntimeError(): Promise<void> {
    if (state.status !== 'ok' || !runtimeError || !effectiveSource || sendingFeedback) return
    setSendingFeedback(true)
    try {
      const res = await api.artifactViewerSendFeedback({
        source: effectiveSource,
        title: state.title,
        kind: state.kind,
        path: state.path,
        runtimeError
      })
      if (res.ok) {
        setRuntimeError(null)
        awaitingFeedbackReloadRef.current = true
        setWorkingBotName(effectiveSource.botName)
        showFeedbackNotice(t('artifact.fixingSent', { name: effectiveSource.botName }))
      } else if (res.reason === 'busy') {
        showFeedbackNotice(t('artifact.feedbackBusy', { name: effectiveSource.botName }))
      } else if (res.reason === 'target-missing') {
        setSourceInvalidated(true)
        showFeedbackNotice(t('artifact.feedbackTargetMissing'))
      } else if (res.reason === 'no-main-window') {
        await handleCopyRuntimeError()
        showFeedbackNotice(t('artifact.feedbackNoMain'))
      }
    } finally {
      setSendingFeedback(false)
    }
  }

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
  const totalSendCount = comments.length + (draftNote.trim() && !editingCommentId ? 1 : 0)

  return (
    <div className="av-window">
      <header className="av-titlebar">
        {isWin ? <WinControls /> : <div className="av-traffic-spacer" />}

        <div className="av-title-group">
          {kind && <span className={`av-kind-pill av-kind-${kind}`}>{t(kindLabelKey(kind))}</span>}
          <span className="av-title" title={filePath ?? (state.status === 'ok' ? state.title : '')}>
            {state.status === 'empty' ? t('artifact.windowTitle') : state.title}
          </span>
          {workingBotName && (
            <span className="av-working-pill">
              <Loader2 size={11} className="av-spin" />
              {t('artifact.workingBy', { name: workingBotName })}
            </span>
          )}
          {!workingBotName && reloadedKind && (
            <span className="av-reloaded-pill">
              {reloadedKind === 'feedback' ? t('artifact.reloadedByFeedback') : t('artifact.reloaded')}
            </span>
          )}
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

          {state.status === 'ok' && tab === 'preview' && isVector && !elementPickActive && (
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

          {state.status === 'ok' && (
            <button
              type="button"
              className={`av-annotate-btn${drawerOpen ? ' active' : ''}`}
              title={t('artifact.annotateTip')}
              onClick={() => setDrawerOpen((v) => !v)}
            >
              <MessageSquarePlus size={13} />
              <span>{t('artifact.annotate')}</span>
              {comments.length > 0 && <span className="av-badge">{comments.length}</span>}
            </button>
          )}

          {filePath && (
            <>
              <button
                type="button"
                className="av-icon-btn"
                title={t('artifact.refresh')}
                onClick={() => {
                  const cur = currentFileRef.current
                  if (cur) loadFile(cur.path, cur.kind, cur.title, cur.summary, cur.source, false)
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
        <div className="av-stage-col">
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
                  onClick={() => loadFile(filePath, state.kind, state.title, undefined, state.source, false)}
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
              {stagedFrame?.kind === 'html' ? (
                <iframe
                  ref={iframeRef}
                  key={stagedFrame.url}
                  className="av-iframe"
                  title={state.title}
                  sandbox="allow-scripts"
                  src={stagedFrame.url}
                />
              ) : stageErrReason ? (
                <div className="av-error">
                  <FileWarning size={22} />
                  <p>{t(errorTextKey(stageErrReason))}</p>
                </div>
              ) : (
                <div className="av-hint">{t('artifact.rendering')}</div>
              )}
            </div>
          )}

          {state.status === 'ok' && tab === 'preview' && state.kind === 'svg' && elementPickActive && (
            <div className="av-html-stage">
              {stagedFrame?.kind === 'svg' ? (
                <iframe
                  ref={iframeRef}
                  key={stagedFrame.url}
                  className="av-iframe"
                  title={state.title}
                  sandbox="allow-scripts"
                  src={stagedFrame.url}
                />
              ) : stageErrReason ? (
                <div className="av-error">
                  <FileWarning size={22} />
                  <p>{t(errorTextKey(stageErrReason))}</p>
                </div>
              ) : (
                <div className="av-hint">{t('artifact.rendering')}</div>
              )}
            </div>
          )}

          {state.status === 'ok' && tab === 'preview' && isVector && !(state.kind === 'svg' && elementPickActive) && (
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
        </div>

        {state.status === 'ok' && drawerOpen && (
          <aside className="av-comment-drawer" aria-label={t('artifact.drawerTitle')}>
            <div className="av-drawer-head">
              <span className="av-drawer-title">{t('artifact.drawerTitle')}</span>
              <button
                type="button"
                className="av-icon-btn"
                title={t('common.close')}
                onClick={() => setDrawerOpen(false)}
              >
                <X size={14} />
              </button>
            </div>

            <div className="av-drawer-guide">
              {canPickElement ? t('artifact.pickGuide') : t('artifact.generalGuide')}
            </div>

            <div className="av-composer">
              <div className="av-target-row">
                {pickedTarget ? (
                  <span className="av-target-chip" title={pickedTarget.selector || pickedTarget.tagName}>
                    <code className="av-target-tag">&lt;{pickedTarget.tagName}&gt;</code>
                    <span className="av-target-text">
                      {pickedTarget.textSnippet || pickedTarget.selector}
                    </span>
                    <button
                      type="button"
                      className="av-target-clear"
                      title={t('artifact.clearTarget')}
                      onClick={() => setPickedTarget(null)}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ) : (
                  <span className="av-target-general">{t('artifact.targetGeneral')}</span>
                )}
              </div>

              <textarea
                ref={textareaRef}
                className="av-note-input"
                rows={3}
                value={draftNote}
                placeholder={
                  pickedTarget ? t('artifact.notePlaceholderPicked') : t('artifact.notePlaceholderGeneral')
                }
                onChange={(e) => setDraftNote(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault()
                    submitDraftComment()
                  }
                }}
              />

              <div className="av-composer-btns">
                {editingCommentId && (
                  <button
                    type="button"
                    className="av-text-btn"
                    onClick={() => {
                      setEditingCommentId(null)
                      setDraftNote('')
                    }}
                  >
                    {t('artifact.cancelEdit')}
                  </button>
                )}
                <button
                  type="button"
                  className="av-add-btn"
                  disabled={!draftNote.trim()}
                  onClick={submitDraftComment}
                >
                  {editingCommentId ? t('artifact.saveComment') : t('artifact.addComment')}
                </button>
              </div>
            </div>

            <div className="av-comment-list">
              {comments.length === 0 ? (
                <div className="av-comment-empty">{t('artifact.emptyComments')}</div>
              ) : (
                comments.map((item, idx) => (
                  <div key={item.id} className="av-comment-card">
                    <div className="av-comment-top">
                      <span className="av-comment-idx">#{idx + 1}</span>
                      {item.target ? (
                        <span className="av-comment-anchor" title={item.target.selector || item.target.tagName}>
                          <code>{item.target.selector || item.target.tagName}</code>
                        </span>
                      ) : (
                        <span className="av-comment-general">{t('artifact.targetGeneral')}</span>
                      )}
                      <div className="av-comment-ops">
                        <button
                          type="button"
                          className="av-mini-btn"
                          title={t('artifact.editComment')}
                          onClick={() => {
                            setEditingCommentId(item.id)
                            setDraftNote(item.note)
                            requestAnimationFrame(() => textareaRef.current?.focus())
                          }}
                        >
                          <Pencil size={11} />
                        </button>
                        <button
                          type="button"
                          className="av-mini-btn danger"
                          title={t('artifact.deleteComment')}
                          onClick={() => {
                            if (editingCommentId === item.id) {
                              setEditingCommentId(null)
                              setDraftNote('')
                            }
                            updateCurrentComments((prev) => prev.filter((c) => c.id !== item.id))
                          }}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                    {item.target?.textSnippet && (
                      <div className="av-comment-snippet">“{item.target.textSnippet}”</div>
                    )}
                    <div className="av-comment-body">{item.note}</div>
                  </div>
                ))
              )}
            </div>

            {feedbackNotice && <div className="av-drawer-notice">{feedbackNotice}</div>}

            <div className="av-drawer-foot">
              {!hasValidRecordedSource && fallbackBots.length > 0 && (
                <label className="av-bot-picker">
                  <span>{t('artifact.sendToLabel')}</span>
                  <select
                    value={selectedFallbackBotId}
                    onChange={(e) => setSelectedFallbackBotId(e.target.value)}
                  >
                    {fallbackBots.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="av-foot-actions">
                <button
                  type="button"
                  className="av-text-btn"
                  disabled={totalSendCount === 0}
                  onClick={() => void handleCopyComments()}
                >
                  <Copy size={12} />
                  {t('artifact.copyComments')}
                </button>
                {effectiveSource && (
                  <button
                    type="button"
                    className="av-send-btn"
                    disabled={totalSendCount === 0 || sendingFeedback}
                    onClick={() => void handleSendComments()}
                  >
                    <Send size={12} />
                    {totalSendCount > 0
                      ? t('artifact.sendToBotCount', { name: effectiveSource.botName, count: totalSendCount })
                      : t('artifact.sendToBot', { name: effectiveSource.botName })}
                  </button>
                )}
              </div>
            </div>
          </aside>
        )}
      </main>

      {runtimeError && (
        <div className="av-runtime-err" role="alert">
          <AlertTriangle size={14} className="av-runtime-err-icon" />
          <span className="av-runtime-err-msg">
            {t('artifact.runtimeErrPrefix')}: {runtimeError.message}
            {runtimeError.line ? ` (L${runtimeError.line})` : ''}
          </span>
          {effectiveSource && state.status === 'ok' && (
            <button
              type="button"
              className="av-err-fix"
              disabled={sendingFeedback}
              onClick={() => void handleFixRuntimeError()}
            >
              <Wrench size={12} />
              {t('artifact.fixWithBot', { name: effectiveSource.botName })}
            </button>
          )}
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
