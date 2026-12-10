// Deep Link Electron 主进程接线:
//   - registerProtocolClient(): 注册 archipelago://(显式处理 Windows process.defaultApp)
//   - handleDeepLinkUrl(url): 解析白名单路径、支付回跳清积分缓存、聚焦主窗、入队/广播渲染端
//   - consumePendingDeepLink(): 渲染端挂载监听后消费冷启动暂存动作(防 open-url / argv 时序竞态)

import { app } from 'electron'
import { resolve } from 'node:path'
import { EV } from '@shared/ipc-channels'
import type { DeepLinkAction } from '@shared/types'
import { invalidateCreditsCache } from './auth'
import { logDiag } from './diag'
import { getMainWindow } from './main-window'
import { createDeepLinkQueue, DEEP_LINK_SCHEME, parseDeepLink } from './deep-link-core'

let onRequestWindow: (() => void) | null = null

const queue = createDeepLinkQueue((action) => {
  dispatchToRenderer(action)
})

function focusMainWindow(): void {
  const win = getMainWindow()
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    if (!win.isVisible()) win.show()
    win.focus()
    return
  }
  onRequestWindow?.()
}

function dispatchToRenderer(action: DeepLinkAction): void {
  const win = getMainWindow()
  if (win && !win.isDestroyed()) {
    win.webContents.send(EV.DeepLink, action)
  }
}

/** 注入主窗重建回调(macOS 关闭主窗后点 Deep Link 时重建主窗) */
export function setDeepLinkWindowFactory(fn: () => void): void {
  onRequestWindow = fn
}

export function registerProtocolClient(): void {
  try {
    if (process.defaultApp && process.argv.length >= 2 && process.argv[1]) {
      app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, [resolve(process.argv[1])])
    } else {
      app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME)
    }
  } catch (err) {
    logDiag('protocol-register-failed', { message: err instanceof Error ? err.message : String(err) })
  }
}

export function handleDeepLinkUrl(rawUrl: string): boolean {
  const action = parseDeepLink(rawUrl)
  if (!action) {
    logDiag('deep-link-ignored', { rawUrl })
    return false
  }
  logDiag('deep-link-received', { kind: action.kind })
  if (action.kind === 'pay-return' && action.status === 'success') {
    invalidateCreditsCache()
  }
  focusMainWindow()
  queue.push(action)
  return true
}

export function consumePendingDeepLink(): DeepLinkAction | null {
  return queue.consume()
}

export function resetDeepLinkReady(): void {
  queue.resetReady()
}
