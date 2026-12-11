// 内置 Artifact 独立预览窗口(2026-12-03 拍板:文件即 Artifact + 独立伴随窗 + 与 md-reader/img-viewer 永久分离)。
// 形态对齐主窗口与 md-reader(Mac hidden titlebar 红绿灯 / Windows frame:false 自绘三键),单例复用:
// - 已开时新作品 = 广播 ArtifactViewerLoad 替换内容;首开未就绪时载荷排队,did-finish-load 后补发;
// - 文件模式开启父目录 fs.watch(兼容 macOS 原子写/rename)+ 150ms 防抖,变更自动广播 ArtifactViewerReload;
// - P1-A:居民调用 present_artifact 不强制弹新窗,但若窗口已开着则自动切换到最新呈递的作品;
// - 读取边界与外链/导出收口到 artifactWindow webContents,主窗口渲染层不可调。

import { BrowserWindow, dialog, protocol, shell } from 'electron'
import { randomBytes } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { EV, type ArtifactViewerLoadEvent } from '@shared/ipc-channels'
import type {
  ArtifactExportInput,
  ArtifactExportResult,
  ArtifactOpenInput,
  ArtifactReadResult,
  ArtifactSource,
  ArtifactStageFrameInput,
  ArtifactStageFrameResult
} from '@shared/types'
import {
  ARTIFACT_HTML_CSP,
  ARTIFACT_MAX_BYTES,
  ARTIFACT_SANDBOX_SCHEME,
  buildArtifactSandboxDocument,
  buildArtifactSandboxUrl,
  detectArtifactKindFromPath,
  parseArtifactSandboxToken
} from '@shared/artifact-core'
import { looksBinary } from '@shared/md-reader-core'
import { expandHomePath } from './md-reader'
import { metaGet, metaSet } from './store'
import { logDiag } from './diag'

const IS_MAC = process.platform === 'darwin'

const BOUNDS_KEY = 'artifact-viewer-bounds'
const DEFAULT_BOUNDS = { width: 960, height: 720 }
const MIN_SIZE = { width: 560, height: 420 }
const WATCH_DEBOUNCE_MS = 150

let artifactWindow: BrowserWindow | null = null
let pendingLoad: ArtifactViewerLoadEvent | null = null
let activeWatchPath: string | null = null
let activeWatcher: FSWatcher | null = null
let reloadTimer: ReturnType<typeof setTimeout> | null = null
/** 按文件路径记住最近一次绑定来源:从改动文件卡/无来源入口重开同一作品时自动沿用 */
let lastFileSource: { path: string; source: ArtifactSource } | null = null

/** 独立沙箱协议暂存帧表:非本地协议响应独立 CSP 头,彻底隔离宿主窗口 default-src 'self' 继承 */
const MAX_STAGED_FRAMES = 4
const stagedFrames = new Map<string, string>()

/** 须在 app.whenReady() 之前同步调用:声明独立标准安全协议以承载 Artifact 沙箱 iframe */
export function registerArtifactSandboxScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: ARTIFACT_SANDBOX_SCHEME,
      privileges: {
        standard: true,
        secure: true
      }
    }
  ])
}

/** 须在 app.whenReady() 之后注册:仅放行内存暂存的 token 文档,并下发独立 ARTIFACT_HTML_CSP 响应头 */
export function registerArtifactSandboxProtocol(): void {
  protocol.handle(ARTIFACT_SANDBOX_SCHEME, (request) => {
    if (request.method !== 'GET') {
      return new Response('Method Not Allowed', { status: 405 })
    }
    const token = parseArtifactSandboxToken(request.url)
    const html = token ? stagedFrames.get(token) : undefined
    if (!html) {
      return new Response('Not Found', { status: 404 })
    }
    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': ARTIFACT_HTML_CSP,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      }
    })
  })
}

/** 将 HTML/SVG 作品封装进带内层 CSP 与桥接脚本的沙箱文档并暂存,返回受控协议 URL */
export function stageArtifactFrame(input: ArtifactStageFrameInput): ArtifactStageFrameResult {
  if (!input || typeof input !== 'object') return { ok: false, reason: 'invalid' }
  if (input.kind !== 'html' && input.kind !== 'svg') return { ok: false, reason: 'invalid' }
  if (typeof input.content !== 'string') return { ok: false, reason: 'invalid' }
  if (Buffer.byteLength(input.content, 'utf8') > ARTIFACT_MAX_BYTES) {
    return { ok: false, reason: 'too-large' }
  }
  const html = buildArtifactSandboxDocument(input.kind, input.content)
  const token = randomBytes(16).toString('hex')
  stagedFrames.set(token, html)
  while (stagedFrames.size > MAX_STAGED_FRAMES) {
    const oldest = stagedFrames.keys().next().value
    if (oldest === undefined) break
    stagedFrames.delete(oldest)
  }
  return { ok: true, url: buildArtifactSandboxUrl(token) }
}

function clearFileWatch(): void {
  if (reloadTimer) {
    clearTimeout(reloadTimer)
    reloadTimer = null
  }
  if (activeWatcher) {
    try {
      activeWatcher.close()
    } catch {
      // 忽略已关闭 watcher 的清理异常
    }
    activeWatcher = null
  }
  activeWatchPath = null
}

function scheduleReload(targetPath: string): void {
  if (!artifactWindow || artifactWindow.isDestroyed()) return
  if (activeWatchPath !== targetPath) return
  if (reloadTimer) clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => {
    reloadTimer = null
    if (artifactWindow && !artifactWindow.isDestroyed() && activeWatchPath === targetPath) {
      artifactWindow.webContents.send(EV.ArtifactViewerReload, { path: targetPath })
    }
  }, WATCH_DEBOUNCE_MS)
}

/** 监听父目录并过滤目标文件名:兼容编辑器/write_file 的原子写(rename)而不丢监听 */
function startFileWatch(filePath: string): void {
  clearFileWatch()
  activeWatchPath = filePath
  const dir = dirname(filePath)
  const targetName = basename(filePath)
  try {
    activeWatcher = watch(dir, (_eventType, filename) => {
      if (!filename || filename.toString() === targetName) {
        scheduleReload(filePath)
      }
    })
    activeWatcher.on('error', () => {
      // 目录被删除或权限变化时静默停止监听,不崩主进程
      clearFileWatch()
    })
  } catch {
    activeWatcher = null
  }
}

/** 读取 Artifact 源码(IPC ArtifactViewerRead 的实现):只放行受支持后缀、≤2MB、非二进制 */
export async function readTextForArtifactViewer(rawPath: string): Promise<ArtifactReadResult> {
  if (typeof rawPath !== 'string' || !rawPath) return { ok: false, reason: 'bad-path' }
  const path = expandHomePath(rawPath)
  const kind = detectArtifactKindFromPath(path)
  if (!kind) return { ok: false, reason: 'unsupported' }

  let size: number
  let mtimeMs: number
  try {
    const st = await stat(path)
    if (!st.isFile()) return { ok: false, reason: 'bad-path' }
    size = st.size
    mtimeMs = st.mtimeMs
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { ok: false, reason: 'not-found' }
    if (code === 'EACCES' || code === 'EPERM') return { ok: false, reason: 'no-access', detail: code }
    return { ok: false, reason: 'not-found', detail: code }
  }

  if (size > ARTIFACT_MAX_BYTES) return { ok: false, reason: 'too-large' }
  if (size === 0) return { ok: true, kind, content: '', size, mtimeMs }

  try {
    const buf = await readFile(path)
    if (looksBinary(buf.subarray(0, 8192))) return { ok: false, reason: 'binary' }
    return { ok: true, kind, content: buf.toString('utf8'), size, mtimeMs }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM') return { ok: false, reason: 'no-access', detail: code }
    return { ok: false, reason: 'read-error', detail: code }
  }
}

/** IPC 发送方收口:仅 Artifact 预览窗可调用读文件/置顶/外链/导出 */
export function isArtifactViewerSender(sender: Electron.WebContents): boolean {
  return artifactWindow !== null && !artifactWindow.isDestroyed() && artifactWindow.webContents === sender
}

function normalizeOpenInput(input: ArtifactOpenInput): ArtifactViewerLoadEvent | null {
  if (input.mode === 'file') {
    const path = expandHomePath(input.path)
    const kind = detectArtifactKindFromPath(path)
    if (!kind) return null
    if (input.source) {
      lastFileSource = { path, source: input.source }
    }
    const source = input.source ?? (lastFileSource?.path === path ? lastFileSource.source : undefined)
    return {
      mode: 'file',
      path,
      kind,
      title: input.title,
      summary: input.summary,
      ...(source ? { source } : {})
    }
  }
  return {
    mode: 'inline',
    kind: input.kind,
    code: input.code,
    title: input.title,
    ...(input.source ? { source: input.source } : {})
  }
}

function dispatchLoad(payload: ArtifactViewerLoadEvent): void {
  if (payload.mode === 'file') {
    startFileWatch(payload.path)
  } else {
    clearFileWatch()
  }
  if (artifactWindow && !artifactWindow.isDestroyed() && pendingLoad === null) {
    artifactWindow.webContents.send(EV.ArtifactViewerLoad, payload)
  } else {
    pendingLoad = payload
  }
}

/** 打开或切换 Artifact 独立预览窗口(单例复用) */
export function openArtifactViewer(input: ArtifactOpenInput): void {
  const payload = normalizeOpenInput(input)
  if (!payload) return

  if (artifactWindow && !artifactWindow.isDestroyed()) {
    if (artifactWindow.isMinimized()) artifactWindow.restore()
    artifactWindow.focus()
    dispatchLoad(payload)
    return
  }

  const saved = metaGet<{ x: number; y: number; width: number; height: number }>(BOUNDS_KEY)
  const win = new BrowserWindow({
    ...(saved ?? DEFAULT_BOUNDS),
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    ...(IS_MAC
      ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 11, y: 14 } }
      : { frame: false }),
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true
    }
  })
  artifactWindow = win
  pendingLoad = payload
  if (payload.mode === 'file') {
    startFileWatch(payload.path)
  } else {
    clearFileWatch()
  }

  win.once('ready-to-show', () => win.show())
  setTimeout(() => {
    if (!win.isDestroyed() && !win.isVisible()) win.show()
  }, 5_000)

  // 安全边界对齐主窗口与 md-reader:外链交系统浏览器,禁止新窗与非本应用导航
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    const dev = process.env['ELECTRON_RENDERER_URL'] ?? ''
    if (dev && url.startsWith(dev)) return
    if (url.startsWith('file://')) return
    event.preventDefault()
  })
  // 子帧导航闸:仅放行同文档锚点跳转(#section)与受控沙箱协议帧,防止作品脚本把 iframe 跳往外站或 file://
  win.webContents.on('will-frame-navigate', (details) => {
    if (details.isMainFrame || details.isSameDocument) return
    if (parseArtifactSandboxToken(details.url) !== null) return
    details.preventDefault()
  })

  win.webContents.on('did-finish-load', () => {
    if (pendingLoad && artifactWindow === win) {
      win.webContents.send(EV.ArtifactViewerLoad, pendingLoad)
      pendingLoad = null
    }
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  const loaded = devUrl
    ? win.loadURL(`${devUrl}/artifact-viewer.html`)
    : win.loadFile(join(__dirname, '../renderer/artifact-viewer.html'))
  loaded.catch((err: unknown) => {
    logDiag('artifact-viewer-load-rejected', { message: err instanceof Error ? err.message : String(err) })
  })

  win.on('close', () => {
    try {
      metaSet(BOUNDS_KEY, win.getNormalBounds())
    } catch {
      // 库不可用时不拦关窗
    }
  })
  win.on('closed', () => {
    clearFileWatch()
    stagedFrames.clear()
    artifactWindow = null
    pendingLoad = null
    lastFileSource = null
  })
}

/** P1-A 拍板:居民调用 present_artifact 不强制弹新窗;但若预览窗已打开,则自动切换/刷新到最新作品 */
export function syncOpenArtifactIfPresent(input: {
  path: string
  title?: string
  summary?: string
  source?: ArtifactSource
}): void {
  if (!artifactWindow || artifactWindow.isDestroyed()) return
  const payload = normalizeOpenInput({ mode: 'file', ...input })
  if (!payload) return
  dispatchLoad(payload)
}

/** 回传给居民的修改回合已结算(无论居民是否改写文件),通知伴随窗收起「修改中」胶囊 */
export function notifyArtifactFeedbackSettled(botId: string): void {
  if (!artifactWindow || artifactWindow.isDestroyed()) return
  artifactWindow.webContents.send(EV.ArtifactViewerFeedbackSettled, { botId })
}

/** 写文件钩子兜底:若预览窗正在看同一文件,立即防抖刷新(与 fs.watch 形成双保险) */
export function notifyArtifactFileChanged(filePath: string): void {
  if (!artifactWindow || artifactWindow.isDestroyed()) return
  const expanded = expandHomePath(filePath)
  if (activeWatchPath === expanded) {
    scheduleReload(expanded)
  }
}

export function setArtifactViewerPinned(pinned: boolean): boolean {
  if (!artifactWindow || artifactWindow.isDestroyed()) return false
  artifactWindow.setAlwaysOnTop(pinned)
  return artifactWindow.isAlwaysOnTop()
}

export async function openArtifactExternalUrl(url: string): Promise<void> {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return
  await shell.openExternal(url)
}

export async function exportArtifactFile(input: ArtifactExportInput): Promise<ArtifactExportResult> {
  const parent = artifactWindow && !artifactWindow.isDestroyed() ? artifactWindow : undefined
  const ext = input.format === 'png' ? 'png' : 'svg'
  const filterName = input.format === 'png' ? 'PNG Image' : 'SVG Image'
  const opts = {
    defaultPath: input.defaultName.endsWith(`.${ext}`) ? input.defaultName : `${input.defaultName}.${ext}`,
    filters: [{ name: filterName, extensions: [ext] }]
  }
  const res = parent ? await dialog.showSaveDialog(parent, opts) : await dialog.showSaveDialog(opts)
  if (res.canceled || !res.filePath) return { ok: false, canceled: true }

  try {
    if (input.format === 'png') {
      const m = /^data:image\/png;base64,(.+)$/.exec(input.data)
      if (!m?.[1]) return { ok: false, detail: 'invalid-png-data' }
      await writeFile(res.filePath, Buffer.from(m[1], 'base64'))
    } else {
      await writeFile(res.filePath, input.data, 'utf8')
    }
    return { ok: true, savedPath: res.filePath }
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) }
  }
}
