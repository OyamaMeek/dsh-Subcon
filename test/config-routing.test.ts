import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  buildIsolatedProbeEnv,
  buildSubprocessEnv,
  resolveCodexCommand,
  resolveWindowsCmdShim,
} from '../src/codex-cli.ts'
import { resolveDispatchRoute, resolvePluginConfig } from '../src/config.ts'
import { Config } from '../src/index.ts'
import {
  collectSecrets,
  getExcludedEnvKeys,
  redactRawText,
  redactValue,
  redactValueInspect,
} from '../src/redaction.ts'

describe('config & dual-slot extensible routing', () => {
  it('resolves clean dual-backend load-balance + failover defaults out of the box', () => {
    const cfg = resolvePluginConfig()
    assert.equal(cfg.providerName, 'codex-subcon')
    assert.equal(cfg.workMode, 'load_balance')
    assert.equal(cfg.loadBalanceStrategy, 'least_busy')
    assert.deepEqual(cfg.loadBalanceProviders, ['openai', 'agy'])
    assert.equal(cfg.failoverEnabled, true)
    assert.equal(cfg.failoverCooldownSec, 120)
    assert.equal(cfg.isolationMode, true)
    assert.equal(cfg.defaultEphemeral, false)
    assert.equal(cfg.defaultStructuredOutput, false)
    assert.equal(cfg.defaultSandbox, 'danger-full-access')
    assert.equal(cfg.defaultReviewSandbox, 'read-only')
    assert.equal(cfg.defaultWebSearch, 'live')
    assert.equal(cfg.defaultNetworkAccess, true)
    assert.equal(cfg.includeCompletionGuidelines, true)
    assert.equal(cfg.neutralizeFraming, true)
    assert.equal(cfg.firstEventTimeoutSec, 150)
    assert.equal(cfg.idleTimeoutSec, 900)
    assert.equal(cfg.maxTotalTimeoutSec, 0)
    assert.equal(cfg.providers.openai?.defaultModel, undefined)
    assert.equal(cfg.providers.openai?.defaultSeniorEffort, 'high')
    assert.equal(cfg.providers.openai?.defaultJuniorEffort, 'medium')
    assert.equal(cfg.providers.agy?.kind, 'builtin_agy')
    assert.equal(cfg.providers.agy?.defaultSeniorEffort, 'high')
    assert.equal(cfg.providers.agy?.defaultJuniorEffort, 'medium')
    assert.equal(cfg.slots.primary, 'openai')
    assert.equal(cfg.slots.secondary, 'agy')

    const route = resolveDispatchRoute({ taskType: 'engineering' }, cfg)
    assert.equal(route.slot, 'primary')
    assert.equal(route.providerKey, 'openai')
    assert.equal(route.model, undefined)
    assert.equal(route.effort, 'medium')

    const agyRoute = resolveDispatchRoute({ provider: 'agy', effort: 'ultra' }, cfg)
    assert.equal(agyRoute.slot, 'secondary')
    assert.equal(agyRoute.providerKey, 'agy')
    assert.equal(agyRoute.effort, 'max')

    const withAgyModel = resolvePluginConfig({ agyModel: 'gemini-4-neon-high' })
    assert.equal(withAgyModel.providers.agy?.defaultModel, 'gemini-4-neon-high')
  })

  it('exposes Cordis 4.x Standard Schema v1 Config contract', () => {
    assert.equal(Config['~standard'].version, 1)
    const okUndefined = Config['~standard'].validate(undefined)
    assert.equal(okUndefined.issues, undefined)
    assert.equal(okUndefined.value?.providerName, 'codex-subcon')

    const okObj = Config['~standard'].validate({ providerName: 'custom-codex', idleTimeoutSec: 300 })
    assert.equal(okObj.issues, undefined)
    assert.equal(okObj.value?.providerName, 'custom-codex')

    const badType = Config['~standard'].validate('not-an-object')
    assert.ok(badType.issues && badType.issues.length > 0)

    const badField = Config['~standard'].validate({ workMode: 'hybrid', slots: { primary: 'openai', secondary: '' } })
    assert.ok(badField.issues && badField.issues[0]?.message.includes('slots.secondary'))
  })

  it('supports hybrid dual-slot routing and effort mapping for custom Responses providers', () => {
    const cfg = resolvePluginConfig({
      workMode: 'hybrid',
      hybridStrategy: 'balanced',
      slots: { primary: 'openai', secondary: 'zai' },
      model: 'gpt-5.3-codex',
      seniorEffort: 'ultra',
      providers: {
        zai: {
          kind: 'custom_responses',
          providerId: 'ZAI',
          baseUrl: 'https://open.bigmodel.cn/api/v1',
          envKey: 'ZHIPU_CODING_API_KEY',
          defaultSeniorModel: 'glm-5.4',
          defaultJuniorModel: 'glm-5.3-flash',
          defaultJuniorEffort: 'high',
          supportedEfforts: ['low', 'high', 'max'],
          effortMap: { medium: 'high', xhigh: 'max', ultra: 'max' },
          supportsOutputSchema: false,
          supportsWebSearch: false,
        },
      },
    })

    const juniorRoute = resolveDispatchRoute({ tier: 'junior' }, cfg)
    assert.equal(juniorRoute.slot, 'secondary')
    assert.equal(juniorRoute.providerKey, 'zai')
    assert.equal(juniorRoute.model, 'glm-5.3-flash')
    assert.equal(juniorRoute.effort, 'high')

    const seniorRoute = resolveDispatchRoute({ tier: 'senior' }, cfg)
    assert.equal(seniorRoute.slot, 'primary')
    assert.equal(seniorRoute.providerKey, 'openai')
    assert.equal(seniorRoute.model, 'gpt-5.3-codex')
    assert.equal(seniorRoute.effort, 'ultra')

    const explicitSecondary = resolveDispatchRoute({ model: 'glm-5.4', effort: 'ultra' }, cfg)
    assert.equal(explicitSecondary.providerKey, 'zai')
    assert.equal(explicitSecondary.effort, 'max')

    const qualityCfg = resolvePluginConfig({
      workMode: 'hybrid',
      hybridStrategy: 'quality_first',
      slots: { primary: 'openai', secondary: 'zai' },
      providers: {
        zai: {
          kind: 'custom_responses',
          providerId: 'ZAI',
          baseUrl: 'https://open.bigmodel.cn/api/v1',
          envKey: 'ZHIPU_CODING_API_KEY',
        },
      },
    })
    assert.equal(resolveDispatchRoute({ taskType: 'engineering' }, qualityCfg).slot, 'primary')
    assert.equal(resolveDispatchRoute({ tier: 'junior' }, qualityCfg).slot, 'secondary')
  })

  it('rejects invalid configuration early', () => {
    assert.throws(() => resolvePluginConfig({ workMode: 'hybrid', slots: { primary: 'openai', secondary: '' } }), /slots\.secondary/)
    assert.throws(() => resolvePluginConfig({ loadBalanceStrategy: 'random' as any }), /loadBalanceStrategy/)
    assert.throws(() => resolvePluginConfig({ failoverCooldownSec: -5 }), /failoverCooldownSec/)
    assert.throws(() => resolvePluginConfig({ loadBalanceProviders: ['unknown'] }), /loadBalanceProviders/)
    assert.throws(() => resolvePluginConfig({ firstEventTimeoutSec: -1 }), /非负数值/)
    assert.throws(() => resolvePluginConfig({ toolPrefix: '123-bad' }), /toolPrefix/)
    assert.throws(
      () => resolvePluginConfig({ providers: { bad: { kind: 'custom_responses' } } }),
      /baseUrl/,
    )
  })
})

describe('secret isolation, redaction & Windows compatibility', () => {
  it('collects excluded keys and redacts plain, nested, JSON-escaped, and object-key secrets', () => {
    const cfg = resolvePluginConfig({
      isolatedEnvKeys: ['MY_SECRET_TOKEN'],
      env: { MY_SECRET_TOKEN: 'tok_super_secret_98765' },
      providers: {
        zai: {
          kind: 'custom_responses',
          providerId: 'ZAI',
          baseUrl: 'https://example.test/v1',
          envKey: 'ZHIPU_CODING_API_KEY',
        },
      },
    })

    const keys = getExcludedEnvKeys(cfg)
    assert.deepEqual(keys, ['MY_SECRET_TOKEN', 'ZHIPU_CODING_API_KEY'])

    const secrets = collectSecrets(cfg, { ZHIPU_CODING_API_KEY: 'sk-glm-secret-abc"def' })
    assert.equal(secrets.length, 2)

    const escapedJson = JSON.stringify({ leak: 'prefix sk-glm-secret-abc"def suffix' })
    const cleanedRaw = redactRawText(escapedJson, secrets)
    assert.doesNotMatch(cleanedRaw, /sk-glm-secret/)
    assert.match(cleanedRaw, /\[REDACTED\]/)

    const cleanedObj = redactValue(
      { nested: ['ok', 'Bearer tok_super_secret_98765'] },
      secrets,
    )
    assert.deepEqual(cleanedObj, { nested: ['ok', 'Bearer [REDACTED]'] })

    const keyInspect = redactValueInspect(
      { 'key_tok_super_secret_98765': 'value' },
      secrets,
    )
    assert.equal(keyInspect.redactedKey, true)
    assert.deepEqual(keyInspect.value, { 'key_[REDACTED]': 'value' })
  })

  it('filters mixed-case env keys case-insensitively on win32 without duplicate active keys', () => {
    const cfg = resolvePluginConfig({
      workMode: 'hybrid',
      slots: { primary: 'openai', secondary: 'zai' },
      isolatedEnvKeys: ['Extra_Secret'],
      providers: {
        zai: {
          kind: 'custom_responses',
          providerId: 'ZAI',
          baseUrl: 'https://example.test/v1',
          envKey: 'ZHIPU_CODING_API_KEY',
        },
      },
    })

    const mixedBaseEnv = {
      Path: 'C:\\Windows\\System32',
      extra_secret: 'should-be-stripped',
      zhipu_coding_api_key: 'sk-win-mixed-case-999',
    }

    const probeEnv = buildIsolatedProbeEnv(cfg, mixedBaseEnv, 'win32')
    assert.equal(probeEnv.extra_secret, undefined)
    assert.equal(probeEnv.zhipu_coding_api_key, undefined)
    assert.equal(probeEnv.ZHIPU_CODING_API_KEY, undefined)

    const secondaryRoute = resolveDispatchRoute({ tier: 'junior' }, cfg)
    const subEnv = buildSubprocessEnv(cfg, secondaryRoute, mixedBaseEnv, 'win32')
    assert.equal(subEnv.extra_secret, undefined)
    assert.equal(subEnv.zhipu_coding_api_key, undefined)
    assert.equal(subEnv.ZHIPU_CODING_API_KEY, 'sk-win-mixed-case-999')
  })

  it('resolves standard Windows npm .cmd shims using %dp0% and rejects unparseable .cmd shims', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-subcon-winshim-'))
    try {
      const binDir = path.join(tmp, 'npm-bin')
      const entryDir = path.join(binDir, 'node_modules', '@openai', 'codex', 'bin')
      mkdirSync(entryDir, { recursive: true })
      const entryJs = path.join(entryDir, 'codex.js')
      const nodeExe = path.join(binDir, 'node.exe')
      const shimCmd = path.join(binDir, 'codex.cmd')
      writeFileSync(entryJs, '// mock codex entry', 'utf8')
      writeFileSync(nodeExe, 'mock-node', 'utf8')
      writeFileSync(
        shimCmd,
        `@ECHO off\r\nSETLOCAL\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n`,
        'utf8',
      )

      const resolved = resolveWindowsCmdShim(shimCmd, { Path: binDir }, 'win32')
      assert.deepEqual(resolved, [nodeExe, entryJs])

      const cfg = resolvePluginConfig({ codexBin: shimCmd })
      const binary = resolveCodexCommand(cfg, { Path: binDir }, 'win32')
      assert.equal(binary.bypassedCmdWrapper, true)
      assert.deepEqual(binary.argv, [nodeExe, entryJs])

      const brokenShim = path.join(tmp, 'broken.cmd')
      writeFileSync(brokenShim, '@ECHO off\r\necho unknown\r\n', 'utf8')
      const brokenCfg = resolvePluginConfig({ codexBin: brokenShim })
      assert.throws(
        () => resolveCodexCommand(brokenCfg, {}, 'win32'),
        /无法解析 Windows 包装脚本/,
      )
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
