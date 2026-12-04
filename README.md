# dsh-subcon

DeepSeek Harness（`dsh`）双通道插件：将 `dsh` 中的子任务自动包装为**干净、自包含的常规用户请求**，通过零侵入的本机 `codex exec` / `codex exec resume` / `codex exec review` 外包给本地 **Codex CLI** 完成。

## 设计特点

1. **干净的常规请求包装（而非子代理/无头角色扮演）**
   - 自动将 `dsh` 子任务整理成面向 Codex 的正常开发/通用任务请求（目标、背景上下文、相关文件、验收标准、验证命令与常规完成要求），不注入 `Headless Worker` / `Subagent` 等额外头衔。
   - 默认返回自然文本结果；需要机器解析或在 `dsh` 原生子代理请求中传入 `outputSchema` 时，自动通过 `--output-schema`（或兼容模式下的内联 Schema）返回结构化 JSON。
   - **措辞中立化（`neutralizeFraming`，默认开启）**：把任务描述、背景与验收标准里的攻防/逆向语境改写为常规工程表述（如「逆向」→「结构还原」、「脱壳」→「解包分析」、「poc」→「兼容性验证用例」），Codex 侧只看到正常开发需求；反引号代码片段、文件路径与验证命令始终保持原样，避免破坏可执行性。需要原文派单时显式设置 `neutralizeFraming: false`。
2. **双通道接入 DeepSeek Harness**
   - **通道 1 — 原生 `SubagentProvider`（`ctx.subagents`）**：默认注册名为 `codex-subcon` 的一次性外部子代理 Provider（支持原生 `ContentBlock[]`、返回唯一 `run.id`、支持 `outputSchema` 校验、`AbortSignal` 与 `run.dispose()`），配套 `cordis.patch.yml` 自动挂载 `@deepseek-ai/dsh-tool-subagent`（`maxDepth: provider-managed`、`backgroundMode: one-shot`、`toolName: subagent_codex_subcon`）。
   - **通道 2 — 增强外包工具集（`ctx.tools`）**：注册 `codex_subcontract`、`codex_subcontract_resume`（校验 UUID 并显式 `-C <cwd>` 续跑）、`codex_subcontract_review`（普通审查走 `codex exec review`，结构化审查走只读 `codex exec --output-schema` 并校验结果）、`codex_subcontract_health` 四个工具，遵循 DSH 0.2.x `defineTool` 契约并支持零配额 `dryRun`。
   - **通道 3 — 动态系统提示词指引（`ctx.systemPrompt`）**：仅按当前作用域实际已挂载的入口动态生成外包协作 SOP，并在插件卸载时通过 Cordis Fiber `.dispose()` 与 `retirement` 优雅退场。
   - **通道 4 — 原生插件管理界面与实时进度监控（`dsh.client` + `ctx.webServer`）**：在 DeepSeek Harness 左侧导航栏「Codex 外包」与「插件管理」中提供可视化控制台，支持零配额健康体检、外包参数热配置持久化（`$DSH_HOME/dsh-subcon-settings.json`，保存即生效无需重启）、常规请求包装 Dry-Run 预览，以及[实时进度追踪与任务中止](#实时进度与界面)。
   - **Cordis 4.x 兼容**：`Config` 导出满足 Standard Schema v1（`Config['~standard'].validate()`），可直接由 `ctx.plugin()` 加载校验。
3. **零侵入与工程级健壮性（借鉴 `codex-orchestrator`）**
   - 默认启用 `--ignore-user-config` 与 `--ephemeral`，复用本机 `~/.codex/auth.json` 登录态，**绝不修改 `~/.codex/config.toml`、`~/.codex/AGENTS.md` 或污染日常 Codex 历史**（若需使用 Codex 原生 `--worktree`，需显式开启 `useUserConfig: true` 与 `persistSession: true`，插件会提前拦截冲突组合）。
   - **两段互斥超时 + 总时长上限**：首条有效 Codex JSONL 事件到达前仅受首事件超时约束（默认 `150s`）；收到有效事件后进入活动续期空闲超时（默认 `900s`），可选 `maxTotalTimeoutSec` 兜底，且超时与取消共享同一终止状态机。
   - **完整进程树回收**：POSIX 按整个进程组（`-pgid`）存活状态决定 `SIGTERM` -> `SIGKILL` 升级（即使主进程先退出而孙进程持有管道也能彻底回收）；Windows 检查 `taskkill /T /F` 退出状态并在失败时回退终止。
   - **凭据隔离与全链路脱敏**：配置中的自定义 Provider API Key 与 `isolatedEnvKeys`（Windows 下按大小写无关规则过滤）自动写入 `shell_environment_policy.exclude`；Git 探测、`health`、`dryRun`、stdout、跨分块 stderr 与 JSON 键/值全链路脱敏（若 JSON 对象键命中凭据则拒绝作为可信结构化对象发布）。
   - **流式有界内存 & 预留主/副双槽扩展**：增量汇总 JSONL 并限制日志缓冲区，默认单槽（`workMode: "primary_only"`）开箱即用，可零代码扩展自定义 OpenAI Responses API 副槽并开启 `hybrid` 分级路由。

## 环境要求

- Node.js `>= 22.18.0`（零第三方运行时依赖，纯 ESM TypeScript）
- 本机已安装并登录 [Codex CLI](https://github.com/openai/codex)（可执行 `codex --version` 验证）

## 快速验证（零配额）

```bash
# 安装项目依赖，包括类型检查所需的 TypeScript 和 Node.js 类型声明
npm install

# 对 src/ 和 test/ 下的 TypeScript 文件做类型检查，不生成构建文件
npm run typecheck

# 运行全部单元测试与 mock 子进程集成测试
npm test

# 零配额体检本机 Codex CLI 与插件默认配置
npm run health

# 预览包装后的常规请求与实际 codex exec 命令行
node src/cli.ts dry-run "为订单模块补充取消订单接口并补齐单测"
```

## 实时进度与界面

- **本地 SSE 与断线轮询**：侧边栏和监控面板通过同一个前端状态存储共享 `GET /dsh-subcon/events` 连接。接口只接受本地回环请求，并在请求带有 `Origin` 时校验同源。连接建立时和运行记录更新时，服务端通过 `runs` 事件发送任务列表快照。连接失败或断开时，前端每 3 秒轮询 `GET /dsh-subcon/status` 的 `runs` 字段，并尝试重连。恢复推送后停止轮询。浏览器缺少 `EventSource` 时直接轮询。
- **侧边栏运行角标**：「Codex 外包」图标显示运行中的任务数，超过 9 个时显示 `9+`。悬停可查看任务总数和列表中首个运行任务的当前阶段摘要（`phaseText`）。
- **监控面板**：后端将 Codex 的 `todo_list`、`plan`、`update_plan` 项和 `plan.updated` 事件解析为 `RunProgressStep`，通过运行记录的 `steps` 字段提供给前端。缺少计划步骤时，前端从近期活动（`recentActivities`）中合并连续重复项，并结合当前阶段生成清单。圆角清单卡片用镂空勾选表示已完成、旋转圆环表示进行中、空心圆表示未开始。任务运行时，卡片底部显示珊瑚橙 4 点动画和每秒更新的中文耗时，例如「正在运行 命令 3分钟 29秒」。启用 `prefers-reduced-motion` 时，步骤圆环、4 点指示器和侧边栏角标停用动画。展开详情可查看当前命令（`activeCommand`）、活动时间线，以及收到的 Token 用量（`usage`）。
- **全通道中止**：原生子代理任务，以及通过增强工具发起的外包、续跑和审查任务，运行时均可在各自卡片点击「中止任务」。前端通过 `POST /dsh-subcon/cancel` 提交对应的 `runId`，后端调用该任务的中止回调。

## 安装到 DeepSeek Harness (`dsh`)

### 方式 1：作为本地 Bundle 链接安装（推荐）

```bash
dsh plugin --profile <你的profile名称，例如 web 或 cli> add link:/绝对路径/dsh-Subcon
```

本包已在 `package.json` 中声明 `dsh.bundle.patch: "./cordis.patch.yml"`，安装后会自动挂载 `dsh-subcon` 插件本体及 `@deepseek-ai/dsh-tool-subagent`（`subagent_codex_subcon`）。

### 方式 2：在 `cordis.patch.yml` 中手动配置与覆写

```yaml
- insert:
    - id: dsh-subcon
      name: 'dsh-subcon'
      config:
        providerName: codex-subcon
        enableSubagentProvider: true
        enableTools: true
        injectSystemPrompt: true
        defaultSandbox: workspace-write # 可选 read-only | workspace-write | danger-full-access
        defaultReviewSandbox: read-only
        defaultEphemeral: true
        defaultStructuredOutput: false
        neutralizeFraming: true # 把攻防/逆向语境改写为常规工程表述后再派单
        firstEventTimeoutSec: 150
        idleTimeoutSec: 900
        # 如需固定模型或推理强度可显式配置；省略时沿用 Codex 账号默认模型
        # model: gpt-5.3-codex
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

## 目录结构

```text
├── README.md                   # 项目说明、验证与安装方式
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
│   ├── redaction.ts            # 凭据隔离键收集与全链路脱敏
│   ├── jsonl.ts                # JSONL 事件流与计划步骤解析、JSON 容错提取与错误分类
│   ├── runner.ts               # 子进程调度、双段超时、进程树终止与健康检查
│   ├── schema-validator.ts     # 按 JSON Schema 校验 Codex 的结构化输出
│   ├── subagent-provider.ts    # DSH 原生 SubagentProvider / SubagentRun 实现
│   ├── tools.ts                # DSH 工具注册（subcontract / resume / review / health）
│   ├── system-prompt.ts        # DSH systemPrompt SOP 注册与 retirement
│   ├── runtime-state.ts        # 热配置持久化、运行记录、进度订阅与中止回调
│   ├── web-api.ts              # 本地 Web API 路由、SSE 进度推送与中止请求处理
│   ├── client.js               # DSH Web 插件界面、共享 SSE 状态存储与轮询降级
│   └── cli.ts                  # 本地零配额体检与 dry-run 预览 CLI
├── test/                       # 单元测试与真实子进程 mock 集成测试
│   ├── config-routing.test.ts
│   ├── neutralize.test.ts
│   ├── packager.test.ts
│   ├── plugin.test.ts
│   ├── runner.test.ts
│   └── web-ui.test.ts
└── tsconfig.json               # TypeScript 编译与类型检查配置
```
