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
