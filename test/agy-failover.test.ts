import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import {
  buildAgyExecArgv,
  checkCodexHealth,
  encodeAgyStreamInput,
  executeResume,
  executeReview,
  executeSubcontract,
  resolvePluginConfig,
  startSubcontractExecution,
  SubconLoadBalancer,
  SubconRuntimeState,
} from '../src/index.ts'
import type { RunProgressUpdate } from '../src/types.ts'

const CODEX_UUID = '01a2401d-076a-7501-b835-f3b7d1453716'
const AGY_UUID = '1cec4a50-3057-4657-9f0a-12681aca2285'

function createMockCodex(dir: string): string {
  const scriptPath = path.join(dir, 'mock-codex-lb')
  const code = `#!/usr/bin/env node
const argv = process.argv.slice(2);
if (argv.includes('--version')) {
  process.stdout.write('codex-cli 0.173.0-lb\\n');
  process.exit(0);
}
const mode = process.env.MOCK_CODEX_MODE || 'ok';
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { stdin += c; });
process.stdin.on('end', () => {
  if (mode === 'quota') {
    process.stderr.write('HTTP 429 Too Many Requests: weekly usage limit reached\\n');
    process.exit(1);
  }
  if (mode === 'mid-command-then-quota') {
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${CODEX_UUID}' }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'npm run lint' } }) + '\\n');
    process.stderr.write('HTTP 429 usage limit reached mid-flight\\n');
    process.exit(1);
  }
  if (mode === 'slow') {
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${CODEX_UUID}' }) + '\\n');
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'CODEX_SLOW_OK' } }) + '\\n');
      process.exit(0);
    }, 350);
    return;
  }
  if (mode === 'hang') {
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${CODEX_UUID}' }) + '\\n');
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === 'repo-error') {
    process.stderr.write('fatal: not inside a trusted directory\\n');
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${CODEX_UUID}' }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'CODEX_OK:' + stdin.trim().split('\\n')[0] } }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 50, output_tokens: 20 } }) + '\\n');
  process.exit(0);
});
`
  writeFileSync(scriptPath, code, 'utf8')
  chmodSync(scriptPath, 0o755)
  return scriptPath
}

function createMockAgy(dir: string): string {
  const scriptPath = path.join(dir, 'mock-agy-lb')
  const code = `#!/usr/bin/env node
const argv = process.argv.slice(2);
if (argv.includes('--version')) {
  const leaked = process.env.AGY_PROBE_SECRET || 'CLEAN_AGY';
  process.stdout.write('1.5.21-mock ' + leaked + '\\n');
  process.exit(0);
}
const mode = process.env.MOCK_AGY_MODE || 'ok';
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { stdin += c; });
process.stdin.on('end', () => {
  let content = '';
  try {
    const frame = JSON.parse(stdin.trim());
    content = frame && frame.message ? String(frame.message.content || '') : '';
  } catch {
    content = stdin.trim();
  }
  const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');

  if (mode === 'auth-error') {
    emit({ event: 'init', conversation_id: '${AGY_UUID}', init: { cwd: process.cwd() } });
    emit({ event: 'result', result: { conversation_id: '${AGY_UUID}', status: 'ERROR', error: 'UNAUTHENTICATED: login required' } });
    process.exit(0);
  }
  if (mode === 'quota-error') {
    emit({ event: 'init', conversation_id: '${AGY_UUID}', init: { cwd: process.cwd() } });
    emit({ event: 'result', result: { conversation_id: '${AGY_UUID}', status: 'ERROR', error: 'RESOURCE_EXHAUSTED: capacity exceeded (503)' } });
    process.exit(1);
  }
  if (mode === 'hang-first-event') {
    process.stderr.write('booting agy language server...\\n');
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === 'progress') {
    const secret = process.env.AGY_ECHO_SECRET || '';
    emit({ event: 'init', conversation_id: '${AGY_UUID}', init: { cwd: process.cwd() } });
    emit({ event: 'step_update', step_update: { conversation_id: '${AGY_UUID}', step_index: 0, state: 'DONE', step_type: 'user_input' } });
    emit({ event: 'step_update', step_update: { conversation_id: '${AGY_UUID}', step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_info: { name: 'update_steps', parameters: { steps: [{ title: '读取配置 ' + secret, status: 'completed' }, { title: '运行测试', status: 'in_progress' }] } } } });
    emit({ event: 'step_update', step_update: { conversation_id: '${AGY_UUID}', step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_info: { name: 'run_command', parameters: { CommandLine: 'npm test --token=' + secret } } } });
    emit({ event: 'step_update', step_update: { conversation_id: '${AGY_UUID}', step_index: 2, state: 'DONE', step_type: 'tool', tool_info: { name: 'run_command', parameters: { CommandLine: 'npm test --token=' + secret } } } });
    emit({ event: 'step_update', step_update: { conversation_id: '${AGY_UUID}', step_index: 3, state: 'DONE', step_type: 'tool', tool_info: { name: 'edit_file', parameters: { Path: 'src/demo.ts' } } } });
    emit({ event: 'step_update', step_update: { conversation_id: '${AGY_UUID}', step_index: 4, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Part1 ' } });
    emit({ event: 'step_update', step_update: { conversation_id: '${AGY_UUID}', step_index: 4, state: 'DONE', step_type: 'agent_response', text_delta: 'Part2 ' + secret } });
    emit({
      event: 'result',
      result: {
        conversation_id: '${AGY_UUID}',
        status: 'SUCCESS',
        response: 'Part1 Part2 ' + secret,
        usage: { input_tokens: 1000, cache_read_tokens: 400, output_tokens: 80, thinking_tokens: 30, total_tokens: 1080 },
      },
    });
    process.exit(0);
  }
  if (mode === 'structured-ok') {
    const hasSchemaFlag = argv.includes('--json-schema');
    const report = {
      status: 'completed',
      summary: 'AGY 结构化完成 schema=' + String(hasSchemaFlag),
      changed_files: [{ path: 'src/agy-cli.ts', action: 'created', purpose: 'support agy' }],
      commands_run: [{ command: 'npm test', exit_code: 0, result_summary: 'ok' }],
      acceptance_check: [{ requirement: 'passed', status: 'passed', evidence: 'ok' }],
      known_gaps: [],
    };
    emit({ event: 'init', conversation_id: '${AGY_UUID}', init: { cwd: process.cwd() } });
    emit({
      event: 'result',
      result: {
        conversation_id: '${AGY_UUID}',
        status: 'SUCCESS',
        response: JSON.stringify(report),
        structured_output: report,
        usage: { input_tokens: 200, output_tokens: 50 },
      },
    });
    process.exit(0);
  }
  if (mode === 'secret-key-structured') {
    const secret = process.env.AGY_ECHO_SECRET || '';
    emit({ event: 'init', conversation_id: '${AGY_UUID}', init: { cwd: process.cwd() } });
    emit({
      event: 'result',
      result: {
        conversation_id: '${AGY_UUID}',
        status: 'SUCCESS',
        structured_output: { status: 'completed', [secret]: 'bad' },
      },
    });
    process.exit(0);
  }
  if (mode === 'review-structured-ok') {
    const review = {
      verdict: 'approve',
      summary: 'AGY 只读审查通过',
      findings: [],
      missing_tests: [],
      verified_good: ['stream-json 参数完整'],
    };
    emit({ event: 'init', conversation_id: '${AGY_UUID}', init: { cwd: process.cwd() } });
    emit({
      event: 'result',
      result: {
        conversation_id: '${AGY_UUID}',
        status: 'SUCCESS',
        structured_output: review,
      },
    });
    process.exit(0);
  }

  emit({ event: 'init', conversation_id: '${AGY_UUID}', init: { cwd: process.cwd() } });
  emit({ event: 'step_update', step_update: { conversation_id: '${AGY_UUID}', step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'AGY_OK' } });
  emit({
    event: 'result',
    result: {
      conversation_id: '${AGY_UUID}',
      status: 'SUCCESS',
      response: 'AGY_OK\\nARGV=' + JSON.stringify(argv) + '\\nPROMPT=' + content,
      usage: { input_tokens: 100, cache_read_tokens: 20, output_tokens: 40, thinking_tokens: 10 },
    },
  });
  process.exit(0);
});
`
  writeFileSync(scriptPath, code, 'utf8')
  chmodSync(scriptPath, 0o755)
  return scriptPath
}

describe('AGY CLI, load balancing & automatic failover', () => {
  let tmpRoot = ''
  let gitRepoDir = ''
  let mockCodex = ''
  let mockAgy = ''

  before(() => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'dsh-subcon-agy-'))
    gitRepoDir = path.join(tmpRoot, 'repo')
    spawnSync('git', ['init', gitRepoDir], { stdio: 'ignore' })
    mockCodex = createMockCodex(tmpRoot)
    mockAgy = createMockAgy(tmpRoot)
  })

  after(() => {
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('builds verified agy 1.5.21 argv and stream-json stdin without conflicting --mode plan', () => {
    const fullAccess = buildAgyExecArgv({
      agyBase: ['/usr/local/bin/agy'],
      model: 'gemini-4-neon-high',
      effort: 'ultra',
      sandbox: 'danger-full-access',
      outputSchemaPath: '/tmp/schema.json',
    })
    assert.ok(fullAccess.includes('--input-format'))
    assert.ok(fullAccess.includes('--output-format'))
    assert.ok(fullAccess.includes('stream-json'))
    assert.ok(fullAccess.includes('--disable-slash-commands'))
    assert.ok(fullAccess.includes('--dangerously-skip-permissions'))
    assert.ok(!fullAccess.includes('--mode'))
    assert.equal(fullAccess[fullAccess.indexOf('--effort') + 1], 'max')
    assert.equal(fullAccess[fullAccess.indexOf('--model') + 1], 'gemini-4-neon-high')
    assert.equal(fullAccess[fullAccess.indexOf('--json-schema') + 1], '/tmp/schema.json')

    const readOnly = buildAgyExecArgv({
      agyBase: ['/usr/local/bin/agy'],
      sandbox: 'read-only',
    })
    assert.ok(readOnly.includes('--sandbox'))
    assert.equal(readOnly[readOnly.indexOf('--mode') + 1], 'auto')
    assert.ok(!readOnly.includes('plan'))

    const frame = JSON.parse(encodeAgyStreamInput('hello world', ['/tmp/a.png'])) as {
      event: string
      message: { content: string }
    }
    assert.equal(frame.event, 'user')
    assert.match(frame.message.content, /hello world/)
    assert.match(frame.message.content, /\/tmp\/a\.png/)
  })

  it('executes AGY subcontract, streams redacted progress, normalizes usage, and supports structured output + review', async () => {
    const secret = 'sk-agy-secret-9999'
    const progressCfg = resolvePluginConfig({
      codexBin: mockCodex,
      agyBin: mockAgy,
      workMode: 'secondary_only',
      failoverEnabled: false,
      isolatedEnvKeys: ['AGY_SECRET_KEY'],
      env: {
        MOCK_AGY_MODE: 'progress',
        AGY_SECRET_KEY: secret,
        AGY_ECHO_SECRET: secret,
      },
    })
    const updates: RunProgressUpdate[] = []
    const res = await executeSubcontract(
      { task: '检查 AGY 流式进度', cwd: gitRepoDir, onProgress: (u) => updates.push(u) },
      progressCfg,
      { balancer: new SubconLoadBalancer() },
    )
    assert.equal(res.dryRun, undefined)
    assert.equal(res.ok, true)
    assert.equal(res.route.provider, 'agy')
    assert.equal(res.sessionId, AGY_UUID)
    assert.equal(res.commandsTotal, 1)
    assert.deepEqual(res.usage, {
      input_tokens: 1000,
      cached_input_tokens: 400,
      output_tokens: 80,
      reasoning_output_tokens: 30,
    })
    assert.match(res.output, /^Part1 Part2 \[REDACTED\]$/)
    assert.doesNotMatch(JSON.stringify(updates), /sk-agy-secret-9999/)
    assert.ok(updates.some((u) => u.stage === 'running_command' && u.activeCommand?.includes('[REDACTED]')))
    assert.ok(updates.some((u) => u.stage === 'editing' && u.phaseText.includes('src/demo.ts')))
    assert.ok(updates.some((u) => Array.isArray(u.steps) && u.steps.length === 2 && u.steps[0]?.text.includes('[REDACTED]')))

    // 结构化 subcontract + schema 校验
    const structCfg = resolvePluginConfig({
      codexBin: mockCodex,
      agyBin: mockAgy,
      workMode: 'secondary_only',
      failoverEnabled: false,
      env: { MOCK_AGY_MODE: 'structured-ok' },
    })
    const structRes = await executeSubcontract(
      { task: '输出结构化报告', cwd: gitRepoDir, structuredOutput: true },
      structCfg,
      { balancer: new SubconLoadBalancer() },
    )
    assert.equal(structRes.dryRun, undefined)
    assert.equal(structRes.ok, true)
    assert.equal(structRes.structured?.status, 'completed')
    assert.match(String(structRes.structured?.summary ?? ''), /schema=true/)

    // JSON 属性名命中凭据时拒绝发布 structured 且不触发误故障转移
    const keyCfg = resolvePluginConfig({
      codexBin: mockCodex,
      agyBin: mockAgy,
      workMode: 'secondary_only',
      failoverEnabled: true,
      isolatedEnvKeys: ['AGY_SECRET_KEY'],
      env: {
        MOCK_AGY_MODE: 'secret-key-structured',
        AGY_SECRET_KEY: secret,
        AGY_ECHO_SECRET: secret,
      },
    })
    const keyRes = await executeSubcontract(
      { task: '凭据键保护', cwd: gitRepoDir, structuredOutput: true },
      keyCfg,
      { balancer: new SubconLoadBalancer() },
    )
    assert.equal(keyRes.dryRun, undefined)
    assert.equal(keyRes.ok, false)
    assert.equal(keyRes.fallbackRecommended, false)
    assert.equal(keyRes.failover, undefined)

    // AGY 只读结构化审查
    const reviewCfg = resolvePluginConfig({
      codexBin: mockCodex,
      agyBin: mockAgy,
      workMode: 'secondary_only',
      failoverEnabled: false,
      env: { MOCK_AGY_MODE: 'review-structured-ok' },
    })
    const reviewRes = await executeReview(
      { cwd: gitRepoDir, mode: 'uncommitted', structuredOutput: true },
      reviewCfg,
      { balancer: new SubconLoadBalancer() },
    )
    assert.equal(reviewRes.dryRun, undefined)
    assert.equal(reviewRes.ok, true)
    assert.equal(reviewRes.route.provider, 'agy')
    assert.equal(reviewRes.structured?.verdict, 'approve')
  })

  it('load-balances with round_robin and least_busy across Codex and AGY', async () => {
    // 1. round_robin 交替分发 openai -> agy -> openai -> agy
    const rrBalancer = new SubconLoadBalancer()
    const rrCfg = resolvePluginConfig({
      codexBin: mockCodex,
      agyBin: mockAgy,
      workMode: 'load_balance',
      loadBalanceStrategy: 'round_robin',
    })
    const rrProviders: string[] = []
    for (let i = 0; i < 4; i += 1) {
      const res = await executeSubcontract({ task: `rr-${i}`, cwd: gitRepoDir }, rrCfg, { balancer: rrBalancer })
      assert.equal(res.dryRun, undefined)
      assert.equal(res.ok, true)
      rrProviders.push(res.route.provider)
    }
    assert.deepEqual(rrProviders, ['openai', 'agy', 'openai', 'agy'])

    // 2. least_busy：openai 正在执行慢任务时，并发的第 2 个任务立即落到空闲的 agy
    const lbBalancer = new SubconLoadBalancer()
    const lbCfg = resolvePluginConfig({
      codexBin: mockCodex,
      agyBin: mockAgy,
      workMode: 'load_balance',
      loadBalanceStrategy: 'least_busy',
      env: { MOCK_CODEX_MODE: 'slow' },
    })
    const firstHandle = startSubcontractExecution({ task: 'slow-1', cwd: gitRepoDir }, lbCfg, { balancer: lbBalancer })
    assert.equal(firstHandle.route.provider, 'openai')
    const secondRes = await executeSubcontract({ task: 'fast-2', cwd: gitRepoDir }, lbCfg, { balancer: lbBalancer })
    assert.equal(secondRes.dryRun, undefined)
    assert.equal(secondRes.ok, true)
    assert.equal(secondRes.route.provider, 'agy')

    const firstRes = await firstHandle.result
    assert.equal(firstRes.ok, true)
    assert.equal(firstRes.route.provider, 'openai')
    assert.equal(lbBalancer.getSnapshot('openai').inFlight, 0)
    assert.equal(lbBalancer.getSnapshot('agy').inFlight, 0)
  })

  it('automatically fails over Codex -> AGY and AGY -> Codex, updates live route, cools down failed backend, and recovers via half-open probe', async () => {
    // 1. Codex 额度耗尽（且已跑过 1 条命令）-> 自动故障转移到 AGY，带工作区复核提示并进入冷却
    const balancer = new SubconLoadBalancer()
    const cfg = resolvePluginConfig({
      codexBin: mockCodex,
      agyBin: mockAgy,
      workMode: 'load_balance',
      failoverEnabled: true,
      failoverCooldownSec: 120,
      env: { MOCK_CODEX_MODE: 'mid-command-then-quota' },
    })
    const state = new SubconRuntimeState({ baseRawConfig: cfg, settingsFilePath: null })
    const progressRoutes: string[] = []
    let trackedId: string | null = null
    const handle = startSubcontractExecution(
      {
        task: '完成订单幂等改造',
        cwd: gitRepoDir,
        onProgress: (u) => {
          if (u.route) progressRoutes.push(u.route.provider)
          if (trackedId) state.updateRunProgress(trackedId, u)
        },
      },
      cfg,
      { balancer },
    )
    trackedId = state.beginRun({
      channel: 'tool',
      operation: 'subcontract',
      taskPreview: '完成订单幂等改造',
      cwd: gitRepoDir,
      route: handle.route,
      cancel: () => handle.cancel(),
    })
    const res = await handle.result
    state.finishRun(trackedId, res)

    assert.equal(res.ok, true)
    assert.equal(res.route.provider, 'agy')
    assert.deepEqual(res.failover?.attemptedProviders, ['openai', 'agy'])
    assert.equal(res.failover?.failedAttempts.length, 1)
    assert.equal(res.failover?.failedAttempts[0]?.provider, 'openai')
    assert.equal(res.failover?.failedAttempts[0]?.errorType, 'quota_exhausted')
    assert.ok(progressRoutes.includes('agy'))
    assert.match(res.output, /请先检查当前文件与 git 状态/)

    const tracked = state.listRuns().find((r) => r.runId === trackedId)
    assert.equal(tracked?.route?.provider, 'agy')
    assert.deepEqual(tracked?.failover?.attemptedProviders, ['openai', 'agy'])

    // openai 处于至少 300s 冷却期，下一次请求直接命中 agy，不再重试 openai
    const snapOpenai = balancer.getSnapshot('openai')
    assert.ok(snapOpenai.cooldownRemainingSec >= 290)
    assert.equal(snapOpenai.totalFailovers, 1)

    const nextRes = await executeSubcontract({ task: '冷却期后续任务', cwd: gitRepoDir }, cfg, { balancer })
    assert.equal(nextRes.dryRun, undefined)
    assert.equal(nextRes.ok, true)
    assert.equal(nextRes.route.provider, 'agy')
    assert.equal(nextRes.failover, undefined)

    // 2. 反向故障转移：AGY 返回 UNAUTHENTICATED (exitCode=0, status=ERROR) -> 自动切回 Codex
    const revBalancer = new SubconLoadBalancer()
    const revCfg = resolvePluginConfig({
      codexBin: mockCodex,
      agyBin: mockAgy,
      workMode: 'secondary_only',
      failoverEnabled: true,
      env: { MOCK_AGY_MODE: 'auth-error' },
    })
    const revRes = await executeSubcontract({ task: '反向故障转移', cwd: gitRepoDir }, revCfg, { balancer: revBalancer })
    assert.equal(revRes.dryRun, undefined)
    assert.equal(revRes.ok, true)
    assert.equal(revRes.route.provider, 'openai')
    assert.equal(revRes.failover?.failedAttempts[0]?.provider, 'agy')
    assert.equal(revRes.failover?.failedAttempts[0]?.errorType, 'auth_error')

    // 3. 全部后端均在冷却中 -> half-open 试探最早到期后端而不死锁
    const allCoolBalancer = new SubconLoadBalancer()
    const now = Date.now()
    allCoolBalancer.recordFailure('openai', 'quota_exhausted', '429', 120, now) // +300s
    allCoolBalancer.recordFailure('agy', 'timeout', 'timeout', 60, now) // +60s (更早到期)
    const plan = allCoolBalancer.planCandidates({
      config: cfg,
      overrides: { taskType: 'engineering' },
      operation: 'subcontract',
      nowMs: now + 1000,
    })
    assert.deepEqual(plan.candidates, ['agy'])
  })

  it('pins resume to session owner without cross-backend failover, respects explicit provider/cancel/worktree, and reports dual health', async () => {
    const balancer = new SubconLoadBalancer()
    const cfg = resolvePluginConfig({
      codexBin: mockCodex,
      agyBin: mockAgy,
      workMode: 'load_balance',
      failoverEnabled: true,
      isolatedEnvKeys: ['AGY_PROBE_SECRET'],
      env: { AGY_PROBE_SECRET: 'sk-agy-probe-leak' },
    })

    // 1. AGY 执行返回 AGY_UUID -> 后续 resume 不传 provider 自动路由到 AGY 且携带 --conversation
    const first = await executeSubcontract(
      { task: '首轮交由 AGY', cwd: gitRepoDir, provider: 'agy' },
      cfg,
      { balancer },
    )
    assert.equal(first.dryRun, undefined)
    assert.equal(first.ok, true)
    assert.equal(first.sessionId, AGY_UUID)

    const resumed = await executeResume(
      { sessionId: AGY_UUID, feedback: '补充测试边界', cwd: gitRepoDir },
      cfg,
      { balancer },
    )
    assert.equal(resumed.dryRun, undefined)
    assert.equal(resumed.ok, true)
    assert.equal(resumed.route.provider, 'agy')
    assert.match(resumed.output, /"--conversation"/)
    assert.match(resumed.output, new RegExp(AGY_UUID))

    // 2. 显式指定 provider='openai' 时失败不跨后端故障转移
    const explicitFailCfg = resolvePluginConfig({
      codexBin: mockCodex,
      agyBin: mockAgy,
      workMode: 'load_balance',
      failoverEnabled: true,
      env: { MOCK_CODEX_MODE: 'quota' },
    })
    const explicitRes = await executeSubcontract(
      { task: '固定 Codex', cwd: gitRepoDir, provider: 'openai' },
      explicitFailCfg,
      { balancer: new SubconLoadBalancer() },
    )
    assert.equal(explicitRes.dryRun, undefined)
    assert.equal(explicitRes.ok, false)
    assert.equal(explicitRes.route.provider, 'openai')
    assert.equal(explicitRes.failover, undefined)

    // 3. repo_or_trust_error 与用户取消不触发故障转移
    const repoCfg = resolvePluginConfig({
      codexBin: mockCodex,
      agyBin: mockAgy,
      workMode: 'load_balance',
      failoverEnabled: true,
      env: { MOCK_CODEX_MODE: 'repo-error' },
    })
    const repoRes = await executeSubcontract(
      { task: '目录不受信任', cwd: gitRepoDir },
      repoCfg,
      { balancer: new SubconLoadBalancer() },
    )
    assert.equal(repoRes.dryRun, undefined)
    assert.equal(repoRes.ok, false)
    assert.equal(repoRes.errorType, 'repo_or_trust_error')
    assert.equal(repoRes.failover, undefined)

    const cancelCfg = resolvePluginConfig({
      codexBin: mockCodex,
      agyBin: mockAgy,
      workMode: 'load_balance',
      failoverEnabled: true,
      disposeGraceMs: 100,
      env: { MOCK_CODEX_MODE: 'hang' },
    })
    const cancelHandle = startSubcontractExecution(
      { task: '取消不故障转移', cwd: gitRepoDir },
      cancelCfg,
      { balancer: new SubconLoadBalancer() },
    )
    await new Promise((r) => setTimeout(r, 120))
    await cancelHandle.cancel()
    const cancelRes = await cancelHandle.result
    assert.equal(cancelRes.ok, false)
    assert.equal(cancelRes.errorType, 'cancelled')
    assert.equal(cancelRes.failover, undefined)

    // 4. worktree=true 在 load_balance 下自动过滤到 openai，显式指定 agy 报错
    const wtDry = await executeSubcontract(
      { task: 'worktree 任务', cwd: gitRepoDir, worktree: true, useUserConfig: true, persistSession: true, dryRun: true },
      cfg,
      { balancer: new SubconLoadBalancer() },
    )
    assert.equal(wtDry.dryRun, true)
    assert.equal(wtDry.route.provider, 'openai')
    await assert.rejects(
      () => executeSubcontract(
        { task: 'worktree agy', cwd: gitRepoDir, provider: 'agy', worktree: true, useUserConfig: true, persistSession: true, dryRun: true },
        cfg,
        { balancer: new SubconLoadBalancer() },
      ),
      /AGY 后端不支持 --worktree/,
    )

    // 5. 健康体检同时报告 Codex 和 AGY，并隔离敏感凭据 + 携带实时冷却统计
    balancer.recordFailure('openai', 'quota_exhausted', '429', 120)
    const health = checkCodexHealth(cfg, { ...process.env, AGY_PROBE_SECRET: 'sk-agy-probe-leak' }, { balancer })
    assert.equal(health.ok, true)
    assert.equal(health.codexFound, true)
    assert.equal(health.agyFound, true)
    assert.equal(health.agyVersion, '1.5.21-mock')
    assert.doesNotMatch(health.agyVersion ?? '', /sk-agy-probe-leak/)
    const openaiEntry = health.providers.find((p) => p.key === 'openai')
    const agyEntry = health.providers.find((p) => p.key === 'agy')
    assert.equal(openaiEntry?.ready, true)
    assert.ok((openaiEntry?.cooldownRemainingSec ?? 0) > 0)
    assert.equal(agyEntry?.ready, true)
    assert.equal(agyEntry?.totalSuccess, 2)

    // 重置熔断冷却后清零
    balancer.resetHealth()
    const afterReset = checkCodexHealth(cfg, process.env, { balancer })
    assert.equal(afterReset.providers.find((p) => p.key === 'openai')?.cooldownRemainingSec, 0)
  })
})
