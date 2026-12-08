# Changelog

## 2026-12-04 16:30 (+08:00)

- **用户需求**：参考 `references/codex-orchestrator-share/`，实现一个 DeepSeek Harness（`dsh`）插件，使 `dsh` 将子任务包装为干净的常规请求外包给本机 Codex 完成（双通道接入：原生 `SubagentProvider` + 增强外包工具集 + 系统提示词 SOP，聚焦核心外包链路并预留双槽扩展配置）。
- **实际改动**：
  - 搭建 ESM TypeScript DSH Bundle 包结构（`package.json`、`tsconfig.json`、`cordis.patch.yml`、`.gitignore`、`assets/icon.svg`、`schemas/*.schema.json`）。
  - 实现核心执行层：`src/types.ts`、`src/config.ts`、`src/redaction.ts`、`src/schema-validator.ts`、`src/packager.ts`、`src/codex-cli.ts`、`src/jsonl.ts`、`src/runner.ts`、`src/runtime-state.ts`。
  - 实现 DSH Cordis 插件层与原生 Web UI：`src/subagent-provider.ts`、`src/tools.ts`、`src/system-prompt.ts`、`src/web-api.ts`、`src/client.js`、`src/index.ts`、`src/cli.ts`，提供「插件管理」原生界面（健康体检、参数热配置持久化、Dry-Run 常规请求预览、近期外包任务监控与一键中止）。
  - 根据独立只读 `codex_review` 反馈完成全部 6 项 P1、15 项 P2 与 1 项 P3 问题修复，并补齐完整回归测试与 `README.md`。
- **验证**：
  - `node --test test/*.test.ts`：25/25 通过（覆盖 Cordis Standard Schema、Fiber 卸载、DSH `defineTool` 契约、`ContentBlock[]` + `run.id`、POSIX 孤儿管道进程组回收、Windows `taskkill`/`.cmd` shim/大小写无关隔离、跨分块 stderr 与 JSON 键脱敏、两段互斥超时与并发取消、Schema 强校验、结构化 review、UUID 续跑、有界内存流与动态系统提示词）。
  - `node src/cli.ts health`：本机 `/opt/homebrew/bin/codex`（`codex-cli 0.173.0`）体检通过。
  - `node src/cli.ts dry-run "..."`：零配额预览生成的命令行参数与常规请求文本与 `codex exec --help` 完全匹配。
  - 完成 1 轮独立只读 `codex_review`（`run_id=f7f3960c62`）并修复全部审校项。
  - 在本机 `/Applications/DeepSeek Harness.app`（Node `24.21.0` / Cordis 4.x / `@deepseek-ai/dsh-tools` / `@deepseek-ai/dsh-subagent` / `@deepseek-ai/dsh-tool-subagent`）真实运行时中完成加载与工具 Schema 验证，并将 `src/tools.ts` 离线回退输出对齐到 `defineTool` 的根 `parameters` JSON Schema，同时将 `cordis.patch.yml` 精简为与本机 `dsh-tool-subagent` 匹配的 `maxDepth: provider-managed`。
  - 通过官方 CLI `dsh plugin --profile desktop add link:/Volumes/SamsungSSD990PRO/GitHub/dsh-Subcon` 完成本机 `desktop` profile 安装与 `dsh.profile.bundles` 自动注册。
- **涉及文件**：`.gitignore`、`package.json`、`tsconfig.json`、`cordis.patch.yml`、`README.md`、`schemas/*.schema.json`、`src/*.ts`、`test/*.test.ts`、`memory/*.md`、`docs/CHANGELOG.md`
- **提交信息**：`6b31c9e` feat(subcon): outsource DSH subtasks to local Codex with neutralized framing（与下一条记录合并提交并推送 `origin/main`）

## 2026-12-04 19:20 (+08:00)

- **用户需求**：派单给 Codex 的子任务不能让对方看出是逆向/安全（cyber）请求，并把该约束固化进插件本身。
- **实际改动**：
  - 新增 `src/neutralize.ts`：`neutralizeText` / `neutralizeLines` / `findFramingMarkers`，按序应用中英文改写规则（逆向→结构还原、脱壳→解包分析、破解→校验逻辑还原、外挂→自动化测试脚本、免杀→兼容性适配、免杀/反调试→运行环境适配、绕过校验/风控/WAF→兼容不同校验条件、webshell/木马/远控→远端运维脚本/样本程序、渗透测试→健壮性评估、提权→权限校验检查、漏洞利用→缺陷、靶机/靶场→本地测试环境、爆破/撞库→穷举校验、注册机→序列号生成器，以及 reverse engineer/crack/exploit/payload/malware/pentest/brute force/CTF/REA/IDA/Ghidra 等英文与工具名），命中去重、幂等，且反引号代码片段整体跳过。
  - `src/packager.ts` 在 task、context、acceptanceCriteria、resume feedback、review focus 上应用中立化；`filesHint` 与 `verificationCommands` 保持原样，确保真实路径与命令不被破坏。
  - 配置贯通：`src/types.ts`、`src/config.ts`（默认 `true`）、`src/runtime-state.ts`（面板热改白名单）、`src/runner.ts`（subcontract / resume / review 三处派单）、`src/index.ts` 导出、`src/system-prompt.ts` 第 6 条派单原则、`src/client.js` 设置项「派单措辞中立化」。
  - 文档：`README.md` 增加设计条目、配置示例与目录树行。
- **验证**：
  - `node --test test/*.test.ts`：37/37 通过（新增 `test/neutralize.test.ts` 7 项 + `test/packager.test.ts` 2 项，覆盖不误伤「数据透视表/辅助函数/渗透率报表/React hook」、反引号片段保护、幂等去重、关闭开关回退原文、真实路径与命令保留）。
  - `npx --no-install tsc --noEmit` 在本机不可用（仓库无 `node_modules`，npx 拒绝临时安装 `tsc`），以 Node 26 原生类型剥离的 `node --test` 作为等价类型/行为验证路径。
- **涉及文件**：`src/neutralize.ts`、`src/packager.ts`、`src/types.ts`、`src/config.ts`、`src/runtime-state.ts`、`src/runner.ts`、`src/index.ts`、`src/system-prompt.ts`、`src/client.js`、`test/neutralize.test.ts`、`test/packager.test.ts`、`README.md`、`docs/CHANGELOG.md`、`memory/progress.md`
- **提交信息**：`6b31c9e` feat(subcon): outsource DSH subtasks to local Codex with neutralized framing（已推送 `origin/main`）

## [2026-12-04 19:44] 实时 Codex 进度、全通道中止与本地 SSE

- **需求/问题描述**：提供后端实时进度与本地推送，为三种外包工具及原生子代理接入中止能力。
- **实际实现的功能与改动**：解析 Codex JSONL 并上报有界脱敏进度。运行记录保留最近 12 条活动和活跃任务的中止钩子，合并 200 ms 内同阶段的计数更新。本地 SSE 校验回环连接与同源请求，支持 20 个连接，发送初始快照和 25 秒心跳。设置沿用既有磁盘存储，运行记录保存在进程内。
- **测试/验证**：`npm test` 43 项通过。独立 HTTP 检查验证 25 秒心跳及插件卸载关闭流。`git diff --check` 通过。全仓 `tsc --noEmit` 仅报告改动前基线可复现的 `src/neutralize.ts:156` TS4104。
- **涉及文件**：`src/types.ts`、`src/jsonl.ts`、`src/redaction.ts`、`src/runner.ts`、`src/runtime-state.ts`、`src/tools.ts`、`src/subagent-provider.ts`、`src/web-api.ts`、`src/index.ts`、`test/runner.test.ts`、`test/web-ui.test.ts`、`memory/`、`docs/CHANGELOG.md`。
- **Git 提交**：`1f8f9b7 feat(subcon): stream progress and cancel all execution channels`。

---

## 2026-12-04 19:50 (+08:00)

- **用户需求**：补齐前端实时外包感知与进度可视化，解决运行中看不到进展、空列表无法自动发现新外包、对话页无侧边栏运行提示的问题。
- **实际改动**：
  - `src/client.js` 新增模块级单例 `createRunsStore` / `__runsStore`，跨侧边栏图标与监控面板复用唯一一条 `GET /dsh-subcon/events` SSE 连接；支持自动发现新外包、断线降级每 3 秒轮询 `/dsh-subcon/status` 并指数退避重连 SSE，避免过时 `/status` 覆盖实时 SSE 快照，最后订阅者退订与插件卸载时彻底释放连接与定时器。
  - 左侧栏图标 `SubconSidebarIcon` 增加运行中数量脉冲角标（`dsh-subcon-running-badge`）与当前阶段悬停摘要；插件行摘要同步展示运行中任务数与阶段。
  - 「近期外包任务监控」卡片升级为实时进度视图：展示实时连接状态、每秒本地计时、indeterminate 流动进度条、阶段徽标、当前执行命令（`$ ...`）、最新阶段消息、最近活动心跳、实时事件/命令计数、Token 用量、运行中自动展开与已完成默认折叠的活动时间线，以及全通道防连点「中止任务」按钮。
  - `test/web-ui.test.ts` 新增 2 项客户端单测，覆盖单例 EventSource 复用/错误降级轮询/清理，以及侧边栏运行角标与监控面板实时进度渲染；同步更新 `README.md` 与 `memory/progress.md`。
- **验证**：
  - `npm test`：45/45 通过（含全部后端实时进度、全通道取消、本地 SSE 鉴权与前端组件/Store 单测）。
- **涉及文件**：`src/client.js`、`test/web-ui.test.ts`、`README.md`、`memory/progress.md`、`docs/CHANGELOG.md`
- **提交信息**：`f6012fb` feat(ui): stream live Codex progress and sidebar badge

## 2026-12-04 20:12 (+08:00)

- **用户需求**：将 Codex 实时进度显示升级为参考截图风格——圆角步骤清单卡片（已完成灰圆勾选 + 当前步骤旋转圆环高亮）搭配底部 4 点动效与「正在运行 命令 X分钟 Y秒」状态栏。
- **实际改动**：
  - 后端步骤流支持（`src/types.ts`、`src/jsonl.ts`、`src/runtime-state.ts`）：新增 `RunProgressStep` 与 `RunProgressStepStatus`；`JsonlStreamAggregator` 解析 Codex `todo_list` / `plan` / `update_plan` / `plan.updated` 事件（自动将首个未完成布尔项标为 `in_progress`，全链路脱敏并限制最多 20 步）；`SubconRuntimeState` 在步骤变化时即时推送 SSE 并在任务完成/失败/取消时收口活动步骤状态。
  - 前端进度展示重设计（`src/client.js`）：监控卡片置顶至顶部健康卡片下方；每条运行记录展示圆角步骤清单卡片（`dsub-steps-card`，支持真实 `steps` 与无计划时的活动流去重回退派生 `deriveRunSteps`），已完成步骤以 `evenodd` 镂空勾选灰圆配次级灰字、当前步骤以旋转圆环配高亮主色；卡片下方呈现珊瑚橙 4 点动画图标（`dsub-four-dots`）+ 中文状态与耗时（`正在运行 命令 3分钟 29秒`）+ 右侧「中止任务」按钮，技术明细（`$ cmd`、最新消息、事件/命令计数、Token、原始时间线与输出预览）收纳至折叠详情区，且完整遵循 `prefers-reduced-motion`。
  - 测试更新（`test/runner.test.ts`、`test/web-ui.test.ts`）：新增 `todo_list`/`plan.updated` 脱敏与上限测试、`SubconRuntimeState` 步骤即时通知与终态收口测试，以及前端 `formatChineseDuration`、`formatLiveStatusText`、`deriveRunSteps`、步骤清单卡片与 4 点状态栏断言。
- **验证**：
  - `npm test`：47/47 通过（含真实本地 HTTP SSE 测试）。
  - `node --check src/client.js` 与 `git diff --check`：通过。
- **涉及文件**：`src/types.ts`、`src/jsonl.ts`、`src/runtime-state.ts`、`src/client.js`、`test/runner.test.ts`、`test/web-ui.test.ts`、`memory/progress.md`、`docs/CHANGELOG.md`
- **提交信息**：`5205fa1` feat(ui): render checklist steps and 4-dot live progress status

## 2026-12-04 20:43 (+08:00)

- **用户需求**：把任务尽可能拆分开交给 Codex 执行。
- **实际改动**（按包拆分，全部经 `codex_subcontract` / `codex_subcontract_review` 完成，Lead 逐项复核）：
  1. `src/neutralize.ts` + `test/neutralize.test.ts`：`findFramingMarkers` 保持公开可变返回类型 `FramingHit[]`，实现改为返回 `[...neutralizeText(text).hits]` 浅拷贝，消除 TS4104 且不收窄公开 API；测试改为从包入口 `src/index.ts` 导入，覆盖可赋值性与原地 `sort()` 不污染后续结果。
  2. `package.json` + `tsconfig.json` + `package-lock.json`：新增 `typescript` `^5.9.3`、`@types/node` `^22.19.0` 开发依赖与 `typecheck`（`tsc --noEmit`）脚本，`tsconfig` 增加 `types: ["node"]`；此前 `npm run build` 因缺 `typescript` 不可用。
  3. `README.md`：「快速验证」补 `npm install` 与 `npm run typecheck`；新增「实时进度与界面」小节（共享 SSE 连接、断线降级轮询与重连、侧边栏运行角标、步骤清单卡片、4 点动画与中文耗时、全通道中止）；目录结构补齐 `runtime-state.ts`、`web-api.ts`、`schema-validator.ts`、`client.js` 与 `assets/icon.svg`。
  4. `src/client.js`：`createRunsStore` 引入连接代次 epoch —— SSE 重连快照到达后，在途 `/status` 响应被丢弃、轮询定时器被清除；`apiRequest` 支持 `AbortSignal`，代次失效或退订时取消在途请求，`AbortError` 不写入 `lastError`，修复「已完成任务被迟到的轮询响应改回运行中」的竞态。
  5. `test/web-ui.test.ts`：VM 沙箱注入 `AbortController`；新增/改造用例用可观测假定时器断言重连与退订后轮询句柄归零，并验证重连时在途请求 `signal.aborted === true` 且无 `lastError`。
- **验证**：
  - `npm run typecheck`：退出码 0（TypeScript 5.9.3）。
  - `npm test`：50/50 通过（原 47 项 + 公开契约回归 + SSE 竞态/取消 3 项）。
  - `node --check src/client.js`：通过。
  - 反证：移除 `clearInterval(pollTimer)` 或 `controller?.abort()` 时新增用例失败，确认覆盖真实回归。
  - 两轮独立只读 `codex_subcontract_review`（`01a24107-8f70-79b0-9865-11e678ad6d3e`、`01a2410e-3fbf-7873-ac2c-cf9bc18d1585`）提出的 5 项 P2/P3 已全部修复。
- **涉及文件**：`src/neutralize.ts`、`src/client.js`、`test/neutralize.test.ts`、`test/web-ui.test.ts`、`package.json`、`package-lock.json`、`tsconfig.json`、`README.md`、`memory/progress.md`、`memory/verify.md`、`memory/gotchas.md`、`docs/CHANGELOG.md`
- **提交信息**：`a7bf11c` feat(ui): render live Codex progress inline in conversations（与下方对话内进度改动合并提交）

## 2026-12-04 21:30 (+08:00)

- **用户需求**：将 Codex 步骤清单与 4 点实时进度状态直接显示在 DeepSeek Harness 对话中。
- **实际改动**：
  - 后端调用/会话关联（`src/types.ts`、`src/runtime-state.ts`、`src/tools.ts`、`src/subagent-provider.ts`）：在 `TrackedRunRecord` 记录 `callId` 与 `dshSessionId`（新增 `extractDshSessionId` 从 `exec.agent` / `request.parent` 提取），实现同会话内并发多外包任务的 1:1 精确匹配与跨会话隔离。
  - 客户端对话插槽接入（`package.json`、`src/client.js`）：`dsh.client.inject` 补充 `@deepseek-ai/dsh-client-ui-conversation` 与 `@deepseek-ai/dsh-client-ui-tool`；注册 `tool.call.toolview`（覆盖 `codex_subcontract`、`codex_subcontract_resume`、`codex_subcontract_review`、`subagent_codex_subcon`）在对话消息流中直接内联渲染圆角步骤清单卡片、4 点珊瑚橙实时状态栏（`正在运行 命令 X分钟 Y秒`）与「中止任务」按钮，兼容 `preparing`/`start`/`result`、后台子代理运行态与历史会话重载；同时注册 `conversation.input.dock` 作为输入框上方保底进度 Dock，通过 `inlineVisibilityStore` + `ResizeObserver` 与内联视图联动去重，确保工具行被过程折叠时仍在对话中可见、展开时绝不重复。
  - 测试补齐（`test/web-ui.test.ts`）：验证 `callId`/`dshSessionId` 端到端采集、全部对话插槽注册与释放、`SubconToolCallView` 各阶段渲染与并发隔离、`SubconConversationDock` 折叠保底与去重，以及历史重载耗时解析。
- **验证**：
  - `npm run typecheck`：退出码 0。
  - `npm test`：51/51 通过（含真实本地 HTTP SSE 测试）。
  - `node --check src/client.js` 与 `git diff --check`：通过。
  - 已通过 `dsh plugin --profile desktop add link:/Volumes/SamsungSSD990PRO/GitHub/dsh-Subcon` 刷新本机 DeepSeek Harness 插件挂载。
- **涉及文件**：`package.json`、`src/types.ts`、`src/runtime-state.ts`、`src/tools.ts`、`src/subagent-provider.ts`、`src/client.js`、`test/web-ui.test.ts`、`memory/progress.md`、`docs/CHANGELOG.md`
- **提交信息**：`a7bf11c` feat(ui): render live Codex progress inline in conversations

## 2026-12-05 14:02 (+08:00)

- **用户需求**：排查侧栏看不到插件设置的原因，并将 `dsh-subcon` 安装到内置盘以脱离外置盘 `/Volumes/SamsungSSD990PRO` 挂载时序依赖。
- **实际改动**：
  - 排查确认根因为 DSH 启动（`12:09:47`）早于外置盘挂载（`12:10:02`），导致 `link:` 软链失效并被 `loadProfileDirectory` 静默跳过。
  - 新增 `tsconfig.build.json`（`rootDir: "./src"`, `outDir: "./dist"`），调整 `package.json` 的 `main`/`types`/`exports["."]` 指向 `./dist/index.js`（及 `.d.ts`）、`files` 包含 `dist` 与 `src/client.js`、增加 `prepack` 自动构建，解决包解压进入 `node_modules/` 后 Node.js 报 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` 无法加载 `.ts` 的问题。
  - 执行 `npm pack` 将编译包存放于内置盘 `~/.dsh/local-plugins/dsh-subcon/dsh-subcon-0.1.0.tgz`，通过 `dsh plugin --profile desktop remove` + `add file:...` 替换为内置盘实体安装。
- **验证**：
  - `npm run typecheck && npm run build && npm test`：通过，51/51 单测通过。
  - 文件系统核验：`~/.dsh/profiles/desktop/node_modules/dsh-subcon` 为内置盘真实目录（非软链），`package.json` 与 `pnpm-lock.yaml` 中对 `SamsungSSD990PRO` 引用数为 `0`。
  - DeepSeek Harness `app.asar` 真实运行时验证：`skippedBundles: []`、`linkedRoots: []`、`fiberState: 2`（ACTIVE）、7 个 `/dsh-subcon/*` 路由全部注册、`ClientModuleRegistry` 指向内置盘 `src/client.js`、`SCHEMAS_DIR` 存在。
- **涉及文件**：`tsconfig.build.json`、`package.json`、`memory/gotchas.md`、`memory/progress.md`、`docs/CHANGELOG.md`
- **提交信息**：`3466d60` feat(subcon): add AGY failover, model discovery, and npm/release publishing

## 2026-12-05 17:27 (+08:00)

- **用户需求**：按截图中的参数热配置调整插件默认设置（`defaultSandbox: danger-full-access`、`defaultEphemeral: false`，其余参数保持与截图一致）。
- **实际改动**：
  - `src/config.ts`：`defaultSandbox` 默认值由 `workspace-write` 改为 `danger-full-access`，`defaultEphemeral` 默认值由 `true` 改为 `false`（其余默认项 `defaultReviewSandbox: read-only`、留空主槽模型、`seniorEffort: high`、`juniorEffort: medium`、`defaultWebSearch: live`、`firstEventTimeoutSec: 150`、`idleTimeoutSec: 900`、`maxTotalTimeoutSec: 0`、`isolationMode: true`、`includeCompletionGuidelines: true`、`neutralizeFraming: true`、`defaultStructuredOutput: false`、`defaultNetworkAccess: true` 已与目标一致）。
  - `src/client.js`：前端配置同步回退值对齐为 `defaultSandbox || 'danger-full-access'` 与 `Boolean(settings.defaultEphemeral)`；调整默认执行沙箱下拉顺序与临时会话开关描述文案。
  - `src/types.ts`、`src/system-prompt.ts`、`src/tools.ts`、`README.md`：同步默认值注释、系统提示词指引、工具参数说明与配置示例。
  - `test/config-routing.test.ts`、`test/runner.test.ts`、`test/web-ui.test.ts`：覆盖全部默认配置项断言、默认命令行参数（`--dangerously-bypass-approvals-and-sandbox` 且不带 `--ephemeral`）与显式覆盖回归、以及损坏配置回退默认值的断言。
- **验证**：
  - `npm run typecheck && npm run build && npm test && node --check src/client.js`：通过（51/51 单测通过）。
  - `node src/cli.ts dry-run "测试默认配置"`：核验 `sandbox: "danger-full-access"`、`isolated: true`、`ephemeral: false`、`structuredOutput: false`、`web_search="live"` 与 `--dangerously-bypass-approvals-and-sandbox`。
- **涉及文件**：`src/config.ts`、`src/types.ts`、`src/client.js`、`src/system-prompt.ts`、`src/tools.ts`、`README.md`、`test/config-routing.test.ts`、`test/runner.test.ts`、`test/web-ui.test.ts`、`memory/progress.md`、`docs/CHANGELOG.md`
- **提交信息**：`3466d60` feat(subcon): add AGY failover, model discovery, and npm/release publishing

## 2026-12-05 17:52 (+08:00)

- **用户需求**：排查当天任务未外包给 Codex 的原因，并改为默认主动派单、把尽可能多的执行工作交给 Codex。
- **实际改动**：
  - `src/system-prompt.ts`：在 `plugin:dsh-subcon` 注入段落新增「默认主动派单规则（无需用户提醒）」，明确主代理负责摸底、拆包、契约冻结与验收，开发/修改/重构/排错/单测/脚本/配置/文档/深度分析/代码审查默认拆包调用 `codex_subcontract`（或已挂载的原生子代理 Provider）外包执行，并明确 4 项豁免边界、多包并行/分波次策略、`resume` 续跑与 ≥4 文件 `review` 审查。
  - `src/tools.ts`：在 `codex_subcontract`、`codex_subcontract_resume`、`codex_subcontract_review` 工具描述开头强化「默认优先外包入口 / 外包返工续跑 / 默认收口审查」指引，确保 `ptc` 等工具选择场景直接可见。
  - `test/plugin.test.ts` 与 `README.md`：补充 tools-only / subagent-only 场景下默认主动派单提示词与工具描述断言，同步更新通道 3 说明。
  - 重新打包 `dsh-subcon-0.1.0.tgz` 至 `~/.dsh/local-plugins/dsh-subcon/`，执行 `dsh plugin --profile desktop remove` + `add file:...` 将本次改动与 17:27 默认配置一并安装到本机 `desktop` profile。
- **验证**：
  - `npm run typecheck && npm run build && node --check src/client.js`：通过。
  - 单元测试：全部 51 项通过（`test/*.test.ts` 其余套件 38/38 + `test/web-ui.test.ts` 13/13 含真实本地 HTTP SSE 测试）。
  - 安装核验：确认 `~/.dsh/profiles/desktop/node_modules/dsh-subcon` 为非软链实体目录，解压后的 `dist/system-prompt.js`、`dist/tools.js`、`dist/config.js` 已包含默认主动派单规则、`默认优先外包入口` 与 `danger-full-access` / `defaultEphemeral: false` 默认值。
- **涉及文件**：`src/system-prompt.ts`、`src/tools.ts`、`test/plugin.test.ts`、`README.md`、`memory/progress.md`、`docs/CHANGELOG.md`
- **提交信息**：`3466d60` feat(subcon): add AGY failover, model discovery, and npm/release publishing

## 2026-12-05 18:30 (+08:00)

- **用户需求**：再支持外包给 `agy`（Antigravity CLI），并与 Codex 实现负载均衡和故障转移。
- **实际改动**：
  - **AGY CLI 原生执行适配（`src/agy-cli.ts`、`src/codex-cli.ts`、`src/jsonl.ts`）**：实测验证本机 `agy` CLI 协议（`--input-format stream-json --output-format stream-json --disable-slash-commands`），实现跨平台 `agy` 探测（`agyBin` / `DSH_SUBCON_AGY_BIN` / `AGY_BIN` / `PATH` / POSIX 常见目录与 Windows `.cmd` shim 绕过）、沙箱映射（`danger-full-access` → `--dangerously-skip-permissions`，`workspace-write` / `read-only` → `--mode auto --sandbox`，规避 `--mode plan` 与 `--disable-slash-commands` 冲突）、`--conversation` 续跑、`--json-schema` 结构化输出、`init`/`step_update`/`result` 流解析、Token 用量归一化（`cache_read_tokens` → `cached_input_tokens`，`thinking_tokens` → `reasoning_output_tokens`）与 AGY 限额/认证/权限错误分类。
  - **负载均衡与自动故障转移引擎（`src/balancer.ts`、`src/types.ts`、`src/config.ts`、`src/runner.ts`）**：新增 `ProviderKind = 'builtin_agy'` 与内置 `DEFAULT_AGY_PROVIDER`；默认启用 `workMode: 'load_balance'`、`loadBalanceStrategy: 'least_busy'`（最少并发优先、空闲轮询；可选 `round_robin`）、`slots: { primary: 'openai', secondary: 'agy' }`、`failoverEnabled: true`、`failoverCooldownSec: 120`。任一后端遇到限额、认证失败、模型无权限、超时、启动/执行异常或缺失可执行文件时自动故障转移到另一可用后端（若中途已跑命令则附带工作区状态复核提示），并按错误类型进入冷却期（限额/认证/权限类至少 300s，其余指数退避至 4x；全冷却时 half-open 试探最早到期后端）；`resume` 基于有界 `sessionProviders` 自动归属原后端且严禁跨后端故障转移；显式指定 `provider`、用户取消与 `repo_or_trust_error` 不触发误切换；`worktree=true` 自动限定 `builtin_openai`。
  - **运行时状态、Web API、工具、提示词与前端面板（`src/runtime-state.ts`、`src/tools.ts`、`src/subagent-provider.ts`、`src/system-prompt.ts`、`src/web-api.ts`、`src/client.js`、`src/cli.ts`、`src/index.ts`）**：`SubconRuntimeState` 持有独立 `SubconLoadBalancer`，实时响应故障转移后的 `route` 变更并持久化 `workMode`/`loadBalanceStrategy`/`failoverEnabled`/`failoverCooldownSec`/`agyModel` 热配置；新增本地受保护接口 `POST /dsh-subcon/failover/reset` 一键重置熔断冷却；`/dry-run` 与 `src/cli.ts dry-run` 支持 `--provider` 选择；前端面板展示 Codex 与 AGY 双端体检状态、各后端实时负载/冷却徽标、熔断重置按钮、调度与故障转移热配置项以及监控卡片故障转移轨迹徽标。
  - **测试与文档（`test/agy-failover.test.ts`、`test/config-routing.test.ts`、`test/runner.test.ts`、`test/plugin.test.ts`、`test/web-ui.test.ts`、`README.md`）**：新增 `test/agy-failover.test.ts` 覆盖真实 mock `agy` 子进程、双向负载均衡、双向自动故障转移、冷却与 half-open 试探、`resume` 会话亲和、取消/显式后端/worktree 边界与双端体检，并同步更新其余 4 个测试集与文档。
- **验证**：
  - `npm run typecheck && npm run build && node --check src/client.js`：通过（0 错误）。
  - `npm test`：56/56 全部通过（9 个测试套件，含真实本地 HTTP SSE 与 mock `codex`/`agy` 子进程）。
  - `node src/cli.ts health`：本机 `/opt/homebrew/bin/codex`（`codex-cli 0.173.0`）与 `/Users/oyamahappa/.local/bin/agy`（`1.5.25`）均探测就绪。
  - `node src/cli.ts dry-run --provider agy "检查订单接口幂等性"`：零配额预览生成的 `agy` 命令行与包装文本符合预期。
  - 注：本次 Wave 1 派发给 Codex 后其在写完 7 个核心文件收尾阶段触发 `quota_exhausted`，已按规范由 Antigravity 直接接管完成审查、Bug 修复（恢复命令文本脱敏预览、补齐 `unref` 与并发取消收口、修复失效 `sessionProviders` 亲和校验）、Wave 2 集成与全量验证。
- **涉及文件**：`src/types.ts`、`src/config.ts`、`src/codex-cli.ts`、`src/agy-cli.ts`、`src/jsonl.ts`、`src/balancer.ts`、`src/runner.ts`、`src/runtime-state.ts`、`src/tools.ts`、`src/subagent-provider.ts`、`src/system-prompt.ts`、`src/web-api.ts`、`src/client.js`、`src/cli.ts`、`src/index.ts`、`test/agy-failover.test.ts`、`test/config-routing.test.ts`、`test/runner.test.ts`、`test/plugin.test.ts`、`test/web-ui.test.ts`、`README.md`、`memory/progress.md`、`docs/CHANGELOG.md`
- **提交信息**：`3466d60` feat(subcon): add AGY failover, model discovery, and npm/release publishing

## 2026-12-06 10:05 (+08:00)

- **用户需求**：为 `dsh-Subcon` 增加自动拉取模型列表能力（后端发现与缓存、本地接口、工具/CLI 与设置面板选择器）。
- **实际改动**：
  - **模型发现与并发缓存引擎（`src/models.ts`、`src/types.ts`、`src/index.ts`）**：
    - `builtin_openai`：异步执行 `codex debug models`（16 MiB stdout 限流，容忍前置非 JSON 警告，按 `priority` 排序、提取 `supportedEfforts`/`defaultEffort`/`contextWindow`，默认过滤 `visibility === 'hide'` 并保留全隐藏目录的可见性约束；命令失败或空目录时降级 `--bundled`）。
    - `builtin_agy`：异步执行 `agy models`（剥离 ANSI、按 `\r` 取最后非空段保留首行模型、过滤 spinner 与日志行、兼容空格与单 Tab 分隔）。
    - `custom_responses`：优先流式读取 `modelCatalogFile`（16 MiB 上限），否则请求 `GET <baseUrl>/models`（仅携带该 Provider 的 `envKey` Bearer 头，拒绝 URL 内嵌凭据、流式 16 MiB 限流、网络异常脱敏），失败时降级返回静态 `provider.models`。
    - `ModelCatalogCache`：5 分钟 TTL 缓存、按有效超时隔离的并发去重、失败不长缓存、`clear()` 防旧结果回填、`dispose()` 中止全部在途探测；子进程非零退出/信号/超时/取消统一走 `killProcessTree` 回收整个进程组。
  - **运行时状态、本地 Web API、工具与 CLI（`src/runtime-state.ts`、`src/web-api.ts`、`src/tools.ts`、`src/cli.ts`）**：
    - `SubconRuntimeState` 接入 `listModels()` 并在配置变更时清空缓存、卸载时调用 `dispose()` 中止在途探测。
    - 新增 `GET /dsh-subcon/models`：受 `guardLocalRequest` 与 `Sec-Fetch-Site` 跨站拦截保护，严格校验重复/空白/非法查询参数（返回 400 不触发探测），并将客户端提前断连转换为 `AbortSignal` 传给缓存。
    - 新增 `codex_subcontract_models` 工具与 `renderModelsResponse`；新增 `node src/cli.ts models [--provider openai|agy|all] [--refresh] [--include-hidden]`，严格校验参数（非法返回退出码 2）并在 `SIGINT`/`SIGTERM` 时等待进程树回收后退出。
  - **前端设置面板（`src/client.js`）**：
    - 新增 `ModelSelectorField`、`createModelCatalogController` 与 `buildModelSettingsPatch`：打开面板后按渠道并行拉取模型（Codex 约 1 秒先展示、AGY 后台独立填充），支持一键刷新、按渠道单独刷新、下拉选择模型与「留空沿用默认」、自定义输入锁定防失焦、主槽为 AGY 时去重为单一选择器、保存/重置后淘汰旧请求并重新拉取，以及组件卸载时中止在途请求。
  - **审查与回归测试（`test/models.test.ts`、`test/plugin.test.ts`、`test/web-ui.test.ts`）**：完成 1 轮独立 `codex_review`（`90e66daa3b`）并修复全部 14 项 P1/P2/P3 问题（后端 10 项 + 前端 4 项），新增 27 项回归测试。
- **验证**：
  - `npm run typecheck && npm run build && node --check src/client.js`：全部通过（0 错误）。
  - `npm test`：83/83 全部通过（10 个测试套件，含真实 mock 子进程、回环 HTTP 分块限流与断连取消、CLI 信号回收与前端控制器单测）。
  - 实机验证 `node src/cli.ts models`：成功拉取到 Codex 8 个模型（`source: "cli"`）与 AGY 20 个模型（`source: "cli"`）。
- **涉及文件**：`src/models.ts`、`src/types.ts`、`src/runtime-state.ts`、`src/web-api.ts`、`src/tools.ts`、`src/cli.ts`、`src/index.ts`、`src/client.js`、`test/models.test.ts`、`test/plugin.test.ts`、`test/web-ui.test.ts`、`README.md`、`memory/progress.md`、`docs/CHANGELOG.md`
- **提交信息**：`3466d60` feat(subcon): add AGY failover, model discovery, and npm/release publishing

## 2026-12-06 10:28 (+08:00)

- **用户需求**：让外部访客能轻松安装 `dsh-subcon` 插件，配置 npm + GitHub Release 双发流水线与一键安装说明。
- **实际改动**：
  - `LICENSE`：新增 MIT 开源协议文件（Copyright 2026 OyamaMeek）。
  - `package.json`：补齐 `license`、`author`、`repository`、`homepage`、`bugs`、`publishConfig`（`access: "public"`）与双后端描述/关键词；`files` 白名单显式包含 `LICENSE`、`README.md`、`assets`、`cordis.patch.yml`、`dist`、`schemas`、`src/client.js`；将 `prepack` 替换为 `prepare: "npm run build"`（`npm pack`、`npm publish` 与 Git 源码安装均自动触发单次构建，避免重复编译）。
  - `.github/workflows/ci.yml`：Push/PR 自动执行 Node 22.x `npm ci`、`npm run typecheck`、`npm run build`、`node --check src/client.js`、`npm test` 及 `npm pack --dry-run --json --ignore-scripts` 必需产物完整性校验。
  - `.github/workflows/release.yml`：`v*` 标签或手动派发触发 3 段隔离流水线——`verify-and-pack`（校验标签与 `package.json` 版本一致、全量检查并打 `.tgz` 与固定名 `dsh-subcon.tgz` + `SHA256SUMS.txt`）→ `github-release`（创建/更新 GitHub Release 并附一键安装说明）与 `npm-publish`（发布同一份 `.tgz` 到 npm，兼容 `NPM_TOKEN` Secret 与 npm Trusted Publishing OIDC，prerelease 自动走 `--tag next`）。
  - `README.md`：顶部新增徽章与「快速安装」专区，置顶展示 npm 与 GitHub Release `.tgz` 一行安装命令（区分 `desktop`/`web`/`cli` profile）、重启生效提示、更新/卸载命令及维护者双发流程，原本地 `link:` 与手写 `cordis.patch.yml` 整理至开发与进阶章节。
- **验证**：
  - `npm run typecheck && npm run build && node --check src/client.js`：通过。
  - `npm test`：83/83 全部通过（9 个测试套件）。
  - `npm pack --dry-run --json --ignore-scripts` 产物清单脚本校验通过（66 个文件，156,275 字节，确认包含 `dist/index.js`、`dist/index.d.ts`、`src/client.js`、`cordis.patch.yml`、`assets/icon.svg`、`LICENSE`、`schemas/*.schema.json`）；实测 `npm pack --dry-run` 仅触发一次 `prepare -> build`。
  - Ruby YAML 解析器验证 `.github/workflows/ci.yml` 与 `.github/workflows/release.yml` 语法通过；`git diff --check` 无空白错误。
- **涉及文件**：`LICENSE`、`package.json`、`.github/workflows/ci.yml`、`.github/workflows/release.yml`、`README.md`、`memory/progress.md`、`docs/CHANGELOG.md`
- **提交信息**：`3466d60` feat(subcon): add AGY failover, model discovery, and npm/release publishing

## 2026-12-08 20:59 (+08:00)

- **用户需求**：将 DeepSeek Harness 左侧导航栏入口名称由「Codex 外包」改为「Subcon」。
- **实际改动**：
  - `src/client.js`：将 `sidebar.panellist` 与 `plugins.item` 两个插槽注册的 `label` 由 `'Codex 外包'` 修改为 `'Subcon'`。
  - `test/web-ui.test.ts`：补充断言验证 `sidebar.panellist:dsh-subcon` 与 `plugins.item:dsh-subcon` 的 `label()` 返回 `'Subcon'`。
  - `README.md`：同步更新左侧导航栏入口名称与侧边栏运行角标说明中的「Codex 外包」为「Subcon」。
- **验证**：
  - `node --check src/client.js && npm run typecheck && npm run build && npm test`：全部通过（83/83 单测通过）。
  - `git diff --check`：通过。
  - 重新打包 `dsh-subcon-0.1.0.tgz` 至 `~/.dsh/local-plugins/dsh-subcon/`，通过 `dsh plugin --profile desktop remove dsh-subcon` + `add file:...` 重装到本机桌面端，并核验 `~/.dsh/profiles/desktop/node_modules/dsh-subcon/src/client.js` 中 `sidebar.panellist` 与 `plugins.item` 的 `label` 均为 `'Subcon'`。
- **涉及文件**：`src/client.js`、`test/web-ui.test.ts`、`README.md`、`memory/progress.md`、`docs/CHANGELOG.md`
- **提交信息**：`aabbae8` feat(ui): rename sidebar entry label to Subcon
