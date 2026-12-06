import type {
  DshSubconConfig,
  EffortLevel,
  HybridStrategy,
  LoadBalanceStrategy,
  ProviderConfig,
  ResolvedPluginConfig,
  ResolvedRoute,
  ResolvedTier,
  RouteRequestOverrides,
  SandboxMode,
  WebSearchMode,
  WorkMode,
} from './types.ts'

export const VALID_TASK_TYPES = ['engineering', 'general'] as const
export const VALID_SANDBOXES: readonly SandboxMode[] = ['read-only', 'workspace-write', 'danger-full-access']
export const VALID_WEB_SEARCH: readonly WebSearchMode[] = ['disabled', 'cached', 'live']
export const VALID_EFFORTS: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']
export const VALID_WORK_MODES: readonly WorkMode[] = ['primary_only', 'hybrid', 'secondary_only', 'load_balance']
export const VALID_LOAD_BALANCE_STRATEGIES: readonly LoadBalanceStrategy[] = ['least_busy', 'round_robin']
export const VALID_HYBRID_STRATEGIES: readonly HybridStrategy[] = ['quality_first', 'balanced', 'economy_first']
export const VALID_REVIEW_MODES = ['uncommitted', 'base', 'commit'] as const

export const DEFAULT_OPENAI_PROVIDER: ProviderConfig = {
  id: 'openai',
  kind: 'builtin_openai',
  providerId: 'openai',
  label: 'OpenAI Codex (Local Auth)',
  defaultSeniorEffort: 'high',
  defaultJuniorEffort: 'medium',
  supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  effortMap: {},
  supportsVerbosity: true,
  supportsWebSearch: true,
  supportsOutputSchema: true,
  reasoningSummary: 'concise',
  verbosity: 'medium',
}

export const DEFAULT_AGY_PROVIDER: ProviderConfig = {
  id: 'agy',
  kind: 'builtin_agy',
  providerId: 'agy',
  label: 'Antigravity CLI (Local Auth)',
  defaultSeniorEffort: 'high',
  defaultJuniorEffort: 'medium',
  supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  effortMap: { ultra: 'max' },
  supportsVerbosity: false,
  supportsWebSearch: true,
  supportsOutputSchema: true,
}

function assertNonNegativeFinite(field: string, value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`dsh-subcon: 配置项 ${field} 必须为有限的非负数值。`)
  }
  return value
}

function assertPositiveFinite(field: string, value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`dsh-subcon: 配置项 ${field} 必须为有限的正数。`)
  }
  return value
}

function assertInSet<T extends string>(field: string, value: string, allowed: readonly T[]): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new Error(`dsh-subcon: 无效的 ${field}="${value}"，可选值：${allowed.join(', ')}`)
  }
  return value as T
}

function normalizeProvider(key: string, partial: Partial<ProviderConfig>, base?: ProviderConfig): ProviderConfig {
  const kind = partial.kind ?? base?.kind ?? 'custom_responses'
  if (kind !== 'builtin_openai' && kind !== 'custom_responses' && kind !== 'builtin_agy') {
    throw new Error(`dsh-subcon: Provider "${key}" 的 kind 无效：${String(kind)}`)
  }
  const providerId = (partial.providerId ?? base?.providerId ?? key).trim()
  if (!providerId) {
    throw new Error(`dsh-subcon: Provider "${key}" 缺少 providerId。`)
  }
  if (kind === 'custom_responses' && !(partial.baseUrl ?? base?.baseUrl)?.trim()) {
    throw new Error(`dsh-subcon: custom_responses Provider "${key}" 必须提供 baseUrl。`)
  }
  return {
    id: partial.id ?? base?.id ?? key,
    kind,
    providerId,
    label: partial.label ?? base?.label ?? providerId,
    baseUrl: partial.baseUrl ?? base?.baseUrl,
    wireApi: partial.wireApi ?? base?.wireApi ?? (kind === 'custom_responses' ? 'responses' : undefined),
    envKey: partial.envKey ?? base?.envKey,
    requiresOpenaiAuth: partial.requiresOpenaiAuth ?? base?.requiresOpenaiAuth ?? (kind === 'builtin_openai'),
    supportsWebsockets: partial.supportsWebsockets ?? base?.supportsWebsockets ?? false,
    modelCatalogFile: partial.modelCatalogFile ?? base?.modelCatalogFile,
    noProxyHosts: partial.noProxyHosts ?? base?.noProxyHosts,
    defaultModel: partial.defaultModel ?? base?.defaultModel,
    defaultSeniorModel: partial.defaultSeniorModel ?? base?.defaultSeniorModel,
    defaultSeniorEffort: partial.defaultSeniorEffort ?? base?.defaultSeniorEffort,
    defaultJuniorModel: partial.defaultJuniorModel ?? base?.defaultJuniorModel,
    defaultJuniorEffort: partial.defaultJuniorEffort ?? base?.defaultJuniorEffort,
    supportedEfforts: partial.supportedEfforts ?? base?.supportedEfforts
      ?? (kind === 'builtin_agy' ? DEFAULT_AGY_PROVIDER.supportedEfforts : VALID_EFFORTS),
    effortMap: partial.effortMap ?? base?.effortMap ?? (kind === 'builtin_agy' ? DEFAULT_AGY_PROVIDER.effortMap : {}),
    supportsVerbosity: partial.supportsVerbosity ?? base?.supportsVerbosity ?? (kind === 'builtin_openai'),
    supportsWebSearch: partial.supportsWebSearch ?? base?.supportsWebSearch ?? (kind !== 'custom_responses'),
    supportsOutputSchema: partial.supportsOutputSchema ?? base?.supportsOutputSchema ?? (kind !== 'custom_responses'),
    reasoningSummary: partial.reasoningSummary ?? base?.reasoningSummary ?? (kind === 'builtin_openai' ? 'concise' : 'none'),
    verbosity: partial.verbosity ?? base?.verbosity ?? 'medium',
    models: partial.models ?? base?.models,
  }
}

export function resolvePluginConfig(raw: DshSubconConfig = {}): ResolvedPluginConfig {
  const providerName = (raw.providerName ?? 'codex-subcon').trim()
  if (!providerName) {
    throw new Error('dsh-subcon: providerName 不能为空。')
  }

  const toolPrefix = (raw.toolPrefix ?? 'codex_subcontract').trim()
  if (!toolPrefix || !/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(toolPrefix)) {
    throw new Error(`dsh-subcon: 无效的 toolPrefix="${toolPrefix}"。`)
  }

  const workMode = assertInSet('workMode', raw.workMode ?? 'load_balance', VALID_WORK_MODES)
  const loadBalanceStrategy = assertInSet(
    'loadBalanceStrategy', raw.loadBalanceStrategy ?? 'least_busy', VALID_LOAD_BALANCE_STRATEGIES,
  )
  const failoverCooldownSec = assertNonNegativeFinite('failoverCooldownSec', raw.failoverCooldownSec ?? 120)
  const hybridStrategy = assertInSet('hybridStrategy', raw.hybridStrategy ?? 'balanced', VALID_HYBRID_STRATEGIES)
  const defaultSandbox = assertInSet('defaultSandbox', raw.defaultSandbox ?? 'danger-full-access', VALID_SANDBOXES)
  const defaultReviewSandbox = assertInSet('defaultReviewSandbox', raw.defaultReviewSandbox ?? 'read-only', VALID_SANDBOXES)
  const defaultWebSearch = assertInSet('defaultWebSearch', raw.defaultWebSearch ?? 'live', VALID_WEB_SEARCH)

  const providers: Record<string, ProviderConfig> = Object.assign(Object.create(null), {
    openai: { ...DEFAULT_OPENAI_PROVIDER },
    agy: { ...DEFAULT_AGY_PROVIDER },
  })

  if (raw.providers) {
    for (const [key, partial] of Object.entries(raw.providers)) {
      if (!partial) continue
      const base = providers[key]
      providers[key] = normalizeProvider(key, partial, !partial.kind || partial.kind === base?.kind ? base : undefined)
    }
  }

  const primaryKey = (raw.slots?.primary ?? 'openai').trim()
  const secondaryKey = raw.slots && 'secondary' in raw.slots
    ? raw.slots.secondary?.trim() || undefined
    : primaryKey === 'agy' ? undefined : 'agy'

  if (!providers[primaryKey]) {
    throw new Error(`dsh-subcon: 主槽 Provider "${primaryKey}" 未在 providers 中定义。`)
  }
  if (secondaryKey && !providers[secondaryKey]) {
    throw new Error(`dsh-subcon: 副槽 Provider "${secondaryKey}" 未在 providers 中定义。`)
  }
  if ((workMode === 'hybrid' || workMode === 'secondary_only') && !secondaryKey) {
    throw new Error(`dsh-subcon: workMode="${workMode}" 需要配置 slots.secondary 并在 providers 中定义对应副槽。`)
  }

  if (raw.loadBalanceProviders !== undefined && (!Array.isArray(raw.loadBalanceProviders)
    || raw.loadBalanceProviders.some((key) => typeof key !== 'string'))) {
    throw new Error('dsh-subcon: loadBalanceProviders 必须是 Provider 标识数组。')
  }
  const loadBalanceProviders = raw.loadBalanceProviders === undefined
    ? [primaryKey, ...(secondaryKey && secondaryKey !== primaryKey ? [secondaryKey] : [])]
    : [...new Set(raw.loadBalanceProviders.map((key) => key.trim()))]
  if (loadBalanceProviders.length === 0 || loadBalanceProviders.some((key) => !key || !providers[key])) {
    throw new Error('dsh-subcon: loadBalanceProviders 必须至少包含一个已在 providers 中定义的非空标识。')
  }

  // 将顶层快捷模型与推理强度覆写应用到主槽 Provider
  const primaryBase = providers[primaryKey]
  const patchedPrimary: ProviderConfig = {
    ...primaryBase,
    defaultModel: raw.model ?? primaryBase.defaultModel,
    defaultSeniorModel: raw.seniorModel ?? raw.model ?? primaryBase.defaultSeniorModel,
    defaultJuniorModel: raw.juniorModel ?? raw.model ?? primaryBase.defaultJuniorModel,
    defaultSeniorEffort: raw.seniorEffort
      ? assertInSet('seniorEffort', raw.seniorEffort, VALID_EFFORTS)
      : raw.effort
        ? assertInSet('effort', raw.effort, VALID_EFFORTS)
        : primaryBase.defaultSeniorEffort,
    defaultJuniorEffort: raw.juniorEffort
      ? assertInSet('juniorEffort', raw.juniorEffort, VALID_EFFORTS)
      : raw.effort
        ? assertInSet('effort', raw.effort, VALID_EFFORTS)
        : primaryBase.defaultJuniorEffort,
  }
  providers[primaryKey] = patchedPrimary

  const agyModel = raw.agyModel?.trim() || undefined
  if (agyModel && providers.agy) {
    providers.agy = {
      ...providers.agy,
      defaultModel: agyModel,
      defaultSeniorModel: agyModel,
      defaultJuniorModel: agyModel,
    }
  }

  return {
    providerName,
    enableSubagentProvider: raw.enableSubagentProvider ?? true,
    enableTools: raw.enableTools ?? true,
    injectSystemPrompt: raw.injectSystemPrompt ?? true,
    toolPrefix,
    codexBin: raw.codexBin?.trim() || undefined,
    agyBin: raw.agyBin?.trim() || undefined,
    agyModel,
    isolationMode: raw.isolationMode ?? true,
    defaultEphemeral: raw.defaultEphemeral ?? false,
    defaultStructuredOutput: raw.defaultStructuredOutput ?? false,
    defaultSandbox,
    defaultReviewSandbox,
    defaultNetworkAccess: raw.defaultNetworkAccess ?? true,
    defaultWebSearch,
    shellEnvironmentInherit: (raw.shellEnvironmentInherit ?? '').trim(),
    isolatedEnvKeys: [...new Set((raw.isolatedEnvKeys ?? []).map((k) => k.trim()).filter(Boolean))],
    env: { ...(raw.env ?? {}) },
    firstEventTimeoutSec: assertNonNegativeFinite('firstEventTimeoutSec', raw.firstEventTimeoutSec ?? 150),
    idleTimeoutSec: assertNonNegativeFinite('idleTimeoutSec', raw.idleTimeoutSec ?? 900),
    reviewTimeoutSec: assertNonNegativeFinite('reviewTimeoutSec', raw.reviewTimeoutSec ?? 600),
    maxTotalTimeoutSec: assertNonNegativeFinite('maxTotalTimeoutSec', raw.maxTotalTimeoutSec ?? 0),
    disposeGraceMs: assertPositiveFinite('disposeGraceMs', raw.disposeGraceMs ?? 1500),
    workMode,
    loadBalanceStrategy,
    loadBalanceProviders,
    failoverEnabled: raw.failoverEnabled ?? true,
    failoverCooldownSec,
    hybridStrategy,
    slots: {
      primary: primaryKey,
      ...(secondaryKey ? { secondary: secondaryKey } : {}),
    },
    providers,
    includeCompletionGuidelines: raw.includeCompletionGuidelines ?? true,
    neutralizeFraming: raw.neutralizeFraming ?? true,
    extraSystemPrompt: (raw.extraSystemPrompt ?? '').trim(),
  }
}

export function findProviderByModel(
  model: string,
  config: ResolvedPluginConfig,
): string | undefined {
  const needle = model.trim().toLowerCase()
  if (!needle) return undefined
  for (const [key, provider] of Object.entries(config.providers)) {
    const candidates = [
      provider.defaultModel,
      provider.defaultSeniorModel,
      provider.defaultJuniorModel,
      ...(provider.models?.map((m) => m.id) ?? []),
    ]
    if (candidates.some((item) => item && item.toLowerCase() === needle)) {
      return key
    }
  }
  return undefined
}

export function mapEffortForProvider(
  effort: EffortLevel | undefined,
  provider: ProviderConfig,
): EffortLevel | undefined {
  if (!effort) return undefined
  const supported = provider.supportedEfforts ?? VALID_EFFORTS
  if (supported.includes(effort)) return effort
  const mapped = provider.effortMap?.[effort]
  if (mapped && supported.includes(mapped)) return mapped
  return supported[supported.length - 1]
}

export function resolveTier(
  overrides: RouteRequestOverrides,
  hybridStrategy: HybridStrategy = 'balanced',
): ResolvedTier {
  if (overrides.tier === 'senior' || overrides.tier === 'junior') {
    return overrides.tier
  }
  if (overrides.isReview) {
    return 'senior'
  }
  if (overrides.effort && (overrides.effort === 'xhigh' || overrides.effort === 'max' || overrides.effort === 'ultra')) {
    return 'senior'
  }
  if (hybridStrategy === 'quality_first') {
    return 'senior'
  }
  return 'junior'
}

export function resolveDispatchRoute(
  overrides: RouteRequestOverrides,
  config: ResolvedPluginConfig,
  preferredProviderKey?: string,
): ResolvedRoute {
  const tier = resolveTier(overrides, config.hybridStrategy)
  const explicitProvider = overrides.provider?.trim()
  const explicitModel = overrides.model?.trim() || undefined
  const requestedEffort = overrides.effort
    ? assertInSet('effort', overrides.effort, VALID_EFFORTS)
    : undefined

  let providerKey = preferredProviderKey
    ?? (explicitProvider && explicitProvider !== 'auto' ? explicitProvider : undefined)
    ?? (explicitModel ? findProviderByModel(explicitModel, config) : undefined)
  if (!providerKey) {
    const useSecondary = config.workMode === 'secondary_only'
      || (config.workMode === 'hybrid' && !explicitModel && tier === 'junior' && !overrides.isReview)
    providerKey = (config.workMode === 'load_balance' ? config.loadBalanceProviders[0] : undefined)
      ?? (useSecondary ? config.slots.secondary : undefined)
      ?? config.slots.primary
  }

  const provider = config.providers[providerKey]
  if (!Object.hasOwn(config.providers, providerKey) || !provider) {
    throw new Error(`dsh-subcon: 未知的 provider="${providerKey}"。`)
  }
  const slot = providerKey === config.slots.primary ? 'primary'
    : providerKey === config.slots.secondary ? 'secondary' : 'explicit'
  const tierModel = tier === 'senior'
    ? (provider.defaultSeniorModel ?? provider.defaultModel)
    : (provider.defaultJuniorModel ?? provider.defaultModel)
  const tierEffort = tier === 'senior'
    ? provider.defaultSeniorEffort
    : provider.defaultJuniorEffort

  const resolvedModel = explicitModel ?? tierModel
  const rawEffort = requestedEffort ?? tierEffort
  const resolvedEffort = mapEffortForProvider(rawEffort, provider)

  return {
    slot,
    providerKey,
    provider,
    tier,
    model: resolvedModel,
    effort: resolvedEffort,
    requestedEffort: rawEffort,
  }
}

export function getProviderDisplayName(provider: ProviderConfig): string {
  if (provider.kind === 'builtin_agy') return 'AGY'
  if (provider.kind === 'builtin_openai') return 'Codex'
  return provider.label || provider.providerId
}
