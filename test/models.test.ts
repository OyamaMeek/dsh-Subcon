import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, get, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { it, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  createSubconTools,
  discoverModels,
  discoverProviderModels,
  extractConfiguredModels,
  ModelCatalogCache,
  parseAgyModelsOutput,
  parseCodexModelsOutput,
  parseCustomModelsPayload,
  registerSubconWebApi,
  renderModelsResponse,
  resolvePluginConfig,
  SubconRuntimeState,
  WEB_ROUTE_PREFIX,
} from '../src/index.ts'
import type { DshWebServerRoute, ModelsDiscoveryResponse } from '../src/types.ts'

async function startServer(t: TestContext, listener: RequestListener): Promise<string> {
  const server = createServer(listener)
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return `http://127.0.0.1:${address.port}`
}

async function createFixtureDir(t: TestContext): Promise<string> {
  await mkdir('.tmp', { recursive: true })
  const dir = await mkdtemp(path.resolve('.tmp/models-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  return dir
}

async function createCliFixture(dir: string, body: string): Promise<string> {
  const binary = path.join(dir, 'fixture-models.cjs')
  await writeFile(binary, `#!/usr/bin/env node\n${body}`, { mode: 0o700 })
  execFileSync(process.execPath, ['--check', binary], { stdio: 'pipe' })
  return binary
}

async function waitForFixtureFile(file: string): Promise<string> {
  for (let attempt = 0; attempt < 500; attempt++) {
    const content = await readFile(file, 'utf8').catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err
      return ''
    })
    if (content) return content
    await delay(10)
  }
  throw new Error('Fixture did not publish its readiness marker')
}

async function createDescendantWithoutStdio(dir: string): Promise<string> {
  const descendant = String.raw`
const { createServer } = require('node:http')
const { writeFileSync } = require('node:fs')
const server = createServer((_req, res) => res.end('Fixture active'))
process.once('SIGTERM', () => setTimeout(() => {
  writeFileSync(process.env.FIXTURE_STOPPED_PATH, 'terminated')
  process.exit(0)
}, 125))
server.listen(0, '127.0.0.1', () => process.send({ parent: process.ppid, port: server.address().port }))
`
  return createCliFixture(dir, `
const { spawn } = require('node:child_process')
const { renameSync, writeFileSync } = require('node:fs')
const descendant = spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
descendant.once('message', (details) => {
  writeFileSync(process.env.FIXTURE_READY_PATH + '.new', JSON.stringify(details))
  renameSync(process.env.FIXTURE_READY_PATH + '.new', process.env.FIXTURE_READY_PATH)
  if (process.env.FIXTURE_EXIT_MODE === 'nonzero') process.exit(7)
  if (process.env.FIXTURE_EXIT_MODE === 'signal') process.kill(process.pid, 'SIGTERM')
})
`)
}

async function observeDescendant(t: TestContext, ready: string): Promise<string> {
  const { parent, port } = JSON.parse(await waitForFixtureFile(ready)) as { parent: number; port: number }
  t.after(() => {
    try {
      process.kill(-parent, 'SIGKILL')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err
    }
  })
  return `http://127.0.0.1:${port}`
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

async function serveModelsRoute(
  t: TestContext,
  state: SubconRuntimeState,
  onHandled?: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<string> {
  const routes = new Map<string, DshWebServerRoute>()
  const unregister = registerSubconWebApi({ webServer: { register(route) {
    routes.set(route.path, route)
    return () => { routes.delete(route.path) }
  } } }, { state, getActiveChannels: () => ({ hasTools: true, hasSubagentProvider: false }) })
  t.after(() => unregister?.())
  t.after(() => state.dispose())
  const local = await startServer(t, (req, res) => {
    const route = routes.get(new URL(req.url ?? '/', 'http://localhost').pathname)
    if (!route) {
      res.writeHead(404).end()
      return
    }
    const handled = route.handler(req, res)
    onHandled?.(req, res)
    void Promise.resolve(handled).catch(() => {
      if (!res.destroyed && !res.writableEnded) res.writeHead(500).end()
    })
  })
  return `${local}${WEB_ROUTE_PREFIX}/models`
}

it('parses Codex warnings, reasoning options, visibility, priority and case-insensitive IDs', () => {
  const raw = '[WARN] model cache unavailable\n' + JSON.stringify({ models: [
    { id: 'model-a', label: 'Older', priority: 5 },
    { slug: 'Model-A', display_name: 'Model A', description: 'Example', priority: 1, context_window: 500_000,
      default_reasoning_level: 'low', supported_reasoning_levels: [{ effort: 'low' }, 'high', 'high', 'invalid'] },
    { id: 'hidden-one', visibility: 'hide', priority: 0 },
    { id: 'hidden-two', hidden: true },
    { id: 'model-b', name: 'Model B', contextWindow: -1, default_reasoning_level: 'invalid' },
    { display_name: 'No ID' },
  ] })
  const models = parseCodexModelsOutput(raw)
  assert.deepEqual(models, [
    { id: 'Model-A', label: 'Model A', description: 'Example', priority: 1, contextWindow: 500_000,
      defaultEffort: 'low', supportedEfforts: ['low', 'high'], source: 'cli' },
    { id: 'model-b', label: 'Model B', source: 'cli' },
  ])
  assert.deepEqual(parseCodexModelsOutput(raw, 'cli_bundled', true).map(({ id, hidden, source }) => [id, hidden, source]), [
    ['hidden-one', true, 'cli_bundled'], ['Model-A', undefined, 'cli_bundled'],
    ['hidden-two', true, 'cli_bundled'], ['model-b', undefined, 'cli_bundled'],
  ])
  assert.deepEqual(parseCodexModelsOutput('warning: {details}\n[{"id":"array-model"}]'), [{ id: 'array-model', source: 'cli' }])
  assert.deepEqual(parseCodexModelsOutput('notice\n{"data":[{"id":"data-model"}]}'), [{ id: 'data-model', source: 'cli' }])
  assert.deepEqual(parseCodexModelsOutput('{invalid json'), [])
})

it('preserves the first AGY model after carriage-return and ANSI spinner output', () => {
  const raw = '\r⠋ Fetching available models...\r\x1b[2K\r⠏ Fetching available models...\r'
    + '\x1b[32mgemini-4-neon-high\x1b[0m     Gemini 4 Neon (High)\r\n'
    + 'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)\r   \nGEMINI-4-NEON-HIGH    Duplicate\norg/model.v1\n'
    + 'I1206    startup\nW1206    warning\nERROR:    diagnostic\nWARNING:    diagnostic\nFailed    credential lookup\n'
    + '|    stderr\nUsage:    command\nWraps:    command\nError types:    error\nFlags:    usage\n'
    + '⠿ Other spinner\nFetching available models...\nword\n'
  assert.deepEqual(parseAgyModelsOutput(raw), [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', source: 'cli' },
    { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)', source: 'cli' },
    { id: 'org/model.v1', source: 'cli' },
  ])
})

it('parses mixed catalog entries and skips malformed or hidden entries', () => {
  const data = [null, 7, '', ' static-id ', { id: 'STATIC-ID' },
    { id: 'new-model', name: 'New Model', contextWindow: 32_768 }, { id: 'hidden-model', hidden: true }]
  assert.deepEqual(parseCustomModelsPayload({ data }, 'http_api'), [
    { id: 'static-id', source: 'http_api' },
    { id: 'new-model', label: 'New Model', contextWindow: 32_768, source: 'http_api' },
  ])
  assert.equal(parseCustomModelsPayload({ models: data }, 'catalog_file', true).at(-1)?.hidden, true)
  assert.deepEqual(parseCustomModelsPayload(['list-model'], 'catalog_file'), [{ id: 'list-model', source: 'catalog_file' }])
  assert.deepEqual(parseCustomModelsPayload({ status: 'ok' }, 'http_api'), [])
})

it('runs Codex with isolated credentials and falls back after command failure, empty output or more than 16 MB', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await createFixtureDir(t)
  const codexBin = await createCliFixture(dir, String.raw`
const args = process.argv.slice(2).join(' ')
const mode = process.env.TEST_MODELS_MODE
if (process.env.FIXTURE_MODEL_KEY) process.exit(2)
if (args === 'debug models --bundled') {
  process.stdout.write('{"models":[{"slug":"bundled-model","visibility":"list"}]}')
} else if (args !== 'debug models' || mode === 'exit') {
  process.stderr.write('private fixture command output')
  process.exit(3)
} else if (mode === 'empty') {
  process.stdout.write('{"models":[]}')
} else {
  const prefix = '[WARNING] catalog preface\n{"models":[{"slug":"large-model","context_window":500000}],"padding":"'
  const suffix = '"}'
  const bytes = 16 * 1024 * 1024 + Number(mode === 'overflow')
  process.stdout.write(prefix + 'x'.repeat(bytes - Buffer.byteLength(prefix + suffix)) + suffix)
}
`)
  const env = { ...process.env, FIXTURE_MODEL_KEY: 'fixture-never-in-child' }
  const configFor = (mode: string) => resolvePluginConfig({
    codexBin,
    isolatedEnvKeys: ['FIXTURE_MODEL_KEY'],
    env: { FIXTURE_MODEL_KEY: 'fixture-config-never-in-child', TEST_MODELS_MODE: mode },
  })
  const maximum = await discoverProviderModels('openai', configFor('maximum'), env, { timeoutMs: 4000 })
  assert.equal(maximum.source, 'cli')
  assert.deepEqual(maximum.models, [{ id: 'large-model', contextWindow: 500_000, source: 'cli' }])
  for (const mode of ['exit', 'empty', 'overflow']) {
    const fallback = await discoverProviderModels('openai', configFor(mode), env, { timeoutMs: 4000 })
    assert.equal(fallback.ok, true, mode)
    assert.equal(fallback.source, 'cli_bundled', mode)
    assert.deepEqual(fallback.models, [{ id: 'bundled-model', source: 'cli_bundled' }])
  }
})

it('runs AGY models and accepts model lines from stderr after spinner updates', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await createFixtureDir(t)
  const agyBin = await createCliFixture(dir, String.raw`
if (process.argv.slice(2).join(' ') !== 'models') process.exit(4)
process.stderr.write('I1206  log message\n\r⠋ Fetching available models...\r\x1b[32mfirst-model\x1b[0m    First Model\n')
process.stdout.write('second-model\tSecond Model\n')
`)
  const result = await discoverProviderModels('agy', resolvePluginConfig({ agyBin }), process.env, { timeoutMs: 4000 })
  assert.equal(result.ok, true)
  assert.equal(result.source, 'cli')
  assert.deepEqual(result.models.map(({ id, label }) => [id, label]).sort(), [
    ['first-model', 'First Model'], ['second-model', 'Second Model'],
  ])
})

it('reaps the AGY child and descendant on both timeout and external abort', { skip: process.platform === 'win32', timeout: 10000 }, async (t) => {
  const dir = await createFixtureDir(t)
  const marker = path.join(dir, 'process-ids.json')
  const agyBin = await createCliFixture(dir, String.raw`
const { spawn } = require('node:child_process')
process.on('SIGTERM', () => {})
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000); require("node:fs").writeFileSync(process.env.FIXTURE_PID_PATH, JSON.stringify([process.ppid, process.pid]))'], { stdio: 'inherit' })
child.once('exit', () => process.exit(0))
`)
  const config = resolvePluginConfig({ agyBin, disposeGraceMs: 500, env: { FIXTURE_PID_PATH: marker } })
  for (const mode of ['abort', 'timeout']) {
    const controller = new AbortController()
    const probe = discoverProviderModels('agy', config, process.env, { timeoutMs: 1200, signal: controller.signal })
    let pids: number[] | undefined
    for (let attempt = 0; attempt < 100; attempt++) {
      const data = await readFile(marker, 'utf8').catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err
        return ''
      })
      if (data) {
        pids = JSON.parse(data) as number[]
        break
      }
      await delay(10)
    }
    assert.equal(pids?.length, 2)
    if (mode === 'abort') controller.abort(new Error('private process fixture reason'))
    const result = await probe
    assert.equal(result.ok, false)
    assert.match(result.error ?? '', mode === 'abort' ? /中止/ : /超时/)
    assert.ok(!JSON.stringify(result).includes('private process fixture reason'))
    for (const pid of pids!) {
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
    }
    await rm(marker)
  }
})

it('reaps descendants with closed stdio when the model process exits nonzero or by signal', { skip: process.platform === 'win32', timeout: 16000 }, async (t) => {
  const dir = await createFixtureDir(t)
  const agyBin = await createDescendantWithoutStdio(dir)
  for (const mode of ['nonzero', 'signal']) {
    const ready = path.join(dir, `${mode}-ready`)
    const stopped = path.join(dir, `${mode}-stopped`)
    const config = resolvePluginConfig({ agyBin, disposeGraceMs: 300, env: {
      FIXTURE_EXIT_MODE: mode, FIXTURE_READY_PATH: ready, FIXTURE_STOPPED_PATH: stopped,
    } })
    const pending = discoverProviderModels('agy', config, process.env, { timeoutMs: 6500 })
    const descendantUrl = await observeDescendant(t, ready).catch(async (err: unknown) => {
      const result = await pending
      throw new Error(`${mode} fixture failed to start (${result.error ?? 'no discovery error'})`, { cause: err })
    })
    const result = await pending
    assert.match(result.error ?? '', mode === 'nonzero' ? /退出码 7/ : /SIGTERM/)
    assert.equal(await readFile(stopped, 'utf8'), 'terminated')
    await assert.rejects(fetch(descendantUrl, { signal: AbortSignal.timeout(1000) }), { name: 'TypeError' })
  }
})

it('returns usage exit code 2 for malformed models CLI arguments without starting a probe', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await createFixtureDir(t)
  const marker = path.join(dir, 'unexpected-model-probe')
  const binary = await createCliFixture(dir, "require('node:fs').writeFileSync(process.env.FIXTURE_READY_PATH, 'unexpected'); process.stdout.write('[]')")
  const env = { ...process.env, DSH_SUBCON_AGY_BIN: binary, DSH_SUBCON_CODEX_BIN: binary, FIXTURE_READY_PATH: marker }
  const invalid = [['--provider'], ['--provider', '--refresh'], ['--provider', ' '], ['--provider', 'unconfigured'], ['--invalid']]
  for (const args of invalid) {
    const { status, stdout, stderr, error } = spawnSync(process.execPath, ['src/cli.ts', 'models', ...args], {
      env, encoding: 'utf8', timeout: 5000,
    })
    assert.ifError(error)
    assert.equal(status, 2)
    assert.equal(stdout, '')
    assert.match(stderr, /用法/)
  }
  await assert.rejects(readFile(marker), { code: 'ENOENT' })
})

it('waits for the model process tree before exiting the standalone CLI on SIGINT or SIGTERM', { skip: process.platform === 'win32', timeout: 16000 }, async (t) => {
  const dir = await createFixtureDir(t)
  const binary = await createDescendantWithoutStdio(dir)
  for (const [signal, expectedCode] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
    const ready = path.join(dir, `${signal}-ready`)
    const stopped = path.join(dir, `${signal}-stopped`)
    const cli = spawn(process.execPath, ['src/cli.ts', 'models', '--provider', 'agy'], {
      env: { ...process.env, DSH_SUBCON_AGY_BIN: binary, FIXTURE_READY_PATH: ready, FIXTURE_STOPPED_PATH: stopped, FIXTURE_EXIT_MODE: 'wait' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    t.after(() => { cli.kill('SIGKILL') })
    const closed = once(cli, 'close')
    const descendantUrl = await observeDescendant(t, ready)
    assert.equal(cli.kill(signal), true)
    const [code, exitSignal] = await closed
    assert.equal(exitSignal, null)
    assert.equal(code, expectedCode)
    assert.equal(await readFile(stopped, 'utf8'), 'terminated')
    await assert.rejects(fetch(descendantUrl, { signal: AbortSignal.timeout(1000) }), { name: 'TypeError' })
  }
})

it('loads the home-relative catalog first and appends only explicit static models to a success', async (t) => {
  const dir = await createFixtureDir(t)
  const catalogPath = path.join(dir, 'catalog.json')
  await writeFile(catalogPath, JSON.stringify({ models: ['live-model', { id: 'hidden', hidden: true }] }))
  let requests = 0
  const baseUrl = await startServer(t, (_req, res) => {
    requests++
    res.end('[]')
  })
  const config = resolvePluginConfig({ providers: { custom: {
    baseUrl, modelCatalogFile: `~/${path.relative(os.homedir(), catalogPath)}`,
    defaultModel: 'LIVE-MODEL', defaultSeniorModel: 'senior', defaultJuniorModel: 'junior',
    models: [{ id: 'LIVE-MODEL', label: 'Configured' }, { id: 'HIDDEN' }, { id: 'extra-model', contextWindow: 4096 }],
  } } })
  const result = await discoverProviderModels('custom', config)
  assert.equal(result.ok, true)
  assert.equal(result.source, 'catalog_file')
  assert.deepEqual(result.models, [
    { id: 'live-model', source: 'catalog_file' }, { id: 'extra-model', contextWindow: 4096, source: 'config' },
  ])
  assert.equal((await discoverProviderModels('custom', config, {}, { includeHidden: true })).models[1]?.hidden, true)
  assert.deepEqual(extractConfiguredModels(config.providers.custom!).map(({ id }) => id), ['LIVE-MODEL', 'HIDDEN', 'extra-model', 'senior', 'junior'])
  await writeFile(catalogPath, '{broken')
  const failed = await discoverProviderModels('custom', config)
  assert.equal(failed.ok, false)
  assert.equal(failed.source, 'config')
  assert.match(failed.error ?? '', /JSON/)
  assert.deepEqual(failed.models.map(({ id }) => id), ['LIVE-MODEL', 'HIDDEN', 'extra-model', 'senior', 'junior'])
  assert.equal(requests, 0)
})

it('uses only the custom provider credential and redacts published models and fallback errors', async (t) => {
  const configKey = 'fixture-config-key-123'
  const envKey = 'fixture-process-key-456'
  const requests: Array<{ url?: string; method?: string; auth?: string; accept?: string }> = []
  const baseUrl = await startServer(t, (req, res) => {
    requests.push({ url: req.url, method: req.method, auth: req.headers.authorization, accept: req.headers.accept })
    if (req.url === '/fail/models') {
      res.writeHead(401)
      res.end(configKey)
    } else {
      res.end(JSON.stringify({ data: [{ id: 'remote-model', label: configKey, description: envKey }] }))
    }
  })
  const config = resolvePluginConfig({
    env: { CUSTOM_KEY: configKey, UNRELATED_KEY: 'unrelated-fixture-value' },
    providers: {
      custom: { baseUrl: `${baseUrl}/v1///`, envKey: 'CUSTOM_KEY' },
      prebuilt: { baseUrl: `${baseUrl}/prebuilt/models/`, envKey: 'ENV_ONLY_KEY' },
      failing: { baseUrl: `${baseUrl}/fail`, envKey: 'CUSTOM_KEY', defaultModel: 'configured' },
      missing: { baseUrl, modelCatalogFile: path.join(await createFixtureDir(t), configKey), envKey: 'CUSTOM_KEY' },
    },
  })
  const env = { CUSTOM_KEY: envKey, ENV_ONLY_KEY: envKey }
  const success = await discoverProviderModels('custom', config, env)
  assert.equal(success.source, 'http_api')
  assert.deepEqual(success.models, [{ id: 'remote-model', label: '[REDACTED]', description: '[REDACTED]', source: 'http_api' }])
  assert.equal((await discoverProviderModels('prebuilt', config, env)).ok, true)
  const failure = await discoverProviderModels('failing', config, env)
  assert.equal(failure.ok, false)
  assert.match(failure.error ?? '', /401/)
  assert.deepEqual(failure.models, [{ id: 'configured', source: 'config' }])
  const missing = await discoverProviderModels('missing', config, env)
  assert.equal(missing.source, 'none')
  assert.match(missing.error ?? '', /\[REDACTED\]/)
  assert.ok(!JSON.stringify([success, failure, missing]).includes(configKey))
  assert.deepEqual(requests, [
    { url: '/v1/models', method: 'GET', auth: `Bearer ${configKey}`, accept: 'application/json' },
    { url: '/prebuilt/models', method: 'GET', auth: `Bearer ${envKey}`, accept: 'application/json' },
    { url: '/fail/models', method: 'GET', auth: `Bearer ${configKey}`, accept: 'application/json' },
  ])
})

it('rejects URL userinfo and uses safe diagnostics for invalid URLs and network errors', async (t) => {
  let requests = 0
  const baseUrl = await startServer(t, (req) => {
    requests++
    req.socket.destroy()
  })
  const username = 'fixture-model-principal'
  const password = 'fixture-model-password'
  const privateQuery = 'fixture-private-query'
  const credentialed = new URL(baseUrl)
  credentialed.username = username
  credentialed.password = password
  const config = resolvePluginConfig({ providers: {
    userinfo: { baseUrl: credentialed.href, defaultModel: 'static-model' },
    network: { baseUrl: `${baseUrl}/v1?token=${privateQuery}`, defaultModel: 'static-model' },
    invalid: { baseUrl: `https://[${password}`, defaultModel: 'static-model' },
  } })
  const userinfo = await discoverModels(config, {}, { provider: 'userinfo' })
  assert.equal(requests, 0)
  const network = await discoverModels(config, {}, { provider: 'network', timeoutMs: 2000 })
  const invalid = await discoverModels(config, {}, { provider: 'invalid' })
  assert.ok(requests > 0)
  for (const result of [userinfo, network, invalid]) {
    assert.equal(result.providers[0]?.source, 'config')
    const published = JSON.stringify([result, renderModelsResponse(result)])
    assert.equal([username, password, privateQuery, baseUrl].some((value) => published.includes(value)), false)
  }
  assert.match(userinfo.providers[0]?.error ?? '', /内嵌凭据.*envKey/)
  assert.match(network.providers[0]?.error ?? '', /网络请求失败/)
  assert.match(invalid.providers[0]?.error ?? '', /baseUrl 无效/)
})

it('bounds model files and HTTP catalogs at 16 MiB and cancels oversized response bodies', { timeout: 10_000 }, async (t) => {
  const limit = 16 * 1024 * 1024
  const prefix = '{"models":["loaded-model"],"padding":"'
  const suffix = '"}'
  const validAtLimit = Buffer.from(prefix + 'x'.repeat(limit - prefix.length - suffix.length) + suffix)
  const oversized = Buffer.concat([validAtLimit, Buffer.from(' ')])
  const chunkedClosed = deferred()
  const declaredClosed = deferred()
  const baseUrl = await startServer(t, (req, res) => {
    if (req.url === '/chunked/models') {
      res.once('close', chunkedClosed.resolve)
      res.write(oversized)
    } else if (req.url === '/declared/models') {
      res.once('close', declaredClosed.resolve)
      res.writeHead(200, { 'content-length': oversized.length }).flushHeaders()
    } else {
      res.writeHead(200, { 'content-length': validAtLimit.length }).end(validAtLimit)
    }
  })
  const dir = await createFixtureDir(t)
  const modelCatalogFile = path.join(dir, 'catalog.json')
  await writeFile(modelCatalogFile, validAtLimit)
  const config = resolvePluginConfig({ providers: {
    local: { baseUrl, modelCatalogFile, defaultModel: 'static-model' },
    chunked: { baseUrl: `${baseUrl}/chunked`, defaultModel: 'static-model' },
    declared: { baseUrl: `${baseUrl}/declared`, defaultModel: 'static-model' },
    boundary: { baseUrl: `${baseUrl}/boundary` },
  } })
  const list = (provider: string) => discoverProviderModels(provider, config, {}, { timeoutMs: 1500 })
  assert.equal((await list('local')).models[0]?.id, 'loaded-model')
  assert.equal((await list('boundary')).models[0]?.id, 'loaded-model')
  await writeFile(modelCatalogFile, oversized)
  const results = await Promise.all([list('local'), list('chunked'), list('declared')])
  await Promise.all([chunkedClosed.promise, declaredClosed.promise])
  for (const result of results) {
    assert.equal(result.ok, false)
    assert.match(result.error ?? '', /超过 16 MiB/)
    assert.deepEqual(result.models, [{ id: 'static-model', source: 'config' }])
  }
})

it('keeps an all-hidden catalog successful without fallback or exposing configured duplicates', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await createFixtureDir(t)
  const codexBin = await createCliFixture(dir, String.raw`
const models = process.argv.includes('--bundled') ? [{ id: 'bundled-model' }] : [{ id: 'private-model', visibility: 'hide' }]
process.stdout.write(JSON.stringify({ models }))
`)
  const baseUrl = await startServer(t, (_req, res) => res.end('{"models":[{"id":"private-model","visibility":"hide"}]}'))
  const models = [{ id: 'PRIVATE-MODEL', label: 'Configured' }]
  const config = resolvePluginConfig({ codexBin, providers: {
    openai: { models },
    custom: { baseUrl, models, defaultModel: 'fallback-model' },
  } })
  const scenarios = { openai: 'cli', custom: 'http_api' } as const
  for (const [provider, source] of Object.entries(scenarios)) {
    const hidden = await discoverProviderModels(provider, config)
    assert.equal(hidden.ok, true)
    assert.equal(hidden.source, source)
    assert.deepEqual(hidden.models, [])
    const visible = await discoverProviderModels(provider, config, {}, { includeHidden: true })
    assert.deepEqual(visible.models, [{ id: 'private-model', hidden: true, source }])
  }
})

it('deduplicates separate refresh modes and scopes cached results by configuration, visibility and credentials', async (t) => {
  let requests = 0
  const baseUrl = await startServer(t, async (_req, res) => {
    const request = ++requests
    await delay(20)
    res.end(JSON.stringify([`request-${request}`, { id: 'hidden-model', hidden: true }]))
  })
  const config = resolvePluginConfig({ providers: { custom: { baseUrl, envKey: 'TEST_MODEL_KEY' } } })
  const env = { TEST_MODEL_KEY: 'fixture-tenant-one' }
  const cache = new ModelCatalogCache()
  const list = (refresh = false, includeHidden = false) => cache.listModels(config, env, { provider: 'custom', refresh, includeHidden })
  const [original, sameOriginal, refreshed, sameRefresh] = await Promise.all([list(), list(), list(true), list(true)])
  assert.equal(requests, 2)
  assert.equal(original.providers[0]?.cached, false)
  assert.deepEqual(original, { ...sameOriginal, fetchedAt: original.fetchedAt })
  assert.deepEqual(refreshed, { ...sameRefresh, fetchedAt: refreshed.fetchedAt })
  const cached = (await list()).providers[0]
  assert.deepEqual(cached, { ...refreshed.providers[0], cached: true })
  assert.equal((await list(false, true)).providers[0]?.models.at(-1)?.id, 'hidden-model')
  assert.equal((await cache.listModels(config, { TEST_MODEL_KEY: 'fixture-tenant-two' }, { provider: 'custom' })).providers[0]?.cached, false)
  const changed = resolvePluginConfig({ providers: { custom: { baseUrl, envKey: 'TEST_MODEL_KEY', models: [{ id: 'added-static' }] } } })
  assert.equal((await cache.listModels(changed, env, { provider: 'custom' })).providers[0]?.models.at(-1)?.id, 'added-static')
  assert.equal(requests, 5)
})

it('expires successful results, retries failures, and prevents stale flights from restoring the cache after clear', async (t) => {
  let requests = 0
  const firstStarted = deferred()
  const releaseFirst = deferred()
  const baseUrl = await startServer(t, async (_req, res) => {
    const request = ++requests
    if (request === 1) {
      firstStarted.resolve()
      await releaseFirst.promise
    }
    if (request === 2) res.statusCode = 503
    res.end(JSON.stringify([`request-${request}`]))
  })
  const config = resolvePluginConfig({ providers: { custom: { baseUrl } } })
  const cache = new ModelCatalogCache()
  const options = { provider: 'custom', timeoutMs: 2000 }
  const stale = cache.listModels(config, {}, options)
  await firstStarted.promise
  cache.clear()
  const failed = await cache.listModels(config, {}, options)
  assert.equal(failed.ok, false)
  const retried = await cache.listModels(config, {}, options)
  assert.equal(retried.providers[0]?.models[0]?.id, 'request-3')
  releaseFirst.resolve()
  assert.equal((await stale).providers[0]?.models[0]?.id, 'request-1')
  assert.deepEqual((await cache.listModels(config, {}, options)).providers[0], { ...retried.providers[0], cached: true })

  const shortCache = new ModelCatalogCache(1)
  assert.equal((await shortCache.listModels(config, {}, options)).providers[0]?.models[0]?.id, 'request-4')
  await delay(15)
  assert.equal((await shortCache.listModels(config, {}, options)).providers[0]?.models[0]?.id, 'request-5')
  assert.equal((await discoverModels(config, {}, options)).providers[0]?.models[0]?.id, 'request-6')
  assert.equal((await discoverModels(config, {}, options)).providers[0]?.models[0]?.id, 'request-7')
})

it('preserves a shared HTTP probe for remaining callers when another caller aborts', async (t) => {
  let requests = 0
  const started = deferred()
  const release = deferred()
  const baseUrl = await startServer(t, async (_req, res) => {
    requests++
    started.resolve()
    await release.promise
    res.end('["shared-model"]')
  })
  const config = resolvePluginConfig({ providers: { custom: { baseUrl } } })
  const cache = new ModelCatalogCache()
  const signaler = new AbortController()
  const cancelled = cache.listModels(config, {}, { provider: 'custom', signal: signaler.signal })
  const remaining = cache.listModels(config, {}, { provider: 'custom' })
  await started.promise
  signaler.abort(new Error('private cancel detail'))
  const outcome = await cancelled
  assert.match(outcome.providers[0]?.error ?? '', /中止/)
  assert.ok(!JSON.stringify(outcome).includes('private cancel detail'))
  release.resolve()
  assert.equal((await remaining).providers[0]?.models[0]?.id, 'shared-model')
  assert.equal(requests, 1)
})

it('separates concurrent timeout budgets in both arrival orders and shares their successful cache', { timeout: 9000 }, async (t) => {
  for (const firstIsLong of [true, false]) {
    let requests = 0
    const started = deferred()
    const release = deferred()
    const baseUrl = await startServer(t, async (_req, res) => {
      requests++
      started.resolve()
      await release.promise
      res.end('["long-budget-model"]')
    })
    const config = resolvePluginConfig({ providers: { custom: { baseUrl } } })
    const cache = new ModelCatalogCache()
    const list = (isLong: boolean) => cache.listModels(config, {}, { provider: 'custom', timeoutMs: isLong ? 2500 : 350 })
    const first = list(firstIsLong)
    await started.promise
    const second = list(!firstIsLong)
    const short = await (firstIsLong ? second : first)
    release.resolve()
    const long = await (firstIsLong ? first : second)
    assert.equal(short.ok, false)
    assert.match(short.providers[0]?.error ?? '', /350 ms/)
    assert.equal(long.providers[0]?.models[0]?.id, 'long-budget-model')
    assert.equal((await list(false)).providers[0]?.cached, true)
    assert.equal(requests, 2)
  }
})

it('aborts both current and invalidated model probes when the runtime is disposed', { timeout: 6000 }, async (t) => {
  let requests = 0
  let closed = 0
  const firstStarted = deferred()
  const bothStarted = deferred()
  const bothClosed = deferred()
  const baseUrl = await startServer(t, (_req, res) => {
    res.once('close', () => { if (++closed === 2) bothClosed.resolve() })
    res.flushHeaders()
    if (++requests === 1) firstStarted.resolve()
    else bothStarted.resolve()
  })
  const state = new SubconRuntimeState({ baseRawConfig: { providers: { custom: { baseUrl } } }, settingsFilePath: null })
  t.after(() => state.dispose())
  const options = { provider: 'custom', timeoutMs: 1000 }
  const old = state.listModels(options)
  await firstStarted.promise
  state.updateOverrides({ defaultSandbox: 'read-only' })
  const current = state.listModels(options)
  await bothStarted.promise
  state.dispose()
  const results = await Promise.all([old, current])
  await bothClosed.promise
  for (const result of results) assert.match(result.providers[0]?.error ?? '', /中止/)
})

it('probes all providers in parallel and reports success when only one provider succeeds', async (t) => {
  const bothStarted = deferred()
  let requests = 0
  const baseUrl = await startServer(t, async (req, res) => {
    if (++requests % 2 === 0) bothStarted.resolve()
    await bothStarted.promise
    if (req.url === '/first/models') res.end('["live-model"]')
    else res.writeHead(503).end()
  })
  const dir = await createFixtureDir(t)
  const config = resolvePluginConfig({
    codexBin: path.join(dir, 'missing-codex'),
    agyBin: path.join(dir, 'missing-agy'),
    providers: { first: { baseUrl: `${baseUrl}/first` }, second: { baseUrl: `${baseUrl}/second` } },
  })
  const cache = new ModelCatalogCache()
  const result = await cache.listModels(config, {}, { provider: 'all', timeoutMs: 2000 })
  assert.equal(result.ok, true)
  assert.deepEqual(result.providers.map(({ provider, ok }) => [provider, ok]), [
    ['openai', false], ['agy', false], ['first', true], ['second', false],
  ])
  assert.equal((await cache.listModels(config, {}, { timeoutMs: 2000 })).providers[2]?.cached, true)
  assert.equal(requests, 3)
})

it('aborts the HTTP response body on timeout and validates provider keys as own properties', async (t) => {
  const closed = deferred()
  const baseUrl = await startServer(t, (_req, res) => {
    res.on('close', () => closed.resolve())
    res.write('["unfinished"')
  })
  const config = resolvePluginConfig({ providers: { custom: { baseUrl, defaultModel: 'static-model' } } })
  const outcome = await discoverProviderModels('custom', config, {}, { timeoutMs: 500 })
  await closed.promise
  assert.equal(outcome.source, 'config')
  assert.match(outcome.error ?? '', /超时/)
  const plainProviders = { ...config, providers: { ...config.providers } }
  await assert.rejects(discoverProviderModels('constructor', plainProviders), /未知模型 Provider/)
  await assert.rejects(new ModelCatalogCache().listModels(plainProviders, {}, { provider: '__proto__' }), /未知模型 Provider/)
  const empty = await new ModelCatalogCache().listModels({ ...config, providers: {} })
  assert.deepEqual(empty.providers, [])
  assert.equal(empty.ok, false)
  assert.ok(Number.isFinite(Date.parse(empty.fetchedAt)))
})

it('serves model discovery over the registered local GET route with individual provider status', async (t) => {
  let requests = 0
  const upstream = await startServer(t, (_req, res) => {
    requests++
    res.end('["web-model", {"id":"hidden-web-model", "visibility":"hide"}]')
  })
  const state = new SubconRuntimeState({
    baseRawConfig: { providers: { custom: { baseUrl: upstream }, fail: { baseUrl: 'invalid-base-url', defaultModel: 'fallback' } } },
    settingsFilePath: null,
  })
  const endpoint = await serveModelsRoute(t, state)
  const local = new URL(endpoint).origin
  const [badHost] = await once(get(`${endpoint}?provider=custom`, { headers: { host: 'untrusted.example' } }), 'response')
  assert.equal(badHost.statusCode, 403)
  badHost.resume()
  assert.equal((await fetch(`${endpoint}?provider=custom`, { headers: { origin: 'https://untrusted.example' } })).status, 403)
  assert.equal((await fetch(`${endpoint}?provider=custom`, { method: 'POST' })).status, 405)
  assert.equal((await fetch(`${endpoint}?provider=constructor`)).status, 400)
  assert.equal(requests, 0)
  const success = await fetch(`${endpoint}?provider=%20custom%20&includeHidden=true`, { headers: { origin: local } })
  assert.equal(success.status, 200)
  assert.equal(success.headers.get('cache-control'), 'no-store')
  const data = await success.json() as ModelsDiscoveryResponse & { allOk: boolean }
  assert.equal(data.ok, true)
  assert.equal(data.allOk, true)
  assert.ok(Number.isFinite(Date.parse(data.fetchedAt)))
  assert.deepEqual(data.providers[0]?.models.map(({ id }) => id), ['web-model', 'hidden-web-model'])
  const cached = await fetch(`${endpoint}?provider=custom&includeHidden=1`)
  assert.equal((await cached.json() as ModelsDiscoveryResponse).providers[0]?.cached, true)
  const refreshed = await fetch(`${endpoint}?provider=custom&includeHidden=1&refresh=1`)
  assert.equal((await refreshed.json() as ModelsDiscoveryResponse).providers[0]?.cached, false)
  const failure = await fetch(`${endpoint}?provider=fail`)
  assert.equal(failure.status, 200)
  const failed = await failure.json() as ModelsDiscoveryResponse & { allOk: boolean }
  assert.equal(failed.ok, true)
  assert.equal(failed.allOk, false)
  assert.equal(failed.providers[0]?.ok, false)
  assert.deepEqual(failed.providers[0]?.models, [{ id: 'fallback', source: 'config' }])
  assert.equal(requests, 2)
})

it('rejects cross-site requests without Origin and invalid model query options before probing', async (t) => {
  let requests = 0
  const baseUrl = await startServer(t, (_req, res) => {
    requests++
    res.end('["web-model"]')
  })
  const state = new SubconRuntimeState({
    baseRawConfig: { providers: { custom: { baseUrl } }, codexBin: 'missing-fixture-codex', agyBin: 'missing-fixture-agy' },
    settingsFilePath: null,
  })
  const endpoint = await serveModelsRoute(t, state)
  const status = async (query: string, site?: string) => {
    const [res] = await once(get(`${endpoint}?${query}`, { headers: site === undefined ? undefined : { 'sec-fetch-site': site } }), 'response')
    res.resume()
    return res.statusCode
  }
  const siteStatuses = await Promise.all(['cross-site', 'same-site', 'invalid'].map((site) => status('provider=custom', site)))
  const queryStatuses = await Promise.all([
    'provider=custom&provider=custom', 'provider=', 'provider=%20%09',
    'provider=custom&refresh=1&refresh=0', 'provider=custom&includeHidden=1&includeHidden=1',
    'provider=custom&refresh=yes', 'provider=custom&includeHidden=',
  ].map((query) => status(query)))
  assert.deepEqual(siteStatuses, [403, 403, 403])
  assert.ok(queryStatuses.every((code) => code === 400))
  assert.equal(requests, 0)
  assert.equal(await status('provider=custom&refresh=0&includeHidden=false', 'Same-Origin'), 200)
  assert.equal(await status('provider=custom', 'none'), 200)
  assert.equal(await status('provider=custom'), 200)
  assert.equal(requests, 1)
})

it('keeps a shared probe alive after one Web request disconnects and aborts after the last disconnects', { timeout: 6000 }, async (t) => {
  let requests = 0
  const started = [deferred(), deferred()]
  const releaseFirst = deferred()
  const secondClosed = deferred()
  const baseUrl = await startServer(t, async (_req, res) => {
    const index = requests++
    started[index]?.resolve()
    if (index === 0) {
      await releaseFirst.promise
      res.end('["shared-web-model"]')
    } else {
      res.once('close', secondClosed.resolve)
      res.flushHeaders()
    }
  })
  const state = new SubconRuntimeState({ baseRawConfig: { providers: { custom: { baseUrl } } }, settingsFilePath: null })
  const handled = [deferred(), deferred(), deferred(), deferred()]
  const localClosed = [deferred(), deferred(), deferred(), deferred()]
  let arrivals = 0
  const endpoint = await serveModelsRoute(t, state, (_req, res) => {
    const index = arrivals++
    res.once('close', () => localClosed[index]?.resolve())
    handled[index]?.resolve()
  })
  const send = (refresh = false) => {
    const req = get(`${endpoint}?provider=custom${refresh ? '&refresh=true' : ''}`, { agent: false })
    req.on('error', () => {})
    t.after(() => { req.destroy() })
    return req
  }
  const abandoned = send()
  await handled[0]!.promise
  const surviving = fetch(`${endpoint}?provider=custom`)
  await Promise.all([handled[1]!.promise, started[0]!.promise])
  abandoned.destroy()
  await localClosed[0]!.promise
  releaseFirst.resolve()
  const result = await (await surviving).json() as ModelsDiscoveryResponse
  assert.equal(result.providers[0]?.models[0]?.id, 'shared-web-model')
  assert.equal(requests, 1)

  const first = send(true)
  await handled[2]!.promise
  const second = send(true)
  await Promise.all([handled[3]!.promise, started[1]!.promise])
  first.destroy()
  await localClosed[2]!.promise
  second.destroy()
  await Promise.all([localClosed[3]!.promise, secondClosed.promise])
  assert.equal(requests, 2)
})

it('shares the runtime cache with the models tool and keeps discovered catalogs in memory across settings changes and restarts', async (t) => {
  let requests = 0
  const baseUrl = await startServer(t, (_req, res) => {
    res.end(JSON.stringify([`tool-model-${++requests}`]))
  })
  const dir = await createFixtureDir(t)
  const settingsFilePath = path.join(dir, 'settings.json')
  const baseRawConfig = { toolPrefix: 'fixture', providers: { custom: { baseUrl } } }
  const state = new SubconRuntimeState({ baseRawConfig, settingsFilePath })
  t.after(() => state.dispose())
  const config = resolvePluginConfig(baseRawConfig)
  const args = { provider: 'custom' }
  const tool = createSubconTools({}, config, { runtimeState: state }).find(({ name }) => name === 'fixture_models')
  assert.ok(tool)
  assert.deepEqual(tool.output.schema, { type: 'object', additionalProperties: true })
  assert.deepEqual(Object.keys(tool.inputSchema?.properties ?? {}), ['provider', 'refresh', 'includeHidden'])
  const first = await tool.execute(args) as ModelsDiscoveryResponse
  const rendered = tool.output.render(args, first)
  assert.deepEqual(rendered, renderModelsResponse(first))
  assert.match(rendered[0]?.text ?? '', /tool-model-1/)
  assert.equal((await state.listModels(args)).providers[0]?.cached, true)

  state.updateOverrides({ defaultSandbox: 'read-only' })
  assert.equal((await state.listModels(args)).providers[0]?.models[0]?.id, 'tool-model-2')
  state.resetOverrides()
  assert.equal((await state.listModels(args)).providers[0]?.models[0]?.id, 'tool-model-3')
  state.updateOverrides({ defaultSandbox: 'read-only' })
  await state.listModels(args)
  state.dispose()
  assert.equal((await state.listModels(args)).providers[0]?.models[0]?.id, 'tool-model-5')
  const restarted = new SubconRuntimeState({ baseRawConfig, settingsFilePath })
  t.after(() => restarted.dispose())
  assert.deepEqual(restarted.getOverrides(), { defaultSandbox: 'read-only' })
  assert.equal((await restarted.listModels(args)).providers[0]?.models[0]?.id, 'tool-model-6')

  const standalone = createSubconTools({}, config).find(({ name }) => name === 'fixture_models')
  assert.ok(standalone)
  assert.equal((await standalone.execute(args) as ModelsDiscoveryResponse).providers[0]?.models[0]?.id, 'tool-model-7')
  assert.equal((await standalone.execute(args) as ModelsDiscoveryResponse).providers[0]?.models[0]?.id, 'tool-model-8')
})
