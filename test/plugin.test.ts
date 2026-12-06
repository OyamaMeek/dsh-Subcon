import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { apply, Config, name } from '../src/index.ts'
import type {
  CordisCleanup,
  DshContext,
  DshSystemPromptSection,
  DshToolDefinition,
  SubagentProvider,
} from '../src/types.ts'

/**
 * 模拟真实 Cordis 4.x 行为：
 * - `ctx.plugin(plugin, rawConfig)` 先调用 `Config['~standard'].validate()` 再调用 `apply`
 * - `ctx.inject()` 返回带 `dispose(): Promise<void>` 的 Fiber 对象
 * - 支持按需开关各个可选服务（subagents / tools / systemPrompt）
 */
function createCordisLikeHost(options: {
  readonly workspaceDir: string
  readonly useLegacyProviderApi?: boolean
  readonly enableSubagents?: boolean
  readonly enableTools?: boolean
  readonly enableSystemPrompt?: boolean
}) {
  const providers = new Map<string, SubagentProvider>()
  const tools = new Map<string, DshToolDefinition<any, any>>()
  const sections = new Map<string, DshSystemPromptSection>()

  const makeScopedCtx = (scopeCleanups: CordisCleanup[]): DshContext => {
    const scoped: DshContext = {
      subagents: options.enableSubagents === false
        ? undefined
        : options.useLegacyProviderApi
          ? {
              provider(providerName, impl) {
                const full: SubagentProvider = {
                  name: providerName,
                  capabilities: impl.capabilities,
                  inheritsParentContext: impl.inheritsParentContext,
                  start: (req) => impl.start(req),
                }
                providers.set(providerName, full)
                return () => {
                  providers.delete(providerName)
                }
              },
            }
          : {
              registerProvider(provider) {
                providers.set(provider.name, provider)
                return () => {
                  providers.delete(provider.name)
                }
              },
            },
      tools: options.enableTools === false
        ? undefined
        : {
            register(tool) {
              // 模拟真实 DSH 0.2.x 对 object output schema 必须声明 additionalProperties 的约束
              const schema = tool.output.schema
              if (schema.type === 'object' && schema.additionalProperties === undefined) {
                throw new Error(`defineTool: object output schema for ${tool.name} must declare additionalProperties`)
              }
              tools.set(tool.name, tool)
              return () => {
                tools.delete(tool.name)
              }
            },
          },
      systemPrompt: options.enableSystemPrompt === false
        ? undefined
        : {
            section(section) {
              sections.set(section.name, section)
              return () => {
                sections.delete(section.name)
              }
            },
            getSectionOrder: () => 720,
          },
      workingDirectory: {
        ensure: async () => options.workspaceDir,
      },
      get(key) {
        return scoped[key]
      },
      inject(deps, callback) {
        const fiberCleanups: CordisCleanup[] = []
        const allPresent = deps.every((d) => scoped[d as keyof DshContext] !== undefined)
        if (allPresent) {
          const child = makeScopedCtx(fiberCleanups)
          callback(child)
        }
        // 返回真实 Cordis 风格的 Fiber 对象（带 async dispose）
        return {
          async dispose() {
            while (fiberCleanups.length > 0) {
              const fn = fiberCleanups.pop()
              if (typeof fn === 'function') await fn()
              else if (fn && typeof fn === 'object') await fn.dispose()
            }
          },
        }
      },
      effect(cb) {
        const cleanup = cb()
        const wrapped = {
          async dispose() {
            if (typeof cleanup === 'function') await cleanup()
            else if (cleanup && typeof cleanup === 'object') await cleanup.dispose()
          },
        }
        scopeCleanups.push(wrapped)
        return wrapped
      },
    }
    return scoped
  }

  const rootCleanups: CordisCleanup[] = []
  const ctx = makeScopedCtx(rootCleanups)

  function installPlugin(plugin: { Config?: typeof Config; apply: typeof apply }, rawConfig?: unknown) {
    let validated = rawConfig
    if (plugin.Config) {
      const result = plugin.Config['~standard'].validate(rawConfig)
      if (result.issues) {
        throw new Error(result.issues.map((i) => i.message).join('; '))
      }
      validated = result.value
    }
    return plugin.apply(ctx, validated as any)
  }

  return { ctx, providers, tools, sections, installPlugin }
}

function writeQuickMockCodex(dir: string): string {
  const scriptPath = path.join(dir, 'codex-plugin-mock')
  const code = `#!/usr/bin/env node
const argv = process.argv.slice(2);
if (argv.includes('--version')) {
  process.stdout.write('codex-cli 0.173.0-plugin-mock\\n');
  process.exit(0);
}
if (process.env.MOCK_HANG === '1') {
  process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '01a2401d-076a-7501-b835-f3b7d1453716' }) + '\\n');
  setTimeout(() => {}, 60000);
  return;
}
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { stdin += c; });
process.stdin.on('end', () => {
  const hasSchema = argv.includes('--output-schema');
  const reply = hasSchema
    ? JSON.stringify({ ok: true, answer: 'structured-subagent-reply' })
    : 'SUBAGENT_NORMAL_REPLY: ' + stdin.trim().split('\\n')[0];
  process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '01a2401d-076a-7501-b835-f3b7d1453716' }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: reply } }) + '\\n');
  process.exit(0);
});
`
  writeFileSync(scriptPath, code, 'utf8')
  chmodSync(scriptPath, 0o755)
  return scriptPath
}

describe('dsh-subcon Cordis plugin integration', () => {
  let tmpDir = ''
  let mockBin = ''

  before(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-subcon-plugin-'))
    mockBin = writeQuickMockCodex(tmpDir)
  })

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('installs via Cordis Standard Schema + Fiber lifecycle, handles ContentBlock[] and run.id, and disposes cleanly', async () => {
    assert.equal(name, 'dsh-subcon')
    const host = createCordisLikeHost({ workspaceDir: tmpDir })
    const dispose = host.installPlugin({ Config, apply }, {
      codexBin: mockBin,
      workMode: 'primary_only',
      failoverEnabled: false,
    })

    assert.equal(host.providers.has('codex-subcon'), true)
    assert.deepEqual(
      [...host.tools.keys()].sort(),
      [
        'codex_subcontract',
        'codex_subcontract_health',
        'codex_subcontract_models',
        'codex_subcontract_resume',
        'codex_subcontract_review',
      ],
    )
    assert.equal(host.sections.has('plugin:dsh-subcon'), true)

    // 验证离线回退模式在 parameters 上生成与 defineTool 同形的标准根 JSON Schema，且输出声明了 additionalProperties
    const subTool = host.tools.get('codex_subcontract')!
    assert.equal(subTool.output.schema.additionalProperties, true)
    assert.equal((subTool.parameters as unknown as { type?: string }).type, 'object')
    assert.equal((subTool.inputSchema as { type?: string } | undefined)?.type, 'object')

    // 1. 原生 DSH SubagentProvider：接收 ContentBlock[]，返回唯一 run.id
    const provider = host.providers.get('codex-subcon')!
    assert.equal(provider.inheritsParentContext, false)
    assert.equal(provider.capabilities.outputSchema, true)

    const blockRun = await provider.start({
      prompt: [{ type: 'text', text: '实现一个 LRU 缓存工具类' }],
      cwd: tmpDir,
      signal: new AbortController().signal,
    })
    assert.match(blockRun.id, /^codex-subcon-/)
    const blockRes = await blockRun.result
    assert.equal(blockRes.stopReason, 'completed')
    assert.match(blockRes.output[0]?.text ?? '', /SUBAGENT_NORMAL_REPLY: 实现一个 LRU 缓存工具类/)

    // 2. 不支持的 ContentBlock 类型应明确报错而非静默丢弃
    const badBlockRun = await provider.start({
      prompt: [{ type: 'image', url: 'file:///a.png' }],
      cwd: tmpDir,
      signal: new AbortController().signal,
    })
    assert.match(badBlockRun.id, /^codex-subcon-/)
    const badBlockRes = await badBlockRun.result
    assert.equal(badBlockRes.stopReason, 'error')
    assert.match(badBlockRes.diagnostic ?? '', /不支持的 ContentBlock 类型/)

    // 3. 带 outputSchema 的结构化子任务
    const schemaRun = await provider.start({
      prompt: [{ type: 'text', text: '输出结构化检查结果' }],
      cwd: tmpDir,
      signal: new AbortController().signal,
      outputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'answer'],
        properties: { ok: { type: 'boolean' }, answer: { type: 'string' } },
      },
    })
    const schemaRes = await schemaRun.result
    assert.equal(schemaRes.stopReason, 'completed')
    assert.deepEqual(schemaRes.structured, { ok: true, answer: 'structured-subagent-reply' })

    // 4. 通过增强工具执行（自动从 ctx.workingDirectory 获取 cwd）
    const toolOut = await subTool.execute(
      { task: '为工具模块补齐边界单测' },
      { agent: { id: 'main' } },
    )
    const rendered = subTool.output.render({ task: '为工具模块补齐边界单测' }, toolOut)
    assert.match(rendered[0]?.text ?? '', /status=ok/)
    assert.match(rendered[0]?.text ?? '', /SUBAGENT_NORMAL_REPLY: 为工具模块补齐边界单测/)

    // 5. 通过 Cordis Fiber.dispose() 彻底卸载全部注册项
    await dispose()
    assert.equal(host.providers.size, 0)
    assert.equal(host.tools.size, 0)
    assert.equal(host.sections.size, 0)
  })

  it('does not inject systemPrompt when neither tools nor subagents are available in the profile', async () => {
    const promptOnlyHost = createCordisLikeHost({
      workspaceDir: tmpDir,
      enableSubagents: false,
      enableTools: false,
      enableSystemPrompt: true,
    })
    const dispose = apply(promptOnlyHost.ctx, { codexBin: mockBin })
    assert.equal(promptOnlyHost.sections.size, 0)
    await dispose()

    const toolsOnlyHost = createCordisLikeHost({
      workspaceDir: tmpDir,
      enableSubagents: false,
      enableTools: true,
      enableSystemPrompt: true,
    })
    const dispose2 = apply(toolsOnlyHost.ctx, { codexBin: mockBin })
    const sectionText = toolsOnlyHost.sections.get('plugin:dsh-subcon')?.text ?? ''
    assert.match(sectionText, /codex_subcontract/)
    assert.match(sectionText, /默认主动派单规则/)
    assert.match(sectionText, /不要等用户点名/)
    assert.doesNotMatch(sectionText, /原生子代理 Provider/)
    assert.match(toolsOnlyHost.tools.get('codex_subcontract')?.description ?? '', /默认优先外包入口/)
    await dispose2()
    assert.equal(toolsOnlyHost.sections.size, 0)

    const subagentOnlyHost = createCordisLikeHost({
      workspaceDir: tmpDir,
      enableSubagents: true,
      enableTools: false,
      enableSystemPrompt: true,
    })
    const dispose3 = apply(subagentOnlyHost.ctx, { codexBin: mockBin })
    const subagentPrompt = subagentOnlyHost.sections.get('plugin:dsh-subcon')?.text ?? ''
    assert.match(subagentPrompt, /默认主动派单规则/)
    assert.match(subagentPrompt, /原生子代理 Provider `codex-subcon`/)
    assert.doesNotMatch(subagentPrompt, /codex_subcontract_resume/)
    await dispose3()
    assert.equal(subagentOnlyHost.sections.size, 0)
  })

  it('supports legacy ctx.subagents.provider API and run.dispose() cancellation', async () => {
    const host = createCordisLikeHost({
      workspaceDir: tmpDir,
      useLegacyProviderApi: true,
    })
    const dispose = apply(host.ctx, {
      codexBin: mockBin,
      workMode: 'primary_only',
      failoverEnabled: false,
      providerName: 'codex',
      enableTools: false,
      injectSystemPrompt: false,
      env: { MOCK_HANG: '1' },
      disposeGraceMs: 100,
    })

    assert.equal(host.providers.has('codex'), true)
    assert.equal(host.tools.size, 0)
    assert.equal(host.sections.size, 0)

    const provider = host.providers.get('codex')!
    const run = await provider.start({
      prompt: '长时间任务',
      cwd: tmpDir,
      signal: new AbortController().signal,
    })
    assert.match(run.id, /^codex-subcon-/)
    await new Promise((r) => setTimeout(r, 150))
    await run.dispose()
    const res = await run.result
    assert.equal(res.stopReason, 'aborted')

    await dispose()
    assert.equal(host.providers.size, 0)
  })
})
