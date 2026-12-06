import { randomUUID } from 'node:crypto'
import { startSubcontractExecution } from './runner.ts'
import { extractDshSessionId, type SubconRuntimeState } from './runtime-state.ts'
import type {
  CodexExecutionResult,
  ContentBlock,
  CordisCleanup,
  DshContext,
  ResolvedPluginConfig,
  ResolvedSubagentStartRequest,
  SubagentCapabilities,
  SubagentProvider,
  SubagentResult,
  SubagentRun,
} from './types.ts'

export function disposeCordisHandle(handle: CordisCleanup): Promise<void> | void {
  if (!handle) return
  if (typeof handle === 'function') {
    return handle()
  }
  if (typeof handle === 'object' && typeof handle.dispose === 'function') {
    return handle.dispose()
  }
}

/**
 * 将 DSH 原生 SubagentStartRequest.prompt（支持 ContentBlock[] 与兼容 string）提取为纯文本。
 * 遇到不支持的非文本 ContentBlock 时明确报错，避免静默丢弃多模态输入。
 */
export function extractSubagentPromptText(prompt: string | readonly ContentBlock[]): string {
  if (typeof prompt === 'string') {
    const trimmed = prompt.trim()
    if (!trimmed) {
      throw new Error('dsh-subcon: subagent prompt 不能为空。')
    }
    return trimmed
  }

  if (Array.isArray(prompt)) {
    const parts: string[] = []
    for (const block of prompt) {
      if (!block || typeof block !== 'object') {
        throw new Error('dsh-subcon: subagent prompt 包含无效的内容块。')
      }
      if (block.type !== 'text' || typeof block.text !== 'string') {
        throw new Error(
          `dsh-subcon: subagent 请求包含不支持的 ContentBlock 类型 "${String((block as { type?: unknown }).type ?? 'unknown')}"，当前仅支持 text 内容块。`,
        )
      }
      const trimmed = block.text.trim()
      if (trimmed) {
        parts.push(trimmed)
      }
    }
    const joined = parts.join('\n\n').trim()
    if (!joined) {
      throw new Error('dsh-subcon: subagent prompt 文本内容不能为空。')
    }
    return joined
  }

  throw new Error('dsh-subcon: subagent prompt 必须为字符串或 ContentBlock 数组。')
}

export function toSubagentResult(execResult: CodexExecutionResult): SubagentResult {
  if (execResult.ok) {
    const text = execResult.output.trim()
    return {
      output: text ? [{ type: 'text', text }] : [],
      ...(execResult.structured !== undefined ? { structured: execResult.structured } : {}),
      ...(execResult.schemaWarning ? { diagnostic: execResult.schemaWarning } : {}),
      stopReason: 'completed',
    }
  }

  if (execResult.errorType === 'cancelled') {
    const text = execResult.output.trim()
    return {
      output: text ? [{ type: 'text', text }] : [],
      diagnostic: execResult.hint ?? 'Codex 子任务已取消。',
      stopReason: 'aborted',
    }
  }

  const diagnosticParts: string[] = []
  if (execResult.hint) diagnosticParts.push(execResult.hint)
  if (execResult.eventErrors && execResult.eventErrors.length > 0) {
    diagnosticParts.push(`事件错误: ${execResult.eventErrors.join('; ')}`)
  }
  if (execResult.stderrTail?.trim()) {
    diagnosticParts.push(`stderr: ${execResult.stderrTail.trim().slice(-600)}`)
  }
  const diagnostic = diagnosticParts.join('\n') || `Codex 执行失败（exitCode=${execResult.exitCode}）`
  const text = execResult.output.trim()

  return {
    output: text ? [{ type: 'text', text }] : [{ type: 'text', text: diagnostic }],
    ...(execResult.structured !== undefined ? { structured: execResult.structured } : {}),
    diagnostic,
    stopReason: 'error',
  }
}

export class CodexSubconProvider implements SubagentProvider {
  readonly name: string
  readonly capabilities: SubagentCapabilities = {
    outputSchema: true,
  }
  readonly inheritsParentContext = false
  private readonly getConfig: () => ResolvedPluginConfig
  private readonly runtimeState?: SubconRuntimeState

  constructor(
    configOrGetter: ResolvedPluginConfig | (() => ResolvedPluginConfig),
    runtimeState?: SubconRuntimeState,
  ) {
    this.getConfig = typeof configOrGetter === 'function'
      ? configOrGetter
      : () => configOrGetter
    this.name = this.getConfig().providerName
    this.runtimeState = runtimeState
  }

  start(request: ResolvedSubagentStartRequest): SubagentRun {
    const runId = `codex-subcon-${randomUUID()}`
    let trackedId: string | null = null

    try {
      const prompt = extractSubagentPromptText(request.prompt)
      const config = this.getConfig()
      const handle = startSubcontractExecution(
        {
          task: prompt,
          cwd: request.cwd,
          signal: request.signal,
          onProgress: (update) => { if (trackedId) this.runtimeState?.updateRunProgress(trackedId, update) },
          ...(request.outputSchema ? { outputSchema: request.outputSchema, structuredOutput: true } : {}),
        },
        config,
        this.runtimeState ? { balancer: this.runtimeState.getBalancer() } : undefined,
      )

      if (this.runtimeState) {
        const label = typeof request.label === 'string' && request.label.trim() ? request.label.trim() : prompt
        trackedId = this.runtimeState.beginRun({
          runId,
          dshSessionId: extractDshSessionId(request.parent),
          channel: 'subagent',
          operation: 'subcontract',
          taskPreview: label,
          cwd: request.cwd,
          route: handle.route,
          cancel: () => handle.cancel(),
        })
      }

      const trackedResult = handle.result.then((execRes) => {
        if (trackedId) this.runtimeState?.finishRun(trackedId, execRes)
        return toSubagentResult(execRes)
      }, (err: unknown) => {
        if (trackedId) this.runtimeState?.failRun(trackedId, err instanceof Error ? err.message : String(err))
        throw err
      })

      return {
        id: trackedId ?? runId,
        result: trackedResult,
        dispose: () => handle.cancel(),
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return {
        id: runId,
        result: Promise.resolve({
          output: [{ type: 'text', text: message }],
          diagnostic: message,
          stopReason: 'error',
        }),
        dispose: async () => {},
      }
    }
  }
}

/**
 * 将 CodexSubconProvider 注册到 DSH ctx.subagents，兼容 registerProvider 与早期 provider(name, impl) 两种签名。
 */
export function registerSubagentProvider(
  ctx: DshContext,
  configOrGetter: ResolvedPluginConfig | (() => ResolvedPluginConfig),
  runtimeState?: SubconRuntimeState,
): (() => Promise<void> | void) | null {
  const service = ctx.get?.('subagents') ?? ctx.subagents
  if (!service) {
    return null
  }

  const provider = new CodexSubconProvider(configOrGetter, runtimeState)
  const attach = (): CordisCleanup => {
    if (typeof service.registerProvider === 'function') {
      return service.registerProvider(provider)
    }
    if (typeof service.provider === 'function') {
      return service.provider(provider.name, provider)
    }
    return undefined
  }

  if (typeof ctx.effect === 'function') {
    const effectHandle = ctx.effect(attach)
    return () => disposeCordisHandle(effectHandle)
  }
  const handle = attach()
  return () => disposeCordisHandle(handle)
}
