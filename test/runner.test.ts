import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { resolvePluginConfig } from '../src/config.ts'
import { JsonlStreamAggregator } from '../src/jsonl.ts'
import type { DshSubconConfig, RunProgressUpdate } from '../src/types.ts'
import {
  checkCodexHealth,
  executeResume,
  executeReview,
  executeSubcontract,
  killProcessTree,
  startResumeExecution,
  startReviewExecution,
  startSubcontractExecution,
} from '../src/runner.ts'

const VALID_UUID = '01a2401d-076a-7501-b835-f3b7d1453716'

/**
 * 构造可控的本地 mock codex 可执行脚本，真实覆盖子进程 spawn、stdin、JSONL、-o、超时、脱敏与进程树终止。
 */
function createMockCodexScript(dir: string): string {
  const scriptPath = path.join(dir, 'mock-codex')
  const code = `#!/usr/bin/env node
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const argv = process.argv.slice(2);
if (argv.includes('--version')) {
  const leaked = process.env.HEALTH_PROBE_SECRET || 'CLEAN_PROBE';
  const echoSecret = process.env.MOCK_VERSION_SECRET || '';
  process.stdout.write('codex-cli 0.173.0-mock env=' + leaked + ' ' + echoSecret + '\\n');
  process.exit(0);
}

const mode = process.env.MOCK_CODEX_MODE || 'ok';
let outputFile = null;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '-o' && argv[i + 1]) {
    outputFile = argv[i + 1];
  }
}

let stdinData = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { stdinData += chunk; });
process.stdin.on('end', () => {
  if (mode === 'hang-first-event') {
    process.stderr.write('WARNING: booting mock codex...\\n');
    // 输出非事件 JSON 对象，不应解除首事件等待
    process.stdout.write(JSON.stringify({ hello: 'not-a-codex-event' }) + '\\n');
    setTimeout(() => {}, 60000);
    return;
  }

  if (mode === 'hang-after-event') {
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${VALID_UUID}' }) + '\\n');
    setTimeout(() => {}, 60000);
    return;
  }

  if (mode === 'progress') {
    const secret = process.env.MOCK_ECHO_SECRET;
    const providerSecret = process.env.MOCK_PROVIDER_KEY;
    const emit = (type, data = {}) => process.stdout.write(JSON.stringify({ type, ...data }) + '\\n');
    const item = (event, type, data = {}) => emit('item.' + event, { item: { type, ...data } });
    emit('thread.started', { thread_id: '${VALID_UUID}' });
    emit('turn.started');
    item('started', 'command_execution', { command: ['test-tool', 'MOCK_SECRET_KEY=' + secret, providerSecret, 'a'.repeat(200)] });
    item('updated', 'local_shell_call', { status: 'in_progress', cmd: 'check state' });
    item('completed', 'shell_command', { args: ['check', 'state'], exit_code: 2 });
    item('completed', 'file_change', { changes: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }] });
    item('completed', 'patch_apply', { path: 'src/c.ts' });
    item('updated', 'apply_patch', { path: 'src/d.ts' });
    item('updated', 'agent_message', { phase: 'commentary', text: 'Progress\\n' + secret + ' ' + providerSecret + ' ' + 'a'.repeat(350) });
    item('updated', 'reasoning', { summary: ['Reviewing', secret] });
    item('started', 'mcp_tool_call', { server: 'repo', tool: 'lookup', arguments: { key: secret } });
    item('completed', 'web_search', { query: 'Node docs' });
    item('completed', 'tool_call', { name: 'inspect' });
    emit('error', { message: 'Retrying ' + secret });
    emit('turn.failed', { error: { message: 'Previous step failed ' + providerSecret } });
    item('completed', 'agent_message', { text: 'progress-done' });
    emit('turn.completed', { usage: { input_tokens: 20, output_tokens: 5 } });
    return;
  }

  if (mode === 'periodic-then-ok') {
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${VALID_UUID}' }) + '\\n');
    let step = 0;
    const iv = setInterval(() => {
      step += 1;
      process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'step ' + step } }) + '\\n');
      if (step >= 3) {
        clearInterval(iv);
        process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'periodic-done' } }) + '\\n');
        process.exit(0);
      }
    }, 180);
    return;
  }

  if (mode === 'continuous-events-forever') {
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${VALID_UUID}' }) + '\\n');
    setInterval(() => {
      process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'tick' } }) + '\\n');
    }, 80);
    return;
  }

  if (mode === 'spawn-descendant-hang') {
    const pidFile = process.env.MOCK_CHILD_PID_FILE;
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' });
    if (pidFile) {
      fs.writeFileSync(pidFile, String(child.pid), 'utf8');
    }
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${VALID_UUID}' }) + '\\n');
    setTimeout(() => {}, 60000);
    return;
  }

  if (mode === 'parent-exit-grandchild-holds-pipe') {
    const pidFile = process.env.MOCK_CHILD_PID_FILE;
    // 孙进程忽略 SIGTERM 且继承父进程 stdout/stderr 管道
    const child = spawn(
      process.execPath,
      ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 10000);"],
      { stdio: ['ignore', 1, 2] },
    );
    if (pidFile) {
      fs.writeFileSync(pidFile, String(child.pid), 'utf8');
    }
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${VALID_UUID}' }) + '\\n');
    process.on('SIGTERM', () => {
      // 主进程收到 SIGTERM 后立即自行退出，留下忽略 SIGTERM 且握住管道的孙进程
      process.exit(0);
    });
    setTimeout(() => {}, 60000);
    return;
  }

  if (mode === 'quota-error') {
    process.stderr.write('HTTP 429 Too Many Requests: weekly usage limit reached\\n');
    process.exit(1);
  }

  if (mode === 'auth-error') {
    process.stderr.write('Error 401 Unauthorized: please run codex login\\n');
    process.exit(1);
  }

  if (mode === 'stderr-chunked-secret') {
    const secret = process.env.MOCK_ECHO_SECRET || '';
    const mid = Math.floor(secret.length / 2);
    const escaped = JSON.stringify({ err: secret });
    process.stderr.write('chunk1:' + secret.slice(0, mid));
    setTimeout(() => {
      process.stderr.write(secret.slice(mid) + '\\njson=' + escaped + '\\n');
      process.exit(1);
    }, 30);
    return;
  }

  if (mode === 'secret-leak') {
    const leakedEnv = process.env.MOCK_SECRET_KEY || 'ABSENT_IN_ENV';
    const echoSecret = process.env.MOCK_ECHO_SECRET || '';
    const payload = JSON.stringify({ envCheck: leakedEnv, note: 'echo ' + echoSecret });
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${VALID_UUID}' }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: payload } }) + '\\n');
    process.stderr.write('debug token=' + echoSecret + '\\n');
    process.exit(0);
  }

  if (mode === 'secret-in-json-key') {
    const echoSecret = process.env.MOCK_ECHO_SECRET || '';
    const obj = { status: 'completed', summary: 'ok', [echoSecret]: 'val' };
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${VALID_UUID}' }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(obj) } }) + '\\n');
    if (outputFile) fs.writeFileSync(outputFile, JSON.stringify(obj), 'utf8');
    process.exit(0);
  }

  if (mode === 'structured-ok') {
    const report = {
      status: 'completed',
      summary: '已完成修改并通过单测',
      changed_files: [{ path: 'src/a.ts', action: 'modified', purpose: 'fix bug' }],
      commands_run: [{ command: 'npm test', exit_code: 0, result_summary: 'all passed' }],
      acceptance_check: [{ requirement: '单测通过', status: 'passed', evidence: 'exit 0' }],
      known_gaps: [],
    };
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${VALID_UUID}' }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(report) } }) + '\\n');
    if (outputFile) fs.writeFileSync(outputFile, JSON.stringify(report), 'utf8');
    process.exit(0);
  }

  if (mode === 'structured-invalid') {
    const invalid = { wrong_field: true };
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${VALID_UUID}' }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(invalid) } }) + '\\n');
    if (outputFile) fs.writeFileSync(outputFile, JSON.stringify(invalid), 'utf8');
    process.exit(0);
  }

  if (mode === 'structured-review-ok') {
    const review = {
      verdict: 'approve',
      summary: '变更干净，无阻塞问题',
      findings: [],
      missing_tests: [],
      verified_good: ['权限隔离正常'],
    };
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${VALID_UUID}' }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(review) } }) + '\\n');
    if (outputFile) fs.writeFileSync(outputFile, JSON.stringify(review), 'utf8');
    process.exit(0);
  }

  if (mode === 'heavy-stream') {
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${VALID_UUID}' }) + '\\n');
    for (let i = 0; i < 600; i += 1) {
      process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'cmd-' + i } }) + '\\n');
    }
    // 发送大量 stderr 与超长无换行 stdout，待 stdout 刷完后正常退出
    process.stderr.write('E'.repeat(90 * 1024));
    process.stdout.write('X'.repeat(300 * 1024));
    process.stdout.write('\\n' + JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'heavy-ok' } }) + '\\n', () => {
      process.exit(0);
    });
    return;
  }

  // 默认正常模式
  process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: '${VALID_UUID}' }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'npm test' } }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', phase: 'commentary', text: '正在检查文件...' } }) + '\\n');
  const finalPayload = 'FINAL_OK\\nARGV=' + JSON.stringify(argv) + '\\nSTDIN=' + stdinData.trim();
  process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', phase: 'final', text: finalPayload } }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 120, output_tokens: 45 } }) + '\\n');
  if (outputFile) {
    fs.writeFileSync(outputFile, finalPayload, 'utf8');
  }
  process.exit(0);
});
`
  writeFileSync(scriptPath, code, 'utf8')
  chmodSync(scriptPath, 0o755)
  return scriptPath
}

describe('runner (real subprocess lifecycle & hardened edge cases)', () => {
  let tmpRoot = ''
  let mockBin = ''
  let gitRepoDir = ''
  let secondDir = ''

  before(() => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'dsh-subcon-test-'))
    mockBin = createMockCodexScript(tmpRoot)
    gitRepoDir = path.join(tmpRoot, 'repo')
    secondDir = path.join(tmpRoot, 'other-dir')
    spawnSync('git', ['init', gitRepoDir], { stdio: 'ignore' })
    spawnSync('git', ['init', secondDir], { stdio: 'ignore' })
  })

  after(() => {
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  const codexOnly = (raw: DshSubconConfig) =>
    resolvePluginConfig({ workMode: 'primary_only', failoverEnabled: false, ...raw })

  it('streams bounded, redacted Codex progress without changing the final report', async () => {
    const secret = 'isolated-fixture-key'
    const providerSecret = 'z!9'
    const cfg = codexOnly({
      codexBin: mockBin,
      isolatedEnvKeys: ['MOCK_SECRET_KEY'],
      providers: {
        alt: { kind: 'custom_responses', envKey: 'MOCK_PROVIDER_KEY', baseUrl: 'https://example.test' },
      },
      env: {
        MOCK_CODEX_MODE: 'progress',
        MOCK_SECRET_KEY: secret,
        MOCK_ECHO_SECRET: secret,
        MOCK_PROVIDER_KEY: providerSecret,
      },
    })
    const updates: RunProgressUpdate[] = []
    const result = await executeSubcontract({
      task: '检查进度', cwd: gitRepoDir, provider: 'alt',
      onProgress(update) {
        updates.push(update)
        if (update.eventCount === 1) throw new Error('listener failed')
      },
    }, cfg)
    assert.equal(result.ok, true)
    assert.equal(result.dryRun, undefined)
    assert.equal(result.output, 'progress-done')
    assert.equal(result.route.provider, 'alt')
    assert.deepEqual(updates.map((update) => update.stage), [
      'thinking', 'thinking', 'running_command', 'running_command', 'thinking',
      'editing', 'editing', 'editing', 'responding', 'thinking', 'tool_call', 'tool_call',
      'tool_call', 'tool_call', 'tool_call', 'responding', 'finishing',
    ])
    assert.equal(updates[0]?.sessionId, VALID_UUID)
    assert.equal(updates[0]?.activity?.kind, 'lifecycle')
    assert.match(updates[2]?.activeCommand ?? '', /^test-tool \[REDACTED\]=\[REDACTED\] \[REDACTED\]/)
    assert.ok((updates[2]?.activeCommand?.length ?? 0) <= 160)
    assert.equal(updates[3]?.activeCommand, 'check state')
    assert.equal(updates[4]?.activeCommand, null)
    assert.match(updates[4]?.activity?.summary ?? '', /退出码 2/)
    assert.match(updates[5]?.activity?.summary ?? '', /src\/a.ts.*src\/b.ts/)
    assert.match(updates[8]?.phaseText ?? '', /^Progress \[REDACTED\]/)
    assert.ok((updates[8]?.latestMessage?.length ?? 0) <= 300)
    assert.ok((updates[8]?.activity?.summary.length ?? 0) <= 160)
    assert.equal(updates[9]?.phaseText, 'Reviewing [REDACTED]')
    assert.match(updates[10]?.activity?.summary ?? '', /lookup/)
    assert.match(updates[11]?.activity?.summary ?? '', /Node docs/)
    assert.equal(updates[13]?.activity?.kind, 'error')
    assert.equal(updates[14]?.activity?.kind, 'error')
    assert.deepEqual(updates.at(-1)?.usage, { input_tokens: 20, output_tokens: 5 })
    assert.equal(updates.at(-1)?.commandsTotal, 1)
    assert.equal(updates.at(-1)?.eventCount, 17)
    assert.doesNotMatch(JSON.stringify(updates), /isolated-fixture-key|z!9|MOCK_SECRET_KEY|MOCK_PROVIDER_KEY/)
  })

  it('cancels live resume and review processes and preserves their dispatch route', { timeout: 10_000 }, async () => {
    const cfg = codexOnly({
      codexBin: mockBin,
      env: { MOCK_CODEX_MODE: 'hang-after-event' },
      disposeGraceMs: 100,
    })
    for (const [operation, start] of [
      ['resume', (onProgress: NonNullable<Parameters<typeof startResumeExecution>[0]['onProgress']>) =>
        startResumeExecution({ sessionId: VALID_UUID, feedback: '继续检查', cwd: gitRepoDir, onProgress }, cfg)],
      ['review', (onProgress: NonNullable<Parameters<typeof startReviewExecution>[0]['onProgress']>) =>
        startReviewExecution({ cwd: gitRepoDir, onProgress }, cfg)],
    ] as const) {
      let resolve!: (update: RunProgressUpdate) => void
      const promise = new Promise<RunProgressUpdate>((done) => { resolve = done })
      const handle = start(resolve)
      try {
        assert.equal(handle.route.provider, 'openai')
        const update = await Promise.race([promise, handle.result.then(() => assert.fail('进程在发出进度前结束'))])
        assert.equal(update.sessionId, VALID_UUID)
      } finally {
        await Promise.all([handle.cancel(), handle.cancel()])
      }
      const result = await handle.result
      assert.equal(result.operation, operation)
      assert.equal(result.errorType, 'cancelled')
      assert.deepEqual(result.route, handle.route)
    }
  })

  it('executes normal subcontract request with isolation flags and parses JSONL', async () => {
    const cfg = codexOnly({ codexBin: mockBin })
    const res = await executeSubcontract(
      {
        task: '修复解析器对空字符串的边界处理',
        cwd: gitRepoDir,
        filesHint: ['src/parser.ts'],
        acceptanceCriteria: ['空字符串返回空数组'],
        verificationCommands: ['npm test'],
      },
      cfg,
    )

    assert.equal(res.dryRun, undefined)
    assert.equal(res.ok, true)
    assert.equal(res.sessionId, VALID_UUID)
    assert.equal(res.commandsTotal, 1)
    assert.deepEqual(res.usage, { input_tokens: 120, output_tokens: 45 })
    assert.match(res.output, /^FINAL_OK/)
    assert.match(res.output, /--ignore-user-config/)
    assert.doesNotMatch(res.output, /--ephemeral/)
    assert.match(res.output, /--dangerously-bypass-approvals-and-sandbox/)
    assert.doesNotMatch(res.output, /正在检查文件/)

    const restricted = await executeSubcontract(
      {
        task: '检查受限沙箱与临时会话参数',
        cwd: gitRepoDir,
        sandbox: 'workspace-write',
        persistSession: false,
      },
      cfg,
    )
    assert.equal(restricted.dryRun, undefined)
    assert.equal(restricted.ok, true)
    assert.match(restricted.output, /--approve-for-me/)
    assert.match(restricted.output, /--ephemeral/)
  })

  it('validates structuredOutput against JSON Schema and rejects missing required fields', async () => {
    const okCfg = codexOnly({
      codexBin: mockBin,
      env: { MOCK_CODEX_MODE: 'structured-ok' },
    })
    const okRes = await executeSubcontract(
      { task: '重构校验逻辑', cwd: gitRepoDir, structuredOutput: true },
      okCfg,
    )
    assert.equal(okRes.dryRun, undefined)
    assert.equal(okRes.ok, true)
    assert.equal(okRes.structured?.status, 'completed')

    const badCfg = codexOnly({
      codexBin: mockBin,
      env: { MOCK_CODEX_MODE: 'structured-invalid' },
    })
    const badRes = await executeSubcontract(
      { task: '重构校验逻辑', cwd: gitRepoDir, structuredOutput: true },
      badCfg,
    )
    assert.equal(badRes.dryRun, undefined)
    assert.equal(badRes.ok, false)
    assert.equal(badRes.errorType, 'execution_error')
    assert.match(badRes.hint ?? '', /Schema 契约|缺少必填字段/)
    assert.equal(badRes.structured, undefined)
  })

  it('rejects incompatible worktree + isolation/ephemeral combinations consistently', async () => {
    const cfg = codexOnly({ codexBin: mockBin })
    await assert.rejects(
      () => executeSubcontract({ task: 'test', cwd: gitRepoDir, worktree: true, dryRun: true }, cfg),
      /worktree=true 与当前隔离\/临时参数冲突/,
    )
    await assert.rejects(
      () =>
        executeSubcontract(
          { task: 'test', cwd: gitRepoDir, worktree: true, useUserConfig: true, persistSession: false, dryRun: true },
          cfg,
        ),
      /worktree=true 与当前隔离\/临时参数冲突/,
    )

    const allowedDry = await executeSubcontract(
      {
        task: 'test',
        cwd: gitRepoDir,
        worktree: true,
        useUserConfig: true,
        persistSession: true,
        dryRun: true,
      },
      cfg,
    )
    assert.equal(allowedDry.dryRun, true)
    assert.ok(allowedDry.argv.includes('--worktree'))
    assert.ok(!allowedDry.argv.includes('--ignore-user-config'))
    assert.ok(!allowedDry.argv.includes('--ephemeral'))
  })

  it('enforces mutually exclusive first-event, idle, and total timeouts and preserves timeout reason on concurrent cancel', async () => {
    // 1. 短 timeoutSec 小于 firstEventTimeoutSec 时，冷启动且只收到非事件 JSON 仍应判为 first_event 而非提前 idle
    const firstCfg = codexOnly({
      codexBin: mockBin,
      env: { MOCK_CODEX_MODE: 'hang-first-event' },
      disposeGraceMs: 100,
    })
    const firstRes = await executeSubcontract(
      {
        task: '测试首事件互斥超时',
        cwd: gitRepoDir,
        firstEventTimeoutSec: 0.4,
        timeoutSec: 0.15,
      },
      firstCfg,
    )
    assert.equal(firstRes.dryRun, undefined)
    assert.equal(firstRes.ok, false)
    assert.equal(firstRes.errorType, 'timeout')
    assert.equal(firstRes.timeoutReason, 'first_event')

    // 2. 持续输出事件超过总时长上限时，触发 total 超时
    const totalCfg = codexOnly({
      codexBin: mockBin,
      env: { MOCK_CODEX_MODE: 'continuous-events-forever' },
      disposeGraceMs: 100,
    })
    const totalHandle = startSubcontractExecution(
      {
        task: '测试总时长上限',
        cwd: gitRepoDir,
        firstEventTimeoutSec: 2,
        timeoutSec: 2,
        maxTotalTimeoutSec: 0.4,
      },
      totalCfg,
    )
    // 等待超时触发后并发调用 cancel，不应将 timeout 改写为 cancelled
    await new Promise((r) => setTimeout(r, 480))
    void totalHandle.cancel()
    const totalRes = await totalHandle.result
    assert.equal(totalRes.ok, false)
    assert.equal(totalRes.errorType, 'timeout')
    assert.equal(totalRes.timeoutReason, 'total')

    // 3. 收到首条有效事件后：持续进展自动续期成功，静默则触发 idle 超时
    const okCfg = codexOnly({
      codexBin: mockBin,
      env: { MOCK_CODEX_MODE: 'periodic-then-ok' },
    })
    const okRes = await executeSubcontract(
      { task: '持续有进展', cwd: gitRepoDir, firstEventTimeoutSec: 1, timeoutSec: 0.45 },
      okCfg,
    )
    assert.equal(okRes.dryRun, undefined)
    assert.equal(okRes.ok, true)
    assert.equal(okRes.output, 'periodic-done')

    const idleCfg = codexOnly({
      codexBin: mockBin,
      env: { MOCK_CODEX_MODE: 'hang-after-event' },
      disposeGraceMs: 100,
    })
    const idleRes = await executeSubcontract(
      { task: '事件后静默', cwd: gitRepoDir, firstEventTimeoutSec: 1, timeoutSec: 0.35 },
      idleCfg,
    )
    assert.equal(idleRes.dryRun, undefined)
    assert.equal(idleRes.ok, false)
    assert.equal(idleRes.errorType, 'timeout')
    assert.equal(idleRes.timeoutReason, 'idle')
  })

  it('reaps POSIX process group even when parent exits on SIGTERM while grandchild ignores SIGTERM and holds stdio', async () => {
    if (process.platform === 'win32') return
    const pidFile = path.join(tmpRoot, 'grandchild.pid')
    const cfg = codexOnly({
      codexBin: mockBin,
      env: {
        MOCK_CODEX_MODE: 'parent-exit-grandchild-holds-pipe',
        MOCK_CHILD_PID_FILE: pidFile,
      },
      disposeGraceMs: 150,
    })
    const handle = startSubcontractExecution(
      { task: '主进程先退出的孤儿管道测试', cwd: gitRepoDir },
      cfg,
    )

    await new Promise((r) => setTimeout(r, 300))
    await handle.cancel()
    const res = await handle.result
    assert.equal(res.ok, false)
    assert.equal(res.errorType, 'cancelled')

    assert.equal(existsSync(pidFile), true)
    const grandPid = Number(readFileSync(pidFile, 'utf8').trim())
    let alive = true
    try {
      process.kill(grandPid, 0)
    } catch {
      alive = false
    }
    assert.equal(alive, false, '忽略 SIGTERM 且持有管道的孙进程应被 SIGKILL 进程组回收')
  })

  it('handles Windows taskkill non-zero status by falling back to child.kill without hanging', async () => {
    const dummy = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' })
    let taskkillCalled = false
    await killProcessTree(dummy, 100, {
      platform: 'win32',
      runTaskkill: () => {
        taskkillCalled = true
        return { status: 1, error: undefined }
      },
    })
    assert.equal(taskkillCalled, true)
    assert.ok(dummy.killed || dummy.exitCode !== null || dummy.signalCode !== null)
  })

  it('redacts cross-chunk & JSON-escaped stderr secrets, blocks JSON-key secrets, and redacts dryRun previews', async () => {
    const secretVal = 'sk-mock-secret-"chunk"-999'

    // 1. 跨 chunk 与 JSON 转义的 stderr 脱敏
    const stderrCfg = codexOnly({
      codexBin: mockBin,
      isolatedEnvKeys: ['MOCK_SECRET_KEY'],
      env: {
        MOCK_CODEX_MODE: 'stderr-chunked-secret',
        MOCK_SECRET_KEY: secretVal,
        MOCK_ECHO_SECRET: secretVal,
      },
    })
    const stderrRes = await executeSubcontract({ task: 'stderr 脱敏', cwd: gitRepoDir }, stderrCfg)
    assert.equal(stderrRes.dryRun, undefined)
    assert.equal(stderrRes.ok, false)
    assert.ok(stderrRes.stderrTail)
    assert.doesNotMatch(stderrRes.stderrTail, /sk-mock-secret/)
    assert.match(stderrRes.stderrTail, /\[REDACTED\]/)

    // 2. JSON 对象键命中凭据时拒绝发布 structured
    const keyCfg = codexOnly({
      codexBin: mockBin,
      isolatedEnvKeys: ['MOCK_SECRET_KEY'],
      env: {
        MOCK_CODEX_MODE: 'secret-in-json-key',
        MOCK_SECRET_KEY: secretVal,
        MOCK_ECHO_SECRET: secretVal,
      },
    })
    const keyRes = await executeSubcontract(
      { task: 'key 脱敏', cwd: gitRepoDir, structuredOutput: true },
      keyCfg,
    )
    assert.equal(keyRes.dryRun, undefined)
    assert.equal(keyRes.ok, false)
    assert.equal(keyRes.structured, undefined)
    assert.match(keyRes.hint ?? '', /属性名命中/)

    // 3. dryRun 预览在 exec / resume / review 三条路径均脱敏
    const drySub = await executeSubcontract(
      { task: `检查 ${secretVal}`, cwd: gitRepoDir, dryRun: true },
      stderrCfg,
    )
    assert.equal(drySub.dryRun, true)
    assert.doesNotMatch(drySub.prompt ?? '', /sk-mock-secret/)

    const dryResume = await executeResume(
      { sessionId: VALID_UUID, feedback: `修复 ${secretVal}`, cwd: gitRepoDir, dryRun: true },
      stderrCfg,
    )
    assert.equal(dryResume.dryRun, true)
    assert.doesNotMatch(dryResume.prompt ?? '', /sk-mock-secret/)

    const dryReview = await executeReview(
      { cwd: gitRepoDir, focus: `检查 ${secretVal}`, dryRun: true },
      stderrCfg,
    )
    assert.equal(dryReview.dryRun, true)
    assert.doesNotMatch(dryReview.argv.join(' '), /sk-mock-secret/)
  })

  it('bounds memory on heavy JSONL, large stderr, and huge unterminated stdout lines', async () => {
    const cfg = codexOnly({
      codexBin: mockBin,
      env: { MOCK_CODEX_MODE: 'heavy-stream' },
    })
    const res = await executeSubcontract({ task: '大数据流测试', cwd: gitRepoDir }, cfg)
    assert.equal(res.dryRun, undefined)
    assert.equal(res.ok, true)
    assert.equal(res.commandsTotal, 600)
    assert.equal(res.output, 'heavy-ok')
  })

  it('validates resume UUID, passes explicit -C <cwd>, supports structured review via read-only exec, and isolates health probe env', async () => {
    const cfg = codexOnly({ codexBin: mockBin })

    // 1. 非 UUID sessionId 被拦截
    await assert.rejects(
      () => executeResume({ sessionId: 'not-a-uuid', feedback: 'fix', cwd: gitRepoDir }, cfg),
      /标准 UUID 格式/,
    )

    // 2. 合法 UUID 在不同目录续跑时携带显式 -C <secondDir>
    const resumeRes = await executeResume(
      { sessionId: VALID_UUID, feedback: '补一个空值判断', cwd: secondDir },
      cfg,
    )
    assert.equal(resumeRes.dryRun, undefined)
    assert.equal(resumeRes.ok, true)
    assert.match(resumeRes.output, new RegExp(secondDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.match(resumeRes.output, /"-C"/)
    assert.match(resumeRes.output, /"resume"/)

    // 3. 结构化审查走只读 exec + --output-schema 并通过 schema 校验
    const structReviewCfg = codexOnly({
      codexBin: mockBin,
      env: { MOCK_CODEX_MODE: 'structured-review-ok' },
    })
    const structDry = await executeReview(
      { cwd: gitRepoDir, mode: 'uncommitted', structuredOutput: true, dryRun: true },
      structReviewCfg,
    )
    assert.equal(structDry.dryRun, true)
    assert.ok(structDry.argv.includes('--output-schema'))
    assert.ok(!structDry.argv.includes('review'))
    assert.equal(structDry.sandbox, 'read-only')

    const structReviewRes = await executeReview(
      { cwd: gitRepoDir, mode: 'uncommitted', structuredOutput: true },
      structReviewCfg,
    )
    assert.equal(structReviewRes.dryRun, undefined)
    assert.equal(structReviewRes.ok, true)
    assert.equal(structReviewRes.structured?.verdict, 'approve')

    // 4. health 探测隔离宿主凭据并对输出脱敏
    const probeSecret = 'sk-probe-secret-7777'
    const healthCfg = codexOnly({
      codexBin: mockBin,
      isolatedEnvKeys: ['HEALTH_PROBE_SECRET'],
      env: {
        HEALTH_PROBE_SECRET: probeSecret,
        MOCK_VERSION_SECRET: probeSecret,
      },
    })
    const health = checkCodexHealth(healthCfg, {
      ...process.env,
      HEALTH_PROBE_SECRET: probeSecret,
    })
    assert.equal(health.ok, true)
    assert.match(health.codexVersion ?? '', /CLEAN_PROBE/)
    assert.doesNotMatch(health.codexVersion ?? '', /sk-probe-secret/)
    assert.doesNotMatch(health.hint, /sk-probe-secret/)
  })

  it('classifies quota and auth errors with fallbackRecommended=true', async () => {
    const quotaCfg = codexOnly({
      codexBin: mockBin,
      env: { MOCK_CODEX_MODE: 'quota-error' },
    })
    const quotaRes = await executeSubcontract({ task: 'test', cwd: gitRepoDir }, quotaCfg)
    assert.equal(quotaRes.dryRun, undefined)
    assert.equal(quotaRes.ok, false)
    assert.equal(quotaRes.errorType, 'quota_exhausted')
    assert.equal(quotaRes.fallbackRecommended, true)

    const authCfg = codexOnly({
      codexBin: mockBin,
      env: { MOCK_CODEX_MODE: 'auth-error' },
    })
    const authRes = await executeSubcontract({ task: 'test', cwd: gitRepoDir }, authCfg)
    assert.equal(authRes.dryRun, undefined)
    assert.equal(authRes.ok, false)
    assert.equal(authRes.errorType, 'auth_error')
    assert.equal(authRes.fallbackRecommended, true)
  })

  it('parses Codex todo_list and plan updates into bounded, redacted progress steps', () => {
    const agg = new JsonlStreamAggregator(['super-secret-token'])
    const todoUpdate = agg.ingest({
      type: 'item.updated',
      item: {
        type: 'todo_list',
        items: [
          { text: '查看现有代码与 super-secret-token 配置', completed: true },
          { text: '编写核心实现', completed: true },
          { text: '编译运行示例代码并核对', completed: false },
          { text: '整理最终报告', completed: false },
        ],
      },
    })
    assert.deepEqual(todoUpdate.steps, [
      { text: '查看现有代码与 [REDACTED] 配置', status: 'completed' },
      { text: '编写核心实现', status: 'completed' },
      { text: '编译运行示例代码并核对', status: 'in_progress' },
      { text: '整理最终报告', status: 'pending' },
    ])
    assert.equal(todoUpdate.phaseText, '编译运行示例代码并核对')

    const boundedPlan = agg.ingest({
      type: 'plan.updated',
      plan: Array.from({ length: 25 }, (_, i) => ({
        step: `步骤 ${i + 1}`,
        status: i === 0 ? 'done' : i === 1 ? 'in_progress' : 'pending',
      })),
    })
    assert.equal(boundedPlan.steps?.length, 20)
    assert.deepEqual(boundedPlan.steps?.slice(0, 3), [
      { text: '步骤 1', status: 'completed' },
      { text: '步骤 2', status: 'in_progress' },
      { text: '步骤 3', status: 'pending' },
    ])
  })
})
