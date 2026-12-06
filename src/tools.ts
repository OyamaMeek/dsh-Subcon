import { createRequire } from 'node:module'
import { discoverModels } from './models.ts'
import {
  checkCodexHealth,
  executeResume,
  executeReview,
  executeSubcontract,
  startResumeExecution,
  startReviewExecution,
  startSubcontractExecution,
} from './runner.ts'
import { extractDshSessionId, type SubconRuntimeState } from './runtime-state.ts'
import { disposeCordisHandle } from './subagent-provider.ts'
import type {
  CodexHealthResult,
  CodexRunResponse,
  CordisCleanup,
  DispatchTier,
  DshContext,
  DshToolDefinition,
  DshToolRunContext,
  EffortLevel,
  ModelsDiscoveryOptions,
  ModelsDiscoveryResponse,
  ResolvedPluginConfig,
  ReviewMode,
  SandboxMode,
  TaskType,
  TextContentBlock,
  ToolParameterSchema,
  WebSearchMode,
} from './types.ts'

export type HostDefineToolFn = <TArgs, TOutput>(
  def: DshToolDefinition<TArgs, TOutput>,
) => DshToolDefinition<TArgs, TOutput>

async function resolveHostDefineTool(): Promise<HostDefineToolFn | null> {
  const specifier = '@deepseek-ai/dsh-tools'
  try {
    const mod = (await import(specifier)) as { defineTool?: HostDefineToolFn }
    if (typeof mod.defineTool === 'function') {
      return mod.defineTool
    }
  } catch {
    // 尝试从当前工作目录或模块路径通过 createRequire 兜底解析宿主安装的 dsh-tools
  }
  try {
    const req = createRequire(import.meta.url)
    const mod = req(specifier) as { defineTool?: HostDefineToolFn }
    if (typeof mod.defineTool === 'function') {
      return mod.defineTool
    }
  } catch {
    // 离线单测或独立运行时环境未安装 @deepseek-ai/dsh-tools
  }
  return null
}

const hostDefineTool = await resolveHostDefineTool()

function compileParameterNode(node: ToolParameterSchema): Record<string, unknown> {
  const out: Record<string, unknown> = { type: node.type }
  if (node.description !== undefined) out.description = node.description
  if (node.enum !== undefined) out.enum = [...node.enum]
  if (node.type === 'array' && node.items) {
    out.items = compileParameterNode(node.items)
  }
  if (node.type === 'object') {
    const props: Record<string, unknown> = {}
    const req: string[] = []
    if (node.properties) {
      for (const [k, v] of Object.entries(node.properties)) {
        props[k] = compileParameterNode(v)
        if (v.required) req.push(k)
      }
    }
    out.properties = props
    if (req.length > 0) out.required = req
    out.additionalProperties = node.additionalProperties ?? false
  }
  return out
}

/**
 * 将 `defineTool` 风格参数声明编译为标准根 JSON Schema，确保在离线回退模式下同样交付合规的注册对象。
 */
export function compileParametersToJsonSchema(
  parameters: Readonly<Record<string, ToolParameterSchema>>,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const [key, spec] of Object.entries(parameters)) {
    properties[key] = compileParameterNode(spec)
    if (spec.required) {
      required.push(key)
    }
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
  }
}

function wrapTool<TArgs, TOutput>(
  def: DshToolDefinition<TArgs, TOutput>,
  customDefineTool?: HostDefineToolFn,
): DshToolDefinition<TArgs, TOutput> {
  const fn = customDefineTool ?? hostDefineTool
  if (fn) {
    return fn(def)
  }
  const compiledSchema = compileParametersToJsonSchema(def.parameters)
  return {
    ...def,
    // 与真实 @deepseek-ai/dsh-tools 的 defineTool 产出保持完全同形：根 JSON Schema 直接挂在 parameters 上
    parameters: compiledSchema as unknown as DshToolDefinition<TArgs, TOutput>['parameters'],
    inputSchema: compiledSchema,
  }
}

async function resolveToolCwd(
  explicitCwd: string | undefined,
  ctx: DshContext,
  exec?: DshToolRunContext,
): Promise<string> {
  if (explicitCwd && explicitCwd.trim()) {
    return explicitCwd.trim()
  }
  if (exec?.cwd && exec.cwd.trim()) {
    return exec.cwd.trim()
  }
  const wd = ctx.get?.('workingDirectory') ?? ctx.workingDirectory
  if (wd) {
    if (typeof wd.ensure === 'function' && exec?.agent !== undefined) {
      const ensured = await wd.ensure(exec.agent, exec.signal)
      if (ensured && ensured.trim()) return ensured.trim()
    }
    if (typeof wd.get === 'function') {
      const current = await wd.get(exec?.agent)
      if (current && current.trim()) return current.trim()
    }
  }
  return process.cwd()
}

export function renderCodexRunResponse(value: CodexRunResponse): readonly TextContentBlock[] {
  if (value.dryRun) {
    const lines = [
      `[dry-run] operation=${value.operation} provider=${value.route.provider} tier=${value.route.tier} model=${value.route.model ?? '(default)'} effort=${value.route.effort ?? '(default)'}`,
      `cwd: ${value.cwd}`,
      `sandbox: ${value.sandbox} | isolated: ${value.isolated} | ephemeral: ${value.ephemeral}`,
      `argv: ${value.argv.join(' ')}`,
    ]
    if (value.prompt) {
      lines.push('', '--- Packaged Request ---', value.prompt.trim())
    }
    return [{ type: 'text', text: lines.join('\n') }]
  }

  const headerParts = [
    `status=${value.ok ? 'ok' : `failed(${value.errorType ?? 'error'})`}`,
    `provider=${value.route.provider}`,
    `tier=${value.route.tier}`,
    `elapsed=${value.elapsedSec}s`,
  ]
  if (value.route.model) headerParts.push(`model=${value.route.model}`)
  if (value.failover && value.failover.failedAttempts.length > 0) {
    headerParts.push(`failover=${value.failover.attemptedProviders.join('->')}`)
  }
  if (value.sessionId && !value.ephemeral) headerParts.push(`sessionId=${value.sessionId}`)

  const tag = value.route.provider === 'agy' ? 'agy' : 'codex'
  const backendLabel = value.route.provider === 'agy' ? 'AGY' : 'Codex'
  const lines: string[] = [`[${tag}:${value.operation}] ${headerParts.join(' | ')}`]

  if (value.ok) {
    if (value.structured) {
      lines.push('', JSON.stringify(value.structured, null, 2))
    } else if (value.output.trim()) {
      lines.push('', value.output.trim())
    } else {
      lines.push('', `(${backendLabel} 已成功完成，未返回额外文本输出)`)
    }
    if (value.schemaWarning) {
      lines.push('', `注意: ${value.schemaWarning}`)
    }
  } else {
    if (value.hint) lines.push('', value.hint)
    if (value.fallbackRecommended) {
      lines.push('建议: 当前错误建议由主代理直接接管，不要循环重试。')
    }
    if (value.output.trim()) {
      lines.push('', '--- 已有输出 ---', value.output.trim())
    }
    if (value.stderrTail?.trim()) {
      lines.push('', '--- stderr ---', value.stderrTail.trim().slice(-800))
    }
  }

  return [{ type: 'text', text: lines.join('\n') }]
}

export function renderHealthResponse(value: CodexHealthResult): readonly TextContentBlock[] {
  const providerSummary = value.providers.map((p) => {
    const flags = [p.ready ? 'ready' : 'not-ready']
    if (p.inFlight && p.inFlight > 0) flags.push(`inFlight=${p.inFlight}`)
    if (p.cooldownRemainingSec && p.cooldownRemainingSec > 0) flags.push(`cooldown=${p.cooldownRemainingSec}s`)
    return `${p.key}(${flags.join(',')})`
  }).join(', ')
  const lines = [
    `[subcon:health] ok=${value.ok} | codex=${value.codexPath ?? 'not found'}(${value.codexVersion ?? 'unknown'}) | agy=${value.agyPath ?? 'not found'}(${value.agyVersion ?? 'unknown'})`,
    `workMode=${value.workMode} | lb=${value.loadBalanceStrategy} | failover=${value.failoverEnabled ? `on(${value.failoverCooldownSec}s)` : 'off'} | strategy=${value.hybridStrategy} | sandbox=${value.defaultSandbox}`,
    `providers: ${providerSummary}`,
    value.hint,
  ]
  return [{ type: 'text', text: lines.join('\n') }]
}

export function renderModelsResponse(value: ModelsDiscoveryResponse): readonly TextContentBlock[] {
  const lines = [`[subcon:models] ok=${value.ok} | fetchedAt=${value.fetchedAt}`]
  for (const provider of value.providers) {
    lines.push(`${provider.provider} (${provider.label}) | ok=${provider.ok} | source=${provider.source} | cached=${provider.cached}`)
    if (provider.error) lines.push(provider.error)
    for (const model of provider.models) {
      const details = [
        model.label,
        model.defaultEffort && `defaultEffort=${model.defaultEffort}`,
        model.supportedEfforts?.length && `supportedEfforts=${model.supportedEfforts.join(',')}`,
        model.contextWindow && `contextWindow=${model.contextWindow}`,
        model.hidden && 'hidden',
      ].filter(Boolean)
      lines.push(`- ${model.id}${details.length ? ` | ${details.join(' | ')}` : ''}`)
    }
  }
  return [{ type: 'text', text: lines.join('\n') }]
}

// DSH 0.2.x defineTool 要求 object 输出 schema 显式声明 additionalProperties
const OBJECT_RESULT_OUTPUT_SCHEMA: Readonly<Record<string, unknown>> = {
  type: 'object',
  additionalProperties: true,
}

interface SubcontractToolArgs {
  readonly task: string
  readonly cwd?: string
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
  readonly useUserConfig?: boolean
  readonly tier?: DispatchTier
  readonly provider?: string
  readonly model?: string
  readonly effort?: EffortLevel
  readonly timeoutSec?: number
  readonly firstEventTimeoutSec?: number
  readonly maxTotalTimeoutSec?: number
  readonly dryRun?: boolean
}

interface ResumeToolArgs {
  readonly sessionId: string
  readonly feedback: string
  readonly cwd?: string
  readonly taskType?: TaskType
  readonly filesHint?: readonly string[]
  readonly verificationCommands?: readonly string[]
  readonly sandbox?: SandboxMode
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
}

interface ReviewToolArgs {
  readonly cwd?: string
  readonly mode?: ReviewMode
  readonly target?: string
  readonly focus?: string
  readonly sandbox?: SandboxMode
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
}

export interface RegisterToolsOptions {
  readonly defineTool?: HostDefineToolFn
  readonly runtimeState?: SubconRuntimeState
}

export function createSubconTools(
  ctx: DshContext,
  configOrGetter: ResolvedPluginConfig | (() => ResolvedPluginConfig),
  options: RegisterToolsOptions = {},
): readonly DshToolDefinition<any, any>[] {
  const getConfig = typeof configOrGetter === 'function'
    ? configOrGetter
    : () => configOrGetter
  const runtimeState = options.runtimeState
  const prefix = getConfig().toolPrefix

  const subcontractTool = wrapTool<SubcontractToolArgs, CodexRunResponse>(
    {
      name: prefix,
      description:
        '【默认优先外包入口】除 1-2 行极小笔误微调或纯只读简单问答外，凡涉及功能开发、代码修改、重构、排错修复、单测补全、批量改动、脚本或文档编写，均应默认拆包优先调用本工具外包给本机 Codex / AGY（Antigravity CLI）执行（无需用户提醒）。默认启用 Codex 与 AGY 负载均衡及自动故障转移（任一后端限额/认证/超时/异常时自动切换到另一可用后端并进入冷却），也可通过 provider 显式指定 openai 或 agy。',
      parameters: {
        task: {
          type: 'string',
          required: true,
          description: '清晰、自包含的任务需求说明（目标、约束与具体要求）。',
        },
        cwd: {
          type: 'string',
          description: '工作目录路径；省略时自动使用当前会话工作目录。',
        },
        taskType: {
          type: 'string',
          enum: ['engineering', 'general'],
          description: '任务类型：engineering（默认，编码/排错/测试）或 general（文档/研究/报告）。',
        },
        context: {
          type: 'string',
          description: '可选的背景信息、架构约束或已确认的接口契约。',
        },
        filesHint: {
          type: 'array',
          description: '相关文件路径线索，减少 Codex 冷启动摸底耗时。',
          items: { type: 'string' },
        },
        acceptanceCriteria: {
          type: 'array',
          description: '验收标准清单，要求 Codex 逐项满足。',
          items: { type: 'string' },
        },
        verificationCommands: {
          type: 'array',
          description: '要求 Codex 完成后实际运行的构建、测试或校验命令。',
          items: { type: 'string' },
        },
        images: {
          type: 'array',
          description: '可选的本地图片绝对路径列表，随请求附带给 Codex 查看。',
          items: { type: 'string' },
        },
        sandbox: {
          type: 'string',
          enum: ['read-only', 'workspace-write', 'danger-full-access'],
          description: '执行沙箱模式，省略时使用插件默认配置。',
        },
        worktree: {
          type: 'boolean',
          description: '是否在独立 Git worktree 中运行（需同时显式开启 useUserConfig=true 与 persistSession=true）。',
        },
        useUserConfig: {
          type: 'boolean',
          description: '是否显式加载用户 ~/.codex/config.toml（默认 false，使用 --ignore-user-config 隔离）。',
        },
        networkAccess: {
          type: 'boolean',
          description: '是否允许联网访问，省略时沿用插件默认配置。',
        },
        webSearch: {
          type: 'string',
          enum: ['disabled', 'cached', 'live'],
          description: 'Codex 原生联网搜索模式。',
        },
        persistSession: {
          type: 'boolean',
          description: '是否保留 Codex 会话以便后续调用 resume 返工（默认沿用插件设置，默认为 true；设为 false 时附加 --ephemeral）。',
        },
        structuredOutput: {
          type: 'boolean',
          description: '是否要求 Codex 返回经 Schema 校验的结构化 JSON 报告（默认 false，按正常文本回复）。',
        },
        tier: {
          type: 'string',
          enum: ['auto', 'senior', 'junior'],
          description: '调度级别（senior 用于复杂攻坚，junior 用于常规实现/测试）。',
        },
        provider: {
          type: 'string',
          description: '可选，显式指定后端 Provider（auto 自动负载均衡与故障转移 / openai 指定 Codex / agy 指定 Antigravity CLI）。',
        },
        model: {
          type: 'string',
          description: '可选，覆盖本次使用的模型名。',
        },
        effort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
          description: '可选，覆盖本次推理强度。',
        },
        timeoutSec: {
          type: 'number',
          description: '活动续期空闲超时秒数（收到首条有效事件后生效，有输出自动续期）。',
        },
        firstEventTimeoutSec: {
          type: 'number',
          description: '首条有效结构化事件超时秒数（0 表示禁用）。',
        },
        maxTotalTimeoutSec: {
          type: 'number',
          description: '单次执行总时长硬上限秒数（0 表示不限）。',
        },
        dryRun: {
          type: 'boolean',
          description: '仅预览包装后的请求和命令行，不实际启动 Codex（零配额）。',
        },
      },
      output: {
        schema: OBJECT_RESULT_OUTPUT_SCHEMA,
        render: (_args, value) => renderCodexRunResponse(value),
      },
      async execute(args, exec) {
        const cwd = await resolveToolCwd(args.cwd, ctx, exec)
        const cfg = getConfig()
        const execOpts = runtimeState ? { balancer: runtimeState.getBalancer() } : undefined
        if (args.dryRun || !runtimeState) {
          return executeSubcontract({ ...args, cwd, signal: exec?.signal }, cfg, execOpts)
        }
        let runId: string | null = null
        const handle = startSubcontractExecution({
          ...args,
          cwd,
          signal: exec?.signal,
          onProgress: (update) => { if (runId) runtimeState.updateRunProgress(runId, update) },
        }, cfg, execOpts)
        runId = runtimeState.beginRun({
          callId: typeof exec?.callId === 'string' ? exec.callId : undefined,
          dshSessionId: extractDshSessionId(exec?.agent) ?? (typeof exec?.sessionId === 'string' ? exec.sessionId : undefined),
          channel: 'tool',
          operation: 'subcontract',
          taskPreview: args.task,
          cwd,
          route: handle.route,
          cancel: () => handle.cancel(),
        })
        try {
          const res = await handle.result
          runtimeState.finishRun(runId, res)
          return res
        } catch (err) {
          runtimeState.failRun(runId, err instanceof Error ? err.message : String(err))
          throw err
        }
      },
    },
    options.defineTool,
  )

  const resumeTool = wrapTool<ResumeToolArgs, CodexRunResponse>(
    {
      name: `${prefix}_resume`,
      description:
        '【外包返工续跑】基于上一次保留会话返回的 `sessionId`，自动归属原执行后端（Codex 或 AGY，不跨后端串流），将验收问题、补充修改意见或下一步任务包装为自然后续请求，让原会话在上下文中继续完成。',
      parameters: {
        sessionId: {
          type: 'string',
          required: true,
          description: '上一轮外包返回的 Codex UUID sessionId。',
        },
        feedback: {
          type: 'string',
          required: true,
          description: '具体的验收问题、补充要求或修改说明。',
        },
        cwd: {
          type: 'string',
          description: '工作目录路径；省略时自动使用当前会话工作目录。',
        },
        taskType: {
          type: 'string',
          enum: ['engineering', 'general'],
          description: '任务类型，默认 engineering。',
        },
        filesHint: {
          type: 'array',
          description: '本次返工重点涉及的文件列表。',
          items: { type: 'string' },
        },
        verificationCommands: {
          type: 'array',
          description: '返工后需要实际执行的验证命令。',
          items: { type: 'string' },
        },
        sandbox: {
          type: 'string',
          enum: ['read-only', 'workspace-write', 'danger-full-access'],
          description: '执行沙箱模式。',
        },
        structuredOutput: {
          type: 'boolean',
          description: '是否返回经 Schema 校验的结构化 JSON 报告。',
        },
        useUserConfig: {
          type: 'boolean',
          description: '是否显式加载用户 ~/.codex/config.toml。',
        },
        tier: {
          type: 'string',
          enum: ['auto', 'senior', 'junior'],
          description: '调度级别。',
        },
        provider: {
          type: 'string',
          description: '可选，显式指定 Provider 名称。',
        },
        model: {
          type: 'string',
          description: '可选，覆盖模型名。',
        },
        effort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
          description: '可选，覆盖推理强度。',
        },
        timeoutSec: {
          type: 'number',
          description: '活动续期空闲超时秒数。',
        },
        firstEventTimeoutSec: {
          type: 'number',
          description: '首条有效事件超时秒数。',
        },
        maxTotalTimeoutSec: {
          type: 'number',
          description: '单次执行总时长硬上限秒数。',
        },
        dryRun: {
          type: 'boolean',
          description: '仅预览命令行与包装后的续跑请求，不实际调用 Codex。',
        },
      },
      output: {
        schema: OBJECT_RESULT_OUTPUT_SCHEMA,
        render: (_args, value) => renderCodexRunResponse(value),
      },
      async execute(args, exec) {
        const cwd = await resolveToolCwd(args.cwd, ctx, exec)
        const cfg = getConfig()
        const execOpts = runtimeState ? { balancer: runtimeState.getBalancer() } : undefined
        if (args.dryRun || !runtimeState) {
          return executeResume({ ...args, cwd, signal: exec?.signal }, cfg, execOpts)
        }
        let runId: string | null = null
        const handle = startResumeExecution({
          ...args,
          cwd,
          signal: exec?.signal,
          onProgress: (update) => { if (runId) runtimeState.updateRunProgress(runId, update) },
        }, cfg, execOpts)
        runId = runtimeState.beginRun({
          callId: typeof exec?.callId === 'string' ? exec.callId : undefined,
          dshSessionId: extractDshSessionId(exec?.agent) ?? (typeof exec?.sessionId === 'string' ? exec.sessionId : undefined),
          channel: 'tool',
          operation: 'resume',
          taskPreview: args.feedback,
          cwd,
          route: handle.route,
          cancel: () => handle.cancel(),
        })
        try {
          const res = await handle.result
          runtimeState.finishRun(runId, res)
          return res
        } catch (err) {
          runtimeState.failRun(runId, err instanceof Error ? err.message : String(err))
          throw err
        }
      },
    },
    options.defineTool,
  )

  const reviewTool = wrapTool<ReviewToolArgs, CodexRunResponse>(
    {
      name: `${prefix}_review`,
      description:
        '【默认收口审查】对重要改动或跨多文件修改（如 ≥4 个文件）执行独立只读代码审查（默认 read-only 沙箱，支持 Codex 与 AGY 负载均衡及自动故障转移）。',
      parameters: {
        cwd: {
          type: 'string',
          description: 'Git 仓库路径；省略时自动使用当前会话工作目录。',
        },
        mode: {
          type: 'string',
          enum: ['uncommitted', 'base', 'commit'],
          description: '审查范围：uncommitted（默认，未提交改动）、base（相对基准分支）或 commit（指定提交）。',
        },
        target: {
          type: 'string',
          description: '当 mode 为 base 或 commit 时必填（分支名或 commit SHA）。',
        },
        focus: {
          type: 'string',
          description: '可选，重点审查方向（如并发竞态、鉴权边界、资源清理）。',
        },
        sandbox: {
          type: 'string',
          enum: ['read-only', 'workspace-write', 'danger-full-access'],
          description: '沙箱模式，审查默认 read-only。',
        },
        structuredOutput: {
          type: 'boolean',
          description: '是否要求输出经 Schema 校验的结构化 JSON 评审报告。',
        },
        useUserConfig: {
          type: 'boolean',
          description: '是否显式加载用户 ~/.codex/config.toml。',
        },
        tier: {
          type: 'string',
          enum: ['auto', 'senior', 'junior'],
          description: '调度级别，审查默认 senior。',
        },
        provider: {
          type: 'string',
          description: '可选，显式指定 Provider 名称。',
        },
        model: {
          type: 'string',
          description: '可选，覆盖模型名。',
        },
        effort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
          description: '可选，覆盖推理强度。',
        },
        timeoutSec: {
          type: 'number',
          description: '活动续期空闲超时秒数。',
        },
        firstEventTimeoutSec: {
          type: 'number',
          description: '首条有效事件超时秒数。',
        },
        maxTotalTimeoutSec: {
          type: 'number',
          description: '单次执行总时长硬上限秒数。',
        },
        dryRun: {
          type: 'boolean',
          description: '仅预览命令行，不实际调用 Codex。',
        },
      },
      output: {
        schema: OBJECT_RESULT_OUTPUT_SCHEMA,
        render: (_args, value) => renderCodexRunResponse(value),
      },
      async execute(args, exec) {
        const cwd = await resolveToolCwd(args.cwd, ctx, exec)
        const cfg = getConfig()
        const execOpts = runtimeState ? { balancer: runtimeState.getBalancer() } : undefined
        if (args.dryRun || !runtimeState) {
          return executeReview({ ...args, cwd, signal: exec?.signal }, cfg, execOpts)
        }
        let runId: string | null = null
        const handle = startReviewExecution({
          ...args,
          cwd,
          signal: exec?.signal,
          onProgress: (update) => { if (runId) runtimeState.updateRunProgress(runId, update) },
        }, cfg, execOpts)
        runId = runtimeState.beginRun({
          callId: typeof exec?.callId === 'string' ? exec.callId : undefined,
          dshSessionId: extractDshSessionId(exec?.agent) ?? (typeof exec?.sessionId === 'string' ? exec.sessionId : undefined),
          channel: 'tool',
          operation: 'review',
          taskPreview: `review(${args.mode ?? 'uncommitted'}${args.focus ? `: ${args.focus}` : ''})`,
          cwd,
          route: handle.route,
          cancel: () => handle.cancel(),
        })
        try {
          const res = await handle.result
          runtimeState.finishRun(runId, res)
          return res
        } catch (err) {
          runtimeState.failRun(runId, err instanceof Error ? err.message : String(err))
          throw err
        }
      },
    },
    options.defineTool,
  )

  const healthTool = wrapTool<Record<string, never>, CodexHealthResult>(
    {
      name: `${prefix}_health`,
      description: '零配额检查本机 Codex 与 AGY CLI 路径、版本、负载均衡策略、故障冷却状态及已配置槽位是否就绪。',
      parameters: {},
      output: {
        schema: OBJECT_RESULT_OUTPUT_SCHEMA,
        render: (_args, value) => renderHealthResponse(value),
      },
      async execute() {
        return checkCodexHealth(
          getConfig(),
          process.env,
          runtimeState ? { balancer: runtimeState.getBalancer() } : undefined,
        )
      },
    },
    options.defineTool,
  )

  const modelsTool = wrapTool<Pick<ModelsDiscoveryOptions, 'provider' | 'refresh' | 'includeHidden'>, ModelsDiscoveryResponse>(
    {
      name: `${prefix}_models`,
      description: '查询外包 Provider 的可用模型列表、模型来源及探测状态。',
      parameters: {
        provider: { type: 'string', description: 'Provider 标识。省略或传 all 时查询所有 Provider。' },
        refresh: { type: 'boolean', description: '强制刷新模型目录。' },
        includeHidden: { type: 'boolean', description: '包含目录标记为隐藏的模型。' },
      },
      output: {
        schema: OBJECT_RESULT_OUTPUT_SCHEMA,
        render: (_args, value) => renderModelsResponse(value),
      },
      async execute(args, exec) {
        const discoveryOptions = {
          provider: args.provider?.trim() || undefined,
          refresh: args.refresh,
          includeHidden: args.includeHidden,
          signal: exec?.signal,
        }
        return runtimeState
          ? runtimeState.listModels(discoveryOptions)
          : discoverModels(getConfig(), process.env, discoveryOptions)
      },
    },
    options.defineTool,
  )

  return [subcontractTool, resumeTool, reviewTool, healthTool, modelsTool]
}

export function registerSubconTools(
  ctx: DshContext,
  configOrGetter: ResolvedPluginConfig | (() => ResolvedPluginConfig),
  options: RegisterToolsOptions = {},
): (() => Promise<void> | void) | null {
  const service = ctx.get?.('tools') ?? ctx.tools
  if (!service) {
    return null
  }

  const tools = createSubconTools(ctx, configOrGetter, options)
  const attach = (): CordisCleanup => {
    const handles: CordisCleanup[] = []
    for (const tool of tools) {
      handles.push(service.register(tool))
    }
    return async () => {
      for (const h of handles.reverse()) {
        await disposeCordisHandle(h)
      }
    }
  }

  if (typeof ctx.effect === 'function') {
    const effectHandle = ctx.effect(attach)
    return () => disposeCordisHandle(effectHandle)
  }
  const handle = attach()
  return () => disposeCordisHandle(handle)
}
