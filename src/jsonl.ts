import { redactRawText, redactValueInspect } from './redaction.ts'
import type { ErrorType, TimeoutReason, UsageSummary } from './types.ts'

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

  ingest(event: Record<string, unknown>, decodedAgent?: DecodedAgentText): void {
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
        && (itemType === 'command_execution' || itemType === 'local_shell_call' || itemType === 'shell_command')
      ) {
        this.commandsTotal += 1
      }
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
