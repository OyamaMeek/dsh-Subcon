# dsh-Subcon 实现计划

## 目标
构建 DeepSeek Harness (`dsh`) 插件包 `dsh-subcon`，将 DSH 的子任务自动包装为**干净、自包含的常规用户请求**，通过零侵入的本机 `codex exec` / `codex exec resume` / `codex exec review` 外包给 Codex 完成。

## 已确认的需求决策
1. **双通道接入**：同时注册原生 `SubagentProvider`（接入 `ctx.subagents`，配合 `cordis.patch.yml` 挂载 `dsh-tool-subagent`）+ 专用外包工具集（`codex_subcontract`、`codex_subcontract_resume`、`codex_subcontract_review`、`codex_subcontract_health`）+ 系统提示词 SOP（`ctx.systemPrompt`）。
2. **干净常规请求包装**：去掉 Headless Worker / Subagent / Antigravity 角色头衔，将子任务整理成面向 Codex 的正常独立开发/通用请求（目标、背景、相关文件、验收标准、验证命令、自然交付要求）；默认返回清晰自然文本，按需支持 `--output-schema` / 结构化 JSON 输出（并在 DSH Subagent 传入 `outputSchema` 时自动启用）。
3. **核心外包链路 + 预留双槽扩展**：纯 TypeScript/ESM（零第三方运行时依赖），涵盖跨平台 `codex` 探测、`--ignore-user-config` + `--ephemeral` 零侵入隔离、双段超时（首事件 + 活动续期 + 总时长上限）、进程树回收、凭据隔离与全链路脱敏、JSONL 事件解析、错误分类与降级建议、以及可扩展主/副双槽路由架构（默认单槽本机 Codex 开箱即用）。

## 模块划分与接口契约
- **Phase 1 — 脚手架与契约类型**
  - `package.json`（ESM、`dsh.bundle.patch`、`peerDependencies` 宽松声明避免 DSH 严格版本冲突、`scripts`）
  - `tsconfig.json`、`cordis.patch.yml`、`.gitignore`
  - `src/types.ts`（配置类型、Provider/Slot 路由类型、DSH 宿主最小结构化兼容类型、执行结果与报告类型）
  - `src/config.ts`（默认配置、Schema 校验/规范化、主/副槽路由解析、自定义 Responses API 槽位预留）
- **Phase 2 — 核心执行引擎与请求包装**
  - `src/redaction.ts`（环境变量凭据收集、明文与 JSON 转义字符串全链路脱敏）
  - `src/packager.ts`（将子任务包装为干净的正常用户请求：engineering / general / resume / review + 可选结构化输出约定）
  - `src/codex-cli.ts`（跨平台 `codex` 探测含 Homebrew/nvm/fnm/volta 与 Windows `.cmd` 绕过、TOML 编码、CLI 参数构建、Git 仓库检测）
  - `src/jsonl.ts`（`codex exec --json` 事件流解析、最终回复提取、JSON 报告容错解码、错误分类器）
  - `src/runner.ts`（`spawn` 子进程执行、双段超时 first-event + idle + total、AbortSignal 联动、进程树强杀、`-o` 末消息兜底、临时目录清理）
- **Phase 3 — DSH Cordis 插件层**
  - `src/subagent-provider.ts`（实现 `SubagentProvider` & `SubagentRun`，支持 `registerProvider` / `provider` 双版本兼容、`outputSchema` 透传、`AbortSignal` 与 `dispose()` 清理）
  - `src/tools.ts`（注册 `codex_subcontract`、`codex_subcontract_resume`、`codex_subcontract_review`、`codex_subcontract_health`，兼容 `ctx.workingDirectory` 解析与 `dryRun`）
  - `src/system-prompt.ts`（通过 `ctx.systemPrompt.section` 注入外包编排 SOP 与 `retirement` 文本）
  - `src/index.ts`（导出 `name`、`inject`、`Config`、`apply(ctx, config)` 与全部公开 API）
  - `schemas/*.schema.json`（可选结构化报告 Schema：engineering / general / review）
- **Phase 4 — 自动化测试**
  - `test/packager.test.ts`（正常请求包装、无 subagent/worker 身份泄露、可选 JSON Schema）
  - `test/config-routing.test.ts`（默认单槽、双槽策略路由、非法配置校验、脱敏）
  - `test/runner.test.ts`（真实子进程运行 mock codex CLI：正常完成、JSONL 解析、首事件超时、空闲超时续期、AbortSignal 进程树终止、配额错误分类、dryRun、resume、review）
  - `test/plugin.test.ts`（完整 Cordis 模拟宿主：SubagentProvider 注册/执行/outputSchema/dispose、4 个工具注册与调用、SystemPrompt 注册与卸载）
- **Phase 5 — 构建、验证、审校与文档**
  - 运行完整测试与类型/语法校验、实机 `codex_subcontract_health` 与 `dryRun` 演练
  - 异构 Diff 审校
  - 编写 `README.md` 与追加 `docs/CHANGELOG.md`

## 边界与失败处理
- 绝不修改 `~/.codex/config.toml` 或 `~/.codex/AGENTS.md`；始终默认 `--ignore-user-config` 与 `--ephemeral`。
- 所有自定义 Provider API Key 必须自动写入 `shell_environment_policy.exclude` 并在输出/日志/错误信息中脱敏。
- `cwd` 必须校验存在且为目录；`worktree=true` 与 `review` 必须校验位于 Git 仓库中。
- 子进程必须使用独立进程组并在超时、取消、异常退出时彻底回收进程树并清理临时目录。
- 当 DSH 宿主中某可选服务（如 `systemPrompt` 或 `workingDirectory`）未加载时优雅降级，不阻断核心功能。

## 实时外包进度与中止

1. 通过实际子进程验证 JSONL 进度与脱敏，保持现有汇总结果和预览参数兼容。
2. 为三种执行计划提供可取消句柄，工具和原生子代理统一跟踪路由、进度和终态。
3. 运行记录和订阅仅保存在进程内。活动按最近 12 条限制，状态变更立即通知，同阶段计数合并发送，活动任务持续可中止。
4. 通过真实本地 HTTP 连接验证 SSE 鉴权、实时快照、连接上限和卸载。保留现有设置持久化路径，前端交由后续任务处理。
