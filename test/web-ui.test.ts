import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import vm from 'node:vm'
import { apply, SubconRuntimeState, WEB_ROUTE_PREFIX } from '../src/index.ts'
import type { DshContext, DshWebServerRoute } from '../src/types.ts'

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
process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '01a2401d-076a-7501-b835-f3b7d1453716' }) + '\\n');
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
      defaultSandbox: 'danger-full-access',
      seniorEffort: 'ultra',
      model: 'gpt-5.3-codex',
    })
    assert.equal(updated.config.defaultSandbox, 'danger-full-access')
    assert.equal(updated.config.providers.openai?.defaultModel, 'gpt-5.3-codex')
    assert.equal(existsSync(settingsPath), true)

    // 重启后自动从磁盘恢复配置
    const reloaded = new SubconRuntimeState({
      baseRawConfig: { codexBin: mockBin },
      settingsFilePath: settingsPath,
    })
    assert.equal(reloaded.getConfig().defaultSandbox, 'danger-full-access')
    assert.equal(reloaded.getConfig().providers.openai?.defaultModel, 'gpt-5.3-codex')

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
    assert.equal(fallback.getConfig().defaultSandbox, 'workspace-write')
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

    // 3. 热更新设置并立即生效
    const saveRes = createMockResponse()
    await routes.get(`${WEB_ROUTE_PREFIX}/settings`)!.handler(
      createMockRequest({
        method: 'POST',
        contentType: 'application/json',
        body: { settings: { defaultSandbox: 'read-only', idleTimeoutSec: 320 } },
      }),
      saveRes.res,
    )
    const savePayload = await saveRes.wait()
    assert.equal(savePayload.status, 200)
    assert.equal(savePayload.json.settings.defaultSandbox, 'read-only')
    assert.equal(savePayload.json.settings.idleTimeoutSec, 320)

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
})

describe('browser client bundle (src/client.js)', () => {
  it('loads through window.__ModuleLoader__ and registers all 3 DSH plugin manager slots cleanly', () => {
    const clientSource = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8')
    let registeredBundle: { id: string; factory: (req: (id: string) => any) => any } | null = null

    const sandbox = {
      window: {
        __ModuleLoader__: {
          load(entry: { id: string; factory: (req: (id: string) => any) => any }) {
            registeredBundle = entry
          },
        },
      },
    }

    vm.runInNewContext(clientSource, sandbox, { filename: 'src/client.js' })
    assert.ok(registeredBundle)
    assert.equal(registeredBundle.id, 'dsh-subcon')

    const mockReact = {
      createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
      useCallback: (fn: unknown) => fn,
      useEffect: () => {},
      useMemo: (fn: () => unknown) => fn(),
      useRef: (v: unknown) => ({ current: v }),
      useState: (v: unknown) => [v, () => {}],
    }
    const exported = registeredBundle.factory((id: string) => {
      if (id === 'react') return mockReact
      throw new Error(`unexpected require: ${id}`)
    })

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
    assert.equal(mountedSlots.has('plugins.bundle.config:dsh-subcon'), true)
    assert.equal(mountedSlots.has('plugins.row.config:dsh-subcon#dsh-subcon'), true)
    assert.equal(mountedSlots.has('plugins.item:dsh-subcon'), true)

    for (const fn of cleanups) fn()
    assert.equal(mountedSlots.size, 0)
  })
})
