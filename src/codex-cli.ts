import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getExcludedEnvKeys } from './redaction.ts'
import type {
  ResolvedPluginConfig,
  ResolvedRoute,
  ReviewMode,
  SandboxMode,
  TaskType,
  WebSearchMode,
} from './types.ts'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
export const PACKAGE_ROOT = path.resolve(MODULE_DIR, '..')
export const SCHEMAS_DIR = path.join(PACKAGE_ROOT, 'schemas')

export const ENGINEERING_SCHEMA_PATH = path.join(SCHEMAS_DIR, 'subcontract_report.schema.json')
export const GENERAL_SCHEMA_PATH = path.join(SCHEMAS_DIR, 'general_report.schema.json')
export const REVIEW_SCHEMA_PATH = path.join(SCHEMAS_DIR, 'review_report.schema.json')

export interface ResolvedCodexBinary {
  readonly argv: readonly string[]
  readonly discoveredPath: string
  readonly bypassedCmdWrapper: boolean
}

export function tomlString(value: string): string {
  return JSON.stringify(value)
}

export function isExecutableFile(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    const st = statSync(filePath)
    if (!st.isFile()) return false
    if (platform === 'win32') return true
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function expandHome(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (trimmed === '~') return os.homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2))
  }
  return trimmed
}

export function getPosixExtraBinDirs(platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'win32') return []
  const home = os.homedir()
  const candidates: string[] = [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.asdf', 'shims'),
    path.join(home, '.mise', 'shims'),
  ]

  const nvmDir = path.join(home, '.nvm', 'versions', 'node')
  if (existsSync(nvmDir)) {
    try {
      const versions = readdirSync(nvmDir).sort().reverse()
      for (const ver of versions) {
        candidates.push(path.join(nvmDir, ver, 'bin'))
      }
    } catch {
      // 忽略不可读目录
    }
  }

  const fnmDir = path.join(home, '.fnm', 'node-versions')
  if (existsSync(fnmDir)) {
    try {
      const versions = readdirSync(fnmDir).sort().reverse()
      for (const ver of versions) {
        candidates.push(path.join(fnmDir, ver, 'installation', 'bin'))
      }
    } catch {
      // 忽略不可读目录
    }
  }

  return candidates.filter((dir) => {
    try {
      return statSync(dir).isDirectory()
    } catch {
      return false
    }
  })
}

export function getEnvPathValue(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): string {
  if (platform !== 'win32') return env.PATH ?? ''
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === 'path' && v) return v
  }
  return ''
}

export function findInDirs(
  binaryName: string,
  dirs: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const exts = platform === 'win32'
    ? ['.exe', '.cmd', '.bat', '']
    : ['']
  for (const dir of dirs) {
    if (!dir) continue
    for (const ext of exts) {
      const full = path.join(dir, `${binaryName}${ext}`)
      if (isExecutableFile(full, platform)) {
        return full
      }
    }
  }
  return undefined
}

function normalizeShimPath(rawToken: string, shimDir: string): string {
  const replaced = rawToken
    .replace(/%~dp0/gi, `${shimDir}${path.sep}`)
    .replace(/%dp0%/gi, `${shimDir}${path.sep}`)
    .replace(/\\/g, path.sep)
  return path.resolve(shimDir, replaced)
}

/**
 * 解析 Windows npm `.cmd` / `.bat` shim，支持 `%dp0%`、`%~dp0` 与 PATH 上的 `node.exe`，
 * 避免无 shell 的 `spawn()` 无法直接执行 `.cmd` 包装脚本。
 */
export function resolveWindowsCmdShim(
  shimPath: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
  binaryName: 'codex' | 'agy' = 'codex',
): readonly [string, string] | null {
  let content: string
  try {
    content = readFileSync(shimPath, 'utf8')
  } catch {
    return null
  }
  const shimDir = path.dirname(shimPath)
  const pathDelimiter = platform === 'win32' ? ';' : path.delimiter

  // 1) 优先匹配显式引号对："<node.exe>" "<...js>"
  const explicitMatch = content.match(
    /"([^"]*node(?:\.exe)?)"\s+(?:%[^\s]+%\s+)*"([^"]+\.(?:c?m?js))"/i,
  )
  if (explicitMatch?.[1] && explicitMatch[2]) {
    const nodeCandidate = normalizeShimPath(explicitMatch[1], shimDir)
    const scriptCandidate = normalizeShimPath(explicitMatch[2], shimDir)
    if (existsSync(nodeCandidate) && existsSync(scriptCandidate)) {
      return [nodeCandidate, scriptCandidate]
    }
  }

  // 2) 匹配标准 npm shim：`"%_prog%" ... "%dp0%\node_modules\...\codex.js"` 或 `node "%~dp0\...\codex.js"`
  const scriptMatches = [
    ...content.matchAll(/"([^"]*(?:%dp0%|%~dp0)[^"]*\.(?:c?m?js))"/gi),
    ...content.matchAll(new RegExp(`"([^"]*${binaryName}\\.(?:c?m?js))"`, 'gi')),
  ]

  let scriptPath: string | null = null
  for (const m of scriptMatches) {
    if (!m[1]) continue
    const candidate = normalizeShimPath(m[1], shimDir)
    if (existsSync(candidate)) {
      scriptPath = candidate
      break
    }
  }
  if (!scriptPath && binaryName === 'codex') {
    // 兜底检查标准 npm 全局安装布局
    const standardCandidate = path.join(shimDir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    if (existsSync(standardCandidate)) {
      scriptPath = standardCandidate
    }
  }
  if (!scriptPath) return null

  const siblingNode = path.join(shimDir, 'node.exe')
  if (existsSync(siblingNode)) {
    return [siblingNode, scriptPath]
  }
  const pathDirs = getEnvPathValue(env, platform).split(pathDelimiter).filter(Boolean)
  const pathNode = findInDirs('node', pathDirs, platform)
  if (pathNode) {
    return [pathNode, scriptPath]
  }
  if (existsSync(process.execPath)) {
    return [process.execPath, scriptPath]
  }
  return null
}

export function resolveCodexCommand(
  config: ResolvedPluginConfig,
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): ResolvedCodexBinary {
  const overrideRaw = config.codexBin
    || env.DSH_SUBCON_CODEX_BIN?.trim()
    || env.CODEX_BRIDGE_BIN?.trim()
    || ''

  let discovered: string | undefined
  if (overrideRaw) {
    const expanded = path.resolve(expandHome(overrideRaw))
    if (!isExecutableFile(expanded, platform)) {
      throw new Error(`dsh-subcon: 指定的 codex 可执行文件不存在或不可执行：${expanded}`)
    }
    discovered = expanded
  } else {
    const delimiter = platform === 'win32' ? ';' : path.delimiter
    const pathEntries = getEnvPathValue(env, platform).split(delimiter).filter(Boolean)
    discovered = findInDirs('codex', pathEntries, platform)
    if (!discovered && platform !== 'win32') {
      discovered = findInDirs('codex', getPosixExtraBinDirs(platform), platform)
    }
  }

  if (!discovered) {
    throw new Error(
      'dsh-subcon: 未在 PATH 或常见安装目录中找到 codex CLI。请确认已安装 Codex CLI，或在插件配置中设置 codexBin / 环境变量 DSH_SUBCON_CODEX_BIN。',
    )
  }

  if (
    platform === 'win32'
    && (discovered.toLowerCase().endsWith('.cmd') || discovered.toLowerCase().endsWith('.bat'))
  ) {
    const resolvedShim = resolveWindowsCmdShim(discovered, env, platform)
    if (resolvedShim) {
      return {
        argv: resolvedShim,
        discoveredPath: discovered,
        bypassedCmdWrapper: true,
      }
    }
    throw new Error(
      `dsh-subcon: 无法解析 Windows 包装脚本 ${discovered} 对应的 node 与 codex 入口脚本。请配置原生 codex.exe 路径或使用标准 npm 安装布局。`,
    )
  }

  return {
    argv: [discovered],
    discoveredPath: discovered,
    bypassedCmdWrapper: false,
  }
}

export function validateCwd(rawCwd: string): string {
  const trimmed = rawCwd.trim()
  if (!trimmed) {
    throw new Error('dsh-subcon: 参数 cwd 不能为空。')
  }
  const resolved = path.resolve(expandHome(trimmed))
  let st
  try {
    st = statSync(resolved)
  } catch {
    throw new Error(`dsh-subcon: 工作目录不存在：${resolved}`)
  }
  if (!st.isDirectory()) {
    throw new Error(`dsh-subcon: 工作目录路径不是目录：${resolved}`)
  }
  return resolved
}

export function validateImagePaths(images: readonly string[] | undefined): string[] {
  if (!images || images.length === 0) return []
  const resolved: string[] = []
  for (const raw of images) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const full = path.resolve(expandHome(trimmed))
    let st
    try {
      st = statSync(full)
    } catch {
      throw new Error(`dsh-subcon: 附带图片文件不存在：${full}`)
    }
    if (!st.isFile()) {
      throw new Error(`dsh-subcon: 附带图片路径不是文件：${full}`)
    }
    resolved.push(full)
  }
  return resolved
}

function keyMatchesSet(
  key: string,
  set: ReadonlySet<string>,
  caseInsensitive: boolean,
): boolean {
  return set.has(caseInsensitive ? key.toLowerCase() : key)
}

function setEnvKeyNormalized(
  target: Record<string, string>,
  key: string,
  value: string,
  caseInsensitive: boolean,
): void {
  if (caseInsensitive) {
    const needle = key.toLowerCase()
    for (const existing of Object.keys(target)) {
      if (existing.toLowerCase() === needle && existing !== key) {
        delete target[existing]
      }
    }
  }
  target[key] = value
}

function readEnvKeyNormalized(
  source: Readonly<Record<string, string | undefined>>,
  key: string,
  caseInsensitive: boolean,
): string | undefined {
  if (!caseInsensitive) return source[key]
  const needle = key.toLowerCase()
  for (const [k, v] of Object.entries(source)) {
    if (k.toLowerCase() === needle) return v
  }
  return undefined
}

/**
 * 构建不含任何已配置路由/隔离凭据的纯净探测环境（用于 git 探测与健康检查）。
 */
export function buildIsolatedProbeEnv(
  config: ResolvedPluginConfig,
  baseEnv: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const caseInsensitive = platform === 'win32'
  const excludedSet = new Set(
    getExcludedEnvKeys(config).map((k) => (caseInsensitive ? k.toLowerCase() : k)),
  )
  const probeEnv: Record<string, string> = {}

  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue
    if (keyMatchesSet(k, excludedSet, caseInsensitive)) continue
    setEnvKeyNormalized(probeEnv, k, v, caseInsensitive)
  }

  for (const [k, v] of Object.entries(config.env)) {
    if (keyMatchesSet(k, excludedSet, caseInsensitive)) continue
    setEnvKeyNormalized(probeEnv, k, v, caseInsensitive)
  }

  if (platform !== 'win32') {
    const currentParts = (probeEnv.PATH ?? '').split(path.delimiter).filter(Boolean)
    const seen = new Set(currentParts)
    for (const dir of getPosixExtraBinDirs(platform)) {
      if (!seen.has(dir)) {
        seen.add(dir)
        currentParts.push(dir)
      }
    }
    probeEnv.PATH = currentParts.join(path.delimiter)
  }

  return probeEnv
}

export function isGitRepo(
  cwd: string,
  env?: Readonly<Record<string, string | undefined>>,
): boolean {
  try {
    const res = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd,
      ...(env ? { env } : {}),
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 5000,
    })
    return res.status === 0 && res.stdout.trim().toLowerCase() === 'true'
  } catch {
    return false
  }
}

function mergeNoProxy(existing: string | undefined, hosts: readonly string[]): string {
  const seen = new Set<string>()
  const out: string[] = []
  const add = (entry: string) => {
    const trimmed = entry.trim()
    if (!trimmed) return
    const key = trimmed.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(trimmed)
    }
  }
  if (existing) {
    for (const part of existing.split(',')) add(part)
  }
  for (const host of hosts) add(host)
  return out.join(',')
}

export function buildSubprocessEnv(
  config: ResolvedPluginConfig,
  route: ResolvedRoute,
  baseEnv: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const caseInsensitive = platform === 'win32'
  const childEnv = buildIsolatedProbeEnv(config, baseEnv, platform)

  // 仅当当前路由的 Provider 需要自定义 API Key 时，定向注入该 Provider 自身的 Key
  const activeKey = route.provider.kind === 'builtin_agy' ? undefined : route.provider.envKey?.trim()
  if (activeKey) {
    const val =
      readEnvKeyNormalized(config.env, activeKey, caseInsensitive)
      ?? readEnvKeyNormalized(baseEnv, activeKey, caseInsensitive)
    if (val) {
      setEnvKeyNormalized(childEnv, activeKey, val, caseInsensitive)
    }
  }

  if (route.provider.noProxyHosts && route.provider.noProxyHosts.length > 0) {
    const existingNoProxy =
      readEnvKeyNormalized(childEnv, 'NO_PROXY', caseInsensitive)
      ?? readEnvKeyNormalized(childEnv, 'no_proxy', caseInsensitive)
    const merged = mergeNoProxy(existingNoProxy, route.provider.noProxyHosts)
    if (caseInsensitive) {
      setEnvKeyNormalized(childEnv, 'NO_PROXY', merged, true)
    } else {
      childEnv.NO_PROXY = merged
      childEnv.no_proxy = merged
    }
  }

  return childEnv
}

export interface CommonArgsOptions {
  readonly config: ResolvedPluginConfig
  readonly route: ResolvedRoute
  readonly networkAccess: boolean
  readonly webSearch: WebSearchMode
  readonly isolationMode: boolean
  readonly developerInstructions?: string
}

export function buildCommonConfigArgs(options: CommonArgsOptions): string[] {
  const { config, route, networkAccess, isolationMode } = options
  const provider = route.provider
  const isCustom = provider.kind === 'custom_responses'
  const args: string[] = []

  if (isolationMode || isCustom) {
    args.push('--ignore-user-config')
  }

  if (route.effort) {
    args.push('-c', `model_reasoning_effort=${tomlString(route.effort)}`)
  }

  if (isCustom) {
    const pid = provider.providerId
    const seg = /^[A-Za-z0-9_-]+$/.test(pid) ? pid : tomlString(pid)
    const prefix = `model_providers.${seg}`
    args.push(
      '-c', `model_provider=${tomlString(pid)}`,
      '-c', `${prefix}.name=${tomlString(pid)}`,
      '-c', `${prefix}.base_url=${tomlString(provider.baseUrl ?? '')}`,
      '-c', `${prefix}.wire_api=${tomlString(provider.wireApi ?? 'responses')}`,
      '-c', `${prefix}.requires_openai_auth=${provider.requiresOpenaiAuth ? 'true' : 'false'}`,
      '-c', `${prefix}.supports_websockets=${provider.supportsWebsockets ? 'true' : 'false'}`,
    )
    if (provider.envKey) {
      args.push('-c', `${prefix}.env_key=${tomlString(provider.envKey)}`)
    }
    if (provider.modelCatalogFile) {
      args.push('-c', `model_catalog_json=${tomlString(provider.modelCatalogFile)}`)
    }
    const matchedModel = provider.models?.find(
      (m) => route.model && m.id.toLowerCase() === route.model.toLowerCase(),
    )
    if (matchedModel?.contextWindow !== undefined) {
      args.push('-c', `model_context_window=${matchedModel.contextWindow}`)
    }
  } else if (isolationMode) {
    args.push('-c', 'model_provider="openai"')
  }

  if (provider.reasoningSummary) {
    args.push('-c', `model_reasoning_summary=${tomlString(provider.reasoningSummary)}`)
  }
  if (provider.supportsVerbosity && provider.verbosity) {
    args.push('-c', `model_verbosity=${tomlString(provider.verbosity)}`)
  }

  const effectiveWebSearch = provider.supportsWebSearch ? options.webSearch : 'disabled'
  const excludedKeys = getExcludedEnvKeys(config)
  if (excludedKeys.length > 0) {
    const excludedList = excludedKeys.map((k) => tomlString(k)).join(',')
    args.push('-c', `shell_environment_policy.exclude=[${excludedList}]`)
  }
  if (config.shellEnvironmentInherit) {
    args.push('-c', `shell_environment_policy.inherit=${tomlString(config.shellEnvironmentInherit)}`)
  }

  args.push(
    '-c', `sandbox_workspace_write.network_access=${networkAccess ? 'true' : 'false'}`,
    '-c', `web_search=${tomlString(effectiveWebSearch)}`,
  )

  if (options.developerInstructions?.trim()) {
    args.push('-c', `developer_instructions=${tomlString(options.developerInstructions.trim())}`)
  }

  return args
}

export function resolveEffectiveWebSearch(
  requested: WebSearchMode | undefined,
  defaultMode: WebSearchMode,
  networkAccess: boolean,
  supportsWebSearch: boolean,
): WebSearchMode {
  if (!supportsWebSearch) return 'disabled'
  if (requested) return requested
  if (!networkAccess) return 'disabled'
  return defaultMode
}

export function getBuiltinSchemaPath(taskType: TaskType): string {
  return taskType === 'general' ? GENERAL_SCHEMA_PATH : ENGINEERING_SCHEMA_PATH
}

export function loadJsonSchemaFile(schemaPath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(schemaPath, 'utf8')) as Record<string, unknown>
}

export interface ExecArgvOptions {
  readonly codexBase: readonly string[]
  readonly commonArgs: readonly string[]
  readonly model?: string
  readonly cwd: string
  readonly images: readonly string[]
  readonly sandbox: SandboxMode
  readonly worktree: boolean
  readonly inGit: boolean
  readonly ephemeral: boolean
  readonly outputSchemaPath?: string
  readonly outputFile?: string
}

export function buildExecArgv(options: ExecArgvOptions): string[] {
  const argv: string[] = [...options.codexBase, 'exec', ...options.commonArgs]
  if (options.model) {
    argv.push('-m', options.model)
  }
  argv.push('-C', options.cwd)
  for (const img of options.images) {
    argv.push('-i', img)
  }
  if (options.sandbox === 'read-only') {
    argv.push('-s', 'read-only', '-c', 'approval_policy="never"')
  } else if (options.sandbox === 'workspace-write') {
    argv.push('--approve-for-me')
  } else {
    argv.push('--dangerously-bypass-approvals-and-sandbox')
  }
  if (options.worktree) {
    argv.push('--worktree')
  }
  if (!options.inGit) {
    argv.push('--skip-git-repo-check')
  }
  if (options.ephemeral) {
    argv.push('--ephemeral')
  }
  if (options.outputSchemaPath) {
    argv.push('--output-schema', options.outputSchemaPath)
  }
  if (options.outputFile) {
    argv.push('-o', options.outputFile)
  }
  argv.push('--json', '-')
  return argv
}

export interface ResumeArgvOptions {
  readonly codexBase: readonly string[]
  readonly commonArgs: readonly string[]
  readonly model?: string
  readonly cwd: string
  readonly sessionId: string
  readonly images: readonly string[]
  readonly sandbox: SandboxMode
  readonly inGit: boolean
  readonly outputSchemaPath?: string
  readonly outputFile?: string
}

export function buildResumeArgv(options: ResumeArgvOptions): string[] {
  // 在 `exec` 父命令位置显式传递 `-C <cwd>`，确保 Codex 按本次请求的工作目录续跑
  const argv: string[] = [...options.codexBase, 'exec', '-C', options.cwd, 'resume', ...options.commonArgs]
  if (options.model) {
    argv.push('-m', options.model)
  }
  for (const img of options.images) {
    argv.push('-i', img)
  }
  if (options.sandbox === 'danger-full-access') {
    argv.push('--dangerously-bypass-approvals-and-sandbox')
  } else {
    argv.push('-c', `sandbox_mode=${tomlString(options.sandbox)}`, '-c', 'approval_policy="never"')
  }
  if (!options.inGit) {
    argv.push('--skip-git-repo-check')
  }
  if (options.outputSchemaPath) {
    argv.push('--output-schema', options.outputSchemaPath)
  }
  if (options.outputFile) {
    argv.push('-o', options.outputFile)
  }
  argv.push('--json', '--', options.sessionId, '-')
  return argv
}

export interface ReviewArgvOptions {
  readonly codexBase: readonly string[]
  readonly commonArgs: readonly string[]
  readonly model?: string
  readonly mode: ReviewMode
  readonly target?: string
  readonly sandbox: SandboxMode
  readonly outputSchemaPath?: string
  readonly outputFile?: string
}

export function buildReviewArgv(options: ReviewArgvOptions): string[] {
  const argv: string[] = [...options.codexBase, 'exec', 'review', ...options.commonArgs]
  if (options.model) {
    argv.push('-m', options.model)
  }
  if (options.sandbox === 'danger-full-access') {
    argv.push('--dangerously-bypass-approvals-and-sandbox')
  } else {
    argv.push('-c', `sandbox_mode=${tomlString(options.sandbox)}`, '-c', 'approval_policy="never"')
  }
  argv.push('--ephemeral')
  if (options.outputSchemaPath) {
    argv.push('--output-schema', options.outputSchemaPath)
  }
  if (options.outputFile) {
    argv.push('-o', options.outputFile)
  }
  argv.push('--json')
  if (options.mode === 'uncommitted') {
    argv.push('--uncommitted')
  } else if (options.mode === 'base' && options.target) {
    argv.push('--base', options.target)
  } else if (options.mode === 'commit' && options.target) {
    argv.push('--commit', options.target)
  }
  return argv
}
