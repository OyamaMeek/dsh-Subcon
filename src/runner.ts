import { spawn, spawnSync, type ChildProcess, type SpawnSyncReturns } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import {
  buildCommonConfigArgs,
  buildExecArgv,
  buildIsolatedProbeEnv,
  buildResumeArgv,
  buildReviewArgv,
  buildSubprocessEnv,
  getBuiltinSchemaPath,
  isGitRepo,
  loadJsonSchemaFile,
  resolveCodexCommand,
  resolveEffectiveWebSearch,
  REVIEW_SCHEMA_PATH,
  validateCwd,
  validateImagePaths,
} from './codex-cli.ts'
import { resolveDispatchRoute, VALID_REVIEW_MODES, VALID_SANDBOXES, VALID_TASK_TYPES } from './config.ts'
import {
  classifyCodexError,
  decodeAgentText,
  isValidCodexEvent,
  JsonlStreamAggregator,
} from './jsonl.ts'
import {
  packageResumePrompt,
  packageReviewInstructions,
  packageStructuredReviewPrompt,
  packageSubcontractPrompt,
} from './packager.ts'
import { collectSecrets, redactRawText, redactText, redactValue } from './redaction.ts'
import { validateAgainstJsonSchema } from './schema-validator.ts'
import type {
  CodexDryRunResult,
  CodexExecutionResult,
  CodexHealthResult,
  CodexRunResponse,
  ResolvedPluginConfig,
  ResolvedRoute,
  ResumeRequest,
  ReviewMode,
  ReviewRequest,
  SandboxMode,
  SubcontractRequest,
  TaskType,
  TimeoutReason,
} from './types.ts'

const RAW_OUTPUT_LIMIT = 12_000
const STDERR_TAIL_LIMIT = 2_000
const STDERR_BUFFER_LIMIT = 64 * 1024
const STDOUT_LINE_BUFFER_LIMIT = 256 * 1024
const SESSION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface RunningExecutionHandle {
  readonly result: Promise<CodexExecutionResult>
  cancel(): Promise<void>
}

export interface KillProcessTreeOptions {
  readonly platform?: NodeJS.Platform
  readonly runTaskkill?: (pid: number) => Pick<SpawnSyncReturns<string>, 'status' | 'error'>
}

function assertInList<T extends string>(field: string, value: string, allowed: readonly T[]): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new Error(`dsh-subcon: 无效的 ${field}="${value}"，可选值：${allowed.join(', ')}`)
  }
  return value as T
}

function resolveOptionalNonNeg(value: number | undefined, fallback: number, field: string): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`dsh-subcon: ${field} 必须为有限的非负数值。`)
  }
  return value
}

function makeRouteView(route: ResolvedRoute): CodexExecutionResult['route'] {
  return {
    slot: route.slot,
    provider: route.providerKey,
    tier: route.tier,
    model: route.model ?? null,
    effort: route.effort ?? null,
  }
}

function isPosixProcessGroupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    // ESRCH 表示整个进程组已不存在；EPERM 表示存在但无权发信号（仍存活）
    return code !== 'ESRCH'
  }
}

function waitForPosixGroupExit(pgid: number, maxWaitMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (!isPosixProcessGroupAlive(pgid)) {
      resolve(true)
      return
    }
    const deadline = performance.now() + maxWaitMs
    const iv = setInterval(() => {
      if (!isPosixProcessGroupAlive(pgid)) {
        clearInterval(iv)
        resolve(true)
        return
      }
      if (performance.now() >= deadline) {
        clearInterval(iv)
        resolve(false)
      }
    }, 25)
    iv.unref?.()
  })
}

export async function killProcessTree(
  child: ChildProcess,
  graceMs: number,
  options: KillProcessTreeOptions = {},
): Promise<void> {
  const pid = child.pid
  if (!pid) return
  const platform = options.platform ?? process.platform

  const exitPromise = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve()
      return
    }
    const onDone = () => resolve()
    child.once('exit', onDone)
    child.once('close', onDone)
  })

  if (platform === 'win32') {
    const taskkillRes = options.runTaskkill
      ? options.runTaskkill(pid)
      : spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          encoding: 'utf8',
          timeout: 5000,
        })

    // taskkill 返回 128 通常表示进程已不存在；其余非零或 error 需主动回退直接 kill
    const failed = Boolean(taskkillRes.error)
      || (taskkillRes.status !== 0 && taskkillRes.status !== 128)
    if (failed) {
      try {
        child.kill('SIGKILL')
      } catch {
        // 忽略已退出进程
      }
    }

    await Promise.race([
      exitPromise,
      new Promise<void>((resolve) => setTimeout(resolve, Math.max(graceMs, 250))),
    ])
    return
  }

  // POSIX: 必须基于整个进程组 (-pid) 是否仍存活判断是否升级 SIGKILL，
  // 防止主进程先退出但孙进程忽略 SIGTERM 并继续持有 stdout/stderr 导致挂起。
  if (!isPosixProcessGroupAlive(pid) && (child.exitCode !== null || child.signalCode !== null)) {
    return
  }

  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    try {
      child.kill('SIGTERM')
    } catch {
      // 忽略已退出进程
    }
  }

  const groupExitedGracefully = await waitForPosixGroupExit(pid, graceMs)
  if (!groupExitedGracefully) {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      try {
        child.kill('SIGKILL')
      } catch {
        // 忽略已退出进程
      }
    }
    await waitForPosixGroupExit(pid, 1000)
  }

  await Promise.race([
    exitPromise,
    new Promise<void>((resolve) => setTimeout(resolve, 250)),
  ])
}

/**
 * 限制诊断缓冲区大小，同时在截断边界保留重叠窗口并先做全量/转义脱敏，避免跨 chunk 凭据泄露。
 */
function appendBoundedStderr(
  current: string,
  chunk: string,
  secrets: readonly string[],
): string {
  const combined = current + chunk
  if (combined.length <= STDERR_BUFFER_LIMIT) {
    return combined
  }
  const safeCombined = redactRawText(combined, secrets)
  return safeCombined.slice(-STDERR_BUFFER_LIMIT)
}

interface SubprocessRunParams {
  readonly operation: 'subcontract' | 'resume' | 'review'
  readonly argv: readonly string[]
  readonly cwd: string
  readonly stdinText: string | null
  readonly outputFile?: string
  readonly cleanupDir?: string
  readonly parseStructured: boolean
  readonly expectedSchema?: Readonly<Record<string, unknown>>
  readonly sandbox: SandboxMode
  readonly isolated: boolean
  readonly ephemeral: boolean
  readonly route: ResolvedRoute
  readonly config: ResolvedPluginConfig
  readonly idleTimeoutSec: number
  readonly firstEventTimeoutSec: number
  readonly maxTotalTimeoutSec: number
  readonly signal?: AbortSignal
}

function runCodexSubprocess(params: SubprocessRunParams): RunningExecutionHandle {
  const {
    operation,
    argv,
    cwd,
    stdinText,
    outputFile,
    cleanupDir,
    parseStructured,
    expectedSchema,
    sandbox,
    isolated,
    ephemeral,
    route,
    config,
    idleTimeoutSec,
    firstEventTimeoutSec,
    maxTotalTimeoutSec,
    signal,
  } = params

  const secrets = collectSecrets(config)
  const routeView = makeRouteView(route)

  const cleanupTmp = () => {
    if (!cleanupDir) return
    try {
      rmSync(cleanupDir, { recursive: true, force: true })
    } catch {
      // 忽略清理异常
    }
  }

  if (signal?.aborted) {
    cleanupTmp()
    const abortedResult: CodexExecutionResult = {
      ok: false,
      operation,
      cwd,
      exitCode: -1,
      elapsedSec: 0,
      sessionId: null,
      output: '',
      usage: null,
      eventCount: 0,
      commandsTotal: 0,
      route: routeView,
      sandbox,
      isolated,
      ephemeral,
      errorType: 'cancelled',
      fallbackRecommended: false,
      hint: 'Codex 外包任务在启动前已取消。',
    }
    return {
      result: Promise.resolve(abortedResult),
      cancel: async () => {},
    }
  }

  let child: ChildProcess | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let terminationState:
    | { readonly kind: 'cancelled' }
    | { readonly kind: 'timeout'; readonly reason: TimeoutReason; readonly idleSec: number }
    | null = null
  let terminationPromise: Promise<void> | null = null
  let forceSettleAfterKill: (() => void) | null = null

  const stopTimer = () => {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  const initiateTermination = (
    nextState: NonNullable<typeof terminationState>,
  ): Promise<void> => {
    // 锁定首次终止原因（例如超时后并发取消不会覆盖为 cancelled），并共享同一清理 Promise
    if (!terminationState) {
      terminationState = nextState
    }
    stopTimer()
    if (terminationPromise) return terminationPromise
    if (!child) return Promise.resolve()

    const targetChild = child
    terminationPromise = killProcessTree(targetChild, config.disposeGraceMs).finally(() => {
      // 若进程组已清理完毕但底层管道仍未触发 close，主动销毁管道并完成结算
      setTimeout(() => {
        forceSettleAfterKill?.()
      }, 150).unref?.()
    })
    return terminationPromise
  }

  const resultPromise = new Promise<CodexExecutionResult>((resolve) => {
    const startedMs = performance.now()
    let lastActivityMs = startedMs
    let validEventsSeen = 0
    let settled = false

    const aggregator = new JsonlStreamAggregator()
    let rawStdoutTail = ''
    let stdoutBuffer = ''
    let stderrBuffer = ''

    const childEnv = buildSubprocessEnv(config, route)
    const [cmd, ...cmdArgs] = argv
    if (!cmd) {
      cleanupTmp()
      resolve({
        ok: false,
        operation,
        cwd,
        exitCode: -1,
        elapsedSec: 0,
        sessionId: null,
        output: '',
        usage: null,
        eventCount: 0,
        commandsTotal: 0,
        route: routeView,
        sandbox,
        isolated,
        ephemeral,
        errorType: 'execution_error',
        fallbackRecommended: true,
        hint: '未能构建有效的 codex 启动命令。',
      })
      return
    }

    const onAbort = () => {
      void initiateTermination({ kind: 'cancelled' })
    }

    const finalize = (exitCode: number, spawnError?: Error) => {
      if (settled) return
      settled = true
      stopTimer()
      signal?.removeEventListener('abort', onAbort)

      const elapsedSec = Math.round(((performance.now() - startedMs) / 1000) * 100) / 100
      // 对拼接后的完整 stderr 统一执行跨分块 + JSON 转义脱敏，再截取诊断尾部
      const safeStderr = redactRawText(stderrBuffer, secrets)
      const parsed = aggregator.summary()

      let finalOutput = parsed.lastAgentText ?? ''
      let finalStructured = parsed.lastAgentStructured
      let secretKeyBlocked = parsed.secretKeyBlocked

      if (outputFile && existsSync(outputFile)) {
        try {
          const fileText = readFileSync(outputFile, 'utf8')
          if (fileText.trim()) {
            const decoded = decodeAgentText(fileText, secrets, parseStructured)
            finalOutput = decoded.text
            finalStructured = decoded.structured
            secretKeyBlocked = Boolean(decoded.secretKeyBlocked)
          }
        } catch {
          // 忽略末消息读取失败，回退事件流内容
        }
      }

      if (!finalOutput && rawStdoutTail.trim()) {
        const decoded = decodeAgentText(rawStdoutTail, secrets, parseStructured)
        finalOutput = decoded.text
        if (!finalStructured) {
          finalStructured = decoded.structured
          secretKeyBlocked = Boolean(decoded.secretKeyBlocked)
        }
      }

      cleanupTmp()

      if (spawnError) {
        resolve({
          ok: false,
          operation,
          cwd,
          exitCode: -1,
          elapsedSec,
          sessionId: parsed.sessionId,
          output: redactRawText(finalOutput, secrets).slice(-RAW_OUTPUT_LIMIT),
          usage: parsed.usage,
          eventCount: parsed.eventCount,
          commandsTotal: parsed.commandsTotal,
          route: routeView,
          sandbox,
          isolated,
          ephemeral,
          errorType: 'execution_error',
          fallbackRecommended: true,
          hint: redactText(`启动 Codex 进程失败：${spawnError.message}`, secrets),
          ...(safeStderr ? { stderrTail: safeStderr.slice(-STDERR_TAIL_LIMIT) } : {}),
        })
        return
      }

      const timedOut = terminationState?.kind === 'timeout'
      const cancelled = terminationState?.kind === 'cancelled'
      const timeoutReason = terminationState?.kind === 'timeout' ? terminationState.reason : undefined
      const finalIdleSec = terminationState?.kind === 'timeout' ? terminationState.idleSec : undefined
      const processOk = !timedOut && !cancelled && exitCode === 0

      if (processOk) {
        if (parseStructured) {
          if (secretKeyBlocked) {
            resolve({
              ok: false,
              operation,
              cwd,
              exitCode: 0,
              elapsedSec,
              sessionId: parsed.sessionId,
              output: redactRawText(finalOutput, secrets).slice(-RAW_OUTPUT_LIMIT),
              usage: parsed.usage,
              eventCount: parsed.eventCount,
              commandsTotal: parsed.commandsTotal,
              route: routeView,
              sandbox,
              isolated,
              ephemeral,
              errorType: 'execution_error',
              fallbackRecommended: false,
              hint: 'Codex 返回的 JSON 对象属性名命中了已配置的敏感凭据，为避免脱蔽破坏 Schema 结构，已拒绝发布该结构化输出。',
            })
            return
          }

          if (!finalStructured) {
            resolve({
              ok: false,
              operation,
              cwd,
              exitCode: 0,
              elapsedSec,
              sessionId: parsed.sessionId,
              output: redactRawText(finalOutput, secrets).slice(-RAW_OUTPUT_LIMIT),
              schemaWarning: 'Codex 回复未能解析为严格 JSON 对象。',
              usage: parsed.usage,
              eventCount: parsed.eventCount,
              commandsTotal: parsed.commandsTotal,
              route: routeView,
              sandbox,
              isolated,
              ephemeral,
              errorType: 'execution_error',
              fallbackRecommended: true,
              hint: '本次请求要求结构化 JSON 输出，但 Codex 最终回复无法解析为合法 JSON 对象。',
            })
            return
          }

          if (expectedSchema) {
            const validation = validateAgainstJsonSchema(finalStructured, expectedSchema)
            if (!validation.valid) {
              resolve({
                ok: false,
                operation,
                cwd,
                exitCode: 0,
                elapsedSec,
                sessionId: parsed.sessionId,
                output: redactRawText(finalOutput, secrets).slice(-RAW_OUTPUT_LIMIT),
                schemaWarning: `结构化输出未通过 Schema 校验：${validation.errors.join('; ')}`,
                usage: parsed.usage,
                eventCount: parsed.eventCount,
                commandsTotal: parsed.commandsTotal,
                route: routeView,
                sandbox,
                isolated,
                ephemeral,
                errorType: 'execution_error',
                fallbackRecommended: true,
                hint: `Codex 返回的 JSON 未满足声明的 Schema 契约：${validation.errors.join('; ')}`,
              })
              return
            }
          }
        }

        resolve({
          ok: true,
          operation,
          cwd,
          exitCode: 0,
          elapsedSec,
          sessionId: parsed.sessionId,
          output: redactRawText(finalOutput, secrets).slice(-RAW_OUTPUT_LIMIT),
          ...(finalStructured ? { structured: finalStructured } : {}),
          usage: parsed.usage,
          eventCount: parsed.eventCount,
          commandsTotal: parsed.commandsTotal,
          route: routeView,
          sandbox,
          isolated,
          ephemeral,
        })
        return
      }

      const classified = classifyCodexError({
        exitCode,
        stderrText: safeStderr,
        eventErrors: parsed.errors,
        timedOut,
        cancelled,
        timeoutReason,
        idleSec: finalIdleSec,
        idleTimeoutSec,
        elapsedSec,
        firstEventTimeoutSec,
      })

      resolve({
        ok: false,
        operation,
        cwd,
        exitCode,
        elapsedSec,
        sessionId: parsed.sessionId,
        output: redactRawText(finalOutput, secrets).slice(-RAW_OUTPUT_LIMIT),
        ...(finalStructured ? { structured: finalStructured } : {}),
        usage: parsed.usage,
        eventCount: parsed.eventCount,
        commandsTotal: parsed.commandsTotal,
        route: routeView,
        sandbox,
        isolated,
        ephemeral,
        errorType: classified.errorType,
        ...(timedOut ? { timeoutReason, idleSec: finalIdleSec } : {}),
        fallbackRecommended: classified.fallbackRecommended,
        hint: classified.hint,
        ...(parsed.errors.length > 0 ? { eventErrors: parsed.errors } : {}),
        ...(safeStderr ? { stderrTail: safeStderr.slice(-STDERR_TAIL_LIMIT) } : {}),
      })
    }

    forceSettleAfterKill = () => {
      if (settled) return
      try {
        child?.stdout?.destroy()
        child?.stderr?.destroy()
      } catch {
        // 忽略
      }
      finalize(child?.exitCode ?? -1)
    }

    const handleStdoutLine = (line: string) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let evt: Record<string, unknown> | null = null
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed) as unknown
          if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
            evt = parsed as Record<string, unknown>
          }
        } catch {
          evt = null
        }
      }

      lastActivityMs = performance.now()
      if (evt && isValidCodexEvent(evt)) {
        validEventsSeen += 1
        let decodedAgent
        const item = evt.item
        if (
          typeof item === 'object'
          && item !== null
          && !Array.isArray(item)
          && String((item as Record<string, unknown>).type ?? '').toLowerCase() === 'agent_message'
          && typeof (item as Record<string, unknown>).text === 'string'
        ) {
          decodedAgent = decodeAgentText(
            String((item as Record<string, unknown>).text),
            secrets,
            parseStructured,
          )
          evt = {
            ...evt,
            item: {
              ...(item as Record<string, unknown>),
              text: decodedAgent.text,
            },
          }
        }
        const safeEvt = redactValue(evt, secrets)
        aggregator.ingest(safeEvt, decodedAgent)
      } else {
        const safeLine = redactRawText(line, secrets)
        rawStdoutTail = `${rawStdoutTail}${safeLine}\n`.slice(-RAW_OUTPUT_LIMIT)
      }
    }

    try {
      child = spawn(cmd, cmdArgs, {
        cwd,
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      })
    } catch (err) {
      finalize(-1, err instanceof Error ? err : new Error(String(err)))
      return
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    child.stdin?.on('error', () => {
      // 进程提前退出导致 EPIPE 时静默忽略
    })
    if (child.stdin) {
      if (stdinText !== null) {
        child.stdin.write(stdinText, 'utf8')
      }
      child.stdin.end()
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdoutBuffer += chunk
      let idx = stdoutBuffer.indexOf('\n')
      while (idx !== -1) {
        const line = stdoutBuffer.slice(0, idx)
        stdoutBuffer = stdoutBuffer.slice(idx + 1)
        handleStdoutLine(line)
        idx = stdoutBuffer.indexOf('\n')
      }
      // 防止超长无换行 stdout 导致无限内存增长
      if (stdoutBuffer.length > STDOUT_LINE_BUFFER_LIMIT) {
        const safeFlush = redactRawText(stdoutBuffer.slice(0, -RAW_OUTPUT_LIMIT), secrets)
        rawStdoutTail = `${rawStdoutTail}${safeFlush}`.slice(-RAW_OUTPUT_LIMIT)
        stdoutBuffer = stdoutBuffer.slice(-RAW_OUTPUT_LIMIT)
        lastActivityMs = performance.now()
      }
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderrBuffer = appendBoundedStderr(stderrBuffer, chunk, secrets)
      if (chunk.trim()) {
        // stderr 有实际输出时仅刷新空闲计时，不解除首事件等待阶段
        lastActivityMs = performance.now()
      }
    })

    child.once('error', (err) => {
      finalize(-1, err)
    })

    child.once('close', (code) => {
      if (stdoutBuffer.trim()) {
        handleStdoutLine(stdoutBuffer)
        stdoutBuffer = ''
      }
      finalize(code ?? -1)
    })

    timer = setInterval(() => {
      if (settled || terminationState || !child) return
      const now = performance.now()
      const elapsedSec = (now - startedMs) / 1000
      const idleSec = (now - lastActivityMs) / 1000

      // 总时长硬上限在两个阶段均生效
      if (maxTotalTimeoutSec > 0 && elapsedSec >= maxTotalTimeoutSec) {
        void initiateTermination({
          kind: 'timeout',
          reason: 'total',
          idleSec: Math.round(idleSec * 100) / 100,
        })
        return
      }

      // 两段超时互斥：首条有效 JSONL 事件到达前只检查 firstEventTimeoutSec，到达后才进入 idleTimeoutSec
      if (validEventsSeen === 0 && firstEventTimeoutSec > 0) {
        if (elapsedSec >= firstEventTimeoutSec) {
          void initiateTermination({
            kind: 'timeout',
            reason: 'first_event',
            idleSec: Math.round(elapsedSec * 100) / 100,
          })
        }
        return
      }

      if (idleTimeoutSec > 0 && idleSec >= idleTimeoutSec) {
        void initiateTermination({
          kind: 'timeout',
          reason: 'idle',
          idleSec: Math.round(idleSec * 100) / 100,
        })
      }
    }, 100)
    timer.unref?.()
  })

  return {
    result: resultPromise,
    cancel: async () => {
      await initiateTermination({ kind: 'cancelled' })
      await resultPromise
    },
  }
}

function redactDryRunPreview(
  dry: CodexDryRunResult,
  config: ResolvedPluginConfig,
): CodexDryRunResult {
  const secrets = collectSecrets(config)
  if (secrets.length === 0) return dry
  return {
    ...dry,
    argv: dry.argv.map((arg) => redactRawText(arg, secrets)),
    prompt: dry.prompt !== null ? redactRawText(dry.prompt, secrets) : null,
  }
}

function prepareSubcontractPlan(req: SubcontractRequest, config: ResolvedPluginConfig) {
  const task = req.task.trim()
  if (!task) {
    throw new Error('dsh-subcon: 参数 task 不能为空。')
  }
  const cwd = validateCwd(req.cwd)
  const taskType = assertInList<TaskType>('taskType', (req.taskType ?? 'engineering').toLowerCase(), VALID_TASK_TYPES)
  const sandbox = assertInList<SandboxMode>('sandbox', (req.sandbox ?? config.defaultSandbox).toLowerCase(), VALID_SANDBOXES)
  const route = resolveDispatchRoute(
    {
      provider: req.provider,
      tier: req.tier,
      model: req.model,
      effort: req.effort,
      taskType,
    },
    config,
  )

  const isCustom = route.provider.kind === 'custom_responses'
  const isolationMode = isCustom || !(req.useUserConfig ?? !config.isolationMode)
  const networkAccess = req.networkAccess ?? config.defaultNetworkAccess
  const webSearch = resolveEffectiveWebSearch(
    req.webSearch,
    config.defaultWebSearch,
    networkAccess,
    route.provider.supportsWebSearch !== false,
  )
  const ephemeral = !(req.persistSession ?? !config.defaultEphemeral)
  const worktree = req.worktree ?? false

  // Codex CLI 拒绝 `--worktree` 与 `--ignore-user-config` 或 `--ephemeral` 同时使用，提前在预览与执行阶段一致拦截
  if (worktree && (isolationMode || ephemeral)) {
    const conflicts: string[] = []
    if (isolationMode) conflicts.push('--ignore-user-config (isolationMode)')
    if (ephemeral) conflicts.push('--ephemeral (defaultEphemeral)')
    throw new Error(
      `dsh-subcon: worktree=true 与当前隔离/临时参数冲突（${conflicts.join('、')}）。如需启用 Codex 原生 worktree，请显式传入 useUserConfig=true 与 persistSession=true（且仅限 builtin_openai 槽位）。`,
    )
  }

  const probeEnv = buildIsolatedProbeEnv(config)
  const inGit = isGitRepo(cwd, probeEnv)
  if (worktree && !inGit) {
    throw new Error(`dsh-subcon: 目标目录不是 Git 仓库，无法开启 worktree=true：${cwd}`)
  }

  const images = validateImagePaths(req.images)
  const wantStructured = Boolean(req.outputSchema) || (req.structuredOutput ?? config.defaultStructuredOutput)
  const supportsOutputSchema = route.provider.supportsOutputSchema !== false

  const idleTimeoutSec = resolveOptionalNonNeg(req.timeoutSec, config.idleTimeoutSec, 'timeoutSec')
  const firstEventTimeoutSec = resolveOptionalNonNeg(
    req.firstEventTimeoutSec,
    config.firstEventTimeoutSec,
    'firstEventTimeoutSec',
  )
  const maxTotalTimeoutSec = resolveOptionalNonNeg(
    req.maxTotalTimeoutSec,
    config.maxTotalTimeoutSec,
    'maxTotalTimeoutSec',
  )

  const binary = resolveCodexCommand(config)
  const commonArgs = buildCommonConfigArgs({
    config,
    route,
    networkAccess,
    webSearch,
    isolationMode,
  })

  let cleanupDir: string | undefined
  let outputFile: string | undefined
  let outputSchemaPath: string | undefined
  let inlineSchema: Readonly<Record<string, unknown>> | undefined
  let expectedSchema: Readonly<Record<string, unknown>> | undefined

  try {
    if (!req.dryRun) {
      cleanupDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-subcon-'))
      if (!isCustom) {
        outputFile = path.join(cleanupDir, 'last_message.txt')
      }
    }

    if (wantStructured) {
      const schemaObj = req.outputSchema ?? loadJsonSchemaFile(getBuiltinSchemaPath(taskType))
      expectedSchema = schemaObj
      if (supportsOutputSchema) {
        if (req.outputSchema) {
          if (cleanupDir) {
            outputSchemaPath = path.join(cleanupDir, 'output_schema.json')
            writeFileSync(outputSchemaPath, JSON.stringify(req.outputSchema, null, 2), 'utf8')
          } else {
            outputSchemaPath = '<inline-output-schema.json>'
          }
        } else {
          outputSchemaPath = getBuiltinSchemaPath(taskType)
        }
      } else {
        inlineSchema = schemaObj
      }
    }

    const prompt = packageSubcontractPrompt({
      task,
      taskType,
      context: req.context,
      filesHint: req.filesHint,
      acceptanceCriteria: req.acceptanceCriteria,
      verificationCommands: req.verificationCommands,
      includeCompletionGuidelines: config.includeCompletionGuidelines,
      inlineOutputSchema: inlineSchema,
      neutralizeFraming: config.neutralizeFraming,
    })

    const argv = buildExecArgv({
      codexBase: binary.argv,
      commonArgs,
      model: route.model,
      cwd,
      images,
      sandbox,
      worktree,
      inGit,
      ephemeral,
      outputSchemaPath,
      outputFile,
    })

    return {
      cwd,
      route,
      sandbox,
      isolationMode,
      ephemeral,
      wantStructured,
      expectedSchema,
      prompt,
      argv,
      outputFile,
      cleanupDir,
      idleTimeoutSec,
      firstEventTimeoutSec,
      maxTotalTimeoutSec,
    }
  } catch (err) {
    if (cleanupDir) {
      try {
        rmSync(cleanupDir, { recursive: true, force: true })
      } catch {
        // 忽略清理失败
      }
    }
    throw err
  }
}

export function startSubcontractExecution(
  req: SubcontractRequest,
  config: ResolvedPluginConfig,
): RunningExecutionHandle {
  const plan = prepareSubcontractPlan({ ...req, dryRun: false }, config)
  return runCodexSubprocess({
    operation: 'subcontract',
    argv: plan.argv,
    cwd: plan.cwd,
    stdinText: plan.prompt,
    outputFile: plan.outputFile,
    cleanupDir: plan.cleanupDir,
    parseStructured: plan.wantStructured,
    expectedSchema: plan.expectedSchema,
    sandbox: plan.sandbox,
    isolated: plan.isolationMode,
    ephemeral: plan.ephemeral,
    route: plan.route,
    config,
    idleTimeoutSec: plan.idleTimeoutSec,
    firstEventTimeoutSec: plan.firstEventTimeoutSec,
    maxTotalTimeoutSec: plan.maxTotalTimeoutSec,
    signal: req.signal,
  })
}

export async function executeSubcontract(
  req: SubcontractRequest,
  config: ResolvedPluginConfig,
): Promise<CodexRunResponse> {
  const plan = prepareSubcontractPlan(req, config)
  if (req.dryRun) {
    return redactDryRunPreview(
      {
        ok: true,
        dryRun: true,
        operation: 'subcontract',
        cwd: plan.cwd,
        argv: plan.argv,
        prompt: plan.prompt,
        route: makeRouteView(plan.route),
        sandbox: plan.sandbox,
        isolated: plan.isolationMode,
        ephemeral: plan.ephemeral,
        structuredOutput: plan.wantStructured,
      },
      config,
    )
  }
  const handle = runCodexSubprocess({
    operation: 'subcontract',
    argv: plan.argv,
    cwd: plan.cwd,
    stdinText: plan.prompt,
    outputFile: plan.outputFile,
    cleanupDir: plan.cleanupDir,
    parseStructured: plan.wantStructured,
    expectedSchema: plan.expectedSchema,
    sandbox: plan.sandbox,
    isolated: plan.isolationMode,
    ephemeral: plan.ephemeral,
    route: plan.route,
    config,
    idleTimeoutSec: plan.idleTimeoutSec,
    firstEventTimeoutSec: plan.firstEventTimeoutSec,
    maxTotalTimeoutSec: plan.maxTotalTimeoutSec,
    signal: req.signal,
  })
  return handle.result
}

export async function executeResume(
  req: ResumeRequest,
  config: ResolvedPluginConfig,
): Promise<CodexRunResponse> {
  const sessionId = req.sessionId.trim()
  if (!sessionId) {
    throw new Error('dsh-subcon: 参数 sessionId 不能为空（请先在初次外包时设置 persistSession=true 获取）。')
  }
  if (!SESSION_UUID_RE.test(sessionId)) {
    throw new Error(
      `dsh-subcon: 无效的 Codex sessionId="${sessionId}"，必须为标准 UUID 格式（防止 Codex 将非 UUID 当作新会话名称静默创建新会话）。`,
    )
  }
  const feedback = req.feedback.trim()
  if (!feedback) {
    throw new Error('dsh-subcon: 参数 feedback 不能为空。')
  }
  const cwd = validateCwd(req.cwd)
  const taskType = assertInList<TaskType>('taskType', (req.taskType ?? 'engineering').toLowerCase(), VALID_TASK_TYPES)
  const sandbox = assertInList<SandboxMode>('sandbox', (req.sandbox ?? config.defaultSandbox).toLowerCase(), VALID_SANDBOXES)
  const route = resolveDispatchRoute(
    {
      provider: req.provider,
      tier: req.tier,
      model: req.model,
      effort: req.effort,
      taskType,
    },
    config,
  )

  const isCustom = route.provider.kind === 'custom_responses'
  const isolationMode = isCustom || !(req.useUserConfig ?? !config.isolationMode)
  const networkAccess = req.networkAccess ?? config.defaultNetworkAccess
  const webSearch = resolveEffectiveWebSearch(
    req.webSearch,
    config.defaultWebSearch,
    networkAccess,
    route.provider.supportsWebSearch !== false,
  )
  const probeEnv = buildIsolatedProbeEnv(config)
  const inGit = isGitRepo(cwd, probeEnv)
  const images = validateImagePaths(req.images)
  const wantStructured = req.structuredOutput ?? config.defaultStructuredOutput
  const supportsOutputSchema = route.provider.supportsOutputSchema !== false

  const idleTimeoutSec = resolveOptionalNonNeg(req.timeoutSec, config.idleTimeoutSec, 'timeoutSec')
  const firstEventTimeoutSec = resolveOptionalNonNeg(
    req.firstEventTimeoutSec,
    config.firstEventTimeoutSec,
    'firstEventTimeoutSec',
  )
  const maxTotalTimeoutSec = resolveOptionalNonNeg(
    req.maxTotalTimeoutSec,
    config.maxTotalTimeoutSec,
    'maxTotalTimeoutSec',
  )

  const binary = resolveCodexCommand(config)
  const commonArgs = buildCommonConfigArgs({
    config,
    route,
    networkAccess,
    webSearch,
    isolationMode,
  })

  let cleanupDir: string | undefined
  let outputFile: string | undefined
  let outputSchemaPath: string | undefined
  let inlineSchema: Readonly<Record<string, unknown>> | undefined
  let expectedSchema: Readonly<Record<string, unknown>> | undefined
  let prompt: string
  let argv: string[]

  try {
    if (!req.dryRun) {
      cleanupDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-subcon-resume-'))
      if (!isCustom) {
        outputFile = path.join(cleanupDir, 'last_message.txt')
      }
    }

    if (wantStructured) {
      const schemaPath = getBuiltinSchemaPath(taskType)
      expectedSchema = loadJsonSchemaFile(schemaPath)
      if (supportsOutputSchema) {
        outputSchemaPath = schemaPath
      } else {
        inlineSchema = expectedSchema
      }
    }

    prompt = packageResumePrompt({
      feedback,
      filesHint: req.filesHint,
      verificationCommands: req.verificationCommands,
      inlineOutputSchema: inlineSchema,
      neutralizeFraming: config.neutralizeFraming,
    })

    argv = buildResumeArgv({
      codexBase: binary.argv,
      commonArgs,
      model: route.model,
      cwd,
      sessionId,
      images,
      sandbox,
      inGit,
      outputSchemaPath,
      outputFile,
    })
  } catch (err) {
    if (cleanupDir) {
      try {
        rmSync(cleanupDir, { recursive: true, force: true })
      } catch {
        // 忽略清理失败
      }
    }
    throw err
  }

  if (req.dryRun) {
    return redactDryRunPreview(
      {
        ok: true,
        dryRun: true,
        operation: 'resume',
        cwd,
        argv,
        prompt,
        route: makeRouteView(route),
        sandbox,
        isolated: isolationMode,
        ephemeral: false,
        structuredOutput: wantStructured,
      },
      config,
    )
  }

  const handle = runCodexSubprocess({
    operation: 'resume',
    argv,
    cwd,
    stdinText: prompt,
    outputFile,
    cleanupDir,
    parseStructured: wantStructured,
    expectedSchema,
    sandbox,
    isolated: isolationMode,
    ephemeral: false,
    route,
    config,
    idleTimeoutSec,
    firstEventTimeoutSec,
    maxTotalTimeoutSec,
    signal: req.signal,
  })
  return handle.result
}

export async function executeReview(
  req: ReviewRequest,
  config: ResolvedPluginConfig,
): Promise<CodexRunResponse> {
  const cwd = validateCwd(req.cwd)
  const probeEnv = buildIsolatedProbeEnv(config)
  if (!isGitRepo(cwd, probeEnv)) {
    throw new Error(`dsh-subcon: 代码审查要求目标目录为 Git 仓库：${cwd}`)
  }

  const mode = assertInList<ReviewMode>('mode', (req.mode ?? 'uncommitted').toLowerCase(), VALID_REVIEW_MODES)
  const target = req.target?.trim() || undefined
  if ((mode === 'base' || mode === 'commit') && !target) {
    throw new Error(`dsh-subcon: 当 mode="${mode}" 时必须提供 target（分支名或 commit SHA）。`)
  }

  const sandbox = assertInList<SandboxMode>(
    'sandbox',
    (req.sandbox ?? config.defaultReviewSandbox).toLowerCase(),
    VALID_SANDBOXES,
  )
  const route = resolveDispatchRoute(
    {
      provider: req.provider,
      tier: req.tier ?? 'senior',
      model: req.model,
      effort: req.effort,
      isReview: true,
    },
    config,
  )

  const isCustom = route.provider.kind === 'custom_responses'
  const isolationMode = isCustom || !(req.useUserConfig ?? !config.isolationMode)
  const networkAccess = req.networkAccess ?? config.defaultNetworkAccess
  const webSearch = resolveEffectiveWebSearch(
    req.webSearch,
    config.defaultWebSearch,
    networkAccess,
    route.provider.supportsWebSearch !== false,
  )
  const wantStructured = req.structuredOutput ?? config.defaultStructuredOutput
  const supportsOutputSchema = route.provider.supportsOutputSchema !== false

  const idleTimeoutSec = resolveOptionalNonNeg(req.timeoutSec, config.reviewTimeoutSec, 'timeoutSec')
  const firstEventTimeoutSec = resolveOptionalNonNeg(
    req.firstEventTimeoutSec,
    config.firstEventTimeoutSec,
    'firstEventTimeoutSec',
  )
  const maxTotalTimeoutSec = resolveOptionalNonNeg(
    req.maxTotalTimeoutSec,
    config.maxTotalTimeoutSec,
    'maxTotalTimeoutSec',
  )

  const binary = resolveCodexCommand(config)

  let cleanupDir: string | undefined
  let outputFile: string | undefined
  let outputSchemaPath: string | undefined
  let inlineSchema: Readonly<Record<string, unknown>> | undefined
  let expectedSchema: Readonly<Record<string, unknown>> | undefined
  let stdinText: string | null = null
  let argv: string[]

  try {
    if (!req.dryRun) {
      cleanupDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-subcon-review-'))
      if (!isCustom) {
        outputFile = path.join(cleanupDir, 'review_last_message.txt')
      }
    }

    if (wantStructured) {
      // Codex 0.173.0 原生 `exec review` 不将 `--output-schema` 传入审查轮次，
      // 因此结构化审查改走支持 schema 强校验的只读 `codex exec` 路径。
      expectedSchema = loadJsonSchemaFile(REVIEW_SCHEMA_PATH)
      if (supportsOutputSchema) {
        outputSchemaPath = REVIEW_SCHEMA_PATH
      } else {
        inlineSchema = expectedSchema
      }
      const commonArgs = buildCommonConfigArgs({
        config,
        route,
        networkAccess,
        webSearch,
        isolationMode,
      })
      stdinText = packageStructuredReviewPrompt({
        mode,
        target,
        focus: req.focus,
        inlineOutputSchema: inlineSchema,
        neutralizeFraming: config.neutralizeFraming,
      })
      argv = buildExecArgv({
        codexBase: binary.argv,
        commonArgs,
        model: route.model,
        cwd,
        images: [],
        sandbox: 'read-only',
        worktree: false,
        inGit: true,
        ephemeral: true,
        outputSchemaPath,
        outputFile,
      })
    } else {
      const reviewInstructions = packageReviewInstructions(
        req.focus,
        undefined,
        config.neutralizeFraming,
      )
      const commonArgs = buildCommonConfigArgs({
        config,
        route,
        networkAccess,
        webSearch,
        isolationMode,
        developerInstructions: reviewInstructions,
      })
      argv = buildReviewArgv({
        codexBase: binary.argv,
        commonArgs,
        model: route.model,
        mode,
        target,
        sandbox,
        outputFile,
      })
    }
  } catch (err) {
    if (cleanupDir) {
      try {
        rmSync(cleanupDir, { recursive: true, force: true })
      } catch {
        // 忽略清理失败
      }
    }
    throw err
  }

  if (req.dryRun) {
    return redactDryRunPreview(
      {
        ok: true,
        dryRun: true,
        operation: 'review',
        cwd,
        argv,
        prompt: stdinText,
        route: makeRouteView(route),
        sandbox: wantStructured ? 'read-only' : sandbox,
        isolated: isolationMode,
        ephemeral: true,
        structuredOutput: wantStructured,
      },
      config,
    )
  }

  const handle = runCodexSubprocess({
    operation: 'review',
    argv,
    cwd,
    stdinText,
    outputFile,
    cleanupDir,
    parseStructured: wantStructured,
    expectedSchema,
    sandbox: wantStructured ? 'read-only' : sandbox,
    isolated: isolationMode,
    ephemeral: true,
    route,
    config,
    idleTimeoutSec,
    firstEventTimeoutSec,
    maxTotalTimeoutSec,
    signal: req.signal,
  })
  return handle.result
}

export function checkCodexHealth(
  config: ResolvedPluginConfig,
  env: Readonly<Record<string, string | undefined>> = process.env,
): CodexHealthResult {
  const secrets = collectSecrets(config, env)
  const probeEnv = buildIsolatedProbeEnv(config, env)
  let codexFound = false
  let codexPath: string | null = null
  let codexVersion: string | null = null
  let bypassedCmdWrapper = false
  let binaryError: string | null = null

  try {
    const resolved = resolveCodexCommand(config, probeEnv)
    codexFound = true
    codexPath = resolved.discoveredPath
    bypassedCmdWrapper = resolved.bypassedCmdWrapper

    const [cmd, ...baseArgs] = resolved.argv
    if (cmd) {
      const ver = spawnSync(cmd, [...baseArgs, '--version'], {
        env: probeEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 5000,
      })
      const output = redactRawText(`${ver.stdout ?? ''}\n${ver.stderr ?? ''}`, secrets)
      const line = output
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => /codex/i.test(l) && !/^warning:/i.test(l))
      codexVersion = line ?? (output.trim() || null)
    }
  } catch (err) {
    binaryError = redactRawText(err instanceof Error ? err.message : String(err), secrets)
  }

  const providers = Object.entries(config.providers).map(([key, provider]) => {
    const envKey = provider.envKey?.trim()
    const envConfigured = envKey ? Boolean(config.env[envKey] || env[envKey]) : undefined
    const ready = provider.kind === 'builtin_openai'
      ? codexFound
      : codexFound && Boolean(provider.baseUrl) && (!envKey || Boolean(envConfigured))
    return {
      key,
      kind: provider.kind,
      ready,
      ...(envKey ? { envKey, envConfigured } : {}),
      ...(provider.defaultModel ? { defaultModel: provider.defaultModel } : {}),
    }
  })

  const ok = codexFound && providers.some((p) => p.key === config.slots.primary && p.ready)
  const hint = redactRawText(
    ok
      ? `Codex CLI 就绪（${codexVersion ?? codexPath}），默认以零侵入隔离模式将 DSH 子任务包装为常规请求外包执行。`
      : binaryError ?? 'Codex CLI 或主槽 Provider 尚未就绪，请检查安装路径与认证配置。',
    secrets,
  )

  return {
    ok,
    codexFound,
    codexPath,
    codexVersion,
    bypassedCmdWrapper,
    workMode: config.workMode,
    hybridStrategy: config.hybridStrategy,
    isolationMode: config.isolationMode,
    defaultEphemeral: config.defaultEphemeral,
    defaultSandbox: config.defaultSandbox,
    providers,
    hint,
  }
}
