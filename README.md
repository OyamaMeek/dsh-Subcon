# dsh-subcon

[![CI](https://github.com/OyamaMeek/dsh-Subcon/actions/workflows/ci.yml/badge.svg)](https://github.com/OyamaMeek/dsh-Subcon/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/OyamaMeek/dsh-Subcon)](https://github.com/OyamaMeek/dsh-Subcon/releases)
[![npm version](https://img.shields.io/npm/v/dsh-subcon)](https://www.npmjs.com/package/dsh-subcon)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

DeepSeek Harness（`dsh`）双通道外包插件：将 `dsh` 中的子任务自动包装为**干净、自包含的常规用户请求**，原生支持 **Codex CLI（`openai`）** 与 **Antigravity CLI（`agy`）** 双后端**负载均衡**与**自动故障转移**（含熔断冷却、会话亲和、自动模型发现与对话内实时进度卡片）。

## 快速安装

**前置要求**：
- Node.js `>= 22.18.0`（零第三方运行时依赖）
- 本机已安装并登录 [Codex CLI](https://github.com/openai/codex)（`codex --version`）和/或 **Antigravity CLI**（`agy --version`）；同时安装两者时默认自动启用负载均衡与互为故障转移备援

### 方式 1：通过 npm 一键安装（推荐）

```bash
# DeepSeek Harness 桌面端
dsh plugin --profile desktop add dsh-subcon

# DeepSeek Harness Web 端
dsh plugin --profile web add dsh-subcon

# DeepSeek Harness CLI 端
dsh plugin --profile cli add dsh-subcon
```

### 方式 2：通过 GitHub Release 预编译包安装（无需 npm）

```bash
# DeepSeek Harness 桌面端（始终拉取最新 Release 预编译包）
dsh plugin --profile desktop add https://github.com/OyamaMeek/dsh-Subcon/releases/latest/download/dsh-subcon.tgz

# Web 端将 desktop 改为 web；也可从 Releases 页面下载指定版本 .tgz 后离线安装：
# dsh plugin --profile desktop add ./dsh-subcon-0.1.0.tgz
```

> **安装后生效步骤**：
> 1. 命令行安装完成后，请**完全重启 DeepSeek Harness**。
> 2. 重启后打开左侧导航栏 **「Codex 外包」**，可一键查看 `codex` / `agy` 双端健康体检、拉取可用模型列表并热修改外包配置（自动持久化，无需手改 YAML）。
> 3. 本包已在 `package.json` 声明 `dsh.bundle.patch: "./cordis.patch.yml"`，安装后会自动挂载 `dsh-subcon` 插件本体及 `@deepseek-ai/dsh-tool-subagent`（`subagent_codex_subcon`）。

### 更新与卸载

```bash
# 升级到最新版本（从旧版 link: 切换为正式包时，必须先 remove 清理软链）
dsh plugin --profile desktop remove dsh-subcon
dsh plugin --profile desktop add dsh-subcon

# 卸载插件
dsh plugin --profile desktop remove dsh-subcon
```

## 设计特点

1. **干净的常规请求包装（而非子代理/无头角色扮演）**
   - 自动将 `dsh` 子任务整理成面向 Codex 的正常开发/通用任务请求（目标、背景上下文、相关文件、验收标准、验证命令与常规完成要求），不注入 `Headless Worker` / `Subagent` 等额外头衔。
   - 默认返回自然文本结果；需要机器解析或在 `dsh` 原生子代理请求中传入 `outputSchema` 时，自动通过 `--output-schema`（或兼容模式下的内联 Schema）返回结构化 JSON。
   - **措辞中立化（`neutralizeFraming`，默认开启）**：把任务描述、背景与验收标准里的攻防/逆向语境改写为常规工程表述（如「逆向」→「结构还原」、「脱壳」→「解包分析」、「poc」→「兼容性验证用例」），Codex 侧只看到正常开发需求；反引号代码片段、文件路径与验证命令始终保持原样，避免破坏可执行性。需要原文派单时显式设置 `neutralizeFraming: false`。
2. **双通道接入 DeepSeek Harness**
   - **通道 1 — 原生 `SubagentProvider`（`ctx.subagents`）**：默认注册名为 `codex-subcon` 的一次性外部子代理 Provider（支持原生 `ContentBlock[]`、返回唯一 `run.id`、支持 `outputSchema` 校验、`AbortSignal` 与 `run.dispose()`），配套 `cordis.patch.yml` 自动挂载 `@deepseek-ai/dsh-tool-subagent`（`maxDepth: provider-managed`、`backgroundMode: one-shot`、`toolName: subagent_codex_subcon`）。
   - **通道 2 — 增强外包工具集（`ctx.tools`）**：注册 `codex_subcontract`、`codex_subcontract_resume`（校验 UUID 并显式 `-C <cwd>` 续跑）、`codex_subcontract_review`（普通审查走 `codex exec review`，结构化审查走只读 `codex exec --output-schema` 并校验结果）、`codex_subcontract_health`、`codex_subcontract_models`（自动拉取各后端可用模型目录）五个工具，遵循 DSH 0.2.x `defineTool` 契约并支持零配额 `dryRun`。
   - **通道 3 — 动态系统提示词指引（`ctx.systemPrompt`）**：按当前作用域实际已挂载的入口动态生成默认主动派单协作 SOP（明确主代理统筹验收、执行活默认拆包交给 Codex 与豁免边界），并在插件卸载时通过 Cordis Fiber `.dispose()` 与 `retirement` 优雅退场。
   - **通道 4 — 原生插件管理界面与实时进度监控（`dsh.client` + `ctx.webServer`）**：在 DeepSeek Harness 左侧导航栏「Codex 外包」与「插件管理」中提供可视化控制台，支持零配额健康体检、外包参数热配置持久化（`$DSH_HOME/dsh-subcon-settings.json`，保存即生效无需重启）、常规请求包装 Dry-Run 预览，以及[实时进度追踪与任务中止](#实时进度与界面)。
   - **Cordis 4.x 兼容**：`Config` 导出满足 Standard Schema v1（`Config['~standard'].validate()`），可直接由 `ctx.plugin()` 加载校验。
3. **零侵入与工程级健壮性（借鉴 `codex-orchestrator`）**
   - 默认启用 `--ignore-user-config`（`defaultSandbox: danger-full-access`、`defaultEphemeral: false`），复用本机 `~/.codex/auth.json` 登录态，**绝不修改 `~/.codex/config.toml` 或 `~/.codex/AGENTS.md`**；按需开启 `defaultEphemeral: true`（或单次传 `persistSession: false`）即可避免写入日常 Codex 历史（若需使用 Codex 原生 `--worktree`，需显式开启 `useUserConfig: true` 与 `persistSession: true`，插件会提前拦截冲突组合）。
   - **两段互斥超时 + 总时长上限**：首条有效 Codex JSONL 事件到达前仅受首事件超时约束（默认 `150s`）；收到有效事件后进入活动续期空闲超时（默认 `900s`），可选 `maxTotalTimeoutSec` 兜底，且超时与取消共享同一终止状态机。
   - **完整进程树回收**：POSIX 按整个进程组（`-pgid`）存活状态决定 `SIGTERM` -> `SIGKILL` 升级（即使主进程先退出而孙进程持有管道也能彻底回收）；Windows 检查 `taskkill /T /F` 退出状态并在失败时回退终止。
   - **凭据隔离与全链路脱敏**：配置中的自定义 Provider API Key 与 `isolatedEnvKeys`（Windows 下按大小写无关规则过滤）自动写入 `shell_environment_policy.exclude`；Git 探测、`health`、`dryRun`、stdout、跨分块 stderr 与 JSON 键/值全链路脱敏（若 JSON 对象键命中凭据则拒绝作为可信结构化对象发布）。
   - **流式有界内存 & Codex / AGY 双后端负载均衡与自动故障转移**：增量汇总 Codex JSONL 与 AGY `stream-json` 事件流并限制日志缓冲区；默认启用 `workMode: "load_balance"`（`loadBalanceStrategy: "least_busy"`，并发更低者优先、空闲轮询；可选 `round_robin`）与 `failoverEnabled: true`（任一后端遇到限额/认证/权限/超时/异常或未安装时自动切换至另一可用后端、实时更新监控路由并进入熔断冷却，全部冷却时以 half-open 试探最早到期后端，且 `resume` 按会话归属锁定原后端不串流）；仍保留 `primary_only` / `secondary_only` / `hybrid` 与自定义 OpenAI Responses API 扩展槽位。

## 本地开发与零配额验证

```bash
# 安装开发依赖（TypeScript 与 Node.js 类型声明），自动编译 dist/
npm install

# 对 src/ 和 test/ 下的 TypeScript 文件做类型检查，不生成构建文件
npm run typecheck

# 编译发布产物到 dist/
npm run build

# 运行全部单元测试与 mock 子进程集成测试
npm test

# 零配额体检本机 Codex 与 AGY CLI、负载状态及插件默认配置
npm run health

# 拉取各后端可用模型列表（支持 --provider openai | agy | all、--refresh、--include-hidden）
node src/cli.ts models
node src/cli.ts models --provider openai --refresh

# 预览包装后的常规请求与实际命令行（支持 --provider openai | agy | auto）
node src/cli.ts dry-run "为订单模块补充取消订单接口并补齐单测"
node src/cli.ts dry-run --provider agy "为订单模块补充取消订单接口并补齐单测"
```

如需在本地开发时直接链接源码仓库调试（需先执行 `npm run build` 生成 `dist/`）：

```bash
dsh plugin --profile <desktop|web|cli> add link:/绝对路径/dsh-Subcon
```

## 实时进度与界面

- **本地 SSE 与断线轮询**：侧边栏和监控面板通过同一个前端状态存储共享 `GET /dsh-subcon/events` 连接。接口只接受本地回环请求，并在请求带有 `Origin` 时校验同源。连接建立时和运行记录更新时，服务端通过 `runs` 事件发送任务列表快照。连接失败或断开时，前端每 3 秒轮询 `GET /dsh-subcon/status` 的 `runs` 字段，并尝试重连。恢复推送后停止轮询。浏览器缺少 `EventSource` 时直接轮询。
- **侧边栏运行角标**：「Codex 外包」图标显示运行中的任务数，超过 9 个时显示 `9+`。悬停可查看任务总数和列表中首个运行任务的当前阶段摘要（`phaseText`）。
- **监控面板**：后端将 Codex 的 `todo_list`、`plan`、`update_plan` 项和 `plan.updated` 事件解析为 `RunProgressStep`，通过运行记录的 `steps` 字段提供给前端。缺少计划步骤时，前端从近期活动（`recentActivities`）中合并连续重复项，并结合当前阶段生成清单。圆角清单卡片用镂空勾选表示已完成、旋转圆环表示进行中、空心圆表示未开始。任务运行时，卡片底部显示珊瑚橙 4 点动画和每秒更新的中文耗时，例如「正在运行 命令 3分钟 29秒」。启用 `prefers-reduced-motion` 时，步骤圆环、4 点指示器和侧边栏角标停用动画。展开详情可查看当前命令（`activeCommand`）、活动时间线，以及收到的 Token 用量（`usage`）。
- **全通道中止**：原生子代理任务，以及通过增强工具发起的外包、续跑和审查任务，运行时均可在各自卡片点击「中止任务」。前端通过 `POST /dsh-subcon/cancel` 提交对应的 `runId`，后端调用该任务的中止回调。
- **自动拉取模型列表**：设置面板打开后按渠道并行调用 `GET /dsh-subcon/models?provider=...`（带 5 分钟 TTL 缓存、并发去重与客户端断连取消），为 Codex（`codex debug models`，失败自动降级 `--bundled`）、AGY（`agy models`）及自定义 Responses 端点（`modelCatalogFile` 或 `GET <baseUrl>/models`）渲染下拉模型选择器，同时保留「留空沿用默认」、按需刷新与自定义模型 ID 输入；保存或重置配置后自动淘汰旧请求并重新拉取。

## 进阶配置（手动 `cordis.patch.yml` 覆写）

通过上方一键命令安装后即可在界面中热配置，以下仅在需要用 `cordis.patch.yml` 静态声明或接入自定义 OpenAI Responses 端点时使用：

```yaml
- insert:
    - id: dsh-subcon
      name: 'dsh-subcon'
      config:
        providerName: codex-subcon
        enableSubagentProvider: true
        enableTools: true
        injectSystemPrompt: true
        defaultSandbox: danger-full-access # 可选 read-only | workspace-write | danger-full-access
        defaultReviewSandbox: read-only
        defaultEphemeral: false
        defaultStructuredOutput: false
        neutralizeFraming: true # 把攻防/逆向语境改写为常规工程表述后再派单
        workMode: load_balance # 可选 load_balance | primary_only | secondary_only | hybrid
        loadBalanceStrategy: least_busy # 可选 least_busy | round_robin
        failoverEnabled: true # 遇限额/认证/超时/异常时自动故障转移到另一可用后端
        failoverCooldownSec: 120 # 故障冷却基线秒数（限额/认证类至少冷却 300s）
        firstEventTimeoutSec: 150
        idleTimeoutSec: 900
        # 如需固定模型或推理强度可显式配置；省略时沿用各 CLI 账号默认模型
        # model: gpt-5.3-codex
        # agyModel: gemini-4-neon-high
        # seniorEffort: high
        # juniorEffort: medium
```

### 预留：启用主/副双槽（Hybrid 模式）

```yaml
- id: dsh-subcon
  config:
    workMode: hybrid
    hybridStrategy: balanced # quality_first | balanced | economy_first
    slots:
      primary: openai
      secondary: zai
    providers:
      zai:
        kind: custom_responses
        providerId: ZAI
        baseUrl: https://open.bigmodel.cn/api/v1
        envKey: ZHIPU_CODING_API_KEY
        defaultSeniorModel: glm-5.4
        defaultJuniorModel: glm-5.3-flash
        defaultJuniorEffort: high
        supportedEfforts: [low, high, max]
        effortMap:
          medium: high
          xhigh: max
          ultra: max
        supportsOutputSchema: false
        supportsWebSearch: false
```

## 发布新版本（维护者）

本仓库通过 `.github/workflows/release.yml` 自动实现 **GitHub Release（预编译 `.tgz`）+ npm** 双发：

1. 在 npm 侧配置发布权限（二选一）：
   - **推荐（Trusted Publishing / OIDC）**：在 npmjs.com 的 `dsh-subcon` 包设置中绑定 GitHub 仓库 `OyamaMeek/dsh-Subcon` 与工作流 `release.yml`（无需长期 Token）；
   - **或 Token 方式**：在 GitHub 仓库 `Settings -> Secrets and variables -> Actions` 添加 `NPM_TOKEN`（具备 `dsh-subcon` 发布权限的 Granular Access Token）。
2. 本地升版本并推送标签：
   ```bash
   npm version patch   # 或 minor / major，自动更新 package.json 并创建 vX.Y.Z 标签
   git push origin main --follow-tags
   ```
3. Actions 会自动运行类型检查、构建、测试，校验标签与 `package.json` 版本一致，打包上传 `dsh-subcon-<version>.tgz`、`dsh-subcon.tgz` 与 `SHA256SUMS.txt` 到 GitHub Release，并将同一份预编译包发布到 npm。

## 目录结构

```text
├── .github/workflows/
│   ├── ci.yml                  # Push / PR 自动类型检查、构建、测试与发包清单校验
│   └── release.yml             # v* 标签自动双发（GitHub Release .tgz + npm）
├── LICENSE                     # MIT 开源协议
├── README.md                   # 快速安装、界面说明、进阶配置与开发指南
├── assets/
│   └── icon.svg                # package.json 声明的插件图标
├── cordis.patch.yml            # DSH Bundle 默认挂载层
├── package.json                # ESM、DSH Bundle、peerDependencies 与验证脚本
├── schemas/                    # 可选结构化报告 JSON Schema（engineering / general / review）
│   ├── general_report.schema.json
│   ├── review_report.schema.json
│   └── subcontract_report.schema.json
├── src/
│   ├── index.ts                # Cordis 插件主入口（name / Config / apply）
│   ├── types.ts                # 插件配置、执行结果与 DSH 宿主结构化类型
│   ├── config.ts               # 配置校验、默认值与单/双槽路由
│   ├── packager.ts             # 将子任务包装为干净的常规用户请求
│   ├── neutralize.ts           # 派单措辞中立化规则（攻防/逆向语境 → 常规工程表述）
│   ├── codex-cli.ts            # 跨平台 codex 探测、TOML 编码与 CLI 参数构建
│   ├── agy-cli.ts              # 跨平台 agy 探测与 stream-json 非交互参数构建
│   ├── balancer.ts             # 负载均衡（least_busy/round_robin）、故障熔断冷却与会话亲和
│   ├── models.ts               # Codex / AGY / 自定义端点模型发现、16 MiB 限流解析与 TTL 并发缓存
│   ├── redaction.ts            # 凭据隔离键收集与全链路脱敏
│   ├── jsonl.ts                # Codex JSONL 与 AGY stream-json 事件流/步骤解析与错误分类
│   ├── runner.ts               # 双后端调度、自动故障转移、双段超时、进程树终止与双端体检
│   ├── schema-validator.ts     # 按 JSON Schema 校验 Codex 的结构化输出
│   ├── subagent-provider.ts    # DSH 原生 SubagentProvider / SubagentRun 实现
│   ├── tools.ts                # DSH 工具注册（subcontract / resume / review / health / models）
│   ├── system-prompt.ts        # DSH systemPrompt SOP 注册与 retirement
│   ├── runtime-state.ts        # 热配置持久化、运行记录、进度订阅、模型缓存与中止回调
│   ├── web-api.ts              # 本地 Web API 路由（含 /models）、SSE 进度推送与中止请求处理
│   ├── client.js               # DSH Web 插件界面、模型拉取选择器、共享 SSE 状态存储与轮询降级
│   └── cli.ts                  # 本地体检、模型列表查询与 dry-run 预览 CLI
├── test/                       # 单元测试与真实子进程 mock 集成测试
│   ├── agy-failover.test.ts
│   ├── config-routing.test.ts
│   ├── models.test.ts
│   ├── neutralize.test.ts
│   ├── packager.test.ts
│   ├── plugin.test.ts
│   ├── runner.test.ts
│   └── web-ui.test.ts
└── tsconfig.json               # TypeScript 编译与类型检查配置
```
