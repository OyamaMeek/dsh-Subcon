import { resolvePluginConfig } from './config.ts'
import { checkCodexHealth, executeSubcontract } from './runner.ts'

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2)
  const config = resolvePluginConfig()

  if (!command || command === 'health') {
    const result = checkCodexHealth(config)
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    process.exitCode = result.ok ? 0 : 1
    return
  }

  if (command === 'dry-run') {
    const task = rest.join(' ').trim() || '请检查当前仓库结构并补充缺失的单元测试'
    const result = await executeSubcontract(
      {
        task,
        cwd: process.cwd(),
        acceptanceCriteria: ['所有新增测试通过', '不留 TODO 或占位代码'],
        verificationCommands: ['npm test'],
        dryRun: true,
      },
      config,
    )
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return
  }

  process.stderr.write(
    '用法:\n  node src/cli.ts health\n  node src/cli.ts dry-run "<任务描述>"\n',
  )
  process.exitCode = 2
}

void main()
