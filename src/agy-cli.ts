import path from 'node:path'
import {
  expandHome,
  findInDirs,
  getEnvPathValue,
  getPosixExtraBinDirs,
  isExecutableFile,
  resolveWindowsCmdShim,
  type ResolvedCodexBinary,
} from './codex-cli.ts'
import type { EffortLevel, ResolvedPluginConfig, SandboxMode } from './types.ts'

export type ResolvedAgyBinary = ResolvedCodexBinary

export function resolveAgyCommand(
  config: Pick<ResolvedPluginConfig, 'agyBin'>,
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): ResolvedAgyBinary {
  const override = config.agyBin?.trim() || env.DSH_SUBCON_AGY_BIN?.trim() || env.AGY_BIN?.trim()
  const delimiter = platform === 'win32' ? ';' : path.delimiter
  const discovered = override
    ? path.resolve(expandHome(override))
    : findInDirs('agy', getEnvPathValue(env, platform).split(delimiter), platform)
      ?? findInDirs('agy', getPosixExtraBinDirs(platform), platform)

  if (!discovered) {
    throw new Error('dsh-subcon: 未找到 agy CLI。请检查安装，或设置 agyBin / DSH_SUBCON_AGY_BIN。')
  }
  const discoveredPath = path.resolve(discovered)
  if (override && !isExecutableFile(discoveredPath, platform)) {
    throw new Error(`dsh-subcon: 指定的 agy 可执行文件不存在或不可执行：${discoveredPath}`)
  }
  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(discoveredPath)) {
    const argv = resolveWindowsCmdShim(discoveredPath, env, platform, 'agy')
    if (!argv) {
      throw new Error(`dsh-subcon: 无法解析 AGY 的 Windows 包装脚本 ${discoveredPath}，请配置原生 agy.exe 路径。`)
    }
    return { argv, discoveredPath, bypassedCmdWrapper: true }
  }
  return { argv: [discoveredPath], discoveredPath, bypassedCmdWrapper: false }
}

interface AgyArgvOptions {
  readonly agyBase: readonly string[]
  readonly model?: string
  readonly effort?: EffortLevel
  readonly sandbox: SandboxMode
  readonly sessionId?: string
  readonly outputSchemaPath?: string
}

export function buildAgyExecArgv(options: AgyArgvOptions): string[] {
  const argv = [
    ...options.agyBase, '--input-format', 'stream-json',
    '--output-format', 'stream-json', '--disable-slash-commands',
  ]
  if (options.model) argv.push('--model', options.model)
  if (options.effort) argv.push('--effort', options.effort === 'ultra' ? 'max' : options.effort)
  if (options.sandbox === 'danger-full-access') {
    argv.push('--dangerously-skip-permissions')
  } else {
    argv.push('--mode', 'auto', '--sandbox')
  }
  if (options.sessionId) argv.push('--conversation', options.sessionId)
  if (options.outputSchemaPath) argv.push('--json-schema', options.outputSchemaPath)
  return argv
}

export function buildAgyResumeArgv(options: AgyArgvOptions & { readonly sessionId: string }): string[] {
  return buildAgyExecArgv(options)
}

export function buildAgyReviewArgv(options: Omit<AgyArgvOptions, 'sandbox' | 'sessionId'> & {
  readonly sandbox?: SandboxMode
}): string[] {
  return buildAgyExecArgv({ ...options, sandbox: options.sandbox ?? 'read-only' })
}

export function encodeAgyStreamInput(prompt: string, images: readonly string[] = []): string {
  const content = images.length > 0 ? `${prompt}\n\n## 附带图片路径\n${images.join('\n')}` : prompt
  return `${JSON.stringify({ event: 'user', message: { content } })}\n`
}
