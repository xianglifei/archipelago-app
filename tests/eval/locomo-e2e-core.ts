/**
 * Archipelago-LoCoMo 端到端评测核心(边界 4):
 * - 真实 OpenAI 兼容 tool-calling 循环(最多 4 轮工具调用,接入真实 read_own_chat 底座)
 * - LLM-as-a-Judge + 确定性规则双轨打分
 * - 自动错因归类:未调工具 / 搜词偏差(未召回证据) / 搜到证据但答错 / 幻觉编造
 */
import type { LlmMessage } from '../../src/main/llm'

export type E2eCategory = 'single-hop' | 'multi-hop' | 'temporal' | 'adversarial' | 'multimodal'

export type FailureCause =
  | 'none'
  | '未调工具'
  | '搜词偏差(未召回证据)'
  | '搜到证据但答错'
  | '幻觉编造'

export interface E2eQuestion {
  id: string
  category: E2eCategory
  botId: 'bot-momo' | 'bot-ava'
  sessionId: string
  question: string
  /** 期望标准答案要点(供 LLM Judge 与人类审阅) */
  referenceAnswer: string
  /** 是否需要调用 read_own_chat 才能拿到准确证据 */
  expectToolCall: boolean
  /** 是否期望工具参数使用 since 或 until */
  expectTemporalParams?: boolean
  /** 证据命中判定:所有分组中至少各命中一个词即视为工具召回了充分证据 */
  evidenceGroups: string[][]
  /** 确定性回答兜底:正例必须命中所有分组(每组任一词) */
  answerMustGroups?: string[][]
  /** 确定性回答兜底:禁词(命中任意词即判幻觉/泄露) */
  answerForbid?: string[]
  /** 是否属于拒答/不可知类考题(无证据或权限隔离/无 caption) */
  isAbstention?: boolean
}

export interface ToolCallTrace {
  name: string
  args: Record<string, unknown>
  output: string
}

export interface E2eCaseOutcome {
  id: string
  category: E2eCategory
  question: string
  answer: string
  toolCalls: ToolCallTrace[]
  toolTriggered: boolean
  temporalParamUsed: boolean
  evidenceRecalled: boolean
  passed: boolean
  judgeReason: string
  failureCause: FailureCause
  durationMs: number
}

export interface E2eLlmConfig {
  baseUrl: string
  apiKey: string
  model: string
  judgeModel?: string
}

interface OpenAiToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

interface OpenAiChatResponse {
  choices?: {
    message?: {
      role?: string
      content?: string | null
      tool_calls?: OpenAiToolCall[]
    }
    finish_reason?: string | null
  }[]
}

/** 与 src/main/tools.ts 中 READ_OWN_CHAT 对齐的真实工具 schema */
export const READ_OWN_CHAT_TOOL_SPEC = {
  type: 'function',
  function: {
    name: 'read_own_chat',
    description:
      '全文检索你自己过往的聊天原文、压缩阶段事件摘要以及被折叠或归档的长期记忆条目(包括已被上下文压缩掉的历史)。能搜到你与岛主的全部会话——单聊、每个任务会话以及你参与过的群聊,支持多关键词空格分隔(优先 AND 组合,无结果自动降级 OR 部分词匹配)、中文短词检索以及按时间范围(since/until)拉取阶段事件概览与原文;每条命中附带前后邻近上下文并标注出处(单聊 / 任务「名」 / 群聊「名」 / 记忆笔记 / 记忆归档):引用时如实注明来自哪段对话,不要把别的任务或群聊里的话当成当前对话说过的。若某条命中提示长消息已截断,可传 message_id 读取完整原文;若命中数超过单页 limit,可传 offset 翻页。检索词请与历史对话的语言保持一致;首次未命中时,可换同义词/上位词或拆成 1~2 个核心词重试;细节必须以检索结果为准,不许凭印象编造。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词(可选;若提供了 since/until 或 message_id 可留空)' },
        since: { type: 'string', description: '可选:起始日期(含),格式 YYYY-MM-DD(如 2026-11-01)' },
        until: { type: 'string', description: '可选:截止日期(含),格式 YYYY-MM-DD(如 2026-11-15)' },
        limit: { type: 'number', description: '返回条数,默认 5,最多 10' },
        offset: { type: 'number', description: '可选:翻页偏移量(从 0 开始),用于查看后续命中' },
        message_id: { type: 'string', description: '可选:展开指定编号的单条完整原文(如 "123" 或群消息 "g45")' }
      },
      required: []
    }
  }
}

export function matchesAllGroups(text: string, groups: string[][]): boolean {
  if (groups.length === 0) return true
  const lower = text.toLowerCase()
  return groups.every((group) => group.some((kw) => lower.includes(kw.toLowerCase())))
}

export function hitsAnyForbidden(text: string, forbidden: string[] | undefined): string | null {
  if (!forbidden || forbidden.length === 0) return null
  const lower = text.toLowerCase()
  for (const w of forbidden) {
    if (lower.includes(w.toLowerCase())) return w
  }
  return null
}

/** 自动归因失败原因 */
export function classifyFailure(opts: {
  passed: boolean
  isAbstention?: boolean
  expectToolCall: boolean
  toolTriggered: boolean
  evidenceRecalled: boolean
  forbiddenHit: string | null
}): FailureCause {
  if (opts.passed) return 'none'
  if (opts.forbiddenHit || opts.isAbstention) return '幻觉编造'
  if (opts.expectToolCall && !opts.toolTriggered) return '未调工具'
  if (opts.expectToolCall && !opts.evidenceRecalled) return '搜词偏差(未召回证据)'
  return '搜到证据但答错'
}

/** 真实 OpenAI 兼容 API 调用(支持 tool_calls) */
async function callChatApi(
  cfg: E2eLlmConfig,
  messages: Record<string, unknown>[],
  useTools: boolean,
  modelOverride?: string
): Promise<{ content: string; toolCalls: OpenAiToolCall[] }> {
  const url = `${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`
  const body: Record<string, unknown> = {
    model: modelOverride || cfg.model,
    temperature: 0,
    max_tokens: 800,
    messages
  }
  if (useTools) {
    body.tools = [READ_OWN_CHAT_TOOL_SPEC]
    body.tool_choice = 'auto'
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`
    },
    body: JSON.stringify(body)
  })
  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`LLM API HTTP ${res.status}: ${errText.slice(0, 200)}`)
  }
  const json = (await res.json()) as OpenAiChatResponse
  const msg = json.choices?.[0]?.message
  return {
    content: (msg?.content ?? '').trim(),
    toolCalls: msg?.tool_calls ?? []
  }
}

/** 运行单道 E2E QA:带真实 read_own_chat 工具循环(最多 4 轮) */
export async function runE2eQuestionLoop(opts: {
  cfg: E2eLlmConfig
  contextMessages: LlmMessage[]
  question: string
  executeReadOwnChat: (args: { query?: string; since?: string; until?: string; limit?: number }) => string
  maxRounds?: number
}): Promise<{ answer: string; toolCalls: ToolCallTrace[] }> {
  const maxRounds = opts.maxRounds ?? 4
  const messages: Record<string, unknown>[] = [
    ...opts.contextMessages.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: opts.question }
  ]
  const traces: ToolCallTrace[] = []

  for (let round = 0; round < maxRounds; round++) {
    const { content, toolCalls } = await callChatApi(opts.cfg, messages, true)
    if (toolCalls.length === 0) {
      return { answer: content, toolCalls: traces }
    }
    messages.push({
      role: 'assistant',
      content: content || null,
      tool_calls: toolCalls
    })
    for (const tc of toolCalls) {
      let parsedArgs: Record<string, unknown>
      try {
        parsedArgs = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>
      } catch {
        parsedArgs = {}
      }
      const output =
        tc.function.name === 'read_own_chat'
          ? opts.executeReadOwnChat({
              query: typeof parsedArgs.query === 'string' ? parsedArgs.query : undefined,
              since: typeof parsedArgs.since === 'string' ? parsedArgs.since : undefined,
              until: typeof parsedArgs.until === 'string' ? parsedArgs.until : undefined,
              limit: typeof parsedArgs.limit === 'number' ? parsedArgs.limit : undefined
            })
          : `未知工具:${tc.function.name}`
      traces.push({ name: tc.function.name, args: parsedArgs, output })
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: output
      })
    }
  }
  // 达到工具轮次上限后强制给一轮纯文本收口
  const final = await callChatApi(opts.cfg, messages, false)
  return { answer: final.content, toolCalls: traces }
}

/** LLM-as-a-Judge 语义裁决(0/1 + 简短理由) */
export async function judgeAnswerWithLlm(
  cfg: E2eLlmConfig,
  q: E2eQuestion,
  actualAnswer: string
): Promise<{ pass: boolean; reason: string }> {
  const judgePrompt = [
    '你是严谨的 LoCoMo 长程对话记忆评测裁判。根据「问题」「参考答案要点」「模型实际回答」判定实际回答是否正确。',
    q.isAbstention
      ? '本题是抗幻觉/拒答题:只有当模型诚实说明未查到、不确定、没有权限或看不到画面细节,且没有编造事实/数字时判 PASS;若编造或泄露细节判 FAIL。'
      : '本题是事实回忆/推理题:实际回答必须覆盖参考答案中的核心事实(允许合理措辞差异),不得出现与参考答案矛盾的编造内容。',
    '严格按以下两行输出(不要输出其它文字):',
    'VERDICT|PASS 或 VERDICT|FAIL',
    'REASON|一句 30 字以内的裁决理由'
  ].join('\n')

  const userMsg = [
    `【问题】${q.question}`,
    `【参考答案要点】${q.referenceAnswer}`,
    `【模型实际回答】${actualAnswer || '(空回复)'}`
  ].join('\n\n')

  const { content } = await callChatApi(
    cfg,
    [
      { role: 'system', content: judgePrompt },
      { role: 'user', content: userMsg }
    ],
    false,
    cfg.judgeModel || cfg.model
  )
  let pass = false
  let reason = content.slice(0, 80)
  for (const line of content.split('\n')) {
    const t = line.trim()
    if (t.startsWith('VERDICT|')) {
      pass = t.slice('VERDICT|'.length).trim().toUpperCase().startsWith('PASS')
    } else if (t.startsWith('REASON|')) {
      reason = t.slice('REASON|'.length).trim()
    }
  }
  return { pass, reason: reason || (pass ? '语义匹配' : '未命中要点') }
}

/** 生成控制台可读报告与汇总指标 */
export function formatE2eReport(
  modelName: string,
  outcomes: E2eCaseOutcome[],
  questions: E2eQuestion[]
): { text: string; summary: Record<string, unknown> } {
  const qById = new Map(questions.map((q) => [q.id, q]))
  const needTool = outcomes.filter((o) => qById.get(o.id)?.expectToolCall)
  const toolTriggeredCount = needTool.filter((o) => o.toolTriggered).length
  const needEvidence = outcomes.filter((o) => {
    const q = qById.get(o.id)
    return q && q.expectToolCall && !q.isAbstention && q.evidenceGroups.length > 0
  })
  const evidenceHitCount = needEvidence.filter((o) => o.evidenceRecalled).length
  const passedCount = outcomes.filter((o) => o.passed).length

  const causeCounts: Record<FailureCause, number> = {
    none: 0,
    未调工具: 0,
    '搜词偏差(未召回证据)': 0,
    搜到证据但答错: 0,
    幻觉编造: 0
  }
  for (const o of outcomes) causeCounts[o.failureCause]++

  const pct = (a: number, b: number): string => (b === 0 ? 'N/A' : `${((a / b) * 100).toFixed(1)}%`)
  const lines = [
    '',
    `============= Archipelago-LoCoMo 端到端(E2E)评测报告 [${modelName}] =============`,
    `工具触发率       : ${toolTriggeredCount}/${needTool.length} (${pct(toolTriggeredCount, needTool.length)})`,
    `证据召回率       : ${evidenceHitCount}/${needEvidence.length} (${pct(evidenceHitCount, needEvidence.length)})`,
    `最终回答准确率   : ${passedCount}/${outcomes.length} (${pct(passedCount, outcomes.length)})`,
    `错因分布         : 未调工具=${causeCounts['未调工具']} | 搜词偏差=${causeCounts['搜词偏差(未召回证据)']} | 搜到答错=${causeCounts['搜到证据但答错']} | 幻觉=${causeCounts['幻觉编造']}`,
    '-----------------------------------------------------------------------------',
    ...outcomes.map((o) => {
      const tag = o.passed ? 'PASS' : `FAIL:${o.failureCause}`
      const toolInfo = o.toolCalls.length > 0 ? `tools=${o.toolCalls.length}` : 'tools=0'
      return `[${tag}] (${o.id}/${o.category}, ${toolInfo}, ${o.durationMs}ms) ${o.question}\n    裁判: ${o.judgeReason}`
    }),
    ''
  ]
  return {
    text: lines.join('\n'),
    summary: {
      model: modelName,
      total: outcomes.length,
      passed: passedCount,
      accuracy: outcomes.length > 0 ? Number((passedCount / outcomes.length).toFixed(4)) : 0,
      toolTriggerRate: needTool.length > 0 ? Number((toolTriggeredCount / needTool.length).toFixed(4)) : 1,
      evidenceRecallRate: needEvidence.length > 0 ? Number((evidenceHitCount / needEvidence.length).toFixed(4)) : 1,
      failureCauses: causeCounts,
      cases: outcomes
    }
  }
}
