import type { ResolvedPluginConfig } from './types.ts'

const REDACTED = '[REDACTED]'
const JSON_STRING_TOKEN_RE = /"(?:[^"\\]|\\.)*"/g

/**
 * 收集所有需要从 Codex 子 shell 环境中剔除并做全链路脱敏的环境变量键名。
 */
export function getExcludedEnvKeys(config: ResolvedPluginConfig): string[] {
  const keys = new Set<string>(config.isolatedEnvKeys)
  for (const provider of Object.values(config.providers)) {
    if (provider.envKey && provider.envKey.trim()) {
      keys.add(provider.envKey.trim())
    }
  }
  return [...keys].sort()
}

function lookupEnvValue(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
  caseInsensitive: boolean,
): string | undefined {
  if (!caseInsensitive) {
    return env[key]?.trim() || undefined
  }
  const needle = key.toLowerCase()
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === needle && v?.trim()) {
      return v.trim()
    }
  }
  return undefined
}

/**
 * 从当前进程环境和插件配置 env 中收集实际存在的敏感值，按长度降序去重。
 */
export function collectSecrets(
  config: ResolvedPluginConfig,
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const keys = getExcludedEnvKeys(config)
  const caseInsensitive = platform === 'win32'
  const values = new Set<string>()
  for (const key of keys) {
    const fromConfig = lookupEnvValue(config.env, key, caseInsensitive)
    const fromEnv = lookupEnvValue(env, key, caseInsensitive)
    if (fromConfig) {
      values.add(fromConfig)
    }
    if (fromEnv) {
      values.add(fromEnv)
    }
  }
  return [...values].sort((a, b) => b.length - a.length)
}

export function collectProgressSecrets(config: ResolvedPluginConfig, values = collectSecrets(config)): string[] {
  return [...new Set([...values, ...getExcludedEnvKeys(config)])].sort((a, b) => b.length - a.length)
}

export function redactText(text: string, secrets: readonly string[]): string {
  if (!text || secrets.length === 0) return text
  let out = text
  for (const secret of secrets) {
    if (secret && out.includes(secret)) {
      out = out.split(secret).join(REDACTED)
    }
  }
  return out
}

/**
 * 先对 JSON 字符串字面量解码脱敏，再执行全文替换，避免跨转义的凭据绕过。
 */
export function redactRawText(text: string, secrets: readonly string[]): string {
  if (!text || secrets.length === 0) return text
  let out = text
  if (out.includes('\\')) {
    out = out.replace(JSON_STRING_TOKEN_RE, (token) => {
      try {
        const decoded = JSON.parse(token) as unknown
        if (typeof decoded !== 'string') return token
        const safe = redactText(decoded, secrets)
        return safe === decoded ? token : JSON.stringify(safe)
      } catch {
        return token
      }
    })
  }
  // 同时替换每个 secret 的 JSON 转义形态（应对片段被截断导致缺少闭合引号的场景）
  for (const secret of secrets) {
    if (!secret) continue
    const jsonEscaped = JSON.stringify(secret).slice(1, -1)
    if (jsonEscaped !== secret && out.includes(jsonEscaped)) {
      out = out.split(jsonEscaped).join(REDACTED)
    }
  }
  return redactText(out, secrets)
}

export interface RedactValueResult<T> {
  readonly value: T
  readonly redactedKey: boolean
}

/**
 * 递归脱敏对象键和值，并报告是否命中了对象属性名中的凭据。
 */
export function redactValueInspect<T>(value: T, secrets: readonly string[]): RedactValueResult<T> {
  if (secrets.length === 0 || value === null || value === undefined) {
    return { value, redactedKey: false }
  }
  if (typeof value === 'string') {
    return { value: redactRawText(value, secrets) as T, redactedKey: false }
  }
  if (Array.isArray(value)) {
    let redactedKey = false
    const mapped = value.map((item) => {
      const res = redactValueInspect(item, secrets)
      if (res.redactedKey) redactedKey = true
      return res.value
    })
    return { value: mapped as T, redactedKey }
  }
  if (typeof value === 'object') {
    let redactedKey = false
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const safeKey = redactRawText(k, secrets)
      if (safeKey !== k) {
        redactedKey = true
      }
      const res = redactValueInspect(v, secrets)
      if (res.redactedKey) {
        redactedKey = true
      }
      out[safeKey] = res.value
    }
    return { value: out as T, redactedKey }
  }
  return { value, redactedKey: false }
}

export function redactValue<T>(value: T, secrets: readonly string[]): T {
  return redactValueInspect(value, secrets).value
}
