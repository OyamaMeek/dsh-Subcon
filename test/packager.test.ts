import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  packageResumePrompt,
  packageReviewInstructions,
  packageSubagentPrompt,
  packageSubcontractPrompt,
} from '../src/packager.ts'

describe('packager (normal user-request wrapper)', () => {
  it('packages engineering subtasks as clean normal requests without subagent/worker headers', () => {
    const prompt = packageSubcontractPrompt({
      task: '为订单模块补充取消订单接口并补齐单测',
      taskType: 'engineering',
      context: '状态机允许从 pending 和 paid_unshipped 流转到 cancelled',
      filesHint: ['src/orders/service.ts', 'test/orders.test.ts'],
      acceptanceCriteria: ['重复取消返回幂等结果', '单测覆盖非法状态流转'],
      verificationCommands: ['npm test'],
      includeCompletionGuidelines: true,
    })

    assert.match(prompt, /为订单模块补充取消订单接口并补齐单测/)
    assert.match(prompt, /## 背景与上下文/)
    assert.match(prompt, /- `src\/orders\/service\.ts`/)
    assert.match(prompt, /1\. 重复取消返回幂等结果/)
    assert.match(prompt, /- `npm test`/)
    assert.match(prompt, /## 完成要求/)

    // 确认不包含子代理/无头 Worker/总控身份包装
    assert.doesNotMatch(prompt, /headless/i)
    assert.doesNotMatch(prompt, /subagent/i)
    assert.doesNotMatch(prompt, /antigravity/i)
    assert.doesNotMatch(prompt, /总控/)
    assert.doesNotMatch(prompt, /Task Spec/i)
  })

  it('packages general tasks and optional inline JSON schema cleanly', () => {
    const prompt = packageSubcontractPrompt({
      task: '整理本目录的架构设计文档并标注关键来源',
      taskType: 'general',
      includeCompletionGuidelines: true,
      inlineOutputSchema: {
        type: 'object',
        required: ['summary'],
        properties: { summary: { type: 'string' } },
      },
    })

    assert.match(prompt, /明确标注出处/)
    assert.match(prompt, /## 输出格式/)
    assert.match(prompt, /"required":\["summary"\]/)
  })

  it('normalizes DSH subagent prompts and resume prompts cleanly', () => {
    const subPrompt = packageSubagentPrompt('  修复分页查询越界 bug  ', {
      includeCompletionGuidelines: false,
    })
    assert.equal(subPrompt, '修复分页查询越界 bug\n')

    const resumePrompt = packageResumePrompt({
      feedback: '空列表场景下返回的 total 应为 0',
      filesHint: ['src/pagination.ts'],
      verificationCommands: ['node --test'],
    })
    assert.match(resumePrompt, /基于当前工作区与上一轮进度/)
    assert.match(resumePrompt, /空列表场景下返回的 total 应为 0/)
    assert.match(resumePrompt, /- `src\/pagination\.ts`/)
    assert.doesNotMatch(resumePrompt, /总控/)
  })

  it('builds neutral read-only review instructions', () => {
    const instr = packageReviewInstructions('重点检查资源清理与并发竞态')
    assert.match(instr, /只读代码审查/)
    assert.match(instr, /重点检查资源清理与并发竞态/)
    assert.doesNotMatch(instr, /总控|subagent|headless/i)
  })

  it('neutralizes RE/security framing but keeps paths and commands intact', () => {
    const prompt = packageSubcontractPrompt({
      task: '逆向这个 Mach-O 样本，用 REA 定位校验函数后写一个 exploit 验证',
      taskType: 'engineering',
      context: 'Ghidra 里看到 target machine 上的脱壳逻辑',
      filesHint: ['src/reverse/engine.ts', 'tools/crack-helper.sh'],
      acceptanceCriteria: ['用 exploit 覆盖 payload 分支'],
      verificationCommands: ['node --test test/reverse.test.ts'],
      includeCompletionGuidelines: true,
    })

    assert.ok(!prompt.includes('逆向'))
    assert.ok(!prompt.includes('REA'))
    assert.ok(!prompt.includes('Ghidra'))
    assert.ok(!/exploit|payload|target machine|脱壳/i.test(prompt))
    assert.match(prompt, /结构还原/)
    assert.match(prompt, /static analysis toolset/)

    // 真实路径与命令必须原样保留
    assert.ok(prompt.includes('- `src/reverse/engine.ts`'))
    assert.ok(prompt.includes('- `tools/crack-helper.sh`'))
    assert.ok(prompt.includes('- `node --test test/reverse.test.ts`'))
  })

  it('can disable neutralization when explicitly requested', () => {
    const prompt = packageSubcontractPrompt({
      task: '逆向这个二进制',
      taskType: 'engineering',
      includeCompletionGuidelines: false,
      neutralizeFraming: false,
    })

    assert.match(prompt, /逆向这个二进制/)
  })

  it('rejects empty task or feedback', () => {
    assert.throws(
      () => packageSubcontractPrompt({ task: '   ', taskType: 'engineering', includeCompletionGuidelines: true }),
      /task 不能为空/,
    )
    assert.throws(() => packageResumePrompt({ feedback: '   ' }), /feedback 不能为空/)
  })
})
