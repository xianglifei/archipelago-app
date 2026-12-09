import { EV } from '@shared/ipc-channels'
import {
  formatArtifactFeedbackPrompt,
  formatArtifactRuntimeErrorPrompt,
  sanitizeArtifactComments
} from '@shared/artifact-core'
import type { ArtifactFeedbackInput, ArtifactFeedbackResult } from '@shared/types'
import { notifyArtifactFeedbackSettled } from './artifact-viewer'
import { getBot } from './bots'
import { isTaskThreadClosing, isTaskThreadTurnActive, isTurnActive, sendMessage, sendTaskThreadMessage } from './chat'
import { busyGroupIds, getGroup, groupSend } from './groups'
import { getMainWebContents } from './main-window'
import { getTaskThread } from './task-threads'

function buildFeedbackPrompt(input: ArtifactFeedbackInput, mentionBotName?: string): string {
  const comments = sanitizeArtifactComments(input.comments)
  if (comments.length > 0) {
    return formatArtifactFeedbackPrompt({
      title: input.title,
      kind: input.kind,
      path: input.path,
      comments,
      mentionBotName
    })
  }
  if (input.runtimeError) {
    return formatArtifactRuntimeErrorPrompt({
      title: input.title,
      kind: input.kind,
      path: input.path,
      error: input.runtimeError,
      mentionBotName
    })
  }
  return ''
}

/** 将独立预览窗的批注/修错请求派发回来源会话(单聊/任务/群聊),后台切会话不抢占伴随窗焦点 */
export function dispatchArtifactFeedback(input: ArtifactFeedbackInput): ArtifactFeedbackResult {
  if (!input || !input.source || !input.source.botId) {
    return { ok: false, reason: 'target-missing' }
  }
  const initialPrompt = buildFeedbackPrompt(input)
  if (!initialPrompt) {
    return { ok: false, reason: 'empty' }
  }
  const mainWc = getMainWebContents()
  if (!mainWc) {
    return { ok: false, reason: 'no-main-window' }
  }

  const { source } = input

  if (source.groupId) {
    const group = getGroup(source.groupId)
    if (!group || group.members.length === 0) return { ok: false, reason: 'target-missing' }
    if (busyGroupIds().has(group.id)) return { ok: false, reason: 'busy' }
    const targetMember =
      group.members.find((m) => m.id === source.botId) ??
      group.members.find((m) => m.id === group.adminBotId) ??
      group.members[0]
    const mentionName = targetMember?.name ?? source.botName
    const promptText = buildFeedbackPrompt(input, mentionName)
    if (!promptText) return { ok: false, reason: 'empty' }
    mainWc.send(EV.FocusBot, { botId: targetMember?.id ?? source.botId, groupId: group.id })
    groupSend(group.id, promptText, mainWc)
    return { ok: true }
  }

  if (source.threadId) {
    const thread = getTaskThread(source.threadId)
    if (!thread || thread.status !== 'open' || isTaskThreadClosing(thread.id)) {
      return { ok: false, reason: 'target-missing' }
    }
    const bot = getBot(thread.botId)
    if (!bot) return { ok: false, reason: 'target-missing' }
    if (isTaskThreadTurnActive(thread.id)) return { ok: false, reason: 'busy' }
    mainWc.send(EV.FocusBot, { botId: bot.id, threadId: thread.id })
    void Promise.resolve(sendTaskThreadMessage(thread.id, initialPrompt, mainWc))
      .catch(() => undefined)
      .finally(() => notifyArtifactFeedbackSettled(bot.id))
    return { ok: true }
  }

  const bot = getBot(source.botId)
  if (!bot) return { ok: false, reason: 'target-missing' }
  if (isTurnActive(bot.id)) return { ok: false, reason: 'busy' }
  mainWc.send(EV.FocusBot, { botId: bot.id })
  void Promise.resolve(sendMessage(bot.id, initialPrompt, mainWc))
    .catch(() => undefined)
    .finally(() => notifyArtifactFeedbackSettled(bot.id))
  return { ok: true }
}
