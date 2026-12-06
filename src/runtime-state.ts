import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SubconLoadBalancer } from './balancer.ts'
import { getProviderDisplayName, resolvePluginConfig } from './config.ts'
import { boundedProgressUsage } from './jsonl.ts'
import { ModelCatalogCache } from './models.ts'
import { collectProgressSecrets, redactRawText } from './redaction.ts'
import type {
  CodexExecutionResult,
  DshSubconConfig,
  EffortLevel,
  ErrorType,
  FailoverSummary,
  HybridStrategy,
  LoadBalanceStrategy,
  ModelsDiscoveryOptions,
  ModelsDiscoveryResponse,
  ResolvedPluginConfig,
  RunActivityEntry,
  RunProgressStage,
  RunProgressStep,
  RunProgressStepStatus,
  RunProgressUpdate,
  SandboxMode,
  UsageSummary,
  WebSearchMode,
  WorkMode,
} from './types.ts'

const MAX_TRACKED_RUNS = 30
const MAX_RECENT_ACTIVITIES = 12
const MAX_TRACKED_STEPS = 20
const PROGRESS_NOTIFY_INTERVAL_MS = 200
const PREVIEW_LIMIT = 400
const VALID_STEP_STATUSES = new Set<RunProgressStepStatus>(['pending', 'in_progress', 'completed', 'failed', 'cancelled'])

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
  readonly loadBalanceStrategy?: LoadBalanceStrategy
  readonly failoverEnabled?: boolean
  readonly failoverCooldownSec?: number
  readonly hybridStrategy?: HybridStrategy
  readonly model?: string
  readonly agyModel?: string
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
  readonly callId?: string
  readonly dshSessionId?: string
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
  readonly stage?: RunProgressStage
  readonly phaseText?: string
  readonly lastEventAt?: string
  readonly eventCount?: number
  readonly commandsTotal?: number
  readonly activeCommand?: string | null
  readonly latestMessage?: string | null
  readonly steps?: readonly RunProgressStep[]
  readonly recentActivities?: readonly RunActivityEntry[]
  readonly canCancel?: boolean
  readonly usage?: UsageSummary | null
  readonly outputPreview?: string
  readonly errorType?: ErrorType
  readonly hint?: string
  readonly failover?: FailoverSummary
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
  'loadBalanceStrategy',
  'failoverEnabled',
  'failoverCooldownSec',
  'hybridStrategy',
  'model',
  'agyModel',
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

export function extractDshSessionId(source: unknown): string | undefined {
  if (!source || typeof source !== 'object') return undefined
  const obj = source as Record<string, unknown>
  const session = obj.session && typeof obj.session === 'object' ? (obj.session as Record<string, unknown>) : undefined
  const header = session?.header && typeof session.header === 'object' ? (session.header as Record<string, unknown>) : undefined
  for (const candidate of [session?.id, header?.id, obj.sessionId, obj.id]) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim()
    }
  }
  return undefined
}

function sanitizeOverrides(raw: unknown): UiRuntimeOverrides {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {}
  }
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!ALLOWED_OVERRIDE_KEYS.has(key as keyof UiRuntimeOverrides)) continue
    if (val === undefined || val === null) continue
    if (key === 'model' || key === 'agyModel') {
      if (typeof val === 'string' && val.trim()) {
        out[key] = val.trim()
      }
      continue
    }
    out[key] = val
  }
  return out as UiRuntimeOverrides
}

function clipPreview(text: string, secrets: readonly string[], limit = PREVIEW_LIMIT): string {
  const safe = redactRawText(text.trim(), secrets)
  return safe.length <= limit ? safe : `${safe.slice(0, limit - 1)}…`
}

function clipRoute(route: CodexExecutionResult['route'], secrets: readonly string[]): CodexExecutionResult['route'] {
  return {
    slot: route.slot,
    tier: route.tier,
    effort: route.effort,
    provider: clipPreview(route.provider, secrets, 160),
    model: route.model === null ? null : clipPreview(route.model, secrets, 160),
  }
}

function clipFailover(failover: FailoverSummary | undefined, secrets: readonly string[]): FailoverSummary | undefined {
  if (!failover || failover.failedAttempts.length === 0) return undefined
  return {
    attemptedProviders: failover.attemptedProviders.map((provider) => clipPreview(provider, secrets, 160)),
    failedAttempts: failover.failedAttempts.map((attempt) => ({
      provider: clipPreview(attempt.provider, secrets, 160),
      ...(attempt.errorType ? { errorType: attempt.errorType } : {}),
      ...(attempt.hint ? { hint: clipPreview(attempt.hint, secrets, 240) } : {}),
    })),
  }
}

function resolveBackendLabel(
  route: CodexExecutionResult['route'] | undefined,
  config: ResolvedPluginConfig,
  secrets: readonly string[],
): string {
  const key = route?.provider?.trim()
  if (!key) return 'Codex'
  const provider = config.providers[key]
  if (provider) return clipPreview(getProviderDisplayName(provider), secrets, 60)
  if (key.toLowerCase() === 'agy') return 'AGY'
  if (key.toLowerCase() === 'openai') return 'Codex'
  return clipPreview(key, secrets, 60)
}

function elapsedSince(startedAt: string, now: number): number {
  return Math.max(0, Math.round((now - Date.parse(startedAt)) / 10) / 100)
}

function appendActivity(run: TrackedRunRecord, activity: RunActivityEntry): readonly RunActivityEntry[] {
  return [...(run.recentActivities ?? []), activity].slice(-MAX_RECENT_ACTIVITIES)
}

function sanitizeSteps(
  steps: readonly RunProgressStep[] | undefined,
  secrets: readonly string[],
): readonly RunProgressStep[] | undefined {
  if (!Array.isArray(steps)) return undefined
  const out: RunProgressStep[] = []
  for (const step of steps) {
    if (out.length >= MAX_TRACKED_STEPS) break
    if (!step || typeof step.text !== 'string') continue
    const text = clipPreview(step.text, secrets, 160)
    if (!text) continue
    const status: RunProgressStepStatus = VALID_STEP_STATUSES.has(step.status) ? step.status : 'pending'
    out.push({ text, status })
  }
  return out
}

function stepsEqual(
  a: readonly RunProgressStep[] | undefined,
  b: readonly RunProgressStep[] | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]?.text !== b[i]?.text || a[i]?.status !== b[i]?.status) return false
  }
  return true
}

type RunListener = (runs: readonly TrackedRunRecord[]) => void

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
  private readonly balancer = new SubconLoadBalancer()
  private readonly modelCatalog = new ModelCatalogCache()
  private readonly runs: TrackedRunRecord[] = []
  private readonly cancelHooks = new Map<string, () => Promise<void>>()
  private readonly pendingCancellations = new Map<string, Promise<void>>()
  private readonly runListeners = new Set<RunListener>()
  private notifyTimer: ReturnType<typeof setTimeout> | undefined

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

  listModels(
    options?: ModelsDiscoveryOptions,
    env?: Readonly<Record<string, string | undefined>>,
  ): Promise<ModelsDiscoveryResponse> {
    return this.modelCatalog.listModels(this.effectiveConfig, env, options)
  }

  getOverrides(): UiRuntimeOverrides {
    return { ...this.overrides }
  }

  getSettingsPath(): string | null {
    return this.settingsFilePath
  }

  getBalancer(): SubconLoadBalancer {
    return this.balancer
  }

  resetBalancerHealth(providerKey?: string): void {
    this.balancer.resetHealth(providerKey)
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
      if (val === null || val === undefined || ((key === 'model' || key === 'agyModel') && typeof val === 'string' && !val.trim())) {
        delete next[key]
      } else {
        next[key] = (key === 'model' || key === 'agyModel') && typeof val === 'string' ? val.trim() : val
      }
    }
    const sanitized = sanitizeOverrides(next)
    const validatedConfig = this.computeEffectiveConfig(sanitized)
    this.persistOverrides(sanitized)
    this.overrides = sanitized
    this.effectiveConfig = validatedConfig
    this.modelCatalog.clear()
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
    this.modelCatalog.clear()
    return {
      config: validatedConfig,
      overrides: {},
    }
  }

  beginRun(params: {
    readonly runId?: string
    readonly callId?: string
    readonly dshSessionId?: string
    readonly channel: TrackedRunChannel
    readonly operation: 'subcontract' | 'resume' | 'review'
    readonly taskPreview: string
    readonly cwd: string
    readonly route?: CodexExecutionResult['route']
    readonly cancel?: () => Promise<void>
  }): string {
    const secrets = collectProgressSecrets(this.effectiveConfig)
    const runId = params.runId && clipPreview(params.runId, secrets, 160) === params.runId
      ? params.runId
      : `run-${randomUUID().slice(0, 12)}`
    if (this.runs.some((run) => run.runId === runId) || this.pendingCancellations.has(runId)) {
      throw new Error('dsh-subcon: 运行记录 ID 已存在。')
    }
    const callId = typeof params.callId === 'string' && params.callId.trim()
      ? clipPreview(params.callId, secrets, 160)
      : undefined
    const dshSessionId = typeof params.dshSessionId === 'string' && params.dshSessionId.trim()
      ? clipPreview(params.dshSessionId, secrets, 160)
      : undefined
    const at = new Date().toISOString()
    const backendLabel = resolveBackendLabel(params.route, this.effectiveConfig, secrets)
    const record: TrackedRunRecord = {
      runId,
      ...(callId ? { callId } : {}),
      ...(dshSessionId ? { dshSessionId } : {}),
      channel: params.channel,
      operation: params.operation,
      status: 'running',
      taskPreview: clipPreview(params.taskPreview, secrets),
      cwd: clipPreview(params.cwd, secrets, 4096),
      route: params.route && clipRoute(params.route, secrets),
      startedAt: at,
      lastEventAt: at,
      stage: 'starting',
      phaseText: `已启动 ${backendLabel}，等待首条响应…`,
      eventCount: 0,
      commandsTotal: 0,
      activeCommand: null,
      latestMessage: null,
      recentActivities: [{ at, stage: 'starting', kind: 'lifecycle', summary: `已派发给 ${backendLabel}（${params.operation}）` }],
      canCancel: Boolean(params.cancel),
    }
    this.runs.unshift(record)
    this.trimFinishedRuns()
    if (params.cancel) {
      this.cancelHooks.set(runId, params.cancel)
    }
    this.notifyRuns()
    return runId
  }

  private trimFinishedRuns(): void {
    for (let i = this.runs.length - 1; i >= 0 && this.runs.length > MAX_TRACKED_RUNS; i -= 1) {
      if (this.runs[i]?.status !== 'running') this.runs.splice(i, 1)
    }
  }

  attachCancelHook(runId: string, cancel: () => Promise<void>): void {
    const idx = this.runs.findIndex((run) => run.runId === runId)
    const run = this.runs[idx]
    if (run?.status !== 'running') return
    this.cancelHooks.set(runId, cancel)
    if (!run.canCancel) {
      this.runs[idx] = { ...run, canCancel: true }
      this.notifyRuns()
    }
  }

  updateRunProgress(runId: string, update: RunProgressUpdate): void {
    const idx = this.runs.findIndex((run) => run.runId === runId)
    const prev = this.runs[idx]
    if (prev?.status !== 'running') return
    const secrets = collectProgressSecrets(this.effectiveConfig)
    const now = Date.now()
    const lastEventAt = new Date(now).toISOString()
    const activity = update.activity && {
      at: clipPreview(update.activity.at, secrets, 40),
      kind: update.activity.kind,
      stage: update.activity.stage,
      summary: clipPreview(update.activity.summary, secrets, 160),
    }
    const last = prev.recentActivities?.at(-1)
    const added = activity && (last?.stage !== activity.stage || last.kind !== activity.kind || last.summary !== activity.summary)
    const nextSteps = update.steps === undefined ? prev.steps : sanitizeSteps(update.steps, secrets)
    const stepsChanged = !stepsEqual(prev.steps, nextSteps)
    const nextRoute = update.route ? clipRoute(update.route, secrets) : prev.route
    const routeChanged = Boolean(update.route && nextRoute?.provider !== prev.route?.provider)
    this.runs[idx] = {
      ...prev,
      ...(nextRoute ? { route: nextRoute } : {}),
      stage: update.stage,
      phaseText: clipPreview(update.phaseText, secrets, 200),
      lastEventAt,
      elapsedSec: elapsedSince(prev.startedAt, now),
      eventCount: update.eventCount,
      commandsTotal: update.commandsTotal,
      activeCommand: typeof update.activeCommand === 'string' ? clipPreview(update.activeCommand, secrets, 160)
        : update.activeCommand === null ? null : prev.activeCommand,
      latestMessage: typeof update.latestMessage === 'string' ? clipPreview(update.latestMessage, secrets, 300)
        : update.latestMessage === null ? null : prev.latestMessage,
      sessionId: typeof update.sessionId === 'string' ? clipPreview(update.sessionId, secrets, 160)
        : update.sessionId === null ? null : prev.sessionId,
      usage: update.usage === undefined ? prev.usage : boundedProgressUsage(update.usage),
      steps: nextSteps,
      recentActivities: activity && added ? appendActivity(prev, activity) : prev.recentActivities,
    }
    this.notifyRuns(prev.stage !== update.stage || Boolean(added) || stepsChanged || routeChanged)
  }

  finishRun(runId: string, result: CodexExecutionResult): void {
    const idx = this.runs.findIndex((r) => r.runId === runId)
    const prev = this.runs[idx]
    if (prev?.status !== 'running') return
    const secrets = collectProgressSecrets(this.effectiveConfig)
    const status = result.ok
      ? 'completed'
      : result.errorType === 'cancelled'
        ? 'cancelled'
        : 'failed'
    this.completeRun(idx, prev, status, {
      elapsedSec: result.elapsedSec,
      sessionId: result.sessionId === null ? prev.sessionId ?? null : clipPreview(result.sessionId, secrets, 160),
      route: clipRoute(result.route, secrets),
      eventCount: Math.max(prev.eventCount ?? 0, result.eventCount),
      commandsTotal: Math.max(prev.commandsTotal ?? 0, result.commandsTotal),
      usage: boundedProgressUsage(result.usage) ?? prev.usage ?? null,
      outputPreview: result.output ? clipPreview(result.output, secrets) : undefined,
      errorType: result.errorType,
      hint: result.hint ? clipPreview(result.hint, secrets) : undefined,
      failover: clipFailover(result.failover, secrets),
    })
  }

  failRun(runId: string, message: string): void {
    const idx = this.runs.findIndex((r) => r.runId === runId)
    const prev = this.runs[idx]
    if (prev?.status !== 'running') return
    this.completeRun(idx, prev, 'failed', {
      errorType: 'execution_error',
      hint: clipPreview(message, collectProgressSecrets(this.effectiveConfig)),
    })
  }

  private completeRun(
    idx: number,
    prev: TrackedRunRecord,
    status: Exclude<TrackedRunStatus, 'running'>,
    fields: Partial<TrackedRunRecord>,
  ): void {
    const now = Date.now()
    const at = new Date(now).toISOString()
    const secrets = collectProgressSecrets(this.effectiveConfig)
    const backendLabel = resolveBackendLabel(fields.route ?? prev.route, this.effectiveConfig, secrets)
    const summary = status === 'completed'
      ? `${backendLabel} 执行完成`
      : status === 'cancelled'
        ? `${backendLabel} 执行已取消`
        : `${backendLabel} 执行失败`
    const finalSteps = prev.steps?.map((step) => {
      if (step.status !== 'in_progress') return step
      return {
        ...step,
        status: status === 'completed' ? 'completed' as const : status === 'cancelled' ? 'cancelled' as const : 'failed' as const,
      }
    })
    this.cancelHooks.delete(prev.runId)
    this.runs[idx] = {
      ...prev,
      elapsedSec: elapsedSince(prev.startedAt, now),
      ...fields,
      status,
      stage: 'finishing',
      phaseText: summary,
      finishedAt: at,
      lastEventAt: at,
      canCancel: false,
      activeCommand: null,
      ...(finalSteps ? { steps: finalSteps } : {}),
      recentActivities: appendActivity(prev, { at, stage: 'finishing', kind: status === 'failed' ? 'error' : 'lifecycle', summary }),
    }
    this.trimFinishedRuns()
    this.notifyRuns()
  }

  async cancelRun(runId: string): Promise<boolean> {
    const hook = this.cancelHooks.get(runId)
    if (!hook) return false
    const existing = this.pendingCancellations.get(runId)
    if (existing) {
      await existing
      return true
    }
    const pending = Promise.resolve().then(hook)
    this.pendingCancellations.set(runId, pending)
    try {
      await pending
      return true
    } finally {
      this.pendingCancellations.delete(runId)
    }
  }

  clearFinishedRuns(): number {
    let removed = 0
    for (let i = this.runs.length - 1; i >= 0; i -= 1) {
      if (this.runs[i]?.status !== 'running') {
        this.runs.splice(i, 1)
        removed += 1
      }
    }
    if (removed > 0) this.notifyRuns()
    return removed
  }

  listRuns(): readonly TrackedRunRecord[] {
    const now = Date.now()
    return this.runs.map((run) => ({
      ...run,
      elapsedSec: run.status === 'running' ? elapsedSince(run.startedAt, now) : run.elapsedSec,
      route: run.route && { ...run.route },
      usage: run.usage && { ...run.usage },
      failover: run.failover && {
        attemptedProviders: [...run.failover.attemptedProviders],
        failedAttempts: run.failover.failedAttempts.map((attempt) => ({ ...attempt })),
      },
      steps: run.steps?.map((step) => ({ ...step })),
      recentActivities: run.recentActivities?.map((activity) => ({ ...activity })),
    }))
  }

  subscribeRuns(listener: RunListener): () => void {
    this.runListeners.add(listener)
    return () => {
      this.runListeners.delete(listener)
      if (this.runListeners.size === 0) this.clearNotifyTimer()
    }
  }

  dispose(): void {
    this.modelCatalog.dispose()
    this.runListeners.clear()
    this.clearNotifyTimer()
  }

  private clearNotifyTimer(): void {
    clearTimeout(this.notifyTimer)
    this.notifyTimer = undefined
  }

  private notifyRuns(immediate = true): void {
    if (this.runListeners.size === 0) return
    if (!immediate) {
      if (!this.notifyTimer) {
        this.notifyTimer = setTimeout(() => this.notifyRuns(), PROGRESS_NOTIFY_INTERVAL_MS)
        this.notifyTimer.unref?.()
      }
      return
    }
    this.clearNotifyTimer()
    for (const listener of [...this.runListeners]) {
      if (!this.runListeners.has(listener)) continue
      try { listener(this.listRuns()) } catch {}
    }
  }

  /**
   * 生成供前端插件页面展示的安全配置快照（严格排除环境变量和密钥）。
   */
  toPublicSettingsView(): Record<string, unknown> {
    const cfg = this.effectiveConfig
    const primary = cfg.providers[cfg.slots.primary]
    const agy = cfg.providers.agy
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
      loadBalanceStrategy: cfg.loadBalanceStrategy,
      loadBalanceProviders: [...cfg.loadBalanceProviders],
      failoverEnabled: cfg.failoverEnabled,
      failoverCooldownSec: cfg.failoverCooldownSec,
      hybridStrategy: cfg.hybridStrategy,
      slots: { ...cfg.slots },
      hasSecondarySlot: Boolean(cfg.slots.secondary),
      model: primary?.defaultModel ?? '',
      agyModel: cfg.agyModel ?? agy?.defaultModel ?? '',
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
