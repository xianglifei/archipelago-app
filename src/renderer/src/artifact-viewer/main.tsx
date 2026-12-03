import React from 'react'
import { createRoot } from 'react-dom/client'
import { initI18n } from '../i18n'
import ArtifactViewerApp from './ArtifactViewerApp'
import '../styles.css'
import '../markdown.css'
import './artifact-viewer.css'

// Artifact 独立预览窗口(2026-12-03 拍板:与 md-reader / img-viewer 永久独立):语言先行再挂载
void initI18n().finally(() => {
  if (window.archipelago.platform === 'win32') document.documentElement.classList.add('platform-win')
  createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <ArtifactViewerApp />
    </React.StrictMode>
  )
})
