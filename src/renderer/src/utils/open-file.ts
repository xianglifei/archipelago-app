// 统一打开分流:md 进独立只读阅读器、图片进独立查看器、HTML/SVG/Mermaid 进独立 Artifact 预览窗,
// 三类窗口永久独立各司其职;其余类型维持系统默认应用。返回错误文案,空串 = 成功。
import { isMarkdownPath } from '@shared/md-reader-core'
import { isImagePath } from '@shared/img-viewer-core'
import { isArtifactPath } from '@shared/artifact-core'
import type { ArtifactSource } from '@shared/types'
import { api } from '../api'

export async function openFileSmart(path: string, source?: ArtifactSource | null): Promise<string> {
  if (isMarkdownPath(path)) {
    await api.mdReaderOpen(path)
    return ''
  }
  if (isImagePath(path)) {
    await api.imgViewerOpen(path)
    return ''
  }
  if (isArtifactPath(path)) {
    await api.artifactViewerOpen({ mode: 'file', path, ...(source ? { source } : {}) })
    return ''
  }
  return api.openPath(path)
}
