import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request, type IncomingMessage, type RequestOptions } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import vm from 'node:vm'
import {
  apply,
  CodexSubconProvider,
  createSubconTools,
  registerSubconWebApi,
  resolveDispatchRoute,
  resolvePluginConfig,
  SubconRuntimeState,
  WEB_ROUTE_PREFIX,
} from '../src/index.ts'
import type { CodexExecutionResult, DshContext, DshWebServerRoute, RunProgressUpdate } from '../src/types.ts'
import type { TrackedRunRecord } from '../src/runtime-state.ts'

const SESSION_ID = '01a2401d-076a-7501-b835-f3b7d1453716'
const ROUTE = { slot: 'primary', provider: 'openai', tier: 'senior', model: null, effort: null } as const

function openHttp(url: string, options: RequestOptions = {}): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = request(url, { agent: false, signal: AbortSignal.timeout(8000), ...options }, resolve)
    req.once('error', reject)
    req.end()
  })
}

async function* readSse(res: IncomingMessage) {
  res.setEncoding('utf8')
  let buffer = ''
  for await (const chunk of res) {
    buffer += String(chunk)
    let boundary = buffer.indexOf('\n\n')
    while (boundary >= 0) {
      const frame = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      assert.match(frame, /^event: runs\ndata: /)
      yield JSON.parse(frame.slice('event: runs\ndata: '.length)) as { runs: TrackedRunRecord[]; serverTime: string }
      boundary = buffer.indexOf('\n\n')
    }
  }
}

function createMockRequest(options: {
  readonly method: string
  readonly host?: string
  readonly origin?: string
  readonly contentType?: string
  readonly body?: unknown
}) {
  const req = new EventEmitter() as EventEmitter & {
    method: string
    headers: Record<string, string>
    destroy: () => void
  }
  req.method = options.method
  req.headers = {
    host: options.host ?? '127.0.0.1:4321',
    ...(options.origin ? { origin: options.origin } : {}),
    ...(options.contentType ? { 'content-type': options.contentType } : {}),
  }
  req.destroy = () => {}

  queueMicrotask(() => {
    if (options.body !== undefined) {
      const raw = typeof options.body === 'string' ? options.body : JSON.stringify(options.body)
      req.emit('data', Buffer.from(raw, 'utf8'))
    }
    req.emit('end')
  })

  return req
}

function createMockResponse() {
  let status = 200
  let headers: Record<string, string> = {}
  let body = ''
  let resolveDone: (() => void) | null = null
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })

  const res = {
    writeHead(code: number, hdrs: Record<string, string> = {}) {
      status = code
      headers = hdrs
    },
    end(chunk = '') {
      body += chunk
      resolveDone?.()
    },
  }

  return {
    res,
    async wait() {
      await done
      return {
        status,
        headers,
        json: JSON.parse(body) as Record<string, any>,
      }
    },
  }
}

function createQuickMockCodex(dir: string): string {
  const scriptPath = path.join(dir, 'mock-ui-codex')
  const code = `#!/usr/bin/env node
const argv = process.argv.slice(2);
if (argv.includes('--version')) {
  process.stdout.write('codex-cli 0.173.0-ui-mock\\n');
  process.exit(0);
}
if (process.env.MOCK_UI_HOLD === 'yes') {
  process.on('SIGTERM', () => {
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'late-after-cancel' } }) + '\\n');
    process.exit(0);
  });
}
process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${SESSION_ID}' }) + '\\n');
if (process.env.MOCK_UI_HOLD === 'yes') {
  process.stdout.write(JSON.stringify({ type: 'item.started', item: {
    type: 'command_execution', command: 'check WEB_TEST_SECRET=' + process.env.MOCK_UI_ECHO,
  } }) + '\\n');
  setInterval(() => {}, 1000);
  return;
}
process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'UI_MOCK_OK' } }) + '\\n');
process.exit(0);
`
  writeFileSync(scriptPath, code, 'utf8')
  chmodSync(scriptPath, 0o755)
  return scriptPath
}

describe('runtime state persistence & web API security/lifecycle', () => {
  let tmpDir = ''
  let mockBin = ''

  before(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-subcon-webui-'))
    mockBin = createQuickMockCodex(tmpDir)
  })

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('persists whitelisted UI overrides, rejects unsafe keys, and tolerates corrupted disk files', () => {
    const settingsPath = path.join(tmpDir, 'settings.json')
    const state = new SubconRuntimeState({
      baseRawConfig: { codexBin: mockBin },
      settingsFilePath: settingsPath,
    })

    const updated = state.updateOverrides({
      defaultSandbox: 'workspace-write',
      defaultEphemeral: true,
      seniorEffort: 'ultra',
      model: 'gpt-5.3-codex',
    })
    assert.equal(updated.config.defaultSandbox, 'workspace-write')
    assert.equal(updated.config.defaultEphemeral, true)
    assert.equal(updated.config.providers.openai?.defaultModel, 'gpt-5.3-codex')
    assert.equal(existsSync(settingsPath), true)
    state.beginRun({ channel: 'tool', operation: 'review', taskPreview: '进程内运行记录', cwd: tmpDir })

    // 重启后自动从磁盘恢复配置
    const reloaded = new SubconRuntimeState({
      baseRawConfig: { codexBin: mockBin },
      settingsFilePath: settingsPath,
    })
    assert.equal(reloaded.getConfig().defaultSandbox, 'workspace-write')
    assert.equal(reloaded.getConfig().defaultEphemeral, true)
    assert.equal(reloaded.getConfig().providers.openai?.defaultModel, 'gpt-5.3-codex')
    assert.deepEqual(reloaded.listRuns(), [])

    // 拒绝通过面板修改非白名单敏感字段
    assert.throws(
      () => reloaded.updateOverrides({ codexBin: '/tmp/evil', env: { A: '1' } }),
      /不支持通过面板热修改/,
    )

    // 磁盘文件损坏时安全回退默认配置不阻断启动
    writeFileSync(settingsPath, '{not valid json', 'utf8')
    const fallback = new SubconRuntimeState({
      baseRawConfig: { codexBin: mockBin },
      settingsFilePath: settingsPath,
    })
    assert.equal(fallback.getConfig().defaultSandbox, 'danger-full-access')
    assert.equal(fallback.getConfig().defaultEphemeral, false)
  })

  it('registers guarded local HTTP routes for status, hot settings, redacted dry-run, and run cancellation', async () => {
    const routes = new Map<string, DshWebServerRoute>()
    const settingsPath = path.join(tmpDir, 'api-settings.json')
    const secretVal = 'sk-web-api-secret-8888'

    const ctx: DshContext = {
      webServer: {
        register(route) {
          routes.set(route.path, route)
          return () => {
            routes.delete(route.path)
          }
        },
      },
      get(key) {
        return ctx[key]
      },
    }

    const dispose = apply(
      ctx,
      {
        codexBin: mockBin,
        workMode: 'primary_only',
        failoverEnabled: false,
        isolatedEnvKeys: ['WEB_SECRET'],
        env: { WEB_SECRET: secretVal },
      },
      { settingsFilePath: settingsPath },
    )

    assert.equal(routes.has(`${WEB_ROUTE_PREFIX}/status`), true)
    assert.equal(routes.has(`${WEB_ROUTE_PREFIX}/health`), true)
    assert.equal(routes.has(`${WEB_ROUTE_PREFIX}/settings`), true)
    assert.equal(routes.has(`${WEB_ROUTE_PREFIX}/dry-run`), true)
    assert.equal(routes.has(`${WEB_ROUTE_PREFIX}/cancel`), true)
    assert.equal(routes.has(`${WEB_ROUTE_PREFIX}/failover/reset`), true)
    assert.equal(routes.has(`${WEB_ROUTE_PREFIX}/runs/clear`), true)

    // 1. 拒绝非本地 Host 和跨站 Origin
    const badHostRes = createMockResponse()
    await routes.get(`${WEB_ROUTE_PREFIX}/status`)!.handler(
      createMockRequest({ method: 'GET', host: 'evil.example:4321' }),
      badHostRes.res,
    )
    assert.equal((await badHostRes.wait()).status, 403)

    const csrfRes = createMockResponse()
    await routes.get(`${WEB_ROUTE_PREFIX}/settings`)!.handler(
      createMockRequest({
        method: 'POST',
        host: '127.0.0.1:4321',
        origin: 'https://attacker.example',
        contentType: 'application/json',
        body: { settings: { defaultSandbox: 'read-only' } },
      }),
      csrfRes.res,
    )
    assert.equal((await csrfRes.wait()).status, 403)

    // 2. 合法本地 GET /status
    const statusRes = createMockResponse()
    await routes.get(`${WEB_ROUTE_PREFIX}/status`)!.handler(
      createMockRequest({ method: 'GET' }),
      statusRes.res,
    )
    const statusPayload = await statusRes.wait()
    assert.equal(statusPayload.status, 200)
    assert.equal(statusPayload.json.ok, true)
    assert.equal(statusPayload.json.health.codexVersion, 'codex-cli 0.173.0-ui-mock')

    // 3. 热更新设置并立即生效（包含负载均衡、故障转移与 AGY 模型）
    const saveRes = createMockResponse()
    await routes.get(`${WEB_ROUTE_PREFIX}/settings`)!.handler(
      createMockRequest({
        method: 'POST',
        contentType: 'application/json',
        body: {
          settings: {
            defaultSandbox: 'read-only',
            idleTimeoutSec: 320,
            workMode: 'primary_only',
            loadBalanceStrategy: 'round_robin',
            failoverEnabled: true,
            failoverCooldownSec: 60,
            agyModel: 'gemini-4-neon-high',
          },
        },
      }),
      saveRes.res,
    )
    const savePayload = await saveRes.wait()
    assert.equal(savePayload.status, 200)
    assert.equal(savePayload.json.settings.defaultSandbox, 'read-only')
    assert.equal(savePayload.json.settings.idleTimeoutSec, 320)
    assert.equal(savePayload.json.settings.loadBalanceStrategy, 'round_robin')
    assert.equal(savePayload.json.settings.failoverCooldownSec, 60)
    assert.equal(savePayload.json.settings.agyModel, 'gemini-4-neon-high')

    // 3b. 重置熔断冷却接口
    const resetFailoverRes = createMockResponse()
    await routes.get(`${WEB_ROUTE_PREFIX}/failover/reset`)!.handler(
      createMockRequest({
        method: 'POST',
        contentType: 'application/json',
        body: {},
      }),
      resetFailoverRes.res,
    )
    const resetFailoverPayload = await resetFailoverRes.wait()
    assert.equal(resetFailoverPayload.status, 200)
    assert.equal(resetFailoverPayload.json.ok, true)

    // 4. dry-run 预览生效新沙箱且对凭据脱敏
    const dryRes = createMockResponse()
    await routes.get(`${WEB_ROUTE_PREFIX}/dry-run`)!.handler(
      createMockRequest({
        method: 'POST',
        contentType: 'application/json',
        body: { task: `检查接口 ${secretVal}` },
      }),
      dryRes.res,
    )
    const dryPayload = await dryRes.wait()
    assert.equal(dryPayload.status, 200)
    assert.equal(dryPayload.json.preview.sandbox, 'read-only')
    assert.doesNotMatch(dryPayload.json.preview.prompt, /sk-web-api-secret/)

    // 5. 卸载清理全部路由
    await dispose()
    assert.equal(routes.size, 0)
  })

  it('tracks route and live progress for all execution channels and cancels through the web API', { timeout: 15_000 }, async () => {
    const state = new SubconRuntimeState({
      baseRawConfig: {
        codexBin: mockBin,
        workMode: 'primary_only',
        failoverEnabled: false,
        isolatedEnvKeys: ['WEB_TEST_SECRET'],
        env: { MOCK_UI_HOLD: 'yes', MOCK_UI_ECHO: 'ui-fixture-secret', WEB_TEST_SECRET: 'ui-fixture-secret' },
        disposeGraceMs: 100,
      },
      settingsFilePath: null,
    })
    const routes = new Map<string, DshWebServerRoute>()
    const ctx: DshContext = { webServer: { register(route) { routes.set(route.path, route) } } }
    const dispose = registerSubconWebApi(ctx, { state, getActiveChannels: () => ({ hasTools: true, hasSubagentProvider: true }) })
    const signal = AbortSignal.timeout(10_000)
    const tools = createSubconTools(ctx, state.getConfig(), { runtimeState: state, defineTool: (def) => def })
    const execTool = (name: string, args: Record<string, string | boolean>) =>
      tools.find((tool) => tool.name === name)!.execute(
        { cwd: process.cwd(), ...args },
        { signal, callId: `call-${name}`, agent: { id: 'dsh-sess-test' } },
      )
    const provider = new CodexSubconProvider(state.getConfig(), state)
    const channels = [
      ['tool', 'subcontract', () => execTool('codex_subcontract', { task: '查看进度' })],
      ['tool', 'resume', () => execTool('codex_subcontract_resume', { sessionId: SESSION_ID, feedback: '继续' })],
      ['tool', 'review', () => execTool('codex_subcontract_review', { focus: '检查' })],
      ['subagent', 'subcontract', () => provider.start({ cwd: process.cwd(), signal, prompt: '查看进度', parent: { id: 'dsh-sess-test' } }).result],
    ] as const
    const starting: TrackedRunRecord[] = []
    const subscribe = state.subscribeRuns((runs) => {
      if (runs[0]?.stage === 'starting') starting.push(runs[0])
    })
    try {
      await assert.rejects(async () => execTool('codex_subcontract_resume', { sessionId: 'invalid', feedback: '继续' }), /UUID/)
      await execTool('codex_subcontract_review', { dryRun: true })
      assert.deepEqual(state.listRuns(), [])

      for (const [channel, operation, start] of channels) {
        let resolve!: (record: TrackedRunRecord) => void
        const promise = new Promise<TrackedRunRecord>((done) => { resolve = done })
        const unsubscribe = state.subscribeRuns((runs) => {
          if (runs[0]?.stage === 'running_command') resolve(runs[0])
        })
        try {
          const output = start()
          const active = await Promise.race([promise, Promise.resolve(output).then(() => assert.fail('进程提前结束'))])
          assert.equal(active.channel, channel)
          assert.equal(active.operation, operation)
          assert.equal(active.dshSessionId, 'dsh-sess-test')
          if (channel === 'tool') assert.match(active.callId ?? '', /^call-codex_subcontract/)
          assert.equal(active.canCancel, true)
          assert.equal(active.route?.provider, 'openai')
          assert.equal(active.sessionId, SESSION_ID)
          assert.equal(active.activeCommand, 'check [REDACTED]=[REDACTED]')
          assert.equal(starting.at(-1)?.route?.provider, 'openai')
          assert.equal(starting.at(-1)?.eventCount, 0)
          const response = createMockResponse()
          await routes.get(`${WEB_ROUTE_PREFIX}/cancel`)!.handler(
            createMockRequest({ method: 'POST', body: { runId: active.runId } }), response.res,
          )
          const payload = (await response.wait()).json
          assert.equal(payload.cancelled, true)
          assert.equal(payload.runs[0]?.status, 'cancelled')
          const result = await output
          assert.equal(result.errorType ?? result.stopReason, channel === 'tool' ? 'cancelled' : 'aborted')
          const finished = state.listRuns().find((run) => run.runId === active.runId)
          assert.equal(finished?.status, 'cancelled')
          assert.equal(finished?.canCancel, false)
          assert.equal(finished?.activeCommand, null)
          assert.equal(finished?.latestMessage ?? null, null)
          assert.ok((finished?.eventCount ?? 0) >= 2)
          assert.doesNotMatch(JSON.stringify(payload), /ui-fixture-secret|WEB_TEST_SECRET|late-after-cancel/)
        } finally {
          unsubscribe()
        }
      }
    } finally {
      subscribe()
      await dispose?.()
    }
  })

  it('authenticates and streams run snapshots over HTTP, releases client slots, and closes on unload', { timeout: 10_000 }, async (t) => {
    const state = new SubconRuntimeState({
      baseRawConfig: { isolatedEnvKeys: ['SSE_FIXTURE_KEY'], env: { SSE_FIXTURE_KEY: 'sse-fixture-secret' } },
      settingsFilePath: null,
    })
    const routes = new Map<string, DshWebServerRoute>()
    const ctx: DshContext = { webServer: { register(route) {
      routes.set(route.path, route)
      return () => { routes.delete(route.path) }
    } } }
    const dispose = registerSubconWebApi(ctx, { state, getActiveChannels: () => ({ hasTools: true, hasSubagentProvider: true }) })
    let onDisconnect!: () => void
    const disconnected = new Promise<void>((resolve) => { onDisconnect = resolve })
    const server = createServer((req, res) => {
      const route = routes.get(req.url ?? '')
      if (!route) {
        res.writeHead(404).end()
        return
      }
      if (req.headers['x-test-disconnect']) res.once('close', onDisconnect)
      void route.handler(req, res)
    })
    server.listen(0, '127.0.0.1')
    t.after(async () => {
      await dispose?.()
      state.dispose()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })
    await once(server, 'listening')
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const url = `http://127.0.0.1:${address.port}${WEB_ROUTE_PREFIX}/events`

    for (const [status, options] of [
      [403, { headers: { host: 'outside.example' } }],
      [403, { headers: { origin: 'https://outside.example' } }],
      [403, { headers: { origin: `https://127.0.0.1:${address.port}` } }],
      [405, { method: 'POST' }],
    ] as const) {
      const response = await openHttp(url, options)
      response.resume()
      assert.equal(response.statusCode, status)
    }

    const response = await openHttp(url, { headers: { origin: new URL(url).origin } })
    assert.equal(response.statusCode, 200)
    assert.equal(response.headers['content-type'], 'text/event-stream; charset=utf-8')
    assert.equal(response.headers['cache-control'], 'no-cache, no-transform')
    assert.equal(response.headers.connection, 'keep-alive')
    assert.equal(response.headers['x-accel-buffering'], 'no')
    const stream = readSse(response)
    const initial = (await stream.next()).value
    assert.ok(initial && Number.isFinite(Date.parse(initial.serverTime)))
    assert.deepEqual(initial.runs, [])

    const runId = state.beginRun({ channel: 'tool', operation: 'review', taskPreview: '检查', cwd: tmpDir, route: ROUTE })
    assert.equal((await stream.next()).value?.runs[0]?.stage, 'starting')
    const at = new Date().toISOString()
    state.updateRunProgress(runId, {
      stage: 'running_command', phaseText: '检查 SSE_FIXTURE_KEY=sse-fixture-secret', eventCount: 1, commandsTotal: 0,
      activeCommand: 'check sse-fixture-secret',
      latestMessage: 'sse-fixture-secret',
      activity: { at, stage: 'running_command', kind: 'command', summary: 'check sse-fixture-secret' },
    })
    const progress = (await stream.next()).value
    assert.equal(progress?.runs[0]?.activeCommand, 'check [REDACTED]')
    assert.doesNotMatch(JSON.stringify(progress), /sse-fixture-secret|SSE_FIXTURE_KEY/)
    const result: CodexExecutionResult = {
      ok: true, operation: 'review', cwd: tmpDir, exitCode: 0, elapsedSec: 1, sessionId: SESSION_ID,
      output: '完成', usage: null, eventCount: 2, commandsTotal: 1,
      route: ROUTE, sandbox: 'read-only', isolated: true, ephemeral: true,
    }
    state.finishRun(runId, result)
    const finished = (await stream.next()).value?.runs[0]
    assert.equal(finished?.status, 'completed')
    assert.equal(finished?.activeCommand, null)
    assert.equal(finished?.latestMessage, '[REDACTED]')

    const clients = await Promise.all(Array.from({ length: 19 }, (_, index) =>
      openHttp(url, index === 0 ? { headers: { 'x-test-disconnect': 'yes' } } : {})))
    assert.ok(clients.every((client) => client.statusCode === 200))
    const overLimit = await openHttp(url)
    overLimit.resume()
    assert.equal(overLimit.statusCode, 429)
    clients[0]!.destroy()
    await disconnected
    const replacement = await openHttp(url)
    assert.equal(replacement.statusCode, 200)

    const ends = [...clients.slice(1), replacement].map((client) => {
      const end = once(client, 'end')
      client.resume()
      return end
    })
    await dispose?.()
    assert.equal((await stream.next()).done, true)
    await Promise.all(ends)
    assert.equal(routes.size, 0)
  })

  it('coalesces unchanged stages, bounds recent activities, and ignores updates after termination', async () => {
    const state = new SubconRuntimeState({ baseRawConfig: {}, settingsFilePath: null })
    const snapshots: (readonly TrackedRunRecord[])[] = []
    state.subscribeRuns(() => { throw new Error('failed listener') })
    const unsubscribe = state.subscribeRuns((runs) => snapshots.push(runs))
    const runId = state.beginRun({ channel: 'tool', operation: 'review', taskPreview: '检查', cwd: tmpDir })
    const progress: RunProgressUpdate = { stage: 'thinking', phaseText: '推理中', eventCount: 1, commandsTotal: 0 }
    state.updateRunProgress(runId, progress)
    assert.equal(snapshots.length, 2)
    state.updateRunProgress(runId, { ...progress, eventCount: 2 })
    state.updateRunProgress(runId, { ...progress, eventCount: 3 })
    assert.equal(snapshots.length, 2)
    await delay(240)
    assert.equal(snapshots.length, 3)
    assert.equal(snapshots.at(-1)?.[0]?.eventCount, 3)
    assert.ok((state.listRuns()[0]?.elapsedSec ?? 0) >= 0.2)

    for (let i = 1; i <= 15; i += 1) {
      const activity = { at: new Date().toISOString(), stage: 'thinking', kind: 'message', summary: `活动 ${i}` } as const
      state.updateRunProgress(runId, { ...progress, eventCount: i + 3, activity })
      state.updateRunProgress(runId, { ...progress, eventCount: i + 3, activity })
    }
    assert.equal(snapshots.length, 18)
    const activities = state.listRuns()[0]?.recentActivities
    assert.equal(activities?.length, 12)
    assert.equal(activities?.[0]?.summary, '活动 4')
    assert.notEqual(activities, state.listRuns()[0]?.recentActivities)
    state.failRun(runId, '执行失败')
    state.updateRunProgress(runId, { ...progress, eventCount: 999 })
    assert.equal(state.listRuns()[0]?.eventCount, 18)
    assert.equal(state.listRuns()[0]?.status, 'failed')
    assert.equal(state.listRuns()[0]?.recentActivities?.at(-1)?.kind, 'error')
    assert.equal(snapshots.length, 19)
    assert.equal(state.clearFinishedRuns(), 1)
    assert.deepEqual(snapshots.at(-1), [])
    unsubscribe()
    state.dispose()
  })

  it('retains all live cancellation hooks beyond the history limit and coalesces concurrent cancels', async () => {
    const state = new SubconRuntimeState({ baseRawConfig: {}, settingsFilePath: null })
    let cancelCalls = 0
    const oldest = state.beginRun({
      channel: 'tool', operation: 'review', taskPreview: '检查', cwd: tmpDir,
      cancel: async () => {
        cancelCalls += 1
        await delay(10)
      },
    })
    for (let i = 0; i < 30; i += 1) {
      state.beginRun({ channel: 'tool', operation: 'review', taskPreview: '检查', cwd: tmpDir })
    }
    assert.equal(state.listRuns().length, 31)
    assert.deepEqual(await Promise.all([state.cancelRun(oldest), state.cancelRun(oldest)]), [true, true])
    assert.equal(cancelCalls, 1)
    state.failRun(oldest, '执行失败')
    assert.equal(state.listRuns().length, 30)
    assert.equal(await state.cancelRun(oldest), false)
  })

  it('tracks redacted structured steps, notifies immediately on step changes, and finalizes active steps on exit', () => {
    const state = new SubconRuntimeState({
      baseRawConfig: { isolatedEnvKeys: ['STEP_SECRET'], env: { STEP_SECRET: 'step-secret-999' } },
      settingsFilePath: null,
    })
    const snapshots: (readonly TrackedRunRecord[])[] = []
    const unsubscribe = state.subscribeRuns((runs) => snapshots.push(runs))
    const runId = state.beginRun({ channel: 'tool', operation: 'subcontract', taskPreview: '结构化步骤测试', cwd: tmpDir })
    const initialCount = snapshots.length

    state.updateRunProgress(runId, {
      stage: 'thinking',
      phaseText: '编译运行示例代码并核对',
      eventCount: 1,
      commandsTotal: 0,
      steps: [
        { text: '读取 step-secret-999 配置文件', status: 'completed' },
        { text: '编译运行示例代码并核对', status: 'in_progress' },
      ],
    })
    assert.equal(snapshots.length, initialCount + 1)

    // 同阶段下仅步骤推进仍立即通知前端
    state.updateRunProgress(runId, {
      stage: 'thinking',
      phaseText: '整理输出',
      eventCount: 2,
      commandsTotal: 0,
      steps: [
        { text: '读取 step-secret-999 配置文件', status: 'completed' },
        { text: '编译运行示例代码并核对', status: 'completed' },
        { text: '整理输出', status: 'in_progress' },
      ],
    })
    assert.equal(snapshots.length, initialCount + 2)
    const liveSteps = state.listRuns()[0]?.steps
    assert.deepEqual(liveSteps, [
      { text: '读取 [REDACTED] 配置文件', status: 'completed' },
      { text: '编译运行示例代码并核对', status: 'completed' },
      { text: '整理输出', status: 'in_progress' },
    ])

    state.finishRun(runId, {
      ok: true,
      operation: 'subcontract',
      cwd: tmpDir,
      exitCode: 0,
      elapsedSec: 209,
      sessionId: SESSION_ID,
      output: '完成',
      usage: null,
      eventCount: 3,
      commandsTotal: 1,
      route: ROUTE,
      sandbox: 'workspace-write',
      isolated: true,
      ephemeral: true,
    })
    assert.deepEqual(state.listRuns()[0]?.steps, [
      { text: '读取 [REDACTED] 配置文件', status: 'completed' },
      { text: '编译运行示例代码并核对', status: 'completed' },
      { text: '整理输出', status: 'completed' },
    ])
    unsubscribe()
    state.dispose()
  })
})

describe('browser client bundle (src/client.js)', () => {
  function loadClientBundle(extraGlobals: Record<string, unknown> = {}) {
    const clientSource = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8')
    const registration: { bundle?: { id: string; factory: (req: (id: string) => any) => any } } = {}

    const sandbox = {
      Date,
      Math,
      JSON,
      AbortController: globalThis.AbortController,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      ...extraGlobals,
      window: {
        __ModuleLoader__: {
          load(entry: { id: string; factory: (req: (id: string) => any) => any }) {
            registration.bundle = entry
          },
        },
      },
    }

    vm.runInNewContext(clientSource, sandbox, { filename: 'src/client.js' })
    const registeredBundle = registration.bundle
    assert.ok(registeredBundle)
    assert.equal(registeredBundle.id, 'dsh-subcon')

    const mockReact = {
      createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
      useCallback: (fn: unknown) => fn,
      useEffect: () => {},
      useMemo: (fn: () => unknown) => fn(),
      useRef: (v: unknown) => ({ current: v }),
      useState: (v: unknown) => [typeof v === 'function' ? (v as () => unknown)() : v, () => {}],
    }
    return registeredBundle.factory((id: string) => {
      if (id === 'react') return mockReact
      throw new Error(`unexpected require: ${id}`)
    })
  }

  function findNodes(node: any, predicate: (n: any) => boolean, out: any[] = []): any[] {
    if (!node || typeof node !== 'object') return out
    if (predicate(node)) out.push(node)
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (Array.isArray(child)) {
          for (const nested of child) findNodes(nested, predicate, out)
        } else {
          findNodes(child, predicate, out)
        }
      }
    }
    return out
  }

  function collectText(node: any): string {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(collectText).join('')
    if (typeof node === 'object' && Array.isArray(node.children)) {
      return node.children.map(collectText).join('')
    }
    return ''
  }

  it('loads through window.__ModuleLoader__ and registers all DSH slots cleanly', () => {
    const exported = loadClientBundle()

    assert.equal(exported.name, 'dsh-subcon')
    assert.deepEqual([...exported.inject], ['slots'])
    assert.equal(typeof exported.apply, 'function')

    const mountedSlots = new Map<string, any>()
    const cleanups: (() => void)[] = []
    const mockClientCtx = {
      slots: {
        inject(_seat: string, fn: () => () => void) {
          return fn()
        },
        register(opts: Record<string, any>, comp: unknown) {
          const k = `${opts.name}:${opts.key ?? opts.id}`
          mountedSlots.set(k, { opts, comp })
          return () => {
            mountedSlots.delete(k)
          }
        },
      },
      effect(cb: () => () => void) {
        cleanups.push(cb())
      },
    }

    exported.apply(mockClientCtx)
    assert.equal(mountedSlots.has('main:dsh-subcon'), true)
    assert.equal(mountedSlots.has('sidebar.panellist:dsh-subcon'), true)
    assert.equal(mountedSlots.get('sidebar.panellist:dsh-subcon').opts.label(), 'Subcon')
    assert.equal(mountedSlots.has('plugins.bundle.config:dsh-subcon'), true)
    assert.equal(mountedSlots.has('plugins.row.config:dsh-subcon#dsh-subcon'), true)
    assert.equal(mountedSlots.has('plugins.item:dsh-subcon'), true)
    assert.equal(mountedSlots.get('plugins.item:dsh-subcon').opts.label(), 'Subcon')
    assert.equal(mountedSlots.has('tool.call.toolview:codex_subcontract'), true)
    assert.equal(mountedSlots.has('tool.call.toolview:codex_subcontract_resume'), true)
    assert.equal(mountedSlots.has('tool.call.toolview:codex_subcontract_review'), true)
    assert.equal(mountedSlots.has('tool.call.toolview:subagent_codex_subcon'), true)
    assert.equal(mountedSlots.has('conversation.input.dock:dsh-subcon-live'), true)
    assert.deepEqual(
      JSON.parse(JSON.stringify(mountedSlots.get('tool.call.toolview:codex_subcontract').opts.inject('sess-42'))),
      { sessionId: 'sess-42' },
    )
    assert.deepEqual(
      JSON.parse(JSON.stringify(mountedSlots.get('conversation.input.dock:dsh-subcon-live').opts.inject('sess-42'))),
      { sessionId: 'sess-42' },
    )

    for (const fn of cleanups) fn()
    assert.equal(mountedSlots.size, 0)
  })

  function loadRunsStore(t: TestContext, fetch: (url: string, options: { signal: AbortSignal }) => Promise<unknown>) {
    const createdSources: FakeEventSource[] = []

    class FakeEventSource {
      readonly url: string
      closed = false
      readonly listeners = new Map<string, Array<(evt: any) => void>>()
      constructor(url: string) {
        this.url = url
        createdSources.push(this)
      }
      addEventListener(type: string, fn: (evt: any) => void) {
        const list = this.listeners.get(type) ?? []
        list.push(fn)
        this.listeners.set(type, list)
      }
      emit(type: string, evt: any = {}) {
        for (const fn of this.listeners.get(type) ?? []) fn(evt)
      }
      close() {
        this.closed = true
      }
    }

    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
    const { setInterval: scheduleInterval, clearInterval: cancelInterval } = globalThis
    const activeIntervals = new Set<ReturnType<typeof setInterval>>()
    const { createRunsStore } = loadClientBundle({
      EventSource: FakeEventSource,
      fetch,
      setInterval(callback: () => void, delayMs: number) {
        const handle = scheduleInterval(callback, delayMs)
        activeIntervals.add(handle)
        return handle
      },
      clearInterval(handle: ReturnType<typeof setInterval>) {
        cancelInterval(handle)
        activeIntervals.delete(handle)
      },
    })
    const store = createRunsStore()
    t.after(() => store.reset())
    return { store, createdSources, activeIntervals }
  }

  it('shares one EventSource connection, falls back to polling on error, and cleans up on last unsubscribe', async (t) => {
    let fetchCalls = 0
    const fakeFetch = async (url: string) => {
      fetchCalls += 1
      assert.equal(url, '/dsh-subcon/status')
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            runs: [{ runId: 'poll-1', status: 'running', phaseText: '轮询同步中' }],
          }
        },
      }
    }

    const { store, createdSources, activeIntervals } = loadRunsStore(t, fakeFetch)
    const snapshotsA: any[] = []
    const snapshotsB: any[] = []

    const unsubA = store.subscribe((s: any) => snapshotsA.push(s))
    const unsubB = store.subscribe((s: any) => snapshotsB.push(s))

    // 多个订阅者共享唯一一条 SSE 连接
    assert.equal(createdSources.length, 1)
    assert.equal(createdSources[0]!.url, '/dsh-subcon/events')

    createdSources[0]!.emit('runs', {
      data: JSON.stringify({
        runs: [{ runId: 'sse-1', status: 'running', stage: 'running_command', phaseText: '执行命令：npm test' }],
      }),
    })
    assert.equal(store.getSnapshot().connection, 'live')
    assert.equal(store.getSnapshot().runs[0].runId, 'sse-1')
    assert.equal(snapshotsA.length, 1)
    assert.equal(snapshotsB.length, 1)

    // SSE 出错时关闭旧连接并立即降级拉取 /status
    createdSources[0]!.emit('error')
    assert.equal(createdSources[0]!.closed, true)
    assert.equal(store.getSnapshot().connection, 'polling')
    assert.equal(activeIntervals.size, 1)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(fetchCalls, 1)
    assert.equal(store.getSnapshot().runs[0].runId, 'poll-1')

    // 退订全部订阅者后释放资源
    unsubA()
    assert.equal(activeIntervals.size, 1)
    unsubB()
    assert.equal(activeIntervals.size, 0, 'last unsubscribe must clear the polling interval')
    assert.equal(store.getSnapshot().connection, 'idle')
    t.mock.timers.tick(3000)
    assert.equal(createdSources.length, 1)
    assert.equal(fetchCalls, 1)
  })

  it('ignores an in-flight status poll that resolves after the SSE reconnect snapshot', async (t) => {
    let releasePoll!: () => void
    const pollPending = new Promise<void>((resolve) => { releasePoll = resolve })
    const running = { runId: 'run-1', status: 'running' }
    const completed = { ...running, status: 'completed' }
    let fetchCalls = 0
    const { store, createdSources, activeIntervals } = loadRunsStore(t, async (url) => {
      assert.equal(url, '/dsh-subcon/status')
      fetchCalls += 1
      await pollPending
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, runs: [running] }
        },
      }
    })
    const snapshots: unknown[] = []
    const unsubscribe = store.subscribe((snapshot: unknown) => snapshots.push(snapshot))
    createdSources[0]!.emit('runs', { data: JSON.stringify({ runs: [running] }) })
    assert.equal(fetchCalls, 0)
    createdSources[0]!.emit('error')
    assert.equal(fetchCalls, 1)
    assert.equal(activeIntervals.size, 1)

    t.mock.timers.tick(2000)
    assert.equal(createdSources.length, 2)
    assert.equal(activeIntervals.size, 1)
    createdSources[1]!.emit('runs', { data: JSON.stringify({ runs: [completed] }) })
    assert.equal(activeIntervals.size, 0, 'reconnect snapshot must clear the polling interval')
    const liveSnapshot = store.getSnapshot()
    assert.equal(liveSnapshot.connection, 'live')
    assert.equal(liveSnapshot.runs[0].status, 'completed')
    const notifications = snapshots.length

    releasePoll()
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(store.getSnapshot().runs[0].status, 'completed')
    assert.equal(store.getSnapshot(), liveSnapshot)
    assert.equal(snapshots.length, notifications)

    t.mock.timers.tick(3000)
    assert.equal(fetchCalls, 1)
    unsubscribe()
    unsubscribe()
    assert.equal(createdSources[1]!.closed, true)
    assert.equal(store.getSnapshot().connection, 'idle')
  })

  it('aborts the in-flight status request on an SSE reconnect snapshot without recording an error', async (t) => {
    let pollSignal: AbortSignal | undefined
    const { store, createdSources } = loadRunsStore(t, (url, { signal }) => {
      assert.equal(url, '/dsh-subcon/status')
      pollSignal = signal
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    })

    store.subscribe(() => {})
    createdSources[0]!.emit('error')
    assert.ok(pollSignal instanceof globalThis.AbortSignal)
    assert.equal(pollSignal.aborted, false)

    t.mock.timers.tick(2000)
    assert.equal(createdSources.length, 2)
    createdSources[1]!.emit('runs', { data: JSON.stringify({ runs: [] }) })
    assert.equal(pollSignal.aborted, true, 'reconnect snapshot must abort the pending status request')

    const liveSnapshot = store.getSnapshot()
    assert.equal(liveSnapshot.connection, 'live')
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(store.getSnapshot().lastError, null)
    assert.equal(store.getSnapshot(), liveSnapshot)
  })

  it('renders sidebar running badge, checklist steps card, and 4-dot live status in SubconPanel', () => {
    const exported = loadClientBundle()
    const store = exported.__runsStore

    assert.equal(exported.formatChineseDuration(0), '0秒')
    assert.equal(exported.formatChineseDuration(29), '29秒')
    assert.equal(exported.formatChineseDuration(209), '3分钟 29秒')
    assert.equal(exported.formatChineseDuration(3725), '1小时 2分钟 5秒')
    assert.equal(
      exported.formatLiveStatusText({ status: 'running', stage: 'running_command' }, 209),
      '正在运行 命令 3分钟 29秒',
    )
    assert.equal(
      exported.formatLiveStatusText({ status: 'completed', stage: 'finishing' }, 12.4),
      '已完成 · 12秒',
    )

    // 1) 无运行任务时不显示角标
    store.setRuns([])
    const idleIcon = exported.SubconSidebarIcon({ size: 16 })
    assert.equal(
      findNodes(idleIcon, (n) => n.props && n.props['data-testid'] === 'dsh-subcon-running-badge').length,
      0,
    )
    assert.equal(idleIcon.props.title, 'Codex / AGY 外包')

    // 2) 有运行任务时左侧栏显示数量角标，面板呈现步骤清单卡片与 4 点状态栏
    const nowIso = new Date().toISOString()
    const started3m29sAgo = new Date(Date.now() - 209_000).toISOString()
    store.setRuns([
      {
        runId: 'run-live-1',
        channel: 'tool',
        operation: 'subcontract',
        status: 'running',
        taskPreview: '整理 C++ 笔记并核对代码',
        cwd: '/repo',
        startedAt: started3m29sAgo,
        lastEventAt: nowIso,
        stage: 'running_command',
        phaseText: '执行命令：npm test',
        activeCommand: 'npm test',
        latestMessage: '正在验证 SSE 推送测试',
        eventCount: 9,
        commandsTotal: 2,
        canCancel: true,
        route: { slot: 'primary', provider: 'openai', tier: 'senior', model: 'gpt-6.2-sol', effort: 'high' },
        steps: [
          { text: '查看 C++ 照片和现有 Python 笔记格式', status: 'completed' },
          { text: '逐张读取照片内容', status: 'completed' },
          { text: '找出漏拍的部分', status: 'completed' },
          { text: '编写 C++ 笔记 md', status: 'completed' },
          { text: '编译运行示例代码并核对', status: 'in_progress' },
        ],
        recentActivities: [
          { at: nowIso, stage: 'starting', kind: 'lifecycle', summary: '已派发给 Codex（subcontract）' },
          { at: nowIso, stage: 'running_command', kind: 'command', summary: '执行命令：npm test' },
        ],
      },
      {
        runId: 'run-done-1',
        channel: 'tool',
        operation: 'review',
        status: 'completed',
        taskPreview: '只读代码审查',
        cwd: '/repo',
        startedAt: nowIso,
        finishedAt: nowIso,
        elapsedSec: 12.4,
        eventCount: 15,
        commandsTotal: 1,
        canCancel: false,
        usage: { input_tokens: 2400, output_tokens: 510 },
        outputPreview: '未发现阻塞问题',
        recentActivities: [
          { at: nowIso, stage: 'running_command', kind: 'command', summary: 'git diff' },
          { at: nowIso, stage: 'thinking', kind: 'command', summary: 'git diff' },
          { at: nowIso, stage: 'finishing', kind: 'lifecycle', summary: 'Codex 执行完成' },
        ],
      },
    ])

    const activeIcon = exported.SubconSidebarIcon({ size: 16 })
    const badges = findNodes(activeIcon, (n) => n.props && n.props['data-testid'] === 'dsh-subcon-running-badge')
    assert.equal(badges.length, 1)
    assert.equal(collectText(badges[0]), '1')
    assert.match(activeIcon.props.title, /Codex 外包执行中 \(1\)：执行命令：npm test/)

    // 3) Fallback 步骤派生会对相邻重复命令去重，并在完成后清理冗余终态行
    const derivedDoneSteps = exported.deriveRunSteps(store.getSnapshot().runs[1])
    assert.deepEqual(
      JSON.parse(JSON.stringify(derivedDoneSteps)),
      [{ text: '运行命令：git diff', status: 'completed' }],
    )

    // 4) SubconPanel 渲染步骤清单卡片、已完成勾选与进行中圆环、底部 4 点运行状态栏、中止按钮与折叠详情
    const panelTree = exported.SubconPanel({ view: 'page' })
    const panelText = collectText(panelTree)
    assert.match(panelText, /执行中 1/)
    assert.match(panelText, /查看 C\+\+ 照片和现有 Python 笔记格式/)
    assert.match(panelText, /编译运行示例代码并核对/)
    assert.match(panelText, /正在运行 命令 3分钟 29秒/)
    assert.match(panelText, /已完成 · 12秒/)
    assert.match(panelText, /\$ npm test/)
    assert.match(panelText, /正在验证 SSE 推送测试/)
    assert.match(panelText, /事件: 9/)
    assert.match(panelText, /命令: 2/)
    assert.match(panelText, /中止任务/)
    assert.match(panelText, /Tokens: 入 2\.4k \/ 出 510/)
    assert.equal(findNodes(panelTree, (n) => n.props && n.props['data-testid'] === 'dsh-subcon-steps-card').length, 2)
    assert.equal(findNodes(panelTree, (n) => n.props && n.props['data-testid'] === 'dsh-subcon-four-dots').length, 1)
    assert.equal(findNodes(panelTree, (n) => n.props && n.props['data-step-status'] === 'completed').length, 5)
    assert.equal(findNodes(panelTree, (n) => n.props && n.props['data-step-status'] === 'in_progress').length, 1)
    assert.ok(findNodes(panelTree, (n) => n.type === 'details').length >= 2)

    store.reset()
  })

  it('renders checklist progress inline in conversation tool calls and coordinates fallback dock without duplication', () => {
    const exported = loadClientBundle()
    const store = exported.__runsStore
    const visStore = exported.__inlineVisibilityStore
    const nowIso = new Date().toISOString()
    const started3m29sAgo = new Date(Date.now() - 209_000).toISOString()

    // 1) preparing 阶段在对话内显示准备中步骤卡与 4 点指示器
    store.setRuns([])
    const prepTree = exported.SubconToolCallView({
      callId: 'call-prep-1',
      toolName: 'codex_subcontract',
      phase: 'preparing',
      sessionId: 'sess-A',
      block: {
        callId: 'call-prep-1',
        name: 'codex_subcontract',
        phase: 'preparing',
        argsRaw: '{"task":"整理 C++ 笔记',
      },
    })
    assert.match(collectText(prepTree), /正在准备 Codex/)
    assert.equal(findNodes(prepTree, (n) => n.props && n.props['data-testid'] === 'dsh-subcon-four-dots').length, 1)

    // 2) start 阶段按 callId 精确匹配并发任务，渲染完整步骤清单与 4 点运行状态栏
    store.setRuns([
      {
        runId: 'run-a',
        callId: 'call-a',
        dshSessionId: 'sess-A',
        channel: 'tool',
        operation: 'subcontract',
        status: 'running',
        taskPreview: '整理 C++ 笔记并核对代码',
        cwd: '/repo',
        startedAt: started3m29sAgo,
        lastEventAt: nowIso,
        stage: 'running_command',
        phaseText: '执行命令：g++ demo.cpp',
        activeCommand: 'g++ demo.cpp && ./a.out',
        canCancel: true,
        steps: [
          { text: '查看 C++ 照片和现有 Python 笔记格式', status: 'completed' },
          { text: '编写 C++ 笔记 md', status: 'completed' },
          { text: '编译运行示例代码并核对', status: 'in_progress' },
        ],
        recentActivities: [],
      },
      {
        runId: 'run-b',
        callId: 'call-b',
        dshSessionId: 'sess-B',
        channel: 'tool',
        operation: 'subcontract',
        status: 'running',
        taskPreview: '另一个会话任务',
        cwd: '/repo',
        startedAt: nowIso,
        lastEventAt: nowIso,
        stage: 'thinking',
        phaseText: '分析其他会话',
        canCancel: true,
        steps: [{ text: '其他会话步骤', status: 'in_progress' }],
        recentActivities: [],
      },
      {
        runId: 'run-sub-1',
        dshSessionId: 'sess-A',
        channel: 'subagent',
        operation: 'subcontract',
        status: 'running',
        taskPreview: '后台子代理核对测试',
        cwd: '/repo',
        startedAt: started3m29sAgo,
        lastEventAt: nowIso,
        stage: 'editing',
        phaseText: '修改文件：src/demo.ts',
        canCancel: true,
        steps: [
          { text: '读取测试基线', status: 'completed' },
          { text: '修复边界用例', status: 'in_progress' },
        ],
        recentActivities: [],
      },
    ])

    const liveInlineTree = exported.SubconToolCallView({
      callId: 'call-a',
      toolName: 'codex_subcontract',
      phase: 'start',
      sessionId: 'sess-A',
      block: {
        callId: 'call-a',
        name: 'codex_subcontract',
        argsRaw: JSON.stringify({ task: '整理 C++ 笔记并核对代码' }),
      },
    })
    const liveInlineText = collectText(liveInlineTree)
    assert.match(liveInlineText, /查看 C\+\+ 照片和现有 Python 笔记格式/)
    assert.match(liveInlineText, /编译运行示例代码并核对/)
    assert.match(liveInlineText, /正在运行 命令 3分钟 29秒/)
    assert.match(liveInlineText, /中止任务/)
    assert.doesNotMatch(liveInlineText, /其他会话步骤/)

    // 3) subagent_codex_subcon 在 result（activation 回执）阶段仍实时呈现后台 Codex 进度
    const subagentInlineTree = exported.SubconToolCallView({
      callId: 'call-sub-1',
      toolName: 'subagent_codex_subcon',
      phase: 'result',
      sessionId: 'sess-A',
      block: {
        kind: 'result',
        callId: 'call-sub-1',
        call: {
          name: 'subagent_codex_subcon',
          argsRaw: JSON.stringify({ description: '后台子代理核对测试', prompt: '核对所有测试' }),
        },
        content: [{ type: 'text', text: '{"kind":"activation","subagentId":"child-1"}' }],
      },
    })
    const subagentText = collectText(subagentInlineTree)
    assert.match(subagentText, /读取测试基线/)
    assert.match(subagentText, /修复边界用例/)
    assert.match(subagentText, /正在编辑 文件 3分钟 29秒/)

    // 4) 对话输入框上方 Dock 仅展示当前会话且内联卡片不可见的运行任务（自动去重、按会话隔离）
    visStore.reset()
    const dockWhenFolded = exported.SubconConversationDock({ sessionId: 'sess-A' })
    const dockFoldedText = collectText(dockWhenFolded)
    assert.match(dockFoldedText, /编译运行示例代码并核对/)
    assert.match(dockFoldedText, /修复边界用例/)
    assert.doesNotMatch(dockFoldedText, /其他会话步骤/)

    // 标记两个内联卡片可见后，Dock 返回 null 避免重复展示
    visStore.setVisible('run-a', true)
    visStore.setVisible('run-sub-1', true)
    assert.equal(exported.SubconConversationDock({ sessionId: 'sess-A' }), null)

    // 5) 历史会话重载（内存中无运行记录）时，result 阶段仍展示干净已完成卡片与从正文解析的耗时
    store.setRuns([])
    const historyTree = exported.SubconToolCallView({
      callId: 'call-old-1',
      toolName: 'codex_subcontract',
      phase: 'result',
      sessionId: 'sess-A',
      block: {
        kind: 'result',
        callId: 'call-old-1',
        call: {
          name: 'codex_subcontract',
          argsRaw: JSON.stringify({ task: '补充单测覆盖率' }),
        },
        content: [{ type: 'text', text: '[codex:subcontract] status=ok | provider=openai | tier=senior | elapsed=18.2s\n\n全部通过' }],
        isError: false,
      },
    })
    const historyText = collectText(historyTree)
    assert.match(historyText, /补充单测覆盖率/)
    assert.match(historyText, /已完成 · 18秒/)
    assert.match(historyText, /查看详情/)

    visStore.reset()
    store.reset()
  })

  it('renders ModelSelectorField with fetched dropdown options, custom fallback input, and refresh action', () => {
    const exported = loadClientBundle()

    assert.equal(
      exported.formatModelOptionLabel({ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', contextWindow: 500000 }),
      'GPT-6.2-Sol (gpt-6.2-sol) · 500k',
    )
    assert.equal(
      exported.formatModelOptionLabel({ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' }),
      'Gemini 4 Neon (High) (gemini-4-neon-high)',
    )

    // 1) 未拉取或拉取失败时：保留自由输入框并展示错误提示
    let refreshedArgs: [string, boolean] | null = null
    const emptyTree = exported.ModelSelectorField({
      providerKey: 'agy',
      label: '固定 AGY 模型',
      placeholder: '留空使用 AGY 默认模型',
      value: '',
      catalogEntry: { provider: 'agy', ok: false, source: 'none', models: [], error: 'agy 未登录' },
      loading: false,
      customMode: false,
      onRefresh: (key: string, refresh: boolean) => { refreshedArgs = [key, refresh] },
    })
    assert.equal(findNodes(emptyTree, (n) => n.props?.['data-testid'] === 'dsub-model-select-agy').length, 0)
    assert.equal(findNodes(emptyTree, (n) => n.props?.['data-testid'] === 'dsub-model-input-agy').length, 1)
    assert.match(collectText(emptyTree), /拉取失败/)
    assert.match(collectText(emptyTree), /agy 未登录/)
    const refreshBtn = findNodes(emptyTree, (n) => n.props?.['data-testid'] === 'dsub-model-refresh-agy')[0]
    refreshBtn.props.onClick()
    assert.deepEqual(refreshedArgs, ['agy', true])

    // 2) 拉取成功后：渲染下拉选择框并隐藏多余自定义输入框，选择模型时回调更新
    let changedVal: string | null = null
    let customModeVal: boolean | null = null
    const catalogTree = exported.ModelSelectorField({
      providerKey: 'openai',
      label: '固定主槽模型',
      defaultOptionLabel: '留空（沿用 Codex 默认模型）',
      placeholder: '留空使用账号默认模型',
      value: 'gpt-6.2-sol',
      catalogEntry: {
        provider: 'openai',
        ok: true,
        source: 'cli',
        models: [
          { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', contextWindow: 500000 },
          { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', contextWindow: 272000 },
        ],
      },
      loading: false,
      customMode: false,
      onToggleCustomMode: (v: boolean) => { customModeVal = v },
      onChange: (v: string) => { changedVal = v },
    })
    assert.match(collectText(catalogTree), /2 个 · CLI/)
    const selectNode = findNodes(catalogTree, (n) => n.props?.['data-testid'] === 'dsub-model-select-openai')[0]
    assert.ok(selectNode)
    assert.equal(selectNode.props.value, 'gpt-6.2-sol')
    assert.equal(findNodes(catalogTree, (n) => n.props?.['data-testid'] === 'dsub-model-input-openai').length, 0)
    const optionValues = findNodes(selectNode, (n) => n.type === 'option').map((n) => n.props.value)
    assert.deepEqual(optionValues, ['', 'gpt-6.2-sol', 'gpt-6.2-astra', '__dsub_custom_model__'])

    selectNode.props.onChange({ target: { value: 'gpt-6.2-astra' } })
    assert.equal(changedVal, 'gpt-6.2-astra')
    assert.equal(customModeVal, false)

    selectNode.props.onChange({ target: { value: '__dsub_custom_model__' } })
    assert.equal(customModeVal, true)

    // 3) 当前配置值不在拉取列表内时：下拉定位到自定义项并自动展开输入框；编辑或清空时锁定自定义模式不失焦
    let lockedCustom: boolean | null = null
    let editedValue: string | null = null
    const customTree = exported.ModelSelectorField({
      providerKey: 'openai',
      label: '固定主槽模型',
      value: 'my-custom-preview-model',
      catalogEntry: {
        provider: 'openai',
        ok: true,
        source: 'cli',
        models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }],
      },
      loading: false,
      customMode: false,
      onToggleCustomMode: (v: boolean) => { lockedCustom = v },
      onChange: (v: string) => { editedValue = v },
    })
    const customSelect = findNodes(customTree, (n) => n.props?.['data-testid'] === 'dsub-model-select-openai')[0]
    const customInput = findNodes(customTree, (n) => n.props?.['data-testid'] === 'dsub-model-input-openai')[0]
    assert.equal(customSelect.props.value, '__dsub_custom_model__')
    assert.ok(customInput)
    assert.equal(customInput.props.value, 'my-custom-preview-model')

    // 清空准备重打时应先锁定 customMode=true，防止输入框被卸载
    customInput.props.onChange({ target: { value: '' } })
    assert.equal(lockedCustom, true)
    assert.equal(editedValue, '')

    // 锁定 customMode 后即使输入与目录项同名，输入框仍保持挂载；主动从下拉选目录项后才退出 customMode
    const lockedWithCatalogMatch = exported.ModelSelectorField({
      providerKey: 'openai',
      label: '固定主槽模型',
      value: 'gpt-6.2-sol',
      catalogEntry: {
        provider: 'openai',
        ok: true,
        source: 'cli',
        models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }],
      },
      loading: false,
      customMode: true,
      onToggleCustomMode: (v: boolean) => { lockedCustom = v },
      onChange: (v: string) => { editedValue = v },
    })
    assert.equal(findNodes(lockedWithCatalogMatch, (n) => n.props?.['data-testid'] === 'dsub-model-input-openai').length, 1)
    assert.equal(
      findNodes(lockedWithCatalogMatch, (n) => n.props?.['data-testid'] === 'dsub-model-select-openai')[0].props.value,
      '__dsub_custom_model__',
    )
    findNodes(lockedWithCatalogMatch, (n) => n.props?.['data-testid'] === 'dsub-model-select-openai')[0]
      .props.onChange({ target: { value: 'gpt-6.2-sol' } })
    assert.equal(lockedCustom, false)
    assert.equal(editedValue, 'gpt-6.2-sol')
  })

  it('deduplicates model patch for AGY primary slot and invalidates stale model responses after settings change or dispose', async () => {
    const exported = loadClientBundle()

    // 1) 主槽为 AGY 时：保存提交只用 agyModel 并清空冲突的 model，解析路由实际命中最新选择
    const agyPatch = exported.buildModelSettingsPatch({
      primaryProvider: 'agy',
      model: 'stale-primary-model',
      agyModel: 'gemini-4-neon-high',
    })
    assert.deepEqual(JSON.parse(JSON.stringify(agyPatch)), { model: null, agyModel: 'gemini-4-neon-high' })
    const resolvedWithAgyModel = resolveDispatchRoute(
      {},
      resolvePluginConfig({
        slots: { primary: 'agy' },
        workMode: 'primary_only',
        model: agyPatch.model ?? undefined,
        agyModel: agyPatch.agyModel ?? undefined,
      }),
    )
    assert.equal(resolvedWithAgyModel.providerKey, 'agy')
    assert.equal(resolvedWithAgyModel.model, 'gemini-4-neon-high')

    const clearedAgyPatch = exported.buildModelSettingsPatch({
      primaryProvider: 'agy',
      model: 'stale-primary-model',
      agyModel: '',
    })
    assert.deepEqual(JSON.parse(JSON.stringify(clearedAgyPatch)), { model: null, agyModel: null })
    const resolvedCleared = resolveDispatchRoute(
      {},
      resolvePluginConfig({
        slots: { primary: 'agy' },
        workMode: 'primary_only',
        model: clearedAgyPatch.model ?? undefined,
        agyModel: clearedAgyPatch.agyModel ?? undefined,
      }),
    )
    assert.equal(resolvedCleared.model, undefined)

    // 2) 保存/重置触发 invalidateAll 后，晚到的旧响应必须被丢弃且对应 AbortSignal 被中止；dispose 也会中止在途请求
    type PendingReq = {
      path: string
      signal?: AbortSignal
      resolve: (val: unknown) => void
      reject: (err: unknown) => void
    }
    const pending: PendingReq[] = []
    const controller = exported.createModelCatalogController({
      request: (reqPath: string, opts?: { signal?: AbortSignal }) =>
        new Promise((resolve, reject) => {
          pending.push({ path: reqPath, signal: opts?.signal, resolve, reject })
        }),
    })

    const oldPromise = controller.loadProvider('openai', false)
    assert.equal(pending.length, 1)
    assert.equal(pending[0]!.signal?.aborted, false)

    // 模拟保存/重置设置：立即淘汰旧请求并拉起新请求
    controller.invalidateAll(true)
    assert.equal(pending[0]!.signal?.aborted, true)
    assert.deepEqual(JSON.parse(JSON.stringify(controller.getState().byProvider)), {})

    const freshPromise = controller.loadProvider('openai', false)
    assert.equal(pending.length, 2)
    pending[1]!.resolve({
      ok: true,
      providers: [{ provider: 'openai', ok: true, source: 'cli', models: [{ id: 'gpt-6.2-sol' }] }],
    })
    await freshPromise
    assert.equal(controller.getState().byProvider.openai.models[0].id, 'gpt-6.2-sol')

    // 即使旧请求随后 resolve，也不得覆盖新结果
    pending[0]!.resolve({
      ok: true,
      providers: [{ provider: 'openai', ok: true, source: 'config', models: [{ id: 'stale-deleted-model' }] }],
    })
    await oldPromise
    assert.equal(controller.getState().byProvider.openai.models[0].id, 'gpt-6.2-sol')

    // dispose 时中止新的在途请求
    const unmountPromise = controller.loadProvider('agy', true)
    assert.equal(pending.length, 3)
    assert.equal(pending[2]!.signal?.aborted, false)
    controller.dispose()
    assert.equal(pending[2]!.signal?.aborted, true)
    pending[2]!.resolve({
      ok: true,
      providers: [{ provider: 'agy', ok: true, source: 'cli', models: [{ id: 'late-after-dispose' }] }],
    })
    await unmountPromise
    assert.equal(controller.getState().byProvider.agy, undefined)
  })
})
