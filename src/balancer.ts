import { findProviderByModel, resolveDispatchRoute } from './config.ts'
import type { ErrorType, ProviderHealthSnapshot, ResolvedPluginConfig, RouteRequestOverrides } from './types.ts'

interface ProviderHealth {
  inFlight: number
  consecutiveFailures: number
  cooldownUntilMs: number
  totalSuccess: number
  totalFailures: number
  totalFailovers: number
  lastErrorType?: ErrorType
  lastErrorHint?: string
  lastErrorAt?: string
}

interface CandidateParams {
  readonly config: ResolvedPluginConfig
  readonly overrides: RouteRequestOverrides
  readonly operation: 'subcontract' | 'resume' | 'review'
  readonly sessionId?: string
  readonly worktree?: boolean
  readonly nowMs?: number
  readonly preview?: boolean
}

const SESSION_PROVIDER_LIMIT = 500
const WORKTREE_AGY_ERROR = 'dsh-subcon: AGY 后端不支持 --worktree，请使用 Codex (openai) 槽位或关闭 worktree。'
const EXTENDED_COOLDOWN_ERRORS = new Set<ErrorType>(['quota_exhausted', 'auth_error', 'model_permission_error'])

export class SubconLoadBalancer {
  private readonly health = new Map<string, ProviderHealth>()
  private readonly sessionProviders = new Map<string, string>()
  private cursor = 0

  private getHealth(providerKey: string): ProviderHealth {
    const existing = this.health.get(providerKey)
    if (existing) return existing
    const created: ProviderHealth = {
      inFlight: 0,
      consecutiveFailures: 0,
      cooldownUntilMs: 0,
      totalSuccess: 0,
      totalFailures: 0,
      totalFailovers: 0,
    }
    this.health.set(providerKey, created)
    return created
  }

  recordSessionProvider(sessionId: string, providerKey: string): void {
    this.sessionProviders.set(sessionId, providerKey)
    if (this.sessionProviders.size > SESSION_PROVIDER_LIMIT) {
      const oldest = this.sessionProviders.keys().next().value
      if (oldest !== undefined) this.sessionProviders.delete(oldest)
    }
  }

  getSessionProvider(sessionId: string): string | undefined {
    return this.sessionProviders.get(sessionId)
  }

  acquire(providerKey: string): () => void {
    const current = this.getHealth(providerKey)
    current.inFlight += 1
    let released = false
    return () => {
      if (released) return
      released = true
      current.inFlight -= 1
    }
  }

  recordSuccess(providerKey: string): void {
    const current = this.getHealth(providerKey)
    current.consecutiveFailures = 0
    current.cooldownUntilMs = 0
    current.lastErrorType = undefined
    current.lastErrorHint = undefined
    current.totalSuccess += 1
  }

  recordFailure(
    providerKey: string,
    errorType: ErrorType | 'binary_missing',
    hint: string,
    cooldownSec: number,
    nowMs = Date.now(),
  ): void {
    const current = this.getHealth(providerKey)
    current.consecutiveFailures += 1
    current.totalFailures += 1
    current.lastErrorType = errorType === 'binary_missing' ? 'execution_error' : errorType
    current.lastErrorHint = hint
    current.lastErrorAt = new Date(nowMs).toISOString()
    if (cooldownSec > 0) {
      const durationSec = EXTENDED_COOLDOWN_ERRORS.has(current.lastErrorType)
        ? Math.max(cooldownSec, 300)
        : cooldownSec * 2 ** Math.min(current.consecutiveFailures - 1, 2)
      current.cooldownUntilMs = Math.min(nowMs + durationSec * 1_000, Number.MAX_SAFE_INTEGER)
    }
  }

  recordFailover(fromProviderKey: string): void {
    this.getHealth(fromProviderKey).totalFailovers += 1
  }

  resetHealth(providerKey?: string): void {
    const states = providerKey === undefined ? this.health.values() : [this.getHealth(providerKey)]
    for (const current of states) {
      current.consecutiveFailures = 0
      current.cooldownUntilMs = 0
      current.lastErrorType = undefined
      current.lastErrorHint = undefined
      current.lastErrorAt = undefined
    }
  }

  getSnapshot(providerKey: string, nowMs = Date.now()): ProviderHealthSnapshot {
    const current = this.getHealth(providerKey)
    return {
      ...current,
      cooldownRemainingSec: Math.max(0, Math.ceil((current.cooldownUntilMs - nowMs) / 1_000)),
    }
  }

  isFailoverEligibleError(errorType: ErrorType | undefined, fallbackRecommended?: boolean): boolean {
    if (fallbackRecommended === false) return false
    return errorType === 'timeout' || errorType === 'execution_error'
      || (errorType !== undefined && EXTENDED_COOLDOWN_ERRORS.has(errorType))
  }

  planCandidates({
    config, overrides, operation, sessionId, worktree, nowMs = Date.now(), preview = false,
  }: CandidateParams): { candidates: readonly string[]; failoverAllowed: boolean } {
    const explicit = overrides.provider?.trim()
    const rawAffinity = operation === 'resume' && sessionId ? this.getSessionProvider(sessionId) : undefined
    const affinity = rawAffinity && Object.hasOwn(config.providers, rawAffinity) ? rawAffinity : undefined
    const compatible = (key: string) => !worktree || config.providers[key]?.kind === 'builtin_openai'
    const checkWorktree = (key: string) => {
      if (compatible(key)) return
      throw new Error(config.providers[key]?.kind === 'builtin_agy'
        ? WORKTREE_AGY_ERROR
        : 'dsh-subcon: worktree=true 仅支持 builtin_openai 槽位。')
    }
    if (explicit && explicit !== 'auto') {
      resolveDispatchRoute(overrides, config, explicit)
      checkWorktree(explicit)
      return { candidates: [explicit], failoverAllowed: false }
    }
    if (operation === 'resume') {
      const route = resolveDispatchRoute(overrides, config, affinity)
      return { candidates: [route.providerKey], failoverAllowed: false }
    }

    const failoverAllowed = config.failoverEnabled
    const pool = config.workMode === 'load_balance' ? config.loadBalanceProviders
      : [config.slots.primary, ...(config.slots.secondary ? [config.slots.secondary] : [])]
    const available = [...new Set(pool)].filter(compatible)
    const modelProvider = overrides.model ? findProviderByModel(overrides.model, config) : undefined
    const cooldownUntil = (key: string) => this.health.get(key)?.cooldownUntilMs ?? 0
    const sortPool = (keys: readonly string[], allowCoolingBackups: boolean): string[] => {
      const healthy = keys.filter((key) => cooldownUntil(key) <= nowMs)
      const cooling = keys.filter((key) => cooldownUntil(key) > nowMs)
        .sort((a, b) => cooldownUntil(a) - cooldownUntil(b))
      if (!healthy.length) return allowCoolingBackups ? cooling : cooling.slice(0, 1)
      const offset = this.cursor % healthy.length
      if (!preview) this.cursor += 1
      const ordered = [...healthy.slice(offset), ...healthy.slice(0, offset)]
      if (config.loadBalanceStrategy === 'least_busy') {
        ordered.sort((a, b) => (this.health.get(a)?.inFlight ?? 0) - (this.health.get(b)?.inFlight ?? 0))
      }
      return [...ordered, ...cooling]
    }

    let candidates: readonly string[]
    if (modelProvider && compatible(modelProvider)) {
      const remaining = failoverAllowed ? available.filter((key) => key !== modelProvider) : []
      candidates = [modelProvider, ...sortPool(remaining, true)]
    } else if (config.workMode === 'load_balance') {
      candidates = sortPool(available, preview)
    } else {
      const preferred = resolveDispatchRoute(modelProvider ? { ...overrides, model: undefined } : overrides, config).providerKey
      const alternate = failoverAllowed ? available.find((key) => key !== preferred) : undefined
      if (!alternate) checkWorktree(preferred)
      candidates = !alternate ? [preferred]
        : !compatible(preferred) ? [alternate]
        : cooldownUntil(preferred) > nowMs && cooldownUntil(alternate) <= nowMs
          ? [alternate, preferred] : [preferred, alternate]
    }
    if (!candidates.length) {
      throw new Error('dsh-subcon: 负载均衡池没有可用候选，worktree=true 需要配置 builtin_openai 槽位。')
    }
    return { candidates: failoverAllowed ? candidates : candidates.slice(0, 1), failoverAllowed }
  }
}

export const defaultLoadBalancer = new SubconLoadBalancer()
