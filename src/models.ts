import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { stripVTControlCharacters } from 'node:util'
import { MessageChannel } from 'node:worker_threads'
import { resolveAgyCommand } from './agy-cli.ts'
import { buildIsolatedProbeEnv, expandHome, resolveCodexCommand } from './codex-cli.ts'
import { getProviderDisplayName, VALID_EFFORTS } from './config.ts'
import { collectSecrets, redactRawText, redactText } from './redaction.ts'
import { killProcessTree } from './runner.ts'
import type {
  DiscoveredModelEntry,
  EffortLevel,
  ModelsDiscoveryOptions,
  ModelsDiscoveryResponse,
  ProviderConfig,
  ProviderModelsResult,
  ResolvedPluginConfig,
} from './types.ts'

type DiscoveryEnv = Readonly<Record<string, string | undefined>>
type ProviderDiscoveryOptions = Omit<ModelsDiscoveryOptions, 'provider' | 'refresh'>

const MODEL_OUTPUT_LIMIT = 16 * 1024 * 1024
const MODEL_TIMEOUT_MS: Readonly<Record<ProviderConfig['kind'], number>> = {
  builtin_openai: 30_000,
  builtin_agy: 45_000,
  custom_responses: 15_000,
}
const DISCOVERY_ABORTED = '模型列表探测已中止。'
const EMPTY_CATALOG = '模型目录未返回可用模型。'

function modelText(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isEffort(value: unknown): value is EffortLevel {
  return VALID_EFFORTS.some((effort) => effort === value)
}

function uniqueModels(models: readonly DiscoveredModelEntry[]): DiscoveredModelEntry[] {
  const seen = new Set<string>()
  return models.filter(({ id }) => {
    const key = id.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function parseModelEntry(value: unknown, source: DiscoveredModelEntry['source']): DiscoveredModelEntry | undefined {
  if (!isRecord(value)) return undefined
  const id = modelText(value.slug) ?? modelText(value.id)
  if (!id) return undefined
  const label = modelText(value.display_name) ?? modelText(value.label) ?? modelText(value.name)
  const description = modelText(value.description)
  const defaultEffort = value.default_reasoning_level ?? value.defaultEffort
  const effortLevels = value.supported_reasoning_levels ?? value.supportedEfforts
  const supportedEfforts = Array.isArray(effortLevels)
    ? [...new Set(effortLevels.map((level: unknown) => isRecord(level) ? level.effort : level).filter(isEffort))]
    : undefined
  const contextWindow = [value.context_window, value.contextWindow].find(
    (size): size is number => typeof size === 'number' && Number.isFinite(size) && size > 0,
  )
  const priority = value.priority
  return {
    id,
    ...(label === undefined ? {} : { label }),
    ...(description === undefined ? {} : { description }),
    ...(isEffort(defaultEffort) ? { defaultEffort } : {}),
    ...(supportedEfforts === undefined ? {} : { supportedEfforts }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(typeof priority === 'number' && Number.isFinite(priority) ? { priority } : {}),
    ...(value.visibility === 'hide' || value.hidden === true ? { hidden: true } : {}),
    source,
  }
}

function parseModelList(
  payload: unknown,
  source: 'cli' | 'cli_bundled' | 'catalog_file' | 'http_api',
): DiscoveredModelEntry[] {
  const values = Array.isArray(payload) ? payload : isRecord(payload)
    ? (Array.isArray(payload.models) ? payload.models : payload.data)
    : undefined
  if (!Array.isArray(values)) return []
  const acceptsStringIds = source === 'catalog_file' || source === 'http_api'
  const models: DiscoveredModelEntry[] = []
  for (const value of values) {
    const id = acceptsStringIds ? modelText(value) : undefined
    const model = id ? { id, source } : parseModelEntry(value, source)
    if (model) models.push(model)
  }
  models.sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity))
  return models
}

function visibleModels(models: readonly DiscoveredModelEntry[], includeHidden = false): DiscoveredModelEntry[] {
  return uniqueModels(includeHidden ? models : models.filter((model) => !model.hidden))
}

function parseCodexModelList(raw: string, source: 'cli' | 'cli_bundled'): DiscoveredModelEntry[] {
  const first = raw.search(/[\[{]/)
  if (first === -1) return []
  try {
    return parseModelList(JSON.parse(raw.slice(first)), source)
  } catch {
    // 警告行也可能带括号，尝试其后以 JSON 开头的行。
    for (const match of raw.matchAll(/^[\t ]*([\[{])/gm)) {
      const start = match.index + match[0].length - 1
      if (start <= first) continue
      try {
        return parseModelList(JSON.parse(raw.slice(start)), source)
      } catch {
        continue
      }
    }
    return []
  }
}

export function parseCodexModelsOutput(
  raw: string,
  source: 'cli' | 'cli_bundled' = 'cli',
  includeHidden = false,
): DiscoveredModelEntry[] {
  return visibleModels(parseCodexModelList(raw, source), includeHidden)
}

export function parseAgyModelsOutput(raw: string): DiscoveredModelEntry[] {
  const models: DiscoveredModelEntry[] = []
  for (const line of stripVTControlCharacters(raw).split(/\r?\n/)) {
    const text = line.split('\r').map((segment) => segment.trim()).findLast(Boolean)
    if (!text || text.includes('Fetching available models') || /^[\u2800-\u28ff]/u.test(text)) continue
    if (/^(?:[IWEF]\d{4}\s|(?:ERROR|WARNING):|Failed\b|\||Usage:|Wraps:|Error types:|Flags:)/.test(text)) continue
    const match = /^([A-Za-z0-9][A-Za-z0-9._:/-]*)(?:\s{2,}|\t)(.+)$/.exec(text)
    if (match?.[1] && match[2]) {
      models.push({ id: match[1], label: match[2], source: 'cli' })
    } else if (/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(text) && /[-./]/.test(text)) {
      models.push({ id: text, source: 'cli' })
    }
  }
  return uniqueModels(models)
}

export function parseCustomModelsPayload(
  payload: unknown,
  source: 'catalog_file' | 'http_api',
  includeHidden = false,
): DiscoveredModelEntry[] {
  return visibleModels(parseModelList(payload, source), includeHidden)
}

function configuredModelEntries(provider: ProviderConfig): DiscoveredModelEntry[] {
  return (provider.models ?? []).flatMap((entry) => parseModelEntry(entry, 'config') ?? [])
}

export function extractConfiguredModels(provider: ProviderConfig): DiscoveredModelEntry[] {
  const models = configuredModelEntries(provider)
  for (const value of [provider.defaultModel, provider.defaultSeniorModel, provider.defaultJuniorModel]) {
    const id = modelText(value)
    if (id) models.push({ id, source: 'config' })
  }
  return uniqueModels(models)
}

function requireNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error(DISCOVERY_ABORTED)
}

function runModelsCommand(
  argv: readonly string[],
  env: DiscoveryEnv,
  timeoutMs: number,
  graceMs: number,
  signal?: AbortSignal,
  includeStderr = false,
): Promise<string> {
  const [command, ...args] = argv
  requireNotAborted(signal)
  if (!command) throw new Error('缺少模型列表探测程序。')
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let bytes = 0
    let settled = false
    const abort = () => fail(new Error(DISCOVERY_ABORTED))
    const timer = setTimeout(() => fail(new Error(`模型列表命令超时（${timeoutMs} ms）。`)), timeoutMs)

    function finish(): boolean {
      if (settled) return false
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      return true
    }

    function fail(error: Error): void {
      if (!finish()) return
      // 进程组轮询不保持事件循环，独立 CLI 必须等后代进程回收结束再退出。
      const { port1, port2 } = new MessageChannel()
      port1.ref()
      void killProcessTree(child, graceMs).finally(() => {
        port1.close()
        port2.close()
      }).then(() => reject(error), reject)
    }

    function collect(chunk: Buffer, target: Buffer[]): void {
      if (settled) return
      bytes += chunk.length
      if (bytes > MODEL_OUTPUT_LIMIT) {
        fail(new Error('模型列表命令输出超过 16 MB。'))
      } else {
        target.push(chunk)
      }
    }

    child.stdout.on('data', (chunk: Buffer) => collect(chunk, stdout))
    if (includeStderr) child.stderr.on('data', (chunk: Buffer) => collect(chunk, stderr))
    else child.stderr.resume()
    child.once('error', () => fail(new Error('模型列表命令启动或运行失败。')))
    child.once('close', (code, exitSignal) => {
      if (code !== 0) {
        fail(new Error(`模型列表命令执行失败（${exitSignal ?? `退出码 ${code}`}）。`))
        return
      }
      if (!finish()) return
      const output = Buffer.concat(stdout).toString('utf8')
      resolve(stderr.length > 0 ? `${output}\n${Buffer.concat(stderr).toString('utf8')}` : output)
    })
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
  })
}

function getProviderCredential(provider: ProviderConfig, config: ResolvedPluginConfig, env: DiscoveryEnv): string | undefined {
  const key = provider.envKey?.trim()
  if (!key) return undefined
  const lookup = (source: DiscoveryEnv): string | undefined => {
    if (process.platform !== 'win32') return Object.hasOwn(source, key) ? modelText(source[key]) : undefined
    return Object.entries(source).find(([name, value]) => name.toLowerCase() === key.toLowerCase() && value?.trim())?.[1]?.trim()
  }
  return lookup(config.env) ?? lookup(env)
}

function parseCatalogJson(raw: string, error: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    throw new Error(error)
  }
}

async function readCatalogFile(file: string, signal?: AbortSignal): Promise<unknown> {
  const handle = await open(expandHome(file), 'r')
  const chunks: Buffer[] = []
  let bytes = 0
  try {
    while (true) {
      requireNotAborted(signal)
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, MODEL_OUTPUT_LIMIT + 1 - bytes))
      const { bytesRead } = await handle.read(chunk, 0, chunk.length)
      if (bytesRead === 0) break
      bytes += bytesRead
      if (bytes > MODEL_OUTPUT_LIMIT) throw new Error('模型目录文件超过 16 MiB。')
      chunks.push(chunk.subarray(0, bytesRead))
    }
  } finally {
    await handle.close()
  }
  return parseCatalogJson(Buffer.concat(chunks, bytes).toString('utf8'), '模型目录文件未包含有效的 JSON。')
}

async function fetchModelsPayload(
  baseUrl: string,
  credential: string | undefined,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<unknown> {
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    throw new Error('自定义模型接口 baseUrl 无效。')
  }
  if (url.username || url.password) {
    throw new Error('自定义模型接口 baseUrl 不能包含内嵌凭据，请改用 envKey 配置鉴权。')
  }
  const pathname = url.pathname.replace(/\/+$/, '')
  url.pathname = pathname.endsWith('/models') ? pathname : `${pathname}/models`
  const controller = new AbortController()
  const fetchSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const failNetwork = (): never => {
    requireNotAborted(signal)
    if (controller.signal.aborted) throw new Error(`模型接口请求超时（${timeoutMs} ms）。`)
    throw new Error('模型接口网络请求失败。')
  }
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
      },
      signal: fetchSignal,
    }).catch(failNetwork)
    if (!response.ok) throw new Error(`模型接口返回 HTTP ${response.status}。`)
    const tooLarge = '模型接口响应超过 16 MiB。'
    if (Number(response.headers.get('content-length')) > MODEL_OUTPUT_LIMIT) throw new Error(tooLarge)
    const reader = response.body?.getReader()
    const chunks: Uint8Array[] = []
    let bytes = 0
    if (reader) {
      try {
        while (true) {
          const { done, value } = await reader.read().catch(failNetwork)
          if (done) break
          bytes += value.byteLength
          if (bytes > MODEL_OUTPUT_LIMIT) throw new Error(tooLarge)
          chunks.push(value)
        }
      } finally {
        reader.releaseLock()
      }
    }
    return parseCatalogJson(Buffer.concat(chunks, bytes).toString('utf8'), '模型接口未返回有效的 JSON。')
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

interface Catalog {
  readonly source: 'cli' | 'cli_bundled' | 'catalog_file' | 'http_api'
  readonly models: readonly DiscoveredModelEntry[]
}

async function fetchProviderCatalog(
  provider: ProviderConfig,
  config: ResolvedPluginConfig,
  env: DiscoveryEnv,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Catalog> {
  if (provider.kind === 'custom_responses') {
    const catalogFile = provider.modelCatalogFile?.trim()
    if (catalogFile) {
      const payload = await readCatalogFile(catalogFile, signal)
      return { source: 'catalog_file', models: parseModelList(payload, 'catalog_file') }
    }
    const baseUrl = provider.baseUrl?.trim()
    if (!baseUrl) throw new Error('未配置模型目录文件或模型接口地址。')
    const payload = await fetchModelsPayload(baseUrl, getProviderCredential(provider, config, env), timeoutMs, signal)
    return { source: 'http_api', models: parseModelList(payload, 'http_api') }
  }

  const probeEnv = buildIsolatedProbeEnv(config, env)
  if (provider.kind === 'builtin_agy') {
    const { argv } = resolveAgyCommand(config, env)
    const raw = await runModelsCommand([...argv, 'models'], probeEnv, timeoutMs, config.disposeGraceMs, signal, true)
    return { source: 'cli', models: parseAgyModelsOutput(raw) }
  }

  const { argv } = resolveCodexCommand(config, env)
  const args = [...argv, 'debug', 'models']
  try {
    const raw = await runModelsCommand(args, probeEnv, timeoutMs, config.disposeGraceMs, signal)
    const models = parseCodexModelList(raw, 'cli')
    if (models.length > 0) return { source: 'cli', models }
  } catch {
    requireNotAborted(signal)
  }
  const raw = await runModelsCommand([...args, '--bundled'], probeEnv, timeoutMs, config.disposeGraceMs, signal)
  return { source: 'cli_bundled', models: parseCodexModelList(raw, 'cli_bundled') }
}

function getProvider(providerKey: string, config: ResolvedPluginConfig, env: DiscoveryEnv): ProviderConfig {
  if (!Object.hasOwn(config.providers, providerKey)) {
    throw new Error(redactText(`未知模型 Provider：${providerKey}`, collectSecrets(config, env)))
  }
  return config.providers[providerKey]!
}

function providerResult(
  providerKey: string,
  provider: ProviderConfig,
  secrets: readonly string[],
  catalog?: Catalog,
  error?: string,
): ProviderModelsResult {
  const redact = (text: string) => redactRawText(text, secrets)
  const models = catalog?.models ?? extractConfiguredModels(provider)
  return {
    provider: redact(providerKey),
    kind: provider.kind,
    label: redact(provider.label || getProviderDisplayName(provider)),
    ok: catalog !== undefined,
    source: catalog?.source ?? (models.length > 0 ? 'config' : 'none'),
    cached: false,
    fetchedAt: new Date().toISOString(),
    models: models.map((model) => ({
      ...model,
      id: redact(model.id),
      ...(model.label === undefined ? {} : { label: redact(model.label) }),
      ...(model.description === undefined ? {} : { description: redact(model.description) }),
    })),
    ...(error === undefined ? {} : { error: redact(redactText(error, secrets)) }),
  }
}

export async function discoverProviderModels(
  providerKey: string,
  config: ResolvedPluginConfig,
  env: DiscoveryEnv = process.env,
  options: ProviderDiscoveryOptions = {},
): Promise<ProviderModelsResult> {
  const provider = getProvider(providerKey, config, env)
  const secrets = collectSecrets(config, env)
  try {
    requireNotAborted(options.signal)
    const timeoutMs = options.timeoutMs ?? MODEL_TIMEOUT_MS[provider.kind]
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > 2_147_483_647) {
      throw new Error('模型探测 timeoutMs 必须是有效的定时器延迟。')
    }
    const catalog = await fetchProviderCatalog(provider, config, env, timeoutMs, options.signal)
    requireNotAborted(options.signal)
    if (catalog.models.length === 0) throw new Error(EMPTY_CATALOG)
    const models = visibleModels(catalog.models, options.includeHidden)
    const discoveredIds = new Set(catalog.models.map(({ id }) => id.toLowerCase()))
    const configured = configuredModelEntries(provider).filter(({ id }) => !discoveredIds.has(id.toLowerCase()))
    return providerResult(providerKey, provider, secrets, { ...catalog, models: uniqueModels([...models, ...configured]) })
  } catch (err) {
    const message = options.signal?.aborted ? DISCOVERY_ABORTED : err instanceof Error ? err.message : String(err)
    return providerResult(providerKey, provider, secrets, undefined, message)
  }
}

function selectProviders(config: ResolvedPluginConfig, env: DiscoveryEnv, provider?: string): string[] {
  if (provider === undefined || provider === 'all') return Object.keys(config.providers)
  getProvider(provider, config, env)
  return [provider]
}

function modelsResponse(providers: readonly ProviderModelsResult[]): ModelsDiscoveryResponse {
  return { ok: providers.some((provider) => provider.ok), fetchedAt: new Date().toISOString(), providers }
}

function catalogCacheKey(
  providerKey: string,
  provider: ProviderConfig,
  config: ResolvedPluginConfig,
  env: DiscoveryEnv,
  includeHidden = false,
): string {
  const sortedEnv = (values: DiscoveryEnv) => Object.keys(values).sort().map((key) => [key, values[key]])
  const connection = provider.kind === 'custom_responses'
    ? getProviderCredential(provider, config, env)
    : [sortedEnv(env), sortedEnv(config.env), config.isolatedEnvKeys]
  return createHash('sha256').update(JSON.stringify([
    providerKey, includeHidden, config.codexBin, config.agyBin,
    provider.kind, provider.label, provider.providerId, provider.baseUrl, provider.modelCatalogFile, provider.envKey,
    provider.defaultModel, provider.defaultSeniorModel, provider.defaultJuniorModel, provider.models,
    connection, collectSecrets(config, env),
  ])).digest('hex')
}

interface CachedCatalog {
  readonly result: ProviderModelsResult
  readonly expiresAt: number
  readonly sequence: number
}

interface PendingCatalog {
  readonly controller: AbortController
  readonly promise: Promise<ProviderModelsResult>
  waiters: number
}

export class ModelCatalogCache {
  private readonly cached = new Map<string, CachedCatalog>()
  private readonly inFlight = new Map<string, Map<string, PendingCatalog>>()
  private readonly activeControllers = new Set<AbortController>()
  private readonly ttlMs: number
  private sequence = 0

  constructor(ttlMs = 5 * 60_000) {
    this.ttlMs = ttlMs
  }

  async listModels(
    config: ResolvedPluginConfig,
    env: DiscoveryEnv = process.env,
    options: ModelsDiscoveryOptions = {},
  ): Promise<ModelsDiscoveryResponse> {
    const providerKeys = selectProviders(config, env, options.provider)
    const now = performance.now()
    for (const [key, entry] of this.cached) {
      if (entry.expiresAt <= now && !this.inFlight.has(key)) {
        this.cached.delete(key)
      }
    }
    const providers = await Promise.all(providerKeys.map((key) => this.listProvider(key, config, env, options)))
    return modelsResponse(providers)
  }

  clear(): void {
    this.cached.clear()
    this.inFlight.clear()
  }

  dispose(): void {
    for (const controller of this.activeControllers) controller.abort()
    this.clear()
  }

  private async listProvider(
    providerKey: string,
    config: ResolvedPluginConfig,
    env: DiscoveryEnv,
    options: ModelsDiscoveryOptions,
  ): Promise<ProviderModelsResult> {
    const provider = config.providers[providerKey]!
    const cancelled = () => providerResult(providerKey, provider, collectSecrets(config, env), undefined, DISCOVERY_ABORTED)
    const signal = options.signal
    if (signal?.aborted) return cancelled()

    const key = catalogCacheKey(providerKey, provider, config, env, options.includeHidden)
    const cached = this.cached.get(key)
    if (!options.refresh && cached && cached.expiresAt > performance.now()) {
      return { ...cached.result, cached: true }
    }

    const timeoutMs = options.timeoutMs ?? MODEL_TIMEOUT_MS[provider.kind]
    const flightKey = `${options.refresh ? 1 : 0}:${timeoutMs}`
    const flights = this.inFlight.get(key) ?? new Map<string, PendingCatalog>()
    let pending = flights.get(flightKey)
    if (!pending || pending.controller.signal.aborted) {
      const controller = new AbortController()
      this.activeControllers.add(controller)
      const sequence = ++this.sequence
      const promise = discoverProviderModels(providerKey, config, env, { ...options, timeoutMs, signal: controller.signal })
        .then((result) => {
          if (result.ok && !controller.signal.aborted && this.inFlight.get(key) === flights
            && flights.get(flightKey) === flight && (this.cached.get(key)?.sequence ?? 0) < sequence) {
            this.cached.set(key, { result, expiresAt: performance.now() + this.ttlMs, sequence })
          }
          return result
        })
        .finally(() => {
          this.activeControllers.delete(controller)
          if (flights.get(flightKey) === flight) flights.delete(flightKey)
          if (flights.size === 0 && this.inFlight.get(key) === flights) this.inFlight.delete(key)
        })
      const flight: PendingCatalog = { controller, promise, waiters: 0 }
      flights.set(flightKey, flight)
      this.inFlight.set(key, flights)
      pending = flight
    }

    const flight = pending
    flight.waiters++
    if (!signal) return flight.promise
    return new Promise((resolve, reject) => {
      const abort = () => {
        flight.waiters--
        if (flight.waiters === 0) flight.controller.abort()
        else resolve(cancelled())
      }
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
      flight.promise.then((result) => {
        signal.removeEventListener('abort', abort)
        resolve(result)
      }, (err: unknown) => {
        signal.removeEventListener('abort', abort)
        reject(err)
      })
    })
  }
}

export async function discoverModels(
  config: ResolvedPluginConfig,
  env: DiscoveryEnv = process.env,
  options: ModelsDiscoveryOptions = {},
): Promise<ModelsDiscoveryResponse> {
  const keys = selectProviders(config, env, options.provider)
  const providers = await Promise.all(keys.map((key) => discoverProviderModels(key, config, env, options)))
  return modelsResponse(providers)
}
