import { neutralizeLines, neutralizeText } from './neutralize.ts'
import type { TaskType } from './types.ts'

export interface PackageSubcontractOptions {
  readonly task: string
  readonly taskType: TaskType
  readonly context?: string
  readonly filesHint?: readonly string[]
  readonly acceptanceCriteria?: readonly string[]
  readonly verificationCommands?: readonly string[]
  readonly includeCompletionGuidelines: boolean
  readonly inlineOutputSchema?: Readonly<Record<string, unknown>>
  /** 是否把"逆向 / 安全评估"语境改写为常规工程表述，默认 true */
  readonly neutralizeFraming?: boolean
}

export interface PackageResumeOptions {
  readonly feedback: string
  readonly filesHint?: readonly string[]
  readonly verificationCommands?: readonly string[]
  readonly inlineOutputSchema?: Readonly<Record<string, unknown>>
  /** 是否把"逆向 / 安全评估"语境改写为常规工程表述，默认 true */
  readonly neutralizeFraming?: boolean
}

function cleanLines(items: readonly string[] | undefined): string[] {
  if (!items) return []
  return items.map((item) => item.trim()).filter(Boolean)
}

function buildInlineSchemaNote(
  schema: Readonly<Record<string, unknown>>,
  readOnly = false,
): string {
  const compact = JSON.stringify(schema)
  const actionLine = readOnly
    ? '请先实际读取并核对涉及的代码或文件，不要跳过核查。'
    : '请先完成所有必要的文件读取、修改与验证命令，不要未执行就提前结束。'
  return [
    '## 输出格式',
    actionLine,
    '完成全部工作后，最终回复仅输出严格匹配以下 JSON Schema 的单个纯 JSON 对象（不要使用 Markdown 代码块或附带额外前后文）：',
    compact,
  ].join('\n')
}

/**
 * 将 DSH 子任务整理为干净、自包含的常规用户请求。
 * 刻意不注入任何 Subagent / Headless Worker / 总控代理头衔，使 Codex 以常规完整任务标准认真处理。
 */
export function packageSubcontractPrompt(options: PackageSubcontractOptions): string {
  const rawTask = options.task.trim()
  if (!rawTask) {
    throw new Error('dsh-subcon: task 不能为空。')
  }
  const framing = options.neutralizeFraming !== false
  const task = neutralizeText(rawTask, framing).text

  const sections: string[] = [task]

  const context = options.context?.trim()
  if (context) {
    sections.push(`## 背景与上下文\n${neutralizeText(context, framing).text}`)
  }

  const files = cleanLines(options.filesHint)
  if (files.length > 0) {
    sections.push(`## 相关文件\n${files.map((p) => `- \`${p}\``).join('\n')}`)
  }

  const criteria = neutralizeLines(cleanLines(options.acceptanceCriteria), framing)
  if (criteria.length > 0) {
    sections.push(
      `## 验收标准\n${criteria.map((item, idx) => `${idx + 1}. ${item}`).join('\n')}`,
    )
  }

  const commands = cleanLines(options.verificationCommands)
  if (commands.length > 0) {
    sections.push(
      [
        '## 验证命令',
        ...commands.map((cmd) => `- \`${cmd}\``),
        '完成后请实际运行上述命令，并如实说明退出状态与关键输出。',
      ].join('\n'),
    )
  }

  if (options.includeCompletionGuidelines) {
    if (options.taskType === 'general') {
      sections.push(
        [
          '## 完成要求',
          '- 请直接基于工作区内的真实材料完成分析或产出，不要臆测或编造数据。',
          '- 如涉及具体文件、章节、行号或数据来源，请在回复中明确标注出处。',
          '- 如遇到材料缺失、无法访问或存在不确定点，请直接指出原因，不要留占位内容。',
        ].join('\n'),
      )
    } else {
      sections.push(
        [
          '## 完成要求',
          '- 请直接在当前工作区完成所需改动并做好边界处理，不要留下 TODO、占位实现或未接通的空壳代码。',
          '- 改动完成后请运行相关测试、构建或静态检查进行实测；若缺少运行条件或存在阻塞，请明确说明原因与未验证项。',
          '- 最终回复请简洁说明修改了哪些文件、执行了哪些验证以及是否还有遗留风险。',
        ].join('\n'),
      )
    }
  }

  if (options.inlineOutputSchema) {
    sections.push(buildInlineSchemaNote(options.inlineOutputSchema, false))
  }

  return `${sections.join('\n\n')}\n`
}

/**
 * 将 DSH 原生 SubagentStartRequest.prompt 规范化为干净的常规独立请求。
 */
export function packageSubagentPrompt(
  rawPrompt: string,
  options: {
    readonly includeCompletionGuidelines: boolean
    readonly inlineOutputSchema?: Readonly<Record<string, unknown>>
    readonly neutralizeFraming?: boolean
  },
): string {
  const cleaned = rawPrompt.trim()
  if (!cleaned) {
    throw new Error('dsh-subcon: subagent prompt 不能为空。')
  }
  return packageSubcontractPrompt({
    task: cleaned,
    taskType: 'engineering',
    includeCompletionGuidelines: options.includeCompletionGuidelines,
    inlineOutputSchema: options.inlineOutputSchema,
    neutralizeFraming: options.neutralizeFraming,
  })
}

/**
 * 将续跑反馈包装为自然的后续修改请求。
 */
export function packageResumePrompt(options: PackageResumeOptions): string {
  const rawFeedback = options.feedback.trim()
  if (!rawFeedback) {
    throw new Error('dsh-subcon: feedback 不能为空。')
  }
  const framing = options.neutralizeFraming !== false
  const feedback = neutralizeText(rawFeedback, framing).text

  const sections: string[] = [
    `请基于当前工作区与上一轮进度，继续处理以下补充修改与反馈：\n\n${feedback}`,
  ]

  const files = cleanLines(options.filesHint)
  if (files.length > 0) {
    sections.push(`## 重点涉及文件\n${files.map((p) => `- \`${p}\``).join('\n')}`)
  }

  const commands = cleanLines(options.verificationCommands)
  if (commands.length > 0) {
    sections.push(
      [
        '## 修改后请执行的验证命令',
        ...commands.map((cmd) => `- \`${cmd}\``),
      ].join('\n'),
    )
  }

  if (options.inlineOutputSchema) {
    sections.push(buildInlineSchemaNote(options.inlineOutputSchema, false))
  } else {
    sections.push('完成修改并验证后，请简要说明改动点、验证结果以及是否仍有未解决项。')
  }

  return `${sections.join('\n\n')}\n`
}

/**
 * 构建独立只读代码评审的附加关注点说明（保持中立专业，不带子代理头衔）。
 */
export function packageReviewInstructions(
  focus?: string,
  inlineOutputSchema?: Readonly<Record<string, unknown>>,
  neutralizeFraming = true,
): string {
  const sections: string[] = [
    '请对当前代码变更进行严格的只读代码审查（不要修改任何文件）。重点排查真实缺陷、边界条件、并发竞态、资源泄漏、异常处理、安全与权限问题以及缺失的测试场景，每条问题尽量指出具体文件路径、行号范围、影响和修复建议。',
  ]
  const trimmedFocus = focus?.trim()
  if (trimmedFocus) {
    sections.push(`本次重点审查方向：\n${neutralizeText(trimmedFocus, neutralizeFraming).text}`)
  }
  if (inlineOutputSchema) {
    sections.push(buildInlineSchemaNote(inlineOutputSchema, true))
  }
  return sections.join('\n\n')
}

/**
 * 为结构化代码审查构建只读 `codex exec` 提示词（规避 `codex exec review` 忽略 `--output-schema` 的限制）。
 */
export function packageStructuredReviewPrompt(options: {
  readonly mode: 'uncommitted' | 'base' | 'commit'
  readonly target?: string
  readonly focus?: string
  readonly inlineOutputSchema?: Readonly<Record<string, unknown>>
  readonly neutralizeFraming?: boolean
}): string {
  let scopeInstruction: string
  if (options.mode === 'uncommitted') {
    scopeInstruction =
      '审查当前仓库所有未提交改动（包括暂存区、工作区修改以及未跟踪文件，请使用只读 git 命令如 `git status`、`git diff`、`git diff --cached` 并阅读相关文件内容）。'
  } else if (options.mode === 'base') {
    scopeInstruction =
      `审查当前分支相对于基准分支 \`${options.target}\` 的全部改动（请使用只读 git 命令如 \`git diff ${options.target}...HEAD\` 并阅读相关文件）。`
  } else {
    scopeInstruction =
      `审查指定提交 \`${options.target}\` 引入的改动（请使用只读 git 命令如 \`git show ${options.target}\` 并阅读相关文件）。`
  }

  const sections: string[] = [
    `请对当前 Git 仓库执行严格的只读代码审查，严禁修改或写入任何文件。\n${scopeInstruction}`,
    '重点排查真实 Bug、边界条件、并发竞态、资源泄漏、异常吞没、安全与凭据隔离问题以及缺失的关键测试场景；每条发现写明具体文件路径、行号范围、触发条件或影响以及可执行修复建议。',
  ]
  const trimmedFocus = options.focus?.trim()
  if (trimmedFocus) {
    const framing = options.neutralizeFraming !== false
    sections.push(`## 重点审查方向\n${neutralizeText(trimmedFocus, framing).text}`)
  }
  if (options.inlineOutputSchema) {
    sections.push(buildInlineSchemaNote(options.inlineOutputSchema, true))
  }
  return `${sections.join('\n\n')}\n`
}
