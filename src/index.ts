import { resolvePluginConfig } from './config.ts'
import { SubconRuntimeState } from './runtime-state.ts'
import { disposeCordisHandle, registerSubagentProvider } from './subagent-provider.ts'
import { registerSystemPromptSection } from './system-prompt.ts'
import { registerSubconTools, type RegisterToolsOptions } from './tools.ts'
import { registerSubconWebApi } from './web-api.ts'
import type {
  CordisCleanup,
  DshContext,
  DshSubconConfig,
  ResolvedPluginConfig,
  StandardSchemaResult,
  StandardSchemaV1,
} from './types.ts'

export const name = 'dsh-subcon'

export type PluginConfigSchema = ((raw?: DshSubconConfig) => ResolvedPluginConfig) &
  StandardSchemaV1<ResolvedPluginConfig>

/**
 * 符合 Cordis 4.x Standard Schema v1 契约的 Config 校验器，同时支持直接函数调用。
 */
export const Config: PluginConfigSchema = Object.assign(
  (raw?: DshSubconConfig): ResolvedPluginConfig => resolvePluginConfig(raw),
  {
    '~standard': {
      version: 1 as const,
      vendor: 'dsh-subcon',
      validate(value: unknown): StandardSchemaResult<ResolvedPluginConfig> {
        try {
          if (value !== undefined && (typeof value !== 'object' || value === null || Array.isArray(value))) {
            return {
              issues: [{ message: 'dsh-subcon: 插件配置必须为对象。' }],
            }
          }
          const normalized = resolvePluginConfig((value ?? {}) as DshSubconConfig)
          return { value: normalized }
        } catch (err) {
          return {
            issues: [{ message: err instanceof Error ? err.message : String(err) }],
          }
        }
      },
    },
  },
)

function mountWithOptionalInject(
  ctx: DshContext,
  dep: 'subagents' | 'tools' | 'systemPrompt' | 'webServer',
  mount: (targetCtx: DshContext) => CordisCleanup,
): CordisCleanup {
  if (typeof ctx.inject === 'function') {
    return ctx.inject([dep], (childCtx) => {
      const cleanup = mount(childCtx)
      if (cleanup && typeof childCtx.effect === 'function') {
        childCtx.effect(() => cleanup)
      }
    })
  }
  return mount(ctx)
}

export interface ApplyOptions extends RegisterToolsOptions {
  /** 可选覆盖设置文件持久化路径；传入 null 表示仅内存不落盘（适合单元测试） */
  readonly settingsFilePath?: string | null
}

/**
 * DeepSeek Harness (Cordis) 插件主入口。
 * 按配置同时挂载：
 * 1) 原生 SubagentProvider（ctx.subagents）
 * 2) 增强外包工具集（ctx.tools）
 * 3) 动态感知实际已挂载通道的系统提示词指引（ctx.systemPrompt）
 * 4) 插件面板本地 Web API（ctx.webServer，支持热配置、体检、Dry-Run 预览与运行监控）
 */
export function apply(
  ctx: DshContext,
  rawConfig: DshSubconConfig = {},
  options: ApplyOptions = {},
): () => Promise<void> {
  const runtimeState = new SubconRuntimeState({
    baseRawConfig: rawConfig,
    settingsFilePath: options.settingsFilePath,
  })
  const initialConfig = runtimeState.getConfig()
  const handles: CordisCleanup[] = []

  let hasSubagentProvider = false
  let hasTools = false
  let activePromptCtx: DshContext | null = null
  let currentPromptCleanup: (() => Promise<void> | void) | null = null

  const syncSystemPrompt = () => {
    if (currentPromptCleanup) {
      const prev = currentPromptCleanup
      currentPromptCleanup = null
      void prev()
    }
    const cfg = runtimeState.getConfig()
    if (!cfg.injectSystemPrompt || !activePromptCtx) {
      return
    }
    currentPromptCleanup = registerSystemPromptSection(activePromptCtx, cfg, {
      hasTools,
      hasSubagentProvider,
    })
  }

  if (initialConfig.enableSubagentProvider) {
    handles.push(
      mountWithOptionalInject(ctx, 'subagents', (subCtx) => {
        const unregister = registerSubagentProvider(
          subCtx,
          () => runtimeState.getConfig(),
          runtimeState,
        )
        if (!unregister) return
        hasSubagentProvider = true
        syncSystemPrompt()
        return async () => {
          hasSubagentProvider = false
          await unregister()
          syncSystemPrompt()
        }
      }),
    )
  }

  if (initialConfig.enableTools) {
    handles.push(
      mountWithOptionalInject(ctx, 'tools', (toolsCtx) => {
        const unregister = registerSubconTools(
          toolsCtx,
          () => runtimeState.getConfig(),
          { ...options, runtimeState },
        )
        if (!unregister) return
        hasTools = true
        syncSystemPrompt()
        return async () => {
          hasTools = false
          await unregister()
          syncSystemPrompt()
        }
      }),
    )
  }

  if (initialConfig.injectSystemPrompt) {
    handles.push(
      mountWithOptionalInject(ctx, 'systemPrompt', (spCtx) => {
        const service = spCtx.get?.('systemPrompt') ?? spCtx.systemPrompt
        if (!service) return
        activePromptCtx = spCtx
        syncSystemPrompt()
        return async () => {
          activePromptCtx = null
          if (currentPromptCleanup) {
            const prev = currentPromptCleanup
            currentPromptCleanup = null
            await prev()
          }
        }
      }),
    )
  }

  handles.push(
    mountWithOptionalInject(ctx, 'webServer', (webCtx) =>
      registerSubconWebApi(webCtx, {
        state: runtimeState,
        getActiveChannels: () => ({ hasTools, hasSubagentProvider }),
      }) ?? undefined,
    ),
  )

  return async () => {
    try {
      for (const handle of handles.reverse()) {
        await disposeCordisHandle(handle)
      }
      if (currentPromptCleanup) {
        const prev = currentPromptCleanup
        currentPromptCleanup = null
        await prev()
      }
    } finally {
      runtimeState.dispose()
    }
  }
}

export {
  DEFAULT_AGY_PROVIDER,
  DEFAULT_OPENAI_PROVIDER,
  findProviderByModel,
  getProviderDisplayName,
  mapEffortForProvider,
  resolveDispatchRoute,
  resolvePluginConfig,
  resolveTier,
  VALID_LOAD_BALANCE_STRATEGIES,
} from './config.ts'
export {
  buildAgyExecArgv,
  buildAgyResumeArgv,
  buildAgyReviewArgv,
  encodeAgyStreamInput,
  resolveAgyCommand,
  type ResolvedAgyBinary,
} from './agy-cli.ts'
export { defaultLoadBalancer, SubconLoadBalancer } from './balancer.ts'
export {
  buildCommonConfigArgs,
  buildExecArgv,
  buildIsolatedProbeEnv,
  buildResumeArgv,
  buildReviewArgv,
  buildSubprocessEnv,
  isGitRepo,
  resolveCodexCommand,
  resolveWindowsCmdShim,
  tomlString,
} from './codex-cli.ts'
export {
  classifyCodexError,
  decodeAgentText,
  isValidAgyEvent,
  isValidCodexEvent,
  isValidStreamEvent,
  JsonlStreamAggregator,
  parseJsonlEvents,
} from './jsonl.ts'
export {
  discoverModels,
  discoverProviderModels,
  extractConfiguredModels,
  ModelCatalogCache,
  parseAgyModelsOutput,
  parseCodexModelsOutput,
  parseCustomModelsPayload,
} from './models.ts'
export {
  packageResumePrompt,
  packageReviewInstructions,
  packageStructuredReviewPrompt,
  packageSubagentPrompt,
  packageSubcontractPrompt,
} from './packager.ts'
export {
  findFramingMarkers,
  neutralizeLines,
  neutralizeText,
  type FramingHit,
  type NeutralizedText,
} from './neutralize.ts'
export {
  collectSecrets,
  getExcludedEnvKeys,
  redactRawText,
  redactText,
  redactValue,
  redactValueInspect,
} from './redaction.ts'
export {
  checkCodexHealth,
  executeResume,
  executeReview,
  executeSubcontract,
  killProcessTree,
  startResumeExecution,
  startReviewExecution,
  startSubcontractExecution,
  type ExecutionOptions,
  type RunningExecutionHandle,
} from './runner.ts'
export { validateAgainstJsonSchema } from './schema-validator.ts'
export {
  CodexSubconProvider,
  disposeCordisHandle,
  extractSubagentPromptText,
  registerSubagentProvider,
  toSubagentResult,
} from './subagent-provider.ts'
export {
  buildSystemPromptText,
  registerSystemPromptSection,
  SYSTEM_PROMPT_SECTION_NAME,
} from './system-prompt.ts'
export {
  compileParametersToJsonSchema,
  createSubconTools,
  registerSubconTools,
  renderCodexRunResponse,
  renderHealthResponse,
  renderModelsResponse,
} from './tools.ts'
export { defaultSettingsFilePath, SubconRuntimeState, type TrackedRunRecord } from './runtime-state.ts'
export { guardLocalRequest, registerSubconWebApi, WEB_ROUTE_PREFIX } from './web-api.ts'
export type * from './types.ts'
