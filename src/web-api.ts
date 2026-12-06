import type { IncomingMessage, ServerResponse } from 'node:http'
import { checkCodexHealth, executeSubcontract } from './runner.ts'
import type { SubconRuntimeState, TrackedRunRecord } from './runtime-state.ts'
import { disposeCordisHandle } from './subagent-provider.ts'
import type { ActiveChannelsState } from './system-prompt.ts'
import type { CordisCleanup, DshContext } from './types.ts'

export const WEB_ROUTE_PREFIX = '/dsh-subcon'
const MAX_BODY_BYTES = 64 * 1024
const MAX_SSE_CLIENTS = 20
const SSE_HEARTBEAT_MS = 25_000

function sendJson(res: any, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  if (typeof res.writeHead === 'function') {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
  }
  res.end(body)
}

function isLocalHostHeader(host: string): boolean {
  const trimmed = host.trim().toLowerCase()
  if (!trimmed) return false
  // 匹配 localhost(:port)、127.0.0.1(:port)、[::1](:port)
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/.test(trimmed)
}

/**
 * 守住本地 Web 接口鉴权边界：仅接受本地 loopback Host 且校验 Origin 同源，防止跨站 CSRF。
 */
export function guardLocalRequest(req: any, res: any): boolean {
  const headers = (req?.headers ?? {}) as Record<string, string | string[] | undefined>
  const rawHost = headers.host
  const host = Array.isArray(rawHost) ? rawHost[0] ?? '' : rawHost ?? ''
  const peer = req?.socket?.remoteAddress
  const localPeer = peer === undefined || peer === '::1' || /^(::ffff:)?127(?:\.\d{1,3}){3}$/.test(peer)
  if (!isLocalHostHeader(host) || !localPeer) {
    sendJson(res, 403, { ok: false, code: 'forbidden', error: '仅允许本地回环地址访问 dsh-subcon 接口' })
    return false
  }
  const rawOrigin = headers.origin
  const origin = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin
  if (typeof origin === 'string' && origin.length > 0) {
    let sameOrigin = false
    try {
      const protocol = req?.socket?.encrypted ? 'https' : 'http'
      sameOrigin = new URL(origin).origin === new URL(`${protocol}://${host}`).origin
    } catch {}
    if (!sameOrigin) {
      sendJson(res, 403, { ok: false, code: 'forbidden', error: '拒绝跨站 Origin 请求' })
      return false
    }
  }
  return true
}

function readJsonBody(req: any): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const contentType = String(req?.headers?.['content-type'] ?? '').toLowerCase()
    if (contentType && !contentType.includes('application/json')) {
      reject(Object.assign(new Error('仅接受 application/json 请求体'), { status: 415 }))
      return
    }
    let bytes = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      bytes += buf.length
      if (bytes > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('请求体超过 64 KB 限制'), { status: 413 }))
        req.destroy?.()
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(text) as unknown
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('请求体必须为 JSON 对象'), { status: 400 }))
          return
        }
        resolve(parsed as Record<string, unknown>)
      } catch {
        reject(Object.assign(new Error('JSON 请求体格式错误'), { status: 400 }))
      }
    })
    req.on('error', (err: Error) => reject(err))
  })
}

function openRunEvents(
  req: IncomingMessage,
  res: ServerResponse,
  state: SubconRuntimeState,
  clients: Set<() => void>,
): void {
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let unsubscribe: (() => void) | undefined
  let closed = false
  let blocked = false
  let pending = false

  const cleanup = () => {
    if (closed) return
    closed = true
    clients.delete(close)
    clearInterval(heartbeat)
    unsubscribe?.()
    req.off('close', close)
    req.off('error', abort)
    res.off('close', cleanup)
    res.off('error', abort)
    res.off('drain', drain)
  }
  const abort = () => {
    cleanup()
    res.destroy()
  }
  const close = () => {
    if (closed) return
    cleanup()
    if (res.destroyed || res.writableEnded) return
    try { res.end() } catch { res.destroy() }
  }
  const write = (frame: string) => {
    if (closed || blocked) return
    if (res.destroyed || res.writableEnded) {
      cleanup()
      return
    }
    try {
      blocked = res.write(frame) === false
    } catch {
      abort()
    }
  }
  const pushRuns = (runs: readonly TrackedRunRecord[]) => {
    if (closed) return
    if (blocked) {
      pending = true
      return
    }
    try {
      write(`event: runs\ndata: ${JSON.stringify({ runs, serverTime: new Date().toISOString() })}\n\n`)
    } catch {
      abort()
    }
  }
  const drain = () => {
    blocked = false
    if (!pending || closed) return
    pending = false
    pushRuns(state.listRuns())
  }

  clients.add(close)
  req.once('close', close)
  req.once('error', abort)
  res.once('close', cleanup)
  res.once('error', abort)
  res.on('drain', drain)

  try {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'connection': 'keep-alive',
      'x-accel-buffering': 'no',
    })
    if (typeof res.flushHeaders === 'function') res.flushHeaders()
    pushRuns(state.listRuns())
    if (closed) return
    unsubscribe = state.subscribeRuns(pushRuns)
    heartbeat = setInterval(() => write(': ping\n\n'), SSE_HEARTBEAT_MS)
    heartbeat.unref?.()
  } catch {
    abort()
  }
}

export interface RegisterWebApiOptions {
  readonly state: SubconRuntimeState
  readonly getActiveChannels: () => ActiveChannelsState
}

export function registerSubconWebApi(
  ctx: DshContext,
  options: RegisterWebApiOptions,
): (() => Promise<void> | void) | null {
  const webServer = ctx.get?.('webServer') ?? ctx.webServer
  if (!webServer || typeof webServer.register !== 'function') {
    return null
  }

  const { state, getActiveChannels } = options

  const attach = (): CordisCleanup => {
    const handles: CordisCleanup[] = []
    const clients = new Set<() => void>()
    let disposed = false

    handles.push(
      webServer.register({
        kind: 'exact',
        path: `${WEB_ROUTE_PREFIX}/events`,
        handler: (req, res) => {
          if (!guardLocalRequest(req, res)) return
          if (req.method !== 'GET') {
            sendJson(res, 405, { ok: false, error: 'GET only' })
            return
          }
          if (disposed) {
            sendJson(res, 503, { ok: false, error: '进度推送已关闭' })
            return
          }
          if (clients.size >= MAX_SSE_CLIENTS) {
            sendJson(res, 429, { ok: false, error: '进度推送连接数已达上限' })
            return
          }
          openRunEvents(req, res, state, clients)
        },
      }),
    )

    handles.push(
      webServer.register({
        kind: 'exact',
        path: `${WEB_ROUTE_PREFIX}/status`,
        handler: async (req, res) => {
          if (!guardLocalRequest(req, res)) return
          if (req.method !== 'GET') {
            sendJson(res, 405, { ok: false, error: 'GET only' })
            return
          }
          const cfg = state.getConfig()
          const health = checkCodexHealth(cfg, process.env, { balancer: state.getBalancer() })
          sendJson(res, 200, {
            ok: true,
            health,
            settings: state.toPublicSettingsView(),
            overrides: state.getOverrides(),
            activeChannels: getActiveChannels(),
            runs: state.listRuns(),
          })
        },
      }),
    )

    handles.push(
      webServer.register({
        kind: 'exact',
        path: `${WEB_ROUTE_PREFIX}/health`,
        handler: async (req, res) => {
          if (!guardLocalRequest(req, res)) return
          if (req.method !== 'POST' && req.method !== 'GET') {
            sendJson(res, 405, { ok: false, error: 'GET or POST only' })
            return
          }
          const health = checkCodexHealth(state.getConfig(), process.env, { balancer: state.getBalancer() })
          sendJson(res, 200, { ok: true, health })
        },
      }),
    )

    handles.push(
      webServer.register({
        kind: 'exact',
        path: `${WEB_ROUTE_PREFIX}/models`,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          if (!guardLocalRequest(req, res)) return
          if (req.method !== 'GET') {
            sendJson(res, 405, { ok: false, error: 'GET only' })
            return
          }
          const fetchSite = req.headers['sec-fetch-site']
          if (fetchSite !== undefined && (typeof fetchSite !== 'string'
            || !['same-origin', 'none'].includes(fetchSite.trim().toLowerCase()))) {
            sendJson(res, 403, { ok: false, error: '拒绝跨站模型探测请求' })
            return
          }
          let params: URLSearchParams
          try {
            params = new URL(req.url || '/dsh-subcon/models', 'http://localhost').searchParams
          } catch {
            sendJson(res, 400, { ok: false, error: '无效的模型列表请求 URL。' })
            return
          }
          const providerValues = params.getAll('provider')
          const refreshValues = params.getAll('refresh')
          const hiddenValues = params.getAll('includeHidden')
          const provider = providerValues[0]?.trim()
          const validBoolean = (value: string | undefined) => value === undefined || ['1', 'true', '0', 'false'].includes(value)
          if (providerValues.length > 1 || refreshValues.length > 1 || hiddenValues.length > 1
            || provider === '' || !validBoolean(refreshValues[0]) || !validBoolean(hiddenValues[0])) {
            sendJson(res, 400, { ok: false, error: '模型查询参数无效或重复。' })
            return
          }
          if (provider && provider !== 'all' && !Object.hasOwn(state.getConfig().providers, provider)) {
            sendJson(res, 400, { ok: false, error: '未知模型 Provider。' })
            return
          }
          const isEnabled = (value: string | undefined) => value === '1' || value === 'true'
          const controller = new AbortController()
          const onClose = () => { if (!res.writableEnded) controller.abort() }
          res.once('close', onClose)
          try {
            if (res.destroyed || res.closed || res.writableEnded) return
            const { fetchedAt, providers } = await state.listModels({
              provider,
              refresh: isEnabled(refreshValues[0]),
              includeHidden: isEnabled(hiddenValues[0]),
              signal: controller.signal,
            })
            if (controller.signal.aborted || res.destroyed || res.closed || res.writableEnded) return
            sendJson(res, 200, { ok: true, fetchedAt, providers, allOk: providers.length > 0 && providers.every((item) => item.ok) })
          } finally {
            res.removeListener('close', onClose)
          }
        },
      }),
    )

    handles.push(
      webServer.register({
        kind: 'exact',
        path: `${WEB_ROUTE_PREFIX}/settings`,
        handler: async (req, res) => {
          if (!guardLocalRequest(req, res)) return
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'POST only' })
            return
          }
          try {
            const body = await readJsonBody(req)
            if (body.reset === true) {
              state.resetOverrides()
            } else {
              const patch = (body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings))
                ? (body.settings as Record<string, unknown>)
                : body
              state.updateOverrides(patch)
            }
            const health = checkCodexHealth(state.getConfig(), process.env, { balancer: state.getBalancer() })
            sendJson(res, 200, {
              ok: true,
              health,
              settings: state.toPublicSettingsView(),
              overrides: state.getOverrides(),
            })
          } catch (err) {
            const status = typeof (err as { status?: unknown })?.status === 'number'
              ? (err as { status: number }).status
              : 400
            sendJson(res, status, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        },
      }),
    )

    handles.push(
      webServer.register({
        kind: 'exact',
        path: `${WEB_ROUTE_PREFIX}/dry-run`,
        handler: async (req, res) => {
          if (!guardLocalRequest(req, res)) return
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'POST only' })
            return
          }
          try {
            const body = await readJsonBody(req)
            const task = typeof body.task === 'string' ? body.task.trim() : ''
            if (!task) {
              sendJson(res, 400, { ok: false, error: '请输入要预览的任务内容' })
              return
            }
            const filesHint = Array.isArray(body.filesHint)
              ? body.filesHint.filter((x): x is string => typeof x === 'string')
              : undefined
            const acceptanceCriteria = Array.isArray(body.acceptanceCriteria)
              ? body.acceptanceCriteria.filter((x): x is string => typeof x === 'string')
              : undefined
            const verificationCommands = Array.isArray(body.verificationCommands)
              ? body.verificationCommands.filter((x): x is string => typeof x === 'string')
              : undefined
            const provider = typeof body.provider === 'string' && body.provider.trim()
              ? body.provider.trim()
              : undefined
            const result = await executeSubcontract(
              {
                task,
                cwd: process.cwd(),
                taskType: body.taskType === 'general' ? 'general' : 'engineering',
                provider,
                filesHint,
                acceptanceCriteria,
                verificationCommands,
                structuredOutput: typeof body.structuredOutput === 'boolean' ? body.structuredOutput : undefined,
                dryRun: true,
              },
              state.getConfig(),
              { balancer: state.getBalancer() },
            )
            sendJson(res, 200, { ok: true, preview: result })
          } catch (err) {
            const status = typeof (err as { status?: unknown })?.status === 'number'
              ? (err as { status: number }).status
              : 400
            sendJson(res, status, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        },
      }),
    )

    handles.push(
      webServer.register({
        kind: 'exact',
        path: `${WEB_ROUTE_PREFIX}/cancel`,
        handler: async (req, res) => {
          if (!guardLocalRequest(req, res)) return
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'POST only' })
            return
          }
          try {
            const body = await readJsonBody(req)
            const runId = typeof body.runId === 'string' ? body.runId.trim() : ''
            if (!runId) {
              sendJson(res, 400, { ok: false, error: '缺少 runId' })
              return
            }
            const cancelled = await state.cancelRun(runId)
            sendJson(res, 200, { ok: true, cancelled, runs: state.listRuns() })
          } catch (err) {
            const status = typeof (err as { status?: unknown })?.status === 'number'
              ? (err as { status: number }).status
              : 400
            sendJson(res, status, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        },
      }),
    )

    handles.push(
      webServer.register({
        kind: 'exact',
        path: `${WEB_ROUTE_PREFIX}/failover/reset`,
        handler: async (req, res) => {
          if (!guardLocalRequest(req, res)) return
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'POST only' })
            return
          }
          try {
            const body = await readJsonBody(req)
            const provider = typeof body.provider === 'string' && body.provider.trim()
              ? body.provider.trim()
              : undefined
            state.resetBalancerHealth(provider)
            const health = checkCodexHealth(state.getConfig(), process.env, { balancer: state.getBalancer() })
            sendJson(res, 200, { ok: true, health })
          } catch (err) {
            const status = typeof (err as { status?: unknown })?.status === 'number'
              ? (err as { status: number }).status
              : 400
            sendJson(res, status, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        },
      }),
    )

    handles.push(
      webServer.register({
        kind: 'exact',
        path: `${WEB_ROUTE_PREFIX}/runs/clear`,
        handler: async (req, res) => {
          if (!guardLocalRequest(req, res)) return
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'POST only' })
            return
          }
          const cleared = state.clearFinishedRuns()
          sendJson(res, 200, { ok: true, cleared, runs: state.listRuns() })
        },
      }),
    )

    return async () => {
      if (disposed) return
      disposed = true
      for (const close of clients) close()
      for (const h of handles.reverse()) {
        await disposeCordisHandle(h)
      }
    }
  }

  if (typeof ctx.effect === 'function') {
    const effectHandle = ctx.effect(attach)
    return () => disposeCordisHandle(effectHandle)
  }
  const handle = attach()
  return () => disposeCordisHandle(handle)
}
