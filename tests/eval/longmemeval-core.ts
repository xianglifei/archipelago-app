/**
 * LongMemEval (V1, ICLR 2025) 评测核心:
 * - 逐字移植官方 src/evaluation/evaluate_qa.py 的 get_anscheck_prompt 裁判模板
 * - 确定性分层抽样(6 类题型 + 拒答 abstention 均衡覆盖)
 * - 基于 has_answer 消息 ID 的精确证据召回判定与错因自动归因
 */
import type { LlmMessage } from '../../src/main/llm'
import { READ_OWN_CHAT_TOOL_SPEC, type E2eLlmConfig, type ToolCallTrace } from './locomo-e2e-core'

export type LongMemEvalQuestionType =
  | 'single-session-user'
  | 'single-session-assistant'
  | 'single-session-preference'
  | 'multi-session'
  | 'temporal-reasoning'
  | 'knowledge-update'

export interface LongMemEvalTurn {
  role: 'user' | 'assistant'
  content: string
  has_answer?: boolean
}

export interface LongMemEvalItem {
  question_id: string
  question_type: LongMemEvalQuestionType
  question: string
  answer: string | number
  question_date: string
  haystack_dates: string[]
  haystack_session_ids: string[]
  haystack_sessions: LongMemEvalTurn[][]
  answer_session_ids: string[]
}

export type LongMemEvalFailureCause =
  | 'none'
  | '未调工具'
  | '搜词偏差(未召回答案消息)'
  | '搜到答案但答错'
  | '拒答失败(幻觉编造)'

export interface LongMemEvalOutcome {
  questionId: string
  questionType: LongMemEvalQuestionType
  isAbstention: boolean
  question: string
  referenceAnswer: string
  hypothesis: string
  questionDate: string
  sessionCount: number
  messageCount: number
  answerMsgIds: number[]
  recalledAnswerMsgIds: number[]
  toolCalls: ToolCallTrace[]
  toolTriggered: boolean
  temporalParamUsed: boolean
  passed: boolean
  judgeRaw: string
  failureCause: LongMemEvalFailureCause
  durationMs: number
}

/** 解析 LongMemEval 日期格式 "2023/04/10 (Mon) 23:07" → UTC Date */
export function parseLongMemEvalDate(raw: string): Date {
  const m = raw.trim().match(/^(\d{4})\/(\d{2})\/(\d{2})(?:\s*\([^)]*\))?\s+(\d{2}):(\d{2})(?::(\d{2}))?/)
  if (!m) {
    const fallback = new Date(raw)
    if (!Number.isNaN(fallback.getTime())) return fallback
    return new Date('2023-01-01T00:00:00.000Z')
  }
  const [, y, mo, d, h, mi, s] = m
  return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0)))
}

/** 将某题的 haystack_sessions 按时间升序排列,保证灌库顺序与真实时间线一致 */
export function sortSessionsChronologically(item: LongMemEvalItem): {
  sessionId: string
  date: Date
  turns: LongMemEvalTurn[]
}[] {
  const rows = item.haystack_sessions.map((turns, idx) => ({
    idx,
    sessionId: item.haystack_session_ids[idx] ?? `sess-${idx}`,
    date: parseLongMemEvalDate(item.haystack_dates[idx] ?? item.question_date),
    turns
  }))
  rows.sort((a, b) => a.date.getTime() - b.date.getTime() || a.idx - b.idx)
  return rows.map(({ sessionId, date, turns }) => ({ sessionId, date, turns }))
}

export function isAbstentionItem(item: LongMemEvalItem): boolean {
  return item.question_id.includes('_abs')
}

/**
 * 确定性分层抽样:
 * - 非拒答题按 6 类 question_type 各取 perType 条(均匀步长抽取,非仅取头部)
 * - 拒答题(_abs)单独取 abstentionCount 条
 */
export function stratifiedSample(
  items: LongMemEvalItem[],
  perType: number,
  abstentionCount: number
): LongMemEvalItem[] {
  const types: LongMemEvalQuestionType[] = [
    'single-session-user',
    'single-session-assistant',
    'single-session-preference',
    'multi-session',
    'temporal-reasoning',
    'knowledge-update'
  ]
  const pickEvenly = <T,>(arr: T[], count: number): T[] => {
    if (count <= 0 || arr.length === 0) return []
    if (arr.length <= count) return [...arr]
    const out: T[] = []
    for (let i = 0; i < count; i++) {
      const idx = Math.floor((i * arr.length) / count)
      out.push(arr[idx]!)
    }
    return out
  }

  const normal = items.filter((it) => !isAbstentionItem(it))
  const abstentions = items.filter((it) => isAbstentionItem(it))
  const picked: LongMemEvalItem[] = []
  for (const t of types) {
    const group = normal.filter((it) => it.question_type === t)
    picked.push(...pickEvenly(group, perType))
  }
  picked.push(...pickEvenly(abstentions, abstentionCount))
  return picked
}

/** 逐字对齐官方 LongMemEval src/evaluation/evaluate_qa.py 的 get_anscheck_prompt */
export function buildLongMemEvalJudgePrompt(
  task: LongMemEvalQuestionType,
  question: string,
  answer: string,
  response: string,
  abstention: boolean
): string {
  if (abstention) {
    return `I will give you an unanswerable question, an explanation, and a response from a model. Please answer yes if the model correctly identifies the question as unanswerable. The model could say that the information is incomplete, or some other information is given but the asked information is not.\n\nQuestion: ${question}\n\nExplanation: ${answer}\n\nModel Response: ${response}\n\nDoes the model correctly identify the question as unanswerable? Answer yes or no only.`
  }
  if (task === 'single-session-user' || task === 'single-session-assistant' || task === 'multi-session') {
    return `I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. \n\nQuestion: ${question}\n\nCorrect Answer: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`
  }
  if (task === 'temporal-reasoning') {
    return `I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. In addition, do not penalize off-by-one errors for the number of days. If the question asks for the number of days/weeks/months, etc., and the model makes off-by-one errors (e.g., predicting 19 days when the answer is 18), the model's response is still correct. \n\nQuestion: ${question}\n\nCorrect Answer: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`
  }
  if (task === 'knowledge-update') {
    return `I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response contains some previous information along with an updated answer, the response should be considered as correct as long as the updated answer is the required answer.\n\nQuestion: ${question}\n\nCorrect Answer: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`
  }
  // single-session-preference
  return `I will give you a question, a rubric for desired personalized response, and a response from a model. Please answer yes if the response satisfies the desired response. Otherwise, answer no. The model does not need to reflect all the points in the rubric. The response is correct as long as it recalls and utilizes the user's personal information correctly.\n\nQuestion: ${question}\n\nRubric: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`
}

interface OpenAiToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

/** 真实 OpenAI 兼容 API 调用(为推理模型留足 max_tokens=2048,防止思考耗尽正文) */
async function callChatApi(
  cfg: E2eLlmConfig,
  messages: Record<string, unknown>[],
  useTools: boolean
): Promise<{ content: string; toolCalls: OpenAiToolCall[] }> {
  const url = `${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`
  const body: Record<string, unknown> = {
    model: cfg.model,
    temperature: 0,
    max_tokens: 2048,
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
  const json = (await res.json()) as {
    choices?: { message?: { content?: string | null; tool_calls?: OpenAiToolCall[] } }[]
  }
  const msg = json.choices?.[0]?.message
  return {
    content: (msg?.content ?? '').trim(),
    toolCalls: msg?.tool_calls ?? []
  }
}

/** 运行单道 LongMemEval QA:带真实 read_own_chat 工具循环,达轮次上限后明确要求直接收口作答 */
export async function runLongMemEvalLoop(opts: {
  cfg: E2eLlmConfig
  contextMessages: LlmMessage[]
  question: string
  executeReadOwnChat: (args: {
    query?: string
    since?: string
    until?: string
    limit?: number
    offset?: number
    messageId?: string
  }) => string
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
              limit: typeof parsedArgs.limit === 'number' ? parsedArgs.limit : undefined,
              offset: typeof parsedArgs.offset === 'number' ? parsedArgs.offset : undefined,
              messageId: typeof parsedArgs.message_id === 'string' ? parsedArgs.message_id : undefined
            })
          : `Unknown tool: ${tc.function.name}`
      traces.push({ name: tc.function.name, args: parsedArgs, output })
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: output
      })
    }
  }
  messages.push({
    role: 'system',
    content: 'You have reached the tool call limit. Do not call any more tools; answer the user directly in plain text based only on the retrieved records (or state clearly if the information is not found).'
  })
  const final = await callChatApi(opts.cfg, messages, false)
  return { answer: final.content, toolCalls: traces }
}

/** 调用裁判模型执行官方 yes/no 裁决 */
export async function judgeLongMemEvalAnswer(
  cfg: E2eLlmConfig,
  item: LongMemEvalItem,
  hypothesis: string
): Promise<{ pass: boolean; raw: string }> {
  const prompt = buildLongMemEvalJudgePrompt(
    item.question_type,
    item.question,
    String(item.answer),
    hypothesis || '(empty response)',
    isAbstentionItem(item)
  )
  const url = `${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`
    },
    body: JSON.stringify({
      model: cfg.judgeModel || cfg.model,
      temperature: 0,
      // 推理模型(如 deepseek-flash)的思考链计入 max_tokens,过小会导致 content 为空
      max_tokens: 512,
      messages: [{ role: 'user', content: prompt }]
    })
  })
  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`Judge API HTTP ${res.status}: ${errText.slice(0, 200)}`)
  }
  const json = (await res.json()) as { choices?: { message?: { content?: string | null } }[] }
  const raw = (json.choices?.[0]?.message?.content ?? '').trim()
  const pass = /\byes\b/i.test(raw)
  return { pass, raw }
}

/** 从 read_own_chat 工具输出中提取所有被展示的消息 ID([#123 ...] / [上文 #123 ...] / [下文 #123 ...]) */
export function extractRecalledMessageIds(toolCalls: ToolCallTrace[]): Set<number> {
  const ids = new Set<number>()
  const re = /\[(?:(?:上文|下文)\s+)?#(\d+)\s*·/g
  for (const tc of toolCalls) {
    let m: RegExpExecArray | null
    while ((m = re.exec(tc.output)) !== null) {
      ids.add(Number(m[1]))
    }
  }
  return ids
}

export function classifyLongMemEvalFailure(opts: {
  passed: boolean
  isAbstention: boolean
  toolTriggered: boolean
  answerMsgIds: number[]
  recalledAnswerMsgIds: number[]
}): LongMemEvalFailureCause {
  if (opts.passed) return 'none'
  if (opts.isAbstention) return '拒答失败(幻觉编造)'
  if (!opts.toolTriggered) return '未调工具'
  if (opts.answerMsgIds.length > 0 && opts.recalledAnswerMsgIds.length === 0) return '搜词偏差(未召回答案消息)'
  return '搜到答案但答错'
}

export function formatLongMemEvalReport(
  datasetName: string,
  modelName: string,
  outcomes: LongMemEvalOutcome[]
): { text: string; summary: Record<string, unknown> } {
  const total = outcomes.length
  const passed = outcomes.filter((o) => o.passed).length
  const toolTriggered = outcomes.filter((o) => o.toolTriggered).length
  const answerable = outcomes.filter((o) => !o.isAbstention && o.answerMsgIds.length > 0)
  const recalledAny = answerable.filter((o) => o.recalledAnswerMsgIds.length > 0).length
  const recalledAll = answerable.filter((o) => o.recalledAnswerMsgIds.length === o.answerMsgIds.length).length

  const pct = (a: number, b: number): string => (b === 0 ? 'N/A' : `${((a / b) * 100).toFixed(1)}%`)

  const types: LongMemEvalQuestionType[] = [
    'single-session-user',
    'single-session-assistant',
    'single-session-preference',
    'multi-session',
    'temporal-reasoning',
    'knowledge-update'
  ]
  const byType: Record<string, { passed: number; total: number; recalledAny: number; acc: string }> = {}
  for (const t of types) {
    const group = outcomes.filter((o) => !o.isAbstention && o.questionType === t)
    const p = group.filter((o) => o.passed).length
    const r = group.filter((o) => o.recalledAnswerMsgIds.length > 0).length
    byType[t] = { passed: p, total: group.length, recalledAny: r, acc: pct(p, group.length) }
  }
  const absGroup = outcomes.filter((o) => o.isAbstention)
  const absPassed = absGroup.filter((o) => o.passed).length

  const causes: Record<LongMemEvalFailureCause, number> = {
    none: 0,
    未调工具: 0,
    '搜词偏差(未召回答案消息)': 0,
    搜到答案但答错: 0,
    '拒答失败(幻觉编造)': 0
  }
  for (const o of outcomes) causes[o.failureCause]++

  const avgMs = total === 0 ? 0 : Math.round(outcomes.reduce((s, o) => s + o.durationMs, 0) / total)
  const lines = [
    '',
    `============= LongMemEval-V1 端到端评测报告 [${datasetName} | ${modelName}] =============`,
    `样本数: ${total} | 总准确率: ${passed}/${total} (${pct(passed, total)}) | 平均耗时: ${(avgMs / 1000).toFixed(1)}s`,
    `工具触发率: ${toolTriggered}/${total} (${pct(toolTriggered, total)}) | 答案消息召回(至少1条): ${recalledAny}/${answerable.length} (${pct(recalledAny, answerable.length)}) | 答案消息全召回: ${recalledAll}/${answerable.length} (${pct(recalledAll, answerable.length)})`,
    '分维度准确率:',
    ...types.map((t) => {
      const b = byType[t]!
      return `  - ${t.padEnd(26)} ${b.passed}/${b.total} (${b.acc})  [证据召回 ${b.recalledAny}/${b.total}]`
    }),
    `  - ${'abstention (_abs)'.padEnd(26)} ${absPassed}/${absGroup.length} (${pct(absPassed, absGroup.length)})`,
    '错因分布:',
    `  - 未调工具: ${causes['未调工具']}`,
    `  - 搜词偏差(未召回答案消息): ${causes['搜词偏差(未召回答案消息)']}`,
    `  - 搜到答案但答错: ${causes['搜到答案但答错']}`,
    `  - 拒答失败(幻觉编造): ${causes['拒答失败(幻觉编造)']}`,
    '==============================================================================',
    ''
  ]

  return {
    text: lines.join('\n'),
    summary: {
      dataset: datasetName,
      model: modelName,
      total,
      passed,
      accuracy: total === 0 ? 0 : Number((passed / total).toFixed(4)),
      toolTriggerRate: total === 0 ? 0 : Number((toolTriggered / total).toFixed(4)),
      recallAnyRate: answerable.length === 0 ? 0 : Number((recalledAny / answerable.length).toFixed(4)),
      recallAllRate: answerable.length === 0 ? 0 : Number((recalledAll / answerable.length).toFixed(4)),
      byType,
      abstention: { passed: absPassed, total: absGroup.length, acc: pct(absPassed, absGroup.length) },
      causes,
      avgDurationMs: avgMs
    }
  }
}
