import { useContext, useMemo } from 'react'
import { ArrowUpRight, GitBranch, Globe, Shapes } from 'lucide-react'
import type { ArtifactKind } from '@shared/artifact-core'
import { api } from '../api'
import { useTranslation } from '../i18n'
import { ArtifactSourceContext } from '../utils/artifact-source'
import { collectTurnArtifacts } from '../utils/turn-artifacts'
import type { TimelineItem } from '../utils/turn-display'

function KindIcon({ kind }: { kind: ArtifactKind }) {
  if (kind === 'html') return <Globe size={16} />
  if (kind === 'svg') return <Shapes size={16} />
  return <GitBranch size={16} />
}

function kindBadgeKey(kind: ArtifactKind): string {
  if (kind === 'html') return 'artifact.kind.html'
  if (kind === 'svg') return 'artifact.kind.svg'
  return 'artifact.kind.mermaid'
}

// 回合成品呈递卡片(2026-12-03 Artifacts):挂在正文气泡下方(TurnFiles 之上),点击在独立预览窗打开
export function TurnArtifacts({ timeline }: { timeline: TimelineItem[] }) {
  const { t } = useTranslation()
  const source = useContext(ArtifactSourceContext)
  const entries = useMemo(() => collectTurnArtifacts(timeline), [timeline])
  if (entries.length === 0) return null

  return (
    <div className="turn-artifacts">
      {entries.map((entry) => (
        <button
          key={entry.path}
          type="button"
          className="artifact-card"
          onClick={() =>
            void api.artifactViewerOpen({
              mode: 'file',
              path: entry.path,
              title: entry.title,
              summary: entry.summary,
              ...(source ? { source } : {})
            })
          }
        >
          <span className={`artifact-card-icon artifact-kind-${entry.kind}`}>
            <KindIcon kind={entry.kind} />
          </span>
          <span className="artifact-card-body">
            <span className="artifact-card-top">
              <span className="artifact-card-title">{entry.title}</span>
              <span className={`artifact-card-badge artifact-kind-${entry.kind}`}>
                {t(kindBadgeKey(entry.kind))}
              </span>
            </span>
            <span className="artifact-card-sub">
              {entry.summary ? `${entry.summary} · ${entry.fileName}` : entry.fileName}
            </span>
          </span>
          <span className="artifact-card-cta">
            {t('artifact.cardOpen')}
            <ArrowUpRight size={14} />
          </span>
        </button>
      ))}
    </div>
  )
}
