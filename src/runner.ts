import { spawn, spawnSync, type ChildProcess, type SpawnSyncReturns } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { buildAgyExecArgv, buildAgyResumeArgv, buildAgyReviewArgv, encodeAgyStreamInput, resolveAgyCommand } from './agy-cli.ts'
import { defaultLoadBalancer, type SubconLoadBalancer } from './balancer.ts'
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
  type ResolvedCodexBinary,
} from './codex-cli.ts'
import {
  findProviderByModel, getProviderDisplayName, resolveDispatchRoute,
  VALID_REVIEW_MODES, VALID_SANDBOXES, VALID_TASK_TYPES, VALID_WEB_SEARCH,
} from './config.ts'
import {
  classifyCodexError,
  decodeAgentText,
  isValidStreamEvent,
  JsonlStreamAggregator,
  type DecodedAgentText,
} from './jsonl.ts'
import {
  packageResumePrompt,
  packageReviewInstructions,
  packageStructuredReviewPrompt,
  packageSubcontractPrompt,
} from './packager.ts'
import { collectProgressSecrets, collectSecrets, redactRawText, redactValue, redactValueInspect } from './redaction.ts'
import { validateAgainstJsonSchema } from './schema-validator.ts'
import type {
  CodexDryRunResult,
  CodexExecutionResult,
  CodexHealthResult,
  CodexRunResponse,
  FailoverAttempt,
  ResolvedPluginConfig,
  ResolvedRoute,
  ResumeRequest,
  ReviewMode,
  ReviewRequest,
  RouteRequestOverrides,
  RunProgressUpdate,
  SandboxMode,
  StreamProtocol,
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
  readonly route: CodexExecutionResult['route']
  cancel(): Promise<void>
}

export interface ExecutionOptions {
  readonly balancer?: SubconLoadBalancer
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

function makeRouteView(route: ResolvedRoute, secrets: readonly string[]): CodexExecutionResult['route'] {
  return {
    slot: route.slot,
    provider: redactRawText(route.providerKey, secrets),
    tier: route.tier,
    model: route.model ? redactRawText(route.model, secrets) : null,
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
  readonly protocol: StreamProtocol
  readonly cwd: string
  readonly stdinText: string | null
  readonly dryRunPrompt: string | null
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
  readonly onProgress?: (update: RunProgressUpdate) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function decodeAgyResult(
  event: Record<string, unknown>,
  secrets: readonly string[],
  parseStructured: boolean,
): DecodedAgentText | undefined {
  const result = isRecord(event.result) ? event.result : event
  if (isRecord(result.structured_output)) {
    const inspected = redactValueInspect(result.structured_output, secrets)
    return {
      text: JSON.stringify(inspected.value),
      structured: inspected.redactedKey ? null : inspected.value,
      secretKeyBlocked: inspected.redactedKey,
    }
  }
  if (typeof result.structured_output === 'string') {
    const decoded = decodeAgentText(result.structured_output, secrets, true)
    if (decoded.structured || decoded.secretKeyBlocked || typeof result.response !== 'string') return decoded
  }
  if (typeof result.response === 'string') return decodeAgentText(result.response, secrets, parseStructured)
  return undefined
}

function emitProgress(onProgress: SubprocessRunParams['onProgress'], update: RunProgressUpdate): void {
  try { onProgress?.(update) } catch {}
}

function runSingleAttempt(params: SubprocessRunParams): RunningExecutionHandle {
  const {
    operation,
    argv,
    protocol,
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
    onProgress,
  } = params

  const secrets = collectSecrets(config)
  const routeView = makeRouteView(route, secrets)
  const providerLabel = redactRawText(getProviderDisplayName(route.provider), secrets)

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
      hint: `${providerLabel} 外包任务在启动前已取消。`,
    }
    return {
      result: Promise.resolve(abortedResult),
      route: routeView,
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
  let forceSettleTimer: ReturnType<typeof setTimeout> | undefined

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
      if (forceSettleAfterKill) {
        forceSettleTimer = setTimeout(forceSettleAfterKill, 150)
        forceSettleTimer.unref?.()
      }
    })
    return terminationPromise
  }

  const resultPromise = new Promise<CodexExecutionResult>((resolve) => {
    const startedMs = performance.now()
    let lastActivityMs = startedMs
    let validEventsSeen = 0
    let settled = false

    const aggregator = new JsonlStreamAggregator(collectProgressSecrets(config, secrets), protocol)
    let rawStdoutTail = ''
    let stdoutBuffer = ''
    let discardStdoutLine = false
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
        hint: `未能构建有效的 ${providerLabel} 启动命令。`,
      })
      return
    }

    const onAbort = () => {
      void initiateTermination({ kind: 'cancelled' })
    }

    const finalize = (exitCode: number, spawnError?: Error) => {
      if (settled) return
      settled = true
      child = null
      forceSettleAfterKill = null
      clearTimeout(forceSettleTimer)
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

      if (protocol === 'codex' && !finalOutput && rawStdoutTail.trim()) {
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
          hint: redactRawText(`启动 ${providerLabel} 进程失败：${spawnError.message}`, secrets),
          ...(safeStderr ? { stderrTail: safeStderr.slice(-STDERR_TAIL_LIMIT) } : {}),
        })
        return
      }

      const timedOut = terminationState?.kind === 'timeout'
      const cancelled = terminationState?.kind === 'cancelled'
      const timeoutReason = terminationState?.kind === 'timeout' ? terminationState.reason : undefined
      const finalIdleSec = terminationState?.kind === 'timeout' ? terminationState.idleSec : undefined
      const processOk = !timedOut && !cancelled && exitCode === 0 && !parsed.resultFailed

      if (processOk) {
        if (parseStructured || secretKeyBlocked) {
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
              hint: `${providerLabel} 返回的 JSON 对象属性名命中了已配置的敏感凭据，已拒绝发布该结构化输出。`,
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
              schemaWarning: `${providerLabel} 回复未能解析为严格 JSON 对象。`,
              usage: parsed.usage,
              eventCount: parsed.eventCount,
              commandsTotal: parsed.commandsTotal,
              route: routeView,
              sandbox,
              isolated,
              ephemeral,
              errorType: 'execution_error',
              fallbackRecommended: true,
              hint: `本次请求要求结构化 JSON 输出，但 ${providerLabel} 最终回复无法解析为合法 JSON 对象。`,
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
                schemaWarning: redactRawText(`结构化输出未通过 Schema 校验：${validation.errors.join('; ')}`, secrets),
                usage: parsed.usage,
                eventCount: parsed.eventCount,
                commandsTotal: parsed.commandsTotal,
                route: routeView,
                sandbox,
                isolated,
                ephemeral,
                errorType: 'execution_error',
                fallbackRecommended: true,
                hint: redactRawText(`${providerLabel} 返回的 JSON 未满足声明的 Schema 契约：${validation.errors.join('; ')}`, secrets),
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
        stderrText: protocol === 'agy' ? `${safeStderr}\n${rawStdoutTail}` : safeStderr,
        eventErrors: parsed.errors,
        timedOut,
        cancelled,
        timeoutReason,
        idleSec: finalIdleSec,
        idleTimeoutSec,
        elapsedSec,
        firstEventTimeoutSec,
        providerLabel,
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
        fallbackRecommended: !secretKeyBlocked && classified.fallbackRecommended,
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
      if (settled || terminationState || line.length > STDOUT_LINE_BUFFER_LIMIT) return
      const trimmed = line.trim()
      if (!trimmed) return
      let evt: Record<string, unknown> | null = null
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed) as unknown
          if (isRecord(parsed)) evt = parsed
        } catch {
          evt = null
        }
      }

      lastActivityMs = performance.now()
      if (evt && isValidStreamEvent(evt, protocol)) {
        validEventsSeen += 1
        let update: RunProgressUpdate
        if (protocol === 'agy') {
          const decoded = String(evt.event).trim().toLowerCase() === 'result'
            ? decodeAgyResult(evt, secrets, parseStructured) : undefined
          update = aggregator.ingest(evt, decoded, secrets)
        } else {
          const item = evt.item
          let decoded: DecodedAgentText | undefined
          if (isRecord(item) && String(item.type ?? '').toLowerCase() === 'agent_message' && typeof item.text === 'string') {
            decoded = decodeAgentText(item.text, secrets, parseStructured)
            evt = { ...evt, item: { ...item, text: decoded.text } }
          }
          update = aggregator.ingest(redactValue(evt, secrets), decoded)
        }
        emitProgress(onProgress, update)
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
      if (settled || terminationState) return
      stdoutBuffer += chunk
      let idx = stdoutBuffer.indexOf('\n')
      while (idx !== -1) {
        if (!discardStdoutLine) handleStdoutLine(stdoutBuffer.slice(0, idx))
        discardStdoutLine = false
        stdoutBuffer = stdoutBuffer.slice(idx + 1)
        idx = stdoutBuffer.indexOf('\n')
      }
      // 超长行整体丢弃，避免截断后的 JSONL 片段绕过脱敏进入输出预览。
      if (discardStdoutLine || stdoutBuffer.length > STDOUT_LINE_BUFFER_LIMIT) {
        discardStdoutLine = true
        stdoutBuffer = ''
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
      if (terminationPromise) {
        void terminationPromise.then(() => finalize(code ?? -1))
      } else {
        finalize(code ?? -1)
      }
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
    route: routeView,
    cancel: async () => {
      await initiateTermination({ kind: 'cancelled' })
      await resultPromise
    },
  }
}

function previewExecution(plan: SubprocessRunParams): CodexDryRunResult {
  const secrets = collectSecrets(plan.config)
  return {
    ok: true,
    dryRun: true,
    operation: plan.operation,
    cwd: redactRawText(plan.cwd, secrets),
    argv: plan.argv.map((arg) => redactRawText(arg, secrets)),
    prompt: plan.dryRunPrompt === null ? null : redactRawText(plan.dryRunPrompt, secrets),
    route: makeRouteView(plan.route, secrets),
    sandbox: plan.sandbox,
    isolated: plan.isolated,
    ephemeral: plan.ephemeral,
    structuredOutput: plan.parseStructured,
  }
}

type ExecutionRequest =
  | { readonly operation: 'subcontract'; readonly req: SubcontractRequest }
  | { readonly operation: 'resume'; readonly req: ResumeRequest }
  | { readonly operation: 'review'; readonly req: ReviewRequest }

interface ValidatedExecution {
  readonly request: ExecutionRequest
  readonly cwd: string
  readonly inGit: boolean
  readonly taskType: TaskType
  readonly sandbox: SandboxMode
  readonly worktree: boolean
  readonly ephemeral: boolean
  readonly images: readonly string[]
  readonly reviewMode: ReviewMode
  readonly reviewTarget?: string
  readonly wantStructured: boolean
  readonly idleTimeoutSec: number
  readonly firstEventTimeoutSec: number
  readonly maxTotalTimeoutSec: number
}

const RECHECK_WORKSPACE = '\n\n注意：当前工作区可能已包含部分中途改动，请先检查当前文件与 git 状态再继续完成上述任务。\n'

function validateExecution(request: ExecutionRequest, config: ResolvedPluginConfig): ValidatedExecution {
  const { operation, req } = request
  if (operation === 'subcontract' && !req.task.trim()) {
    throw new Error('dsh-subcon: 参数 task 不能为空。')
  }
  if (operation === 'resume') {
    if (!req.sessionId.trim()) {
      throw new Error('dsh-subcon: 参数 sessionId 不能为空（请先在初次外包时设置 persistSession=true 获取）。')
    }
    if (!req.feedback.trim()) throw new Error('dsh-subcon: 参数 feedback 不能为空。')
  }

  const cwd = validateCwd(req.cwd)
  const inGit = isGitRepo(cwd, buildIsolatedProbeEnv(config))
  const reviewMode = operation === 'review'
    ? assertInList<ReviewMode>('mode', (req.mode ?? 'uncommitted').toLowerCase(), VALID_REVIEW_MODES)
    : 'uncommitted'
  const reviewTarget = operation === 'review' ? req.target?.trim() || undefined : undefined
  if (operation === 'review') {
    if (!inGit) throw new Error(`dsh-subcon: 代码审查要求目标目录为 Git 仓库：${cwd}`)
    if (reviewMode !== 'uncommitted' && !reviewTarget) {
      throw new Error(`dsh-subcon: 当 mode="${reviewMode}" 时必须提供 target（分支名或 commit SHA）。`)
    }
    if (reviewTarget && (reviewTarget.startsWith('-') || /[\x00-\x20\x7f]/.test(reviewTarget))) {
      throw new Error('dsh-subcon: 审查 target 必须是有效的分支名或 commit SHA。')
    }
  }

  const taskType = assertInList<TaskType>(
    'taskType', (operation === 'review' ? 'engineering' : req.taskType ?? 'engineering').toLowerCase(), VALID_TASK_TYPES,
  )
  const defaultSandbox = operation === 'review' ? config.defaultReviewSandbox : config.defaultSandbox
  const sandbox = assertInList<SandboxMode>('sandbox', (req.sandbox ?? defaultSandbox).toLowerCase(), VALID_SANDBOXES)
  if (req.webSearch) assertInList('webSearch', req.webSearch, VALID_WEB_SEARCH)
  const wantStructured = (operation === 'subcontract' && Boolean(req.outputSchema))
    || (req.structuredOutput ?? config.defaultStructuredOutput)
  return {
    request,
    cwd,
    inGit,
    taskType,
    sandbox,
    worktree: operation === 'subcontract' && (req.worktree ?? false),
    ephemeral: operation === 'review'
      || (operation === 'subcontract' && !(req.persistSession ?? !config.defaultEphemeral)),
    images: operation === 'review' ? [] : validateImagePaths(req.images),
    reviewMode,
    reviewTarget,
    wantStructured,
    idleTimeoutSec: resolveOptionalNonNeg(
      req.timeoutSec, operation === 'review' ? config.reviewTimeoutSec : config.idleTimeoutSec, 'timeoutSec',
    ),
    firstEventTimeoutSec: resolveOptionalNonNeg(req.firstEventTimeoutSec, config.firstEventTimeoutSec, 'firstEventTimeoutSec'),
    maxTotalTimeoutSec: resolveOptionalNonNeg(req.maxTotalTimeoutSec, config.maxTotalTimeoutSec, 'maxTotalTimeoutSec'),
  }
}

function getAttemptSettings(execution: ValidatedExecution, route: ResolvedRoute, config: ResolvedPluginConfig) {
  const { request, wantStructured } = execution
  const agy = route.provider.kind === 'builtin_agy'
  const isolated = agy || route.provider.kind === 'custom_responses'
    || !(request.req.useUserConfig ?? !config.isolationMode)
  const sandbox = !agy && request.operation === 'review' && wantStructured ? 'read-only' : execution.sandbox
  return { agy, isolated, sandbox } as const
}

function validateFirstRoute(execution: ValidatedExecution, route: ResolvedRoute, config: ResolvedPluginConfig): void {
  const { request, ephemeral, worktree, inGit, cwd } = execution
  const { agy, isolated } = getAttemptSettings(execution, route, config)
  if (request.operation === 'resume') {
    const id = request.req.sessionId.trim()
    if (!agy && !SESSION_UUID_RE.test(id)) {
      throw new Error('dsh-subcon: Codex sessionId 必须为标准 UUID 格式。')
    }
    if (agy && (id.startsWith('-') || /[\x00-\x20\x7f]/.test(id))) {
      throw new Error('dsh-subcon: AGY sessionId 格式无效。')
    }
  }
  if (!worktree) return
  if (isolated || ephemeral) {
    const conflicts: string[] = []
    if (isolated) conflicts.push('--ignore-user-config (isolationMode)')
    if (ephemeral) conflicts.push('--ephemeral (defaultEphemeral)')
    throw new Error(
      `dsh-subcon: worktree=true 与当前隔离/临时参数冲突（${conflicts.join('、')}）。如需启用 Codex 原生 worktree，请显式传入 useUserConfig=true 与 persistSession=true（且仅限 builtin_openai 槽位）。`,
    )
  }
  if (!inGit) throw new Error(`dsh-subcon: 目标目录不是 Git 仓库，无法开启 worktree=true：${cwd}`)
}

function prepareAttempt(
  execution: ValidatedExecution,
  route: ResolvedRoute,
  config: ResolvedPluginConfig,
  dryRun: boolean,
  recheckWorkspace = false,
): SubprocessRunParams {
  const { request, cwd, taskType, inGit, ephemeral, images, reviewMode, reviewTarget, wantStructured } = execution
  const { operation, req } = request
  const { agy, isolated, sandbox } = getAttemptSettings(execution, route, config)
  if (agy && execution.worktree) {
    throw new Error('dsh-subcon: AGY 后端不支持 --worktree，请使用 Codex (openai) 槽位或关闭 worktree。')
  }
  const binary = agy ? resolveAgyCommand(config, buildIsolatedProbeEnv(config)) : resolveCodexCommand(config)
  const protocol = agy ? 'agy' : 'codex'
  const nativeReview = operation === 'review' && !wantStructured && !agy
  const customSchema = operation === 'subcontract' ? req.outputSchema : undefined
  const schemaPath = operation === 'review' ? REVIEW_SCHEMA_PATH : getBuiltinSchemaPath(taskType)
  const supportsSchema = (agy && operation === 'review') || route.provider.supportsOutputSchema !== false
  let cleanupDir: string | undefined
  let outputFile: string | undefined

  try {
    if (!dryRun && ((!agy && route.provider.kind === 'builtin_openai') || (supportsSchema && customSchema))) {
      cleanupDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-subcon-'))
      if (!agy && route.provider.kind === 'builtin_openai') {
        outputFile = path.join(cleanupDir, operation === 'review' ? 'review_last_message.txt' : 'last_message.txt')
      }
    }
    const expectedSchema = wantStructured ? customSchema ?? loadJsonSchemaFile(schemaPath) : undefined
    const inlineOutputSchema = supportsSchema ? undefined : expectedSchema
    let outputSchemaPath: string | undefined
    if (wantStructured && supportsSchema) {
      outputSchemaPath = schemaPath
      if (customSchema) {
        outputSchemaPath = cleanupDir ? path.join(cleanupDir, 'output_schema.json') : '<inline-output-schema.json>'
        if (cleanupDir) writeFileSync(outputSchemaPath, JSON.stringify(customSchema, null, 2), { mode: 0o600 })
      }
    }

    const neutralizeFraming = config.neutralizeFraming
    const promptOptions = { inlineOutputSchema, neutralizeFraming }
    const workspaceNotice = recheckWorkspace ? RECHECK_WORKSPACE : ''
    const nativeInstructions = nativeReview
      ? packageReviewInstructions(req.focus, undefined, neutralizeFraming) + workspaceNotice : undefined
    let prompt: string | null
    if (operation === 'subcontract') {
      prompt = packageSubcontractPrompt({
        ...req, ...promptOptions, taskType, includeCompletionGuidelines: config.includeCompletionGuidelines,
      })
    } else if (operation === 'resume') {
      prompt = packageResumePrompt({ ...req, ...promptOptions })
    } else {
      prompt = nativeReview ? null : packageStructuredReviewPrompt({
        ...promptOptions, mode: reviewMode, target: reviewTarget, focus: req.focus,
      })
    }
    if (prompt !== null) prompt += workspaceNotice

    let argv: string[]
    if (agy) {
      const args = { agyBase: binary.argv, model: route.model, effort: route.effort, sandbox, outputSchemaPath }
      if (operation === 'resume') {
        argv = buildAgyResumeArgv({ ...args, sessionId: req.sessionId.trim() })
      } else if (operation === 'review') {
        argv = buildAgyReviewArgv(args)
      } else {
        argv = buildAgyExecArgv(args)
      }
    } else {
      const networkAccess = req.networkAccess ?? config.defaultNetworkAccess
      const commonArgs = buildCommonConfigArgs({
        config,
        route,
        networkAccess,
        webSearch: resolveEffectiveWebSearch(
          req.webSearch, config.defaultWebSearch, networkAccess, route.provider.supportsWebSearch !== false,
        ),
        isolationMode: isolated,
        developerInstructions: nativeInstructions,
      })
      const args = { codexBase: binary.argv, commonArgs, model: route.model, sandbox, outputSchemaPath, outputFile }
      if (operation === 'resume') {
        argv = buildResumeArgv({ ...args, cwd, sessionId: req.sessionId.trim(), images, inGit })
      } else if (nativeReview) {
        argv = buildReviewArgv({ ...args, mode: reviewMode, target: reviewTarget })
      } else {
        argv = buildExecArgv({ ...args, cwd, images, worktree: execution.worktree, inGit, ephemeral })
      }
    }

    return {
      operation, protocol, cwd, route, config, sandbox, isolated, ephemeral, argv,
      dryRunPrompt: prompt,
      stdinText: agy && prompt !== null ? encodeAgyStreamInput(prompt, images) : prompt,
      outputFile, cleanupDir, expectedSchema,
      parseStructured: wantStructured,
      idleTimeoutSec: execution.idleTimeoutSec,
      firstEventTimeoutSec: execution.firstEventTimeoutSec,
      maxTotalTimeoutSec: execution.maxTotalTimeoutSec,
      signal: req.signal,
      onProgress: req.onProgress,
    }
  } catch (err) {
    if (cleanupDir) {
      try { rmSync(cleanupDir, { recursive: true, force: true }) } catch {}
    }
    throw err
  }
}

function planExecution(
  request: ExecutionRequest, config: ResolvedPluginConfig, balancer: SubconLoadBalancer, preview = false,
) {
  const { operation, req } = request
  const execution = validateExecution(request, config)
  const overrides: RouteRequestOverrides = {
    provider: req.provider,
    tier: req.tier ?? (operation === 'review' ? 'senior' : undefined),
    model: req.model,
    effort: req.effort,
    taskType: execution.taskType,
    isReview: operation === 'review',
  }
  const { candidates, failoverAllowed } = balancer.planCandidates({
    config, overrides, operation, worktree: execution.worktree, preview,
    sessionId: operation === 'resume' ? req.sessionId.trim() : undefined,
  })
  const modelOwner = req.model ? findProviderByModel(req.model, config) : undefined
  const explicit = req.provider?.trim()
  const routes = candidates.map((key) => resolveDispatchRoute(
    modelOwner && modelOwner !== key && operation !== 'resume' && (!explicit || explicit === 'auto')
      ? { ...overrides, model: undefined } : overrides,
    config,
    key,
  ))
  const firstRoute = routes[0]
  if (!firstRoute) throw new Error('dsh-subcon: 无法确定本次执行的后端。')
  validateFirstRoute(execution, firstRoute, config)
  return { execution, firstRoute, routes, failoverAllowed }
}

function planExecutionSafely(
  request: ExecutionRequest, config: ResolvedPluginConfig, balancer: SubconLoadBalancer, preview = false,
) {
  try {
    return planExecution(request, config, balancer, preview)
  } catch (err) {
    if (!(err instanceof Error)) throw err
    const safeMessage = redactRawText(err.message, collectSecrets(config))
    if (safeMessage !== err.message) throw new Error(safeMessage)
    throw err
  }
}

function previewBalancedExecution(
  request: ExecutionRequest, config: ResolvedPluginConfig, options?: ExecutionOptions,
): CodexDryRunResult {
  const { execution, routes } = planExecutionSafely(request, config, options?.balancer ?? defaultLoadBalancer, true)
  let error: unknown
  for (const route of routes) {
    try {
      return previewExecution(prepareAttempt(execution, route, config, true))
    } catch (err) {
      error = err
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  throw new Error(redactRawText(message, collectSecrets(config)))
}

function startBalancedExecution(
  request: ExecutionRequest, config: ResolvedPluginConfig, options?: ExecutionOptions,
): RunningExecutionHandle {
  const { operation, req } = request
  const balancer = options?.balancer ?? defaultLoadBalancer
  const { execution, firstRoute, routes, failoverAllowed } = planExecutionSafely(request, config, balancer)
  const secrets = collectSecrets(config)
  const progressSecrets = collectProgressSecrets(config, secrets)
  const attemptedProviders: string[] = []
  const failedAttempts: FailoverAttempt[] = []
  let cancelled = false
  let cancellation: Promise<void> | undefined
  let activeAttempt: RunningExecutionHandle | undefined
  let currentRoute = firstRoute
  let recheckWorkspace = false
  const isCancelled = () => cancelled || req.signal?.aborted === true
  const label = (route: ResolvedRoute) => redactRawText(getProviderDisplayName(route.provider), progressSecrets)
  const finish = (result: CodexExecutionResult): CodexExecutionResult => failedAttempts.length
    ? { ...result, failover: { attemptedProviders, failedAttempts } }
    : result
  const failure = (
    route: ResolvedRoute, errorType: 'cancelled' | 'execution_error', hint: string,
  ): CodexExecutionResult => {
    const { sandbox, isolated } = getAttemptSettings(execution, route, config)
    return {
      ok: false, operation, cwd: redactRawText(execution.cwd, secrets), exitCode: -1, elapsedSec: 0, sessionId: null,
      output: '', usage: null, eventCount: 0, commandsTotal: 0, route: makeRouteView(route, secrets),
      sandbox, isolated, ephemeral: execution.ephemeral, errorType,
      fallbackRecommended: errorType !== 'cancelled', hint,
    }
  }

  const run = async (): Promise<CodexExecutionResult> => {
    for (const [index, route] of routes.entries()) {
      currentRoute = route
      if (isCancelled()) {
        return finish(failure(route, 'cancelled', `${label(route)} 外包任务在启动前已取消。`))
      }
      const providerKey = route.providerKey
      attemptedProviders.push(redactRawText(providerKey, secrets))
      const release = balancer.acquire(providerKey)
      let preparationError: string | undefined
      let result: CodexExecutionResult
      try {
        let plan: SubprocessRunParams | undefined
        try {
          plan = prepareAttempt(execution, route, config, false, recheckWorkspace)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          preparationError = redactRawText(message, secrets)
        }
        if (plan) {
          activeAttempt = runSingleAttempt(plan)
          result = await activeAttempt.result
        } else {
          result = failure(route, 'execution_error', preparationError ?? 'dsh-subcon: 初始化执行后端失败。')
        }
      } finally {
        activeAttempt = undefined
        release()
      }

      if (result.ok) {
        balancer.recordSuccess(providerKey)
        if (!result.ephemeral && result.sessionId) balancer.recordSessionProvider(result.sessionId, providerKey)
        return finish(result)
      }
      if (result.errorType === 'cancelled') return finish(result)
      const errorType = result.errorType ?? 'execution_error'
      const hint = result.hint ?? ''
      balancer.recordFailure(
        providerKey, preparationError === undefined ? errorType : 'binary_missing', hint, config.failoverCooldownSec,
      )

      const next = routes[index + 1]
      if (next && failoverAllowed && preparationError !== undefined) {
        // 准备失败可同步发生。等调用方拿到句柄并注册进度后再通知切换。
        await Promise.resolve()
        if (isCancelled()) return finish(failure(route, 'cancelled', `${label(route)} 外包任务已取消。`))
      }
      const shouldFailover = next && failoverAllowed && !isCancelled()
        && balancer.isFailoverEligibleError(errorType, result.fallbackRecommended)
      if (shouldFailover || failedAttempts.length) {
        failedAttempts.push({ provider: result.route.provider, errorType, ...(hint ? { hint } : {}) })
      }
      if (!shouldFailover) {
        return finish(result)
      }

      balancer.recordFailover(providerKey)
      recheckWorkspace ||= result.commandsTotal > 0
      currentRoute = next
      const phaseText = `${label(route)} 失败（${errorType}），正在故障转移至 ${label(next)}…`
      emitProgress(req.onProgress, {
        route: makeRouteView(next, progressSecrets),
        stage: 'starting',
        phaseText,
        eventCount: 0,
        commandsTotal: 0,
        activeCommand: null,
        latestMessage: null,
        sessionId: null,
        usage: null,
        steps: [],
        activity: { at: new Date().toISOString(), stage: 'starting', kind: 'lifecycle', summary: phaseText },
      })
    }
    throw new Error('dsh-subcon: 所有候选后端均已处理。')
  }

  const runPromise = run()
  return {
    result: runPromise,
    get route() { return makeRouteView(currentRoute, secrets) },
    cancel() {
      cancelled = true
      cancellation ??= Promise.resolve(activeAttempt?.cancel())
        .then(() => runPromise)
        .then(() => undefined)
      return cancellation
    },
  }
}

export function startSubcontractExecution(
  req: SubcontractRequest, config: ResolvedPluginConfig, options?: ExecutionOptions,
): RunningExecutionHandle {
  return startBalancedExecution({ operation: 'subcontract', req }, config, options)
}

export async function executeSubcontract(
  req: SubcontractRequest, config: ResolvedPluginConfig, options?: ExecutionOptions,
): Promise<CodexRunResponse> {
  if (req.dryRun) return previewBalancedExecution({ operation: 'subcontract', req }, config, options)
  return startSubcontractExecution(req, config, options).result
}

export function startResumeExecution(
  req: ResumeRequest, config: ResolvedPluginConfig, options?: ExecutionOptions,
): RunningExecutionHandle {
  return startBalancedExecution({ operation: 'resume', req }, config, options)
}

export async function executeResume(
  req: ResumeRequest, config: ResolvedPluginConfig, options?: ExecutionOptions,
): Promise<CodexRunResponse> {
  if (req.dryRun) return previewBalancedExecution({ operation: 'resume', req }, config, options)
  return startResumeExecution(req, config, options).result
}

export function startReviewExecution(
  req: ReviewRequest, config: ResolvedPluginConfig, options?: ExecutionOptions,
): RunningExecutionHandle {
  return startBalancedExecution({ operation: 'review', req }, config, options)
}

export async function executeReview(
  req: ReviewRequest, config: ResolvedPluginConfig, options?: ExecutionOptions,
): Promise<CodexRunResponse> {
  if (req.dryRun) return previewBalancedExecution({ operation: 'review', req }, config, options)
  return startReviewExecution(req, config, options).result
}

function probeCli(
  resolve: () => ResolvedCodexBinary,
  env: NodeJS.ProcessEnv,
  secrets: readonly string[],
  protocol: StreamProtocol,
) {
  let binary: ResolvedCodexBinary
  try {
    binary = resolve()
  } catch {
    return { found: false, ready: false, path: null, version: null, bypassedCmdWrapper: false }
  }
  const [cmd, ...baseArgs] = binary.argv
  const result = cmd ? spawnSync(cmd, [...baseArgs, '--version'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: 5_000,
  }) : undefined
  const lines = redactRawText(`${result?.stdout ?? ''}\n${result?.stderr ?? ''}`, secrets)
    .split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !/^warning\b/i.test(line))
  const version = protocol === 'codex'
    ? lines.find((line) => /codex/i.test(line)) ?? lines[0]
    : lines.map((line) => line.match(/\b\d+\.\d+\.\d+(?:-[\w.-]+)?\b/)?.[0]).find(Boolean) ?? lines[0]
  return {
    found: true,
    ready: result?.status === 0,
    path: redactRawText(binary.discoveredPath, secrets),
    version: result?.status === 0 ? version ?? null : null,
    bypassedCmdWrapper: binary.bypassedCmdWrapper,
  }
}

export function checkCodexHealth(
  config: ResolvedPluginConfig,
  env: Readonly<Record<string, string | undefined>> = process.env,
  options?: ExecutionOptions,
): CodexHealthResult {
  const secrets = collectSecrets(config, env)
  const probeEnv = buildIsolatedProbeEnv(config, env)
  const balancer = options?.balancer ?? defaultLoadBalancer
  const codex = probeCli(() => resolveCodexCommand(config, probeEnv), probeEnv, secrets, 'codex')
  const agy = probeCli(() => resolveAgyCommand(config, probeEnv), probeEnv, secrets, 'agy')
  const now = Date.now()
  const readyKeys = new Set<string>()
  const envConfiguredFor = (key: string) => process.platform === 'win32'
    ? [config.env, env].some((source) => Object.keys(source).some(
        (name) => name.toLowerCase() === key.toLowerCase() && Boolean(source[name]),
      ))
    : Boolean(config.env[key] || env[key])
  const providers = Object.entries(config.providers).map(([key, provider]) => {
    const envKey = provider.envKey?.trim()
    const envConfigured = envKey ? envConfiguredFor(envKey) : undefined
    const probe = provider.kind === 'builtin_agy' ? agy : codex
    const ready = probe.ready && (provider.kind !== 'custom_responses'
      || (Boolean(provider.baseUrl) && (!envKey || Boolean(envConfigured))))
    if (ready) readyKeys.add(key)
    const { inFlight, cooldownRemainingSec, consecutiveFailures, totalSuccess, totalFailures, lastErrorType } =
      balancer.getSnapshot(key, now)
    return {
      key: redactRawText(key, secrets),
      kind: provider.kind,
      ready,
      ...(envKey ? { envKey: redactRawText(envKey, secrets), envConfigured } : {}),
      ...(provider.defaultModel ? { defaultModel: redactRawText(provider.defaultModel, secrets) } : {}),
      binaryPath: probe.path,
      version: probe.version,
      inFlight,
      cooldownRemainingSec,
      consecutiveFailures,
      totalSuccess,
      totalFailures,
      ...(lastErrorType ? { lastErrorType } : {}),
    }
  })

  const { workMode, failoverEnabled, loadBalanceStrategy, failoverCooldownSec, slots } = config
  const primaryReady = readyKeys.has(slots.primary)
  const secondaryReady = slots.secondary !== undefined && readyKeys.has(slots.secondary)
  const ok = workMode === 'load_balance' ? config.loadBalanceProviders.some((key) => readyKeys.has(key))
    : workMode === 'secondary_only' ? secondaryReady || (failoverEnabled && primaryReady)
    : primaryReady || (failoverEnabled && secondaryReady)
  const status = (cli: typeof codex) => cli.ready ? `就绪（${cli.version ?? cli.path}）`
    : cli.found ? '版本探测失败' : '未找到'
  const modeLabel = workMode === 'load_balance' ? `负载均衡（${loadBalanceStrategy}）`
    : { primary_only: '主槽优先', hybrid: '主副槽分工', secondary_only: '副槽优先' }[workMode]
  const hint = redactRawText(
    `Codex ${status(codex)}，AGY ${status(agy)}。当前为${modeLabel}，故障转移已${failoverEnabled ? '开启' : '关闭'}。`
    + (ok ? '' : '当前路由没有就绪后端，请检查安装和 Provider 配置。'),
    secrets,
  )

  return {
    ok,
    codexFound: codex.found,
    codexPath: codex.path,
    codexVersion: codex.version,
    agyFound: agy.found,
    agyPath: agy.path,
    agyVersion: agy.version,
    bypassedCmdWrapper: codex.bypassedCmdWrapper,
    workMode,
    loadBalanceStrategy,
    loadBalanceProviders: config.loadBalanceProviders.map((key) => redactRawText(key, secrets)),
    failoverEnabled,
    failoverCooldownSec,
    hybridStrategy: config.hybridStrategy,
    isolationMode: config.isolationMode,
    defaultEphemeral: config.defaultEphemeral,
    defaultSandbox: config.defaultSandbox,
    providers,
    hint,
  }
}
