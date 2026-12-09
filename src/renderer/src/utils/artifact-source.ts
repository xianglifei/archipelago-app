import { createContext } from 'react'
import type { ArtifactSource } from '@shared/types'

/** 当前消息/代码块/成品卡所属的居民与会话来源(2026-12-08 Artifacts 2.0):打开预览窗时一并携带 */
export const ArtifactSourceContext = createContext<ArtifactSource | null>(null)
