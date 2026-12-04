# Progress

- [x] 调研 `references/codex-orchestrator-share/` 架构与 DeepSeek Harness (`dsh`) 插件接口
- [x] 与用户对齐 3 项核心架构决策（双通道接入、干净常规请求包装、聚焦核心链路+预留双槽扩展）
- [x] Phase 1: 脚手架与契约类型（`package.json`, `tsconfig.json`, `cordis.patch.yml`, `src/types.ts`, `src/config.ts`）
- [x] Phase 2: 核心执行引擎（`src/redaction.ts`, `src/schema-validator.ts`, `src/packager.ts`, `src/codex-cli.ts`, `src/jsonl.ts`, `src/runner.ts`, `schemas/`）
- [x] Phase 3: DSH 插件集成（`src/subagent-provider.ts`, `src/tools.ts`, `src/system-prompt.ts`, `src/index.ts`, `src/cli.ts`）
- [x] Phase 4: 自动化单测与集成测试
- [x] Phase 5: 独立 `codex_review` 终审、修复全部 P1/P2/P3 问题（25/25 回归测试通过）、文档与变更记录收口
- [x] 派单措辞中立化：`src/neutralize.ts` 规则表 + `packager` 接入 + `neutralizeFraming` 配置贯通（types/config/runtime-state/runner/system-prompt/client）+ 面板开关，37/37 测试通过
- [x] 提交并推送：`6b31c9e` → `origin/main`（37 文件，references/ 已忽略）
- [ ] 待验收：重启 dsh 后在「插件管理」确认「派单措辞中立化」复选框与 Dry-Run 预览的中立化效果

## 实时外包进度与中止

- [x] JSONL 进度解析、脱敏和三种可取消执行入口。
- [x] 运行记录、实时订阅及工具和子代理接入。并行运行数超过历史上限时仍保留活动记录和取消钩子。
- [x] 本地 SSE、连接清理及全量测试。真实 HTTP 验证收到 25 秒心跳，`npm test` 43 项通过。
- [x] 前端实时进度 UI 与侧边栏角标：`src/client.js` 接入单连接 SSE Store（断线降级轮询）、侧边栏脉冲运行角标、监控面板实时计时/进度条/当前命令/活动时间线/Token 用量，`npm test` 45/45 通过。
- [x] 步骤清单卡片与 4 点状态栏进度重设计：`src/jsonl.ts` / `src/runtime-state.ts` 接入 Codex `todo_list`/`plan` 结构化步骤解析、脱敏、即时推送与终态收口；`src/client.js` 重构监控面板为圆角步骤清单卡片（已完成灰底镂空勾选、进行中旋转圆环、未开始空心圆）+ 底部珊瑚橙 4 点动画与中文耗时状态栏（如「正在运行 命令 3分钟 29秒」），并支持无计划事件时由活动流自动去重派生步骤；监控卡片置顶展示，`npm test` 47/47 通过。
- [x] 类型链路收口（2026-12-04 20:43）：`src/neutralize.ts` 的 `findFramingMarkers` 改为返回 `FramingHit[]` 浅拷贝（公开 API 不收窄，TS4104 消除）；`package.json` 补 `typescript`/`@types/node` 与 `typecheck` 脚本，`tsconfig.json` 补 `types: ["node"]`；`npm run typecheck` 退出码 0。
- [x] 客户端 SSE/轮询竞态收口（2026-12-04 20:43）：`createRunsStore` 引入连接代次 epoch 与 `AbortController`，重连快照到达后旧 `/status` 响应被丢弃且请求被取消；`test/web-ui.test.ts` 注入 `AbortController` 并用可观测假定时器断言清理，`npm test` 50/50 通过。
- [x] README 同步实时进度界面、typecheck 命令与完整目录结构。
- [x] 对话内实时进度显示（2026-12-04 21:30）：`src/tools.ts` / `src/subagent-provider.ts` / `src/runtime-state.ts` 贯通 `callId` 与 `dshSessionId`；`package.json` 增加 `@deepseek-ai/dsh-client-ui-conversation` 与 `@deepseek-ai/dsh-client-ui-tool` 注入；`src/client.js` 注册 `tool.call.toolview`（4 个工具名内联渲染步骤清单卡片与 4 点实时状态栏）及 `conversation.input.dock`（自动按会话隔离并在内联卡片被折叠/隐藏时保底展示，通过 `inlineVisibilityStore` + `ResizeObserver` 避免重复），`npm run typecheck` 通过、`npm test` 51/51 通过。
- [x] 已本地提交：`a7bf11c`（含 20:43 类型与 SSE 竞态收口 + 21:30 对话内实时进度显示），尚未推送远端。
