export type TaskType = 'engineering' | 'general'
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type WebSearchMode = 'disabled' | 'cached' | 'live'
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra'
export type DispatchTier = 'auto' | 'senior' | 'junior'
export type ResolvedTier = 'senior' | 'junior'
export type WorkMode = 'primary_only' | 'hybrid' | 'secondary_only' | 'load_balance'
export type LoadBalanceStrategy = 'least_busy' | 'round_robin'
export type StreamProtocol = 'codex' | 'agy'
export type HybridStrategy = 'quality_first' | 'balanced' | 'economy_first'
export type ReviewMode = 'uncommitted' | 'base' | 'commit'
export type ProviderKind = 'builtin_openai' | 'custom_responses' | 'builtin_agy'
export type ModelSource = 'cli' | 'cli_bundled' | 'catalog_file' | 'http_api' | 'config' | 'none'
export type TimeoutReason = 'first_event' | 'idle' | 'total'
export type ErrorType =
  | 'timeout'
  | 'quota_exhausted'
  | 'auth_error'
  | 'model_permission_error'
  | 'repo_or_trust_error'
  | 'cancelled'
  | 'execution_error'

export interface FailoverAttempt {
  readonly provider: string
  readonly errorType?: ErrorType
  readonly hint?: string
}

export interface FailoverSummary {
  readonly attemptedProviders: readonly string[]
  readonly failedAttempts: readonly FailoverAttempt[]
}

export interface ProviderHealthSnapshot {
  readonly inFlight: number
  readonly consecutiveFailures: number
  readonly cooldownUntilMs: number
  readonly cooldownRemainingSec: number
  readonly totalSuccess: number
  readonly totalFailures: number
  readonly totalFailovers: number
  readonly lastErrorType?: ErrorType
  readonly lastErrorHint?: string
  readonly lastErrorAt?: string
}

export interface ProviderModelEntry {
  readonly id: string
  readonly label?: string
  readonly tier?: ResolvedTier
  readonly contextWindow?: number
}

export interface DiscoveredModelEntry {
  readonly id: string
  readonly label?: string
  readonly description?: string
  readonly defaultEffort?: EffortLevel
  readonly supportedEfforts?: readonly EffortLevel[]
  readonly contextWindow?: number
  readonly hidden?: boolean
  readonly priority?: number
  readonly source: Exclude<ModelSource, 'none'>
}

export interface ProviderModelsResult {
  readonly provider: string
  readonly kind: ProviderKind
  readonly label: string
  readonly ok: boolean
  readonly source: ModelSource
  readonly cached: boolean
  readonly fetchedAt: string
  readonly models: readonly DiscoveredModelEntry[]
  readonly error?: string
}

export interface ModelsDiscoveryOptions {
  readonly provider?: string
  readonly refresh?: boolean
  readonly includeHidden?: boolean
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

export interface ModelsDiscoveryResponse {
  readonly ok: boolean
  readonly fetchedAt: string
  readonly providers: readonly ProviderModelsResult[]
}

export interface ProviderConfig {
  readonly id: string
  readonly kind: ProviderKind
  readonly providerId: string
  readonly label?: string
  readonly baseUrl?: string
  readonly wireApi?: string
  readonly envKey?: string
  readonly requiresOpenaiAuth?: boolean
  readonly supportsWebsockets?: boolean
  readonly modelCatalogFile?: string
  readonly noProxyHosts?: readonly string[]
  readonly defaultModel?: string
  readonly defaultSeniorModel?: string
  readonly defaultSeniorEffort?: EffortLevel
  readonly defaultJuniorModel?: string
  readonly defaultJuniorEffort?: EffortLevel
  readonly supportedEfforts?: readonly EffortLevel[]
  readonly effortMap?: Readonly<Partial<Record<EffortLevel, EffortLevel>>>
  readonly supportsVerbosity?: boolean
  readonly supportsWebSearch?: boolean
  readonly supportsOutputSchema?: boolean
  readonly reasoningSummary?: string
  readonly verbosity?: string
  readonly models?: readonly ProviderModelEntry[]
}

export interface SlotMapping {
  readonly primary: string
  readonly secondary?: string
}

export interface DshSubconConfig {
  /** 注册到 ctx.subagents 的 Provider 名称，默认 codex-subcon */
  readonly providerName?: string
  /** 是否注册原生 SubagentProvider，默认 true */
  readonly enableSubagentProvider?: boolean
  /** 是否注册增强外包工具集（codex_subcontract 等），默认 true */
  readonly enableTools?: boolean
  /** 是否向 ctx.systemPrompt 注入外包编排指引，默认 true */
  readonly injectSystemPrompt?: boolean
  /** 工具名称前缀，默认 codex_subcontract */
  readonly toolPrefix?: string
  /** 显式指定 codex 可执行文件路径 */
  readonly codexBin?: string
  readonly agyBin?: string
  readonly agyModel?: string
  /** 零侵入隔离模式：默认开启 --ignore-user-config，不加载用户 config.toml */
  readonly isolationMode?: boolean
  /** 默认是否开启 --ephemeral，避免写入本地 Codex 历史会话，默认 false */
  readonly defaultEphemeral?: boolean
  /** 默认是否要求 Codex 返回结构化 JSON 报告，默认 false（按干净常规请求返回自然文本） */
  readonly defaultStructuredOutput?: boolean
  /** 默认执行沙箱级别，默认 danger-full-access */
  readonly defaultSandbox?: SandboxMode
  /** 代码评审默认沙箱级别，默认 read-only */
  readonly defaultReviewSandbox?: SandboxMode
  /** 是否默认允许网络访问，默认 true */
  readonly defaultNetworkAccess?: boolean
  /** Codex 原生联网搜索模式，默认 live */
  readonly defaultWebSearch?: WebSearchMode
  /** shell 环境变量继承策略（如 all / core），留空不传 */
  readonly shellEnvironmentInherit?: string
  /** 额外需要从 Codex 子 shell 中排除并全链路脱敏的环境变量名 */
  readonly isolatedEnvKeys?: readonly string[]
  /** 透传给 Codex 子进程的附加环境变量 */
  readonly env?: Readonly<Record<string, string>>
  /** 首条结构化 JSONL 事件等待超时秒数（0 表示禁用），默认 150 */
  readonly firstEventTimeoutSec?: number
  /** 活动续期空闲超时秒数（0 表示禁用），默认 900 */
  readonly idleTimeoutSec?: number
  /** 代码审查空闲超时秒数，默认 600 */
  readonly reviewTimeoutSec?: number
  /** 单次执行总时长硬上限秒数（0 表示不设总时长上限），默认 0 */
  readonly maxTotalTimeoutSec?: number
  /** 终止子进程树时 SIGTERM 到 SIGKILL 的宽限毫秒数，默认 1500 */
  readonly disposeGraceMs?: number
  /** 槽位工作模式，默认 load_balance */
  readonly workMode?: WorkMode
  readonly loadBalanceStrategy?: LoadBalanceStrategy
  readonly loadBalanceProviders?: readonly string[]
  readonly failoverEnabled?: boolean
  readonly failoverCooldownSec?: number
  /** 双模分工策略，默认 balanced */
  readonly hybridStrategy?: HybridStrategy
  /** 主/副槽映射，默认 { primary: 'openai', secondary: 'agy' } */
  readonly slots?: Partial<SlotMapping>
  /** 可插拔 Provider 注册表（可覆写 openai 或扩展自定义 Responses API 副槽） */
  readonly providers?: Readonly<Record<string, Partial<ProviderConfig>>>
  /** 快捷覆写主槽默认模型 */
  readonly model?: string
  /** 快捷覆写主槽默认推理强度 */
  readonly effort?: EffortLevel
  /** 快捷覆写重活模型 */
  readonly seniorModel?: string
  /** 快捷覆写重活推理强度 */
  readonly seniorEffort?: EffortLevel
  /** 快捷覆写轻活模型 */
  readonly juniorModel?: string
  /** 快捷覆写轻活推理强度 */
  readonly juniorEffort?: EffortLevel
  /** 是否在常规请求包装中附带极简工程完成准则，默认 true */
  readonly includeCompletionGuidelines?: boolean
  /** 是否把"逆向 / 安全评估"语境改写为常规工程表述后再派单，默认 true */
  readonly neutralizeFraming?: boolean
  /** 额外追加到 systemPrompt SOP 的自定义规则 */
  readonly extraSystemPrompt?: string
}

export interface ResolvedPluginConfig {
  readonly providerName: string
  readonly enableSubagentProvider: boolean
  readonly enableTools: boolean
  readonly injectSystemPrompt: boolean
  readonly toolPrefix: string
  readonly codexBin?: string
  readonly agyBin?: string
  readonly agyModel?: string
  readonly isolationMode: boolean
  readonly defaultEphemeral: boolean
  readonly defaultStructuredOutput: boolean
  readonly defaultSandbox: SandboxMode
  readonly defaultReviewSandbox: SandboxMode
  readonly defaultNetworkAccess: boolean
  readonly defaultWebSearch: WebSearchMode
  readonly shellEnvironmentInherit: string
  readonly isolatedEnvKeys: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly firstEventTimeoutSec: number
  readonly idleTimeoutSec: number
  readonly reviewTimeoutSec: number
  readonly maxTotalTimeoutSec: number
  readonly disposeGraceMs: number
  readonly workMode: WorkMode
  readonly loadBalanceStrategy: LoadBalanceStrategy
  readonly loadBalanceProviders: readonly string[]
  readonly failoverEnabled: boolean
  readonly failoverCooldownSec: number
  readonly hybridStrategy: HybridStrategy
  readonly slots: SlotMapping
  readonly providers: Readonly<Record<string, ProviderConfig>>
  readonly includeCompletionGuidelines: boolean
  readonly neutralizeFraming: boolean
  readonly extraSystemPrompt: string
}

export interface RouteRequestOverrides {
  readonly provider?: string
  readonly tier?: DispatchTier
  readonly model?: string
  readonly effort?: EffortLevel
  readonly taskType?: TaskType
  readonly isReview?: boolean
}

export interface ResolvedRoute {
  readonly slot: 'primary' | 'secondary' | 'explicit'
  readonly providerKey: string
  readonly provider: ProviderConfig
  readonly tier: ResolvedTier
  readonly model?: string
  readonly effort?: EffortLevel
  readonly requestedEffort?: EffortLevel
}

export type RunProgressStage = 'starting' | 'thinking' | 'running_command' | 'editing' | 'responding' | 'tool_call' | 'finishing'
export type RunActivityKind = 'lifecycle' | 'command' | 'file' | 'message' | 'tool' | 'error'
export type RunProgressStepStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'cancelled'

export interface RunProgressStep {
  readonly text: string
  readonly status: RunProgressStepStatus
}

export interface RunActivityEntry {
  readonly at: string
  readonly stage: RunProgressStage
  readonly kind: RunActivityKind
  readonly summary: string
}

export interface RunProgressUpdate {
  stage: RunProgressStage
  route?: CodexExecutionResult['route']
  phaseText: string
  eventCount: number
  commandsTotal: number
  activeCommand?: string | null
  latestMessage?: string | null
  sessionId?: string | null
  usage?: UsageSummary | null
  steps?: readonly RunProgressStep[]
  activity?: RunActivityEntry
}

export interface SubcontractRequest {
  readonly task: string
  readonly cwd: string
  readonly taskType?: TaskType
  readonly context?: string
  readonly filesHint?: readonly string[]
  readonly acceptanceCriteria?: readonly string[]
  readonly verificationCommands?: readonly string[]
  readonly images?: readonly string[]
  readonly sandbox?: SandboxMode
  readonly worktree?: boolean
  readonly networkAccess?: boolean
  readonly webSearch?: WebSearchMode
  readonly persistSession?: boolean
  readonly structuredOutput?: boolean
  readonly outputSchema?: Readonly<Record<string, unknown>>
  readonly useUserConfig?: boolean
  readonly tier?: DispatchTier
  readonly provider?: string
  readonly model?: string
  readonly effort?: EffortLevel
  readonly timeoutSec?: number
  readonly firstEventTimeoutSec?: number
  readonly maxTotalTimeoutSec?: number
  readonly dryRun?: boolean
  readonly signal?: AbortSignal
  readonly onProgress?: (update: RunProgressUpdate) => void
}

export interface ResumeRequest {
  readonly sessionId: string
  readonly feedback: string
  readonly cwd: string
  readonly taskType?: TaskType
  readonly filesHint?: readonly string[]
  readonly verificationCommands?: readonly string[]
  readonly images?: readonly string[]
  readonly sandbox?: SandboxMode
  readonly networkAccess?: boolean
  readonly webSearch?: WebSearchMode
  readonly structuredOutput?: boolean
  readonly useUserConfig?: boolean
  readonly tier?: DispatchTier
  readonly provider?: string
  readonly model?: string
  readonly effort?: EffortLevel
  readonly timeoutSec?: number
  readonly firstEventTimeoutSec?: number
  readonly maxTotalTimeoutSec?: number
  readonly dryRun?: boolean
  readonly signal?: AbortSignal
  readonly onProgress?: (update: RunProgressUpdate) => void
}

export interface ReviewRequest {
  readonly cwd: string
  readonly mode?: ReviewMode
  readonly target?: string
  readonly focus?: string
  readonly sandbox?: SandboxMode
  readonly networkAccess?: boolean
  readonly webSearch?: WebSearchMode
  readonly structuredOutput?: boolean
  readonly useUserConfig?: boolean
  readonly tier?: DispatchTier
  readonly provider?: string
  readonly model?: string
  readonly effort?: EffortLevel
  readonly timeoutSec?: number
  readonly firstEventTimeoutSec?: number
  readonly maxTotalTimeoutSec?: number
  readonly dryRun?: boolean
  readonly signal?: AbortSignal
  readonly onProgress?: (update: RunProgressUpdate) => void
}

export interface UsageSummary {
  readonly input_tokens?: number
  readonly cached_input_tokens?: number
  readonly output_tokens?: number
  readonly reasoning_output_tokens?: number
  readonly [key: string]: unknown
}

export interface CodexDryRunResult {
  readonly ok: true
  readonly dryRun: true
  readonly operation: 'subcontract' | 'resume' | 'review'
  readonly cwd: string
  readonly argv: readonly string[]
  readonly prompt: string | null
  readonly route: {
    readonly slot: ResolvedRoute['slot']
    readonly provider: string
    readonly tier: ResolvedTier
    readonly model: string | null
    readonly effort: EffortLevel | null
  }
  readonly sandbox: SandboxMode
  readonly isolated: boolean
  readonly ephemeral: boolean
  readonly structuredOutput: boolean
}

export interface CodexExecutionResult {
  readonly ok: boolean
  readonly dryRun?: false
  readonly operation: 'subcontract' | 'resume' | 'review'
  readonly cwd: string
  readonly exitCode: number
  readonly elapsedSec: number
  readonly sessionId: string | null
  readonly output: string
  readonly structured?: Readonly<Record<string, unknown>>
  readonly schemaWarning?: string
  readonly usage: UsageSummary | null
  readonly eventCount: number
  readonly commandsTotal: number
  readonly route: {
    readonly slot: ResolvedRoute['slot']
    readonly provider: string
    readonly tier: ResolvedTier
    readonly model: string | null
    readonly effort: EffortLevel | null
  }
  readonly sandbox: SandboxMode
  readonly isolated: boolean
  readonly ephemeral: boolean
  readonly errorType?: ErrorType
  readonly timeoutReason?: TimeoutReason
  readonly idleSec?: number
  readonly fallbackRecommended?: boolean
  readonly hint?: string
  readonly eventErrors?: readonly string[]
  readonly stderrTail?: string
  readonly failover?: FailoverSummary
}

export type CodexRunResponse = CodexDryRunResult | CodexExecutionResult

export interface CodexHealthResult {
  readonly ok: boolean
  readonly codexFound: boolean
  readonly codexPath: string | null
  readonly codexVersion: string | null
  readonly agyFound: boolean
  readonly agyPath: string | null
  readonly agyVersion: string | null
  readonly bypassedCmdWrapper: boolean
  readonly workMode: WorkMode
  readonly loadBalanceStrategy: LoadBalanceStrategy
  readonly loadBalanceProviders: readonly string[]
  readonly failoverEnabled: boolean
  readonly failoverCooldownSec: number
  readonly hybridStrategy: HybridStrategy
  readonly isolationMode: boolean
  readonly defaultEphemeral: boolean
  readonly defaultSandbox: SandboxMode
  readonly providers: readonly {
    readonly key: string
    readonly kind: ProviderKind
    readonly ready: boolean
    readonly envKey?: string
    readonly envConfigured?: boolean
    readonly defaultModel?: string
    readonly binaryPath?: string | null
    readonly version?: string | null
    readonly inFlight?: number
    readonly cooldownRemainingSec?: number
    readonly consecutiveFailures?: number
    readonly totalSuccess?: number
    readonly totalFailures?: number
    readonly lastErrorType?: ErrorType
  }[]
  readonly hint: string
}

// ---------------------------------------------------------------------------
// DeepSeek Harness (dsh) 最小宿主兼容接口，避免强绑定特定版本 peer 包导致加载失败
// ---------------------------------------------------------------------------

export interface TextContentBlock {
  readonly type: 'text'
  readonly text: string
}

export interface OtherContentBlock {
  readonly type: string
  readonly [key: string]: unknown
}

export type ContentBlock = TextContentBlock | OtherContentBlock

export type SubagentStopReason = 'completed' | 'aborted' | 'error' | 'max-tokens' | 'refusal'

export interface SubagentCapabilities {
  readonly agentOptions?: boolean
  readonly agentPreset?: boolean
  readonly outputSchema?: boolean
  readonly depthLimit?: boolean
}

export interface ResolvedSubagentStartRequest {
  readonly prompt: string | readonly ContentBlock[]
  readonly cwd: string
  readonly signal?: AbortSignal
  readonly outputSchema?: Readonly<Record<string, unknown>>
  readonly label?: string
  readonly parent?: unknown
  readonly [key: string]: unknown
}

export interface SubagentResult {
  readonly output: readonly TextContentBlock[]
  readonly structured?: unknown
  readonly diagnostic?: string
  readonly stopReason: SubagentStopReason
}

export interface SubagentRun {
  readonly id: string
  readonly result: Promise<SubagentResult>
  dispose(): Promise<void>
}

export interface SubagentProvider {
  readonly name: string
  readonly capabilities: SubagentCapabilities
  readonly inheritsParentContext: boolean
  start(request: ResolvedSubagentStartRequest): Promise<SubagentRun> | SubagentRun
}

export interface DshSubagentService {
  registerProvider?(provider: SubagentProvider): (() => void) | void
  provider?(name: string, provider: Omit<SubagentProvider, 'name'> & { readonly name?: string }): (() => void) | void
}

export interface ToolParameterSchema {
  readonly type: 'string' | 'number' | 'boolean' | 'array' | 'object'
  readonly required?: boolean
  readonly description?: string
  readonly enum?: readonly (string | number | boolean)[]
  readonly items?: ToolParameterSchema
  readonly properties?: Readonly<Record<string, ToolParameterSchema>>
  readonly additionalProperties?: boolean
}

export interface DshToolRunContext {
  readonly callId?: string
  readonly sessionId?: string
  readonly signal?: AbortSignal
  readonly agent?: unknown
  readonly cwd?: string
  readonly [key: string]: unknown
}

export interface DshToolDefinition<TArgs = Record<string, unknown>, TOutput = unknown> {
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, ToolParameterSchema>>
  readonly inputSchema?: Readonly<Record<string, unknown>>
  readonly output: {
    readonly schema: Readonly<Record<string, unknown>>
    render(args: TArgs, value: TOutput): readonly TextContentBlock[]
  }
  execute(args: TArgs, exec?: DshToolRunContext): Promise<TOutput>
}

export interface DshToolsService {
  register<TArgs, TOutput>(tool: DshToolDefinition<TArgs, TOutput>): (() => void) | void
}

export interface DshSystemPromptSection {
  readonly name: string
  readonly order?: number
  readonly text: string
  readonly retirement?: string
}

export interface DshSystemPromptService {
  section(section: DshSystemPromptSection): (() => void) | void
  getSectionOrder?(name: string): number | undefined
}

export interface DshWorkingDirectoryService {
  ensure?(agent: unknown, signal?: AbortSignal): Promise<string> | string
  get?(agent?: unknown): Promise<string | undefined> | string | undefined
}

export interface CordisDisposable {
  dispose(): Promise<void> | void
}

export type CordisCleanup = (() => Promise<void> | void) | CordisDisposable | void

export interface StandardSchemaIssue {
  readonly message: string
}

export type StandardSchemaResult<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: readonly StandardSchemaIssue[] }

export interface StandardSchemaV1<Output> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly validate: (value: unknown) => StandardSchemaResult<Output>
  }
}

export interface DshWebServerRoute {
  readonly kind: 'exact' | 'prefix'
  readonly path: string
  readonly handler: (req: any, res: any) => Promise<void> | void
}

export interface DshWebServerService {
  register(route: DshWebServerRoute): CordisCleanup
}

export interface DshContext {
  readonly subagents?: DshSubagentService
  readonly tools?: DshToolsService
  readonly systemPrompt?: DshSystemPromptService
  readonly workingDirectory?: DshWorkingDirectoryService
  readonly webServer?: DshWebServerService
  get?<K extends keyof DshContext>(key: K): DshContext[K]
  inject?(deps: readonly string[], callback: (childCtx: DshContext) => void): CordisCleanup
  effect?(callback: () => CordisCleanup): CordisCleanup
  on?(event: string, listener: (...args: unknown[]) => void): () => void
}
