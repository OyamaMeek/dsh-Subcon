import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolvePluginConfig } from './config.ts'
import { collectSecrets, redactRawText } from './redaction.ts'
import type {
  CodexExecutionResult,
  DshSubconConfig,
  EffortLevel,
  ErrorType,
  HybridStrategy,
  ResolvedPluginConfig,
  SandboxMode,
  UsageSummary,
  WebSearchMode,
  WorkMode,
} from './types.ts'

const MAX_TRACKED_RUNS = 30
const PREVIEW_LIMIT = 400

/**
 * 允许通过插件 UI 热修改的安全配置字段白名单（不包含任何环境变量或敏感凭据）。
 */
export interface UiRuntimeOverrides {
  readonly defaultSandbox?: SandboxMode
  readonly defaultReviewSandbox?: SandboxMode
  readonly isolationMode?: boolean
  readonly defaultEphemeral?: boolean
  readonly defaultStructuredOutput?: boolean
  readonly includeCompletionGuidelines?: boolean
  readonly neutralizeFraming?: boolean
  readonly defaultNetworkAccess?: boolean
  readonly defaultWebSearch?: WebSearchMode
  readonly workMode?: WorkMode
  readonly hybridStrategy?: HybridStrategy
  readonly model?: string
  readonly seniorEffort?: EffortLevel
  readonly juniorEffort?: EffortLevel
  readonly firstEventTimeoutSec?: number
  readonly idleTimeoutSec?: number
  readonly reviewTimeoutSec?: number
  readonly maxTotalTimeoutSec?: number
}

export type TrackedRunStatus = 'running' | 'completed' | 'failed' | 'cancelled'
export type TrackedRunChannel = 'subagent' | 'tool'

export interface TrackedRunRecord {
  readonly runId: string
  readonly channel: TrackedRunChannel
  readonly operation: 'subcontract' | 'resume' | 'review'
  readonly status: TrackedRunStatus
  readonly taskPreview: string
  readonly cwd: string
  readonly startedAt: string
  readonly finishedAt?: string
  readonly elapsedSec?: number
  readonly sessionId?: string | null
  readonly route?: CodexExecutionResult['route']
  readonly commandsTotal?: number
  readonly usage?: UsageSummary | null
  readonly outputPreview?: string
  readonly errorType?: ErrorType
  readonly hint?: string
}

const ALLOWED_OVERRIDE_KEYS = new Set<keyof UiRuntimeOverrides>([
  'defaultSandbox',
  'defaultReviewSandbox',
  'isolationMode',
  'defaultEphemeral',
  'defaultStructuredOutput',
  'includeCompletionGuidelines',
  'neutralizeFraming',
  'defaultNetworkAccess',
  'defaultWebSearch',
  'workMode',
  'hybridStrategy',
  'model',
  'seniorEffort',
  'juniorEffort',
  'firstEventTimeoutSec',
  'idleTimeoutSec',
  'reviewTimeoutSec',
  'maxTotalTimeoutSec',
])

export function defaultSettingsFilePath(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const home = env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh')
  return path.join(home, 'dsh-subcon-settings.json')
}

function sanitizeOverrides(raw: unknown): UiRuntimeOverrides {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {}
  }
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!ALLOWED_OVERRIDE_KEYS.has(key as keyof UiRuntimeOverrides)) continue
    if (val === undefined || val === null) continue
    if (key === 'model') {
      if (typeof val === 'string' && val.trim()) {
        out[key] = val.trim()
      }
      continue
    }
    out[key] = val
  }
  return out as UiRuntimeOverrides
}

function clipPreview(text: string, secrets: readonly string[]): string {
  const safe = redactRawText(text.trim(), secrets)
  if (safe.length <= PREVIEW_LIMIT) return safe
  return `${safe.slice(0, PREVIEW_LIMIT)}…`
}

export interface RuntimeStateOptions {
  readonly baseRawConfig: DshSubconConfig
  readonly settingsFilePath?: string | null
}

/**
 * 管理插件运行时热配置（持久化到 $DSH_HOME/dsh-subcon-settings.json）与近期外包任务监控状态。
 */
export class SubconRuntimeState {
  private readonly baseRawConfig: DshSubconConfig
  private readonly settingsFilePath: string | null
  private overrides: UiRuntimeOverrides
  private effectiveConfig: ResolvedPluginConfig
  private readonly runs: TrackedRunRecord[] = []
  private readonly cancelHooks = new Map<string, () => Promise<void>>()

  constructor(options: RuntimeStateOptions) {
    this.baseRawConfig = { ...options.baseRawConfig }
    this.settingsFilePath = options.settingsFilePath === undefined
      ? defaultSettingsFilePath()
      : options.settingsFilePath
    this.overrides = this.loadOverridesFromDisk()
    this.effectiveConfig = this.computeEffectiveConfig(this.overrides)
  }

  private loadOverridesFromDisk(): UiRuntimeOverrides {
    if (!this.settingsFilePath || !existsSync(this.settingsFilePath)) {
      return {}
    }
    try {
      const text = readFileSync(this.settingsFilePath, 'utf8')
      const parsed = JSON.parse(text) as unknown
      const clean = sanitizeOverrides(parsed)
      // 校验合并后合法，非法磁盘文件静默回退默认值不阻断启动
      this.computeEffectiveConfig(clean)
      return clean
    } catch {
      return {}
    }
  }

  private computeEffectiveConfig(overrides: UiRuntimeOverrides): ResolvedPluginConfig {
    const merged: DshSubconConfig = {
      ...this.baseRawConfig,
      ...overrides,
    }
    return resolvePluginConfig(merged)
  }

  private persistOverrides(overrides: UiRuntimeOverrides): void {
    if (!this.settingsFilePath) return
    const dir = path.dirname(this.settingsFilePath)
    mkdirSync(dir, { recursive: true })
    const tmpPath = `${this.settingsFilePath}.${process.pid}.${randomUUID()}.tmp`
    try {
      writeFileSync(tmpPath, `${JSON.stringify(overrides, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      })
      renameSync(tmpPath, this.settingsFilePath)
    } catch (err) {
      try {
        unlinkSync(tmpPath)
      } catch {
        // 忽略临时文件清理失败
      }
      throw err
    }
  }

  getConfig(): ResolvedPluginConfig {
    return this.effectiveConfig
  }

  getOverrides(): UiRuntimeOverrides {
    return { ...this.overrides }
  }

  getSettingsPath(): string | null {
    return this.settingsFilePath
  }

  updateOverrides(patch: Record<string, unknown>): {
    readonly config: ResolvedPluginConfig
    readonly overrides: UiRuntimeOverrides
  } {
    const next: Record<string, unknown> = { ...this.overrides }
    for (const [key, val] of Object.entries(patch)) {
      if (!ALLOWED_OVERRIDE_KEYS.has(key as keyof UiRuntimeOverrides)) {
        throw new Error(`dsh-subcon: 配置项 "${key}" 不支持通过面板热修改。`)
      }
      if (val === null || val === undefined || (key === 'model' && typeof val === 'string' && !val.trim())) {
        delete next[key]
      } else {
        next[key] = key === 'model' && typeof val === 'string' ? val.trim() : val
      }
    }
    const sanitized = sanitizeOverrides(next)
    const validatedConfig = this.computeEffectiveConfig(sanitized)
    this.persistOverrides(sanitized)
    this.overrides = sanitized
    this.effectiveConfig = validatedConfig
    return {
      config: validatedConfig,
      overrides: this.getOverrides(),
    }
  }

  resetOverrides(): {
    readonly config: ResolvedPluginConfig
    readonly overrides: UiRuntimeOverrides
  } {
    const empty: UiRuntimeOverrides = {}
    const validatedConfig = this.computeEffectiveConfig(empty)
    this.persistOverrides(empty)
    this.overrides = empty
    this.effectiveConfig = validatedConfig
    return {
      config: validatedConfig,
      overrides: {},
    }
  }

  beginRun(params: {
    readonly runId?: string
    readonly channel: TrackedRunChannel
    readonly operation: 'subcontract' | 'resume' | 'review'
    readonly taskPreview: string
    readonly cwd: string
    readonly cancel?: () => Promise<void>
  }): string {
    const runId = params.runId ?? `run-${randomUUID().slice(0, 12)}`
    const secrets = collectSecrets(this.effectiveConfig)
    const record: TrackedRunRecord = {
      runId,
      channel: params.channel,
      operation: params.operation,
      status: 'running',
      taskPreview: clipPreview(params.taskPreview, secrets),
      cwd: params.cwd,
      startedAt: new Date().toISOString(),
    }
    this.runs.unshift(record)
    if (this.runs.length > MAX_TRACKED_RUNS) {
      const removed = this.runs.splice(MAX_TRACKED_RUNS)
      for (const item of removed) {
        this.cancelHooks.delete(item.runId)
      }
    }
    if (params.cancel) {
      this.cancelHooks.set(runId, params.cancel)
    }
    return runId
  }

  attachCancelHook(runId: string, cancel: () => Promise<void>): void {
    if (this.runs.some((r) => r.runId === runId && r.status === 'running')) {
      this.cancelHooks.set(runId, cancel)
    }
  }

  finishRun(runId: string, result: CodexExecutionResult): void {
    this.cancelHooks.delete(runId)
    const idx = this.runs.findIndex((r) => r.runId === runId)
    if (idx === -1) return
    const prev = this.runs[idx]!
    const secrets = collectSecrets(this.effectiveConfig)
    const status: TrackedRunStatus = result.ok
      ? 'completed'
      : result.errorType === 'cancelled'
        ? 'cancelled'
        : 'failed'
    this.runs[idx] = {
      ...prev,
      status,
      finishedAt: new Date().toISOString(),
      elapsedSec: result.elapsedSec,
      sessionId: result.sessionId,
      route: result.route,
      commandsTotal: result.commandsTotal,
      usage: result.usage,
      outputPreview: result.output ? clipPreview(result.output, secrets) : undefined,
      errorType: result.errorType,
      hint: result.hint ? clipPreview(result.hint, secrets) : undefined,
    }
  }

  failRun(runId: string, message: string): void {
    this.cancelHooks.delete(runId)
    const idx = this.runs.findIndex((r) => r.runId === runId)
    if (idx === -1) return
    const prev = this.runs[idx]!
    const secrets = collectSecrets(this.effectiveConfig)
    this.runs[idx] = {
      ...prev,
      status: 'failed',
      finishedAt: new Date().toISOString(),
      errorType: 'execution_error',
      hint: clipPreview(message, secrets),
    }
  }

  async cancelRun(runId: string): Promise<boolean> {
    const hook = this.cancelHooks.get(runId)
    if (!hook) return false
    await hook()
    return true
  }

  clearFinishedRuns(): number {
    let removed = 0
    for (let i = this.runs.length - 1; i >= 0; i -= 1) {
      if (this.runs[i]?.status !== 'running') {
        this.runs.splice(i, 1)
        removed += 1
      }
    }
    return removed
  }

  listRuns(): readonly TrackedRunRecord[] {
    return this.runs.map((r) => ({ ...r }))
  }

  /**
   * 生成供前端插件页面展示的安全配置快照（严格排除环境变量和密钥）。
   */
  toPublicSettingsView(): Record<string, unknown> {
    const cfg = this.effectiveConfig
    const primary = cfg.providers[cfg.slots.primary]
    return {
      providerName: cfg.providerName,
      toolPrefix: cfg.toolPrefix,
      enableSubagentProvider: cfg.enableSubagentProvider,
      enableTools: cfg.enableTools,
      injectSystemPrompt: cfg.injectSystemPrompt,
      defaultSandbox: cfg.defaultSandbox,
      defaultReviewSandbox: cfg.defaultReviewSandbox,
      isolationMode: cfg.isolationMode,
      defaultEphemeral: cfg.defaultEphemeral,
      defaultStructuredOutput: cfg.defaultStructuredOutput,
      includeCompletionGuidelines: cfg.includeCompletionGuidelines,
      neutralizeFraming: cfg.neutralizeFraming,
      defaultNetworkAccess: cfg.defaultNetworkAccess,
      defaultWebSearch: cfg.defaultWebSearch,
      workMode: cfg.workMode,
      hybridStrategy: cfg.hybridStrategy,
      hasSecondarySlot: Boolean(cfg.slots.secondary),
      model: primary?.defaultModel ?? '',
      seniorEffort: primary?.defaultSeniorEffort ?? 'high',
      juniorEffort: primary?.defaultJuniorEffort ?? 'medium',
      firstEventTimeoutSec: cfg.firstEventTimeoutSec,
      idleTimeoutSec: cfg.idleTimeoutSec,
      reviewTimeoutSec: cfg.reviewTimeoutSec,
      maxTotalTimeoutSec: cfg.maxTotalTimeoutSec,
      settingsPath: this.settingsFilePath,
    }
  }
}
