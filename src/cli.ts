import { resolvePluginConfig } from './config.ts'
import { discoverModels } from './models.ts'
import { checkCodexHealth, executeSubcontract } from './runner.ts'

function printUsage(): void {
  process.stderr.write(
    '用法:\n  node src/cli.ts health\n  node src/cli.ts models [--provider openai|agy|all] [--refresh] [--include-hidden]\n  node src/cli.ts dry-run [--provider openai|agy|auto] "<任务描述>"\n',
  )
  process.exitCode = 2
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2)
  const config = resolvePluginConfig()

  if (!command || command === 'health') {
    const result = checkCodexHealth(config)
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    process.exitCode = result.ok ? 0 : 1
    return
  }

  if (command === 'models') {
    let provider: string | undefined
    let refresh = false
    let includeHidden = false
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]
      if (arg === '--provider') {
        const value = rest[i + 1]?.trim()
        if (!value || value.startsWith('-') || (value !== 'all' && !Object.hasOwn(config.providers, value))) {
          printUsage()
          return
        }
        provider = value
        i += 1
      } else if (arg === '--refresh') {
        refresh = true
      } else if (arg === '--include-hidden') {
        includeHidden = true
      } else {
        printUsage()
        return
      }
    }
    const controller = new AbortController()
    let signalExitCode: number | undefined
    const interrupt = (code: number) => {
      signalExitCode ??= code
      controller.abort()
    }
    const onInterrupt = () => interrupt(130)
    const onTerminate = () => interrupt(143)
    process.on('SIGINT', onInterrupt)
    process.on('SIGTERM', onTerminate)
    try {
      const result = await discoverModels(config, process.env, {
        provider,
        refresh,
        includeHidden,
        signal: controller.signal,
      })
      if (!controller.signal.aborted) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
        process.exitCode = result.ok ? 0 : 1
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
        process.exitCode = 1
      }
    } finally {
      process.removeListener('SIGINT', onInterrupt)
      process.removeListener('SIGTERM', onTerminate)
      if (signalExitCode !== undefined) process.exitCode = signalExitCode
    }
    return
  }

  if (command === 'dry-run') {
    let provider: string | undefined
    const taskParts: string[] = []
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === '--provider' && rest[i + 1]) {
        provider = rest[i + 1]
        i += 1
      } else {
        taskParts.push(rest[i]!)
      }
    }
    const task = taskParts.join(' ').trim() || '请检查当前仓库结构并补充缺失的单元测试'
    const result = await executeSubcontract(
      {
        task,
        cwd: process.cwd(),
        provider,
        acceptanceCriteria: ['所有新增测试通过', '不留 TODO 或占位代码'],
        verificationCommands: ['npm test'],
        dryRun: true,
      },
      config,
    )
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return
  }

  printUsage()
}

void main()
