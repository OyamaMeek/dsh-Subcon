import { redactRawText, redactValueInspect } from './redaction.ts'
import type {
  ErrorType,
  RunActivityEntry,
  RunActivityKind,
  RunProgressStage,
  RunProgressStep,
  RunProgressStepStatus,
  RunProgressUpdate,
  TimeoutReason,
  UsageSummary,
} from './types.ts'

const REPORT_FENCE_RE = /```([^\r\n`]*)\r?\n([\s\S]*?)```/g
const MAX_STORED_ERRORS = 50
const MAX_ERROR_LEN = 1_000
const MAX_AGENT_TEXT_LEN = 64_000

const QUOTA_PATTERNS: readonly RegExp[] = [
  /usage[_\s-]?limit/i,
  /weekly\s+limit/i,
  /rate\s*limit/i,
  /too\s+many\s+requests/i,
  /\b429\b/,
  /quota\s+exceeded/i,
  /insufficient[_\s-]?quota/i,
  /credits?\s+exhausted/i,
]

const AUTH_PATTERNS: readonly RegExp[] = [
  /not\s+logged\s+in/i,
  /unauthorized/i,
  /\b401\b/,
  /invalid\s+api\s+key/i,
  /authentication\s+(failed|required|error)/i,
  /codex\s+login/i,
]

const INTERMEDIATE_PHASES = new Set(['commentary', 'progress', 'status', 'analysis'])
const COMMAND_ITEMS = new Set(['command_execution', 'local_shell_call', 'shell_command'])
const FILE_ITEMS = new Set(['file_change', 'patch_apply', 'apply_patch'])
const TOOL_ITEMS = new Set(['mcp_tool_call', 'web_search', 'tool_call'])
const PLAN_ITEMS = new Set(['todo_list', 'plan', 'update_plan'])
const MAX_PROGRESS_STEPS = 20
const PROGRESS_USAGE_KEYS = ['input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens'] as const

export function boundedProgressUsage(usage: UsageSummary | null): UsageSummary | null {
  if (!usage) return null
  const tokens: Partial<Record<typeof PROGRESS_USAGE_KEYS[number], number>> = {}
  for (const key of PROGRESS_USAGE_KEYS) {
    const value = usage[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) tokens[key] = value
  }
  return tokens
}

function joinText(value: unknown): string {
  if (typeof value === 'string') return value
  return Array.isArray(value) ? value.filter((part) => typeof part === 'string').join(' ') : ''
}

export interface DecodedAgentText {
  readonly text: string
  readonly structured: Record<string, unknown> | null
  readonly secretKeyBlocked?: boolean
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 尝试从末尾平衡花括号中提取最后一个纯 JSON 对象（适配模型在正文后附带 JSON 的情况）。
 */
function decodeTrailingObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim()
  if (!trimmed.endsWith('}')) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = trimmed.length - 1; i >= 0; i -= 1) {
    const ch = trimmed[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '}') {
      depth += 1
    } else if (ch === '{') {
      depth -= 1
      if (depth === 0) {
        const candidate = trimmed.slice(i)
        try {
          const parsed = JSON.parse(candidate) as unknown
          if (isPlainObject(parsed)) return parsed
        } catch {
          return null
        }
        return null
      }
    }
  }
  return null
}

export function decodeAgentText(
  rawText: string,
  secrets: readonly string[],
  parseStructured: boolean,
): DecodedAgentText {
  const stripped = rawText.trim()
  if (!parseStructured) {
    return {
      text: redactRawText(stripped, secrets),
      structured: null,
    }
  }

  let report: Record<string, unknown> | null = null
  try {
    const direct = JSON.parse(stripped) as unknown
    if (isPlainObject(direct)) {
      report = direct
    }
  } catch {
    let lastFenceEnd = 0
    for (const match of stripped.matchAll(REPORT_FENCE_RE)) {
      const lang = (match[1] ?? '').trim().toLowerCase()
      const body = match[2] ?? ''
      lastFenceEnd = (match.index ?? 0) + match[0].length
      if (lang !== '' && lang !== 'json') continue
      try {
        const parsed = JSON.parse(body.trim()) as unknown
        if (isPlainObject(parsed)) {
          report = parsed
        }
      } catch {
        // 继续扫描后续代码块
      }
    }
    if (!report) {
      report = decodeTrailingObject(stripped.slice(lastFenceEnd))
    }
  }

  if (report) {
    const inspected = redactValueInspect(report, secrets)
    if (inspected.redactedKey) {
      // 对象属性名命中已配置凭据时，拒绝作为可信结构化对象发布，防止遮蔽引发键冲突或 schema 破坏
      return {
        text: JSON.stringify(inspected.value),
        structured: null,
        secretKeyBlocked: true,
      }
    }
    return {
      text: JSON.stringify(inspected.value),
      structured: inspected.value,
    }
  }
  return {
    text: redactRawText(stripped, secrets),
    structured: null,
  }
}

export interface ParsedJsonlSummary {
  readonly sessionId: string | null
  readonly eventCount: number
  readonly commandsTotal: number
  readonly usage: UsageSummary | null
  readonly errors: readonly string[]
  readonly lastAgentText: string | null
  readonly lastAgentStructured: Record<string, unknown> | null
  readonly secretKeyBlocked: boolean
}

export interface JsonlEventRecord {
  readonly event: Record<string, unknown>
  readonly decodedAgent?: DecodedAgentText
}

/**
 * 增量流式事件汇总器：不保留全量事件历史，防止长任务持续产生大量 JSONL 导致内存膨胀。
 */
export class JsonlStreamAggregator {
  private sessionId: string | null = null
  private eventCount = 0
  private commandsTotal = 0
  private usage: UsageSummary | null = null
  private readonly errors: string[] = []
  private lastAgentText: string | null = null
  private lastAgentStructured: Record<string, unknown> | null = null
  private secretKeyBlocked = false
  private stage: RunProgressStage = 'thinking'
  private phaseText = '正在推理分析…'
  private activeCommand: string | null = null
  private latestMessage: string | null = null
  private steps: readonly RunProgressStep[] | null = null
  private readonly progressSecrets: readonly string[]

  constructor(progressSecrets: readonly string[] = []) {
    this.progressSecrets = progressSecrets
  }

  private preview(text: string, limit = 160): string {
    const safe = redactRawText(text, this.progressSecrets).replace(/\s+/g, ' ').trim()
    return redactRawText(safe, this.progressSecrets).slice(0, limit)
  }

  private parseSteps(rawList: unknown): readonly RunProgressStep[] | null {
    if (!Array.isArray(rawList)) return null
    const parsed: { text: string; status: RunProgressStepStatus; explicitStatus: boolean }[] = []
    for (const entry of rawList) {
      if (parsed.length >= MAX_PROGRESS_STEPS) break
      if (!isPlainObject(entry)) continue
      const rawText = joinText(entry.text) || joinText(entry.step) || joinText(entry.title)
      const text = this.preview(rawText, 160)
      if (!text) continue

      let status: RunProgressStepStatus = 'pending'
      let explicitStatus = false
      if (typeof entry.status === 'string' && entry.status.trim()) {
        const s = entry.status.trim().toLowerCase()
        explicitStatus = true
        if (s === 'completed' || s === 'done') status = 'completed'
        else if (s === 'in_progress' || s === 'in-progress' || s === 'running' || s === 'active') status = 'in_progress'
        else if (s === 'failed' || s === 'error') status = 'failed'
        else if (s === 'cancelled' || s === 'canceled' || s === 'skipped') status = 'cancelled'
        else status = 'pending'
      } else if (typeof entry.completed === 'boolean') {
        status = entry.completed ? 'completed' : 'pending'
      }
      parsed.push({ text, status, explicitStatus })
    }
    if (parsed.length === 0) return null

    // Codex todo_list 仅返回 completed 布尔值，自动将首个未完成项标为 in_progress
    const hasExplicitInProgress = parsed.some((item) => item.status === 'in_progress')
    const usesCompletedBoolean = parsed.some((item) => !item.explicitStatus)
    let promoted = hasExplicitInProgress
    return parsed.map((item) => {
      if (!promoted && usesCompletedBoolean && item.status === 'pending') {
        promoted = true
        return { text: item.text, status: 'in_progress' as const }
      }
      return { text: item.text, status: item.status }
    })
  }

  ingest(event: Record<string, unknown>, decodedAgent?: DecodedAgentText): RunProgressUpdate {
    this.eventCount += 1

    if (!this.sessionId) {
      for (const key of ['thread_id', 'session_id', 'conversation_id'] as const) {
        const val = event[key]
        if (typeof val === 'string' && val.trim()) {
          this.sessionId = val.trim()
          break
        }
      }
      if (!this.sessionId && isPlainObject(event.thread)) {
        const tid = event.thread.id
        if (typeof tid === 'string' && tid.trim()) {
          this.sessionId = tid.trim()
        }
      }
    }

    if (isPlainObject(event.usage)) {
      this.usage = event.usage as UsageSummary
    }

    const evtType = String(event.type ?? '').toLowerCase()
    let activity: RunActivityEntry | undefined
    const setActivity = (kind: RunActivityKind, summary: string) => {
      activity = { at: new Date().toISOString(), stage: this.stage, kind, summary: this.preview(summary) }
    }

    switch (evtType) {
      case 'thread.started':
        this.stage = 'thinking'
        this.phaseText = 'Codex 会话已建立，开始分析任务…'
        setActivity('lifecycle', this.phaseText)
        break
      case 'turn.started':
        this.stage = 'thinking'
        this.phaseText = '正在规划与推理…'
        break
      case 'turn.completed':
        this.stage = 'finishing'
        this.activeCommand = null
        this.phaseText = '本轮执行完成，正在整理结果…'
        setActivity('lifecycle', this.phaseText)
        break
      case 'plan.updated':
      case 'plan_update': {
        const parsed = this.parseSteps(event.plan ?? event.items ?? event.steps)
        if (parsed) {
          this.steps = parsed
          const active = parsed.find((step) => step.status === 'in_progress')
          if (active && (this.stage === 'starting' || this.stage === 'thinking')) {
            this.stage = 'thinking'
            this.phaseText = active.text
          }
        }
        break
      }
    }

    if (evtType.includes('error') || evtType === 'turn.failed') {
      const msg = event.message ?? event.error
      let text = ''
      if (isPlainObject(msg)) {
        const inner = msg.message
        text = typeof inner === 'string' ? inner : JSON.stringify(msg)
      } else if (typeof msg === 'string') {
        text = msg.trim()
      }
      if (text && this.errors.length < MAX_STORED_ERRORS) {
        this.errors.push(text.slice(0, MAX_ERROR_LEN))
      }
      this.phaseText = this.preview(text) || 'Codex 执行遇到错误'
      setActivity('error', this.phaseText)
    }

    if (isPlainObject(event.item)) {
      const item = event.item
      const itemType = String(item.type ?? '').toLowerCase()
      if (itemType === 'agent_message' && typeof item.text === 'string') {
        const phase = String(item.phase ?? item.channel ?? '').trim().toLowerCase()
        if (!INTERMEDIATE_PHASES.has(phase) || !this.lastAgentText) {
          const text = decodedAgent?.text ?? item.text
          this.lastAgentText = text.length > MAX_AGENT_TEXT_LEN
            ? text.slice(-MAX_AGENT_TEXT_LEN)
            : text
          this.lastAgentStructured = decodedAgent?.structured ?? null
          this.secretKeyBlocked = Boolean(decodedAgent?.secretKeyBlocked)
        }
      } else if (
        evtType.endsWith('.completed')
        && COMMAND_ITEMS.has(itemType)
      ) {
        this.commandsTotal += 1
      }

      if (evtType === 'item.started' || evtType === 'item.updated' || evtType === 'item.completed') {
        if (COMMAND_ITEMS.has(itemType)) {
          const command = joinText(item.command) || joinText(item.cmd) || joinText(item.args)
          const cmd = this.preview(command) || this.activeCommand || '命令'
          if (evtType === 'item.completed') {
            this.stage = 'thinking'
            this.activeCommand = null
            this.phaseText = `命令完成（累计 ${this.commandsTotal} 条）`
            const exit = typeof item.exit_code === 'number' && Number.isFinite(item.exit_code) && item.exit_code !== 0
              ? `（退出码 ${item.exit_code}）`
              : ''
            setActivity('command', `${cmd.slice(0, 160 - exit.length)}${exit}`)
          } else {
            this.stage = 'running_command'
            this.activeCommand = cmd
            this.phaseText = `执行命令：${cmd}`
            setActivity('command', cmd)
          }
        } else if (FILE_ITEMS.has(itemType)) {
          let files = ''
          if (Array.isArray(item.changes)) {
            for (const change of item.changes) {
              if (!isPlainObject(change) || typeof change.path !== 'string') continue
              const name = this.preview(change.path)
              if (!name) continue
              files = `${files}${files ? '、' : ''}${name}`.slice(0, 160)
              if (files.length === 160) break
            }
          }
          files ||= this.preview(joinText(item.path)) || '文件变更'
          this.stage = 'editing'
          this.phaseText = `修改文件：${files}`
          setActivity('file', files)
        } else if (itemType === 'agent_message') {
          const preview = this.preview(decodedAgent?.text ?? joinText(item.text), 300)
          const phase = String(item.phase ?? item.channel ?? '').trim().toLowerCase()
          this.stage = 'responding'
          this.latestMessage = preview || this.latestMessage
          this.phaseText = INTERMEDIATE_PHASES.has(phase)
            ? (preview.slice(0, 160) || '正在汇报进展…')
            : '正在输出最终结果…'
          if (preview) setActivity('message', preview)
        } else if (itemType === 'reasoning') {
          this.stage = 'thinking'
          this.phaseText = this.preview(joinText(item.text) || joinText(item.summary)) || '正在推理分析…'
        } else if (PLAN_ITEMS.has(itemType)) {
          const parsed = this.parseSteps(item.items ?? item.plan ?? item.steps)
          if (parsed) {
            this.steps = parsed
            const active = parsed.find((step) => step.status === 'in_progress')
            if (active && (this.stage === 'starting' || this.stage === 'thinking')) {
              this.stage = 'thinking'
              this.phaseText = active.text
            }
          }
        } else if (TOOL_ITEMS.has(itemType)) {
          const tool = this.preview(joinText(item.tool) || joinText(item.name) || joinText(item.query) || itemType)
          this.stage = 'tool_call'
          this.phaseText = `调用工具：${tool}`
          setActivity('tool', tool)
        }
      }
    }

    return {
      stage: this.stage,
      phaseText: this.preview(this.phaseText, 200),
      eventCount: this.eventCount,
      commandsTotal: this.commandsTotal,
      activeCommand: this.activeCommand,
      latestMessage: this.latestMessage,
      sessionId: this.sessionId === null ? null : this.preview(this.sessionId),
      usage: boundedProgressUsage(this.usage),
      ...(this.steps ? { steps: this.steps.map((step) => ({ ...step })) } : {}),
      activity,
    }
  }

  summary(): ParsedJsonlSummary {
    return {
      sessionId: this.sessionId,
      eventCount: this.eventCount,
      commandsTotal: this.commandsTotal,
      usage: this.usage,
      errors: [...this.errors],
      lastAgentText: this.lastAgentText,
      lastAgentStructured: this.lastAgentStructured,
      secretKeyBlocked: this.secretKeyBlocked,
    }
  }
}

export function isValidCodexEvent(obj: Record<string, unknown>): boolean {
  return typeof obj.type === 'string' && obj.type.trim().length > 0
}

export function parseJsonlEvents(
  records: readonly JsonlEventRecord[],
): ParsedJsonlSummary {
  const agg = new JsonlStreamAggregator()
  for (const record of records) {
    agg.ingest(record.event, record.decodedAgent)
  }
  return agg.summary()
}

export interface ClassifiedError {
  readonly errorType: ErrorType
  readonly fallbackRecommended: boolean
  readonly hint: string
}

export function classifyCodexError(params: {
  readonly exitCode: number
  readonly stderrText: string
  readonly eventErrors: readonly string[]
  readonly timedOut: boolean
  readonly cancelled: boolean
  readonly timeoutReason?: TimeoutReason
  readonly idleSec?: number
  readonly idleTimeoutSec?: number
  readonly elapsedSec: number
  readonly firstEventTimeoutSec?: number
}): ClassifiedError {
  if (params.cancelled) {
    return {
      errorType: 'cancelled',
      fallbackRecommended: false,
      hint: 'Codex 外包任务已被取消或由宿主释放。',
    }
  }

  if (params.timedOut) {
    if (params.timeoutReason === 'first_event') {
      const waited = params.idleSec ?? params.elapsedSec
      return {
        errorType: 'timeout',
        fallbackRecommended: true,
        hint: `Codex 启动后连续 ${waited}s 未收到首条有效结构化事件（首事件阈值 ${params.firstEventTimeoutSec ?? 0}s），已判定冷启动卡死并终止进程。可重试或由主代理直接接管。`,
      }
    }
    if (params.timeoutReason === 'total') {
      return {
        errorType: 'timeout',
        fallbackRecommended: true,
        hint: `Codex 总耗时达到上限（${Math.round(params.elapsedSec)}s）并已终止进程，建议拆分任务或调高 maxTotalTimeoutSec。`,
      }
    }
    return {
      errorType: 'timeout',
      fallbackRecommended: true,
      hint: `Codex 连续 ${(params.idleSec ?? 0).toFixed(1)}s 无新进展（空闲阈值 ${params.idleTimeoutSec ?? 0}s），已终止进程。可重试或由主代理直接接管。`,
    }
  }

  const combined = [params.stderrText, ...params.eventErrors].join('\n')
  if (/\b403\b/.test(combined) && /无权访问|forbidden|model.*not.*allowed/i.test(combined)) {
    return {
      errorType: 'model_permission_error',
      fallbackRecommended: true,
      hint: '当前账号或提供商无权访问所选模型，请调整配置中的模型名称或切换槽位。',
    }
  }

  if (QUOTA_PATTERNS.some((pat) => pat.test(combined))) {
    return {
      errorType: 'quota_exhausted',
      fallbackRecommended: true,
      hint: '检测到 Codex 额度或速率限制（429 / usage limit），建议主代理立即直接接管，不要循环重试。',
    }
  }

  if (AUTH_PATTERNS.some((pat) => pat.test(combined))) {
    return {
      errorType: 'auth_error',
      fallbackRecommended: true,
      hint: 'Codex 登录态无效或未登录，请先在终端运行 `codex login` 检查认证，当前任务可由主代理接管。',
    }
  }

  if (/not\s+inside\s+a\s+trusted\s+directory|not\s+a\s+git\s+repository/i.test(combined)) {
    return {
      errorType: 'repo_or_trust_error',
      fallbackRecommended: false,
      hint: '目标目录不是 Git 仓库或未被信任，请检查 cwd 配置。',
    }
  }

  return {
    errorType: 'execution_error',
    fallbackRecommended: true,
    hint: `Codex 非正常退出（exitCode=${params.exitCode}），请查看 stderrTail 诊断或由主代理接管。`,
  }
}
