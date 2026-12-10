import type { BrowserWindow, WebContents } from 'electron'

// 主窗口引用单点(2026-12-08 Artifacts 2.0):避免工具/反馈编排模块直接 import index.ts 触发启动副作用
let mainWin: BrowserWindow | null = null

export function setMainWindow(win: BrowserWindow | null): void {
  mainWin = win
}

export function getMainWindow(): BrowserWindow | null {
  if (!mainWin || mainWin.isDestroyed()) return null
  return mainWin
}

export function getMainWebContents(): WebContents | null {
  if (!mainWin || mainWin.isDestroyed()) return null
  return mainWin.webContents
}
