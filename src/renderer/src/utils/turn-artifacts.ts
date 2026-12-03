import type { ToolEventMeta } from '@shared/types'
import { detectArtifactKindFromPath, type ArtifactKind } from '@shared/artifact-core'
import type { TimelineItem } from './turn-display'

// 回合作品成品卡聚合(2026-12-03 Artifacts):
// 从回合时间线里提取已成功的 present_artifact 工具调用,同路径去重保最新标题与摘要。
// 纯逻辑、零 IPC:与 TurnFiles 同构,历史会话重放完全一致。

export interface TurnArtifactEntry {
  path: string
  fileName: string
  kind: ArtifactKind
  title: string
  summary?: string
}

function fileBaseName(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  return normalized.slice(normalized.lastIndexOf('/') + 1) || normalized
}

export function collectTurnArtifacts(timeline: TimelineItem[]): TurnArtifactEntry[] {
  const byPath = new Map<string, TurnArtifactEntry>()
  for (const item of timeline) {
    if (item.kind !== 'tool') continue
    const meta = (item.message.meta as ToolEventMeta | undefined) ?? { toolName: '', status: 'done' as const }
    if (meta.toolName !== 'present_artifact') continue
    if (meta.status !== 'done') continue
    if (!meta.path) continue
    const kind = meta.artifactKind ?? detectArtifactKindFromPath(meta.path)
    if (!kind) continue
    const fileName = fileBaseName(meta.path)
    const title = meta.artifactTitle?.trim() || fileName
    byPath.set(meta.path, {
      path: meta.path,
      fileName,
      kind,
      title,
      summary: meta.artifactSummary?.trim() || undefined
    })
  }
  return [...byPath.values()]
}
