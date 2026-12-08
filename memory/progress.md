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
- [x] 内置盘独立安装（2026-12-05 14:01）：新增 `tsconfig.build.json` 并将 `package.json` 主入口切为编译产物 `dist/index.js`（解决 Node.js 禁止在 `node_modules/` 下直接执行 `.ts` 的 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），打包至 `~/.dsh/local-plugins/dsh-subcon/dsh-subcon-0.1.0.tgz` 并以非软链实体目录安装进 `desktop` profile，脱离外置盘挂载时序依赖。
- [x] 默认配置调整（2026-12-05 17:27）：`defaultSandbox` 默认改为 `danger-full-access`、`defaultEphemeral` 默认改为 `false`，其余默认项核对与目标一致；同步更新前端回退逻辑、提示词、工具描述、README 与单测，`npm run typecheck && npm run build && npm test`（51/51）与 `dry-run` 均通过。
- [x] 默认主动派单策略与重新安装（2026-12-05 17:52）：强化 `src/system-prompt.ts` 与 `src/tools.ts`，明确主代理负责摸底/拆包/验收、开发/重构/排错/测试/脚本/文档/审查默认主动外包给 Codex（无需用户提醒）及豁免边界；补齐 `test/plugin.test.ts` 回归断言；`npm run typecheck && npm run build`、全部 51 项单测与 `node --check src/client.js` 通过；重打 `.tgz` 并重装进本机 `desktop` profile，已核验解压产物包含新提示词与 17:27 默认配置。待重启 DeepSeek Harness 生效。
- [x] AGY 外包支持 + Codex/AGY 负载均衡与自动故障转移（2026-12-05 18:30）：实测本机 `agy` CLI 协议（`--input-format stream-json --output-format stream-json --disable-slash-commands`），新增 `src/agy-cli.ts`、`src/balancer.ts` 与 `test/agy-failover.test.ts`，泛化 `src/types.ts`、`src/config.ts`、`src/jsonl.ts`、`src/runner.ts`、`src/runtime-state.ts`、`src/tools.ts`、`src/subagent-provider.ts`、`src/system-prompt.ts`、`src/web-api.ts`、`src/client.js`、`src/cli.ts` 与 `src/index.ts`；默认开启 `load_balance`（`least_busy`）+ `failoverEnabled`（双向故障转移 + 熔断冷却 + half-open 试探 + `resume` 会话亲和）；`npm run typecheck && npm run build`、56/56 全量测试、`node --check src/client.js` 与实机 `health`/`dry-run` 均通过。
- [x] 自动拉取模型列表（2026-12-06 10:05）：新增 `src/models.ts` 与 `test/models.test.ts`，支持 `codex debug models`（含 `--bundled` 降级与 `visibility: hide` 约束）、`agy models`（ANSI 与 `\r` spinner 清理 + 单 Tab 兼容）及 `custom_responses`（`modelCatalogFile` / `GET <baseUrl>/models` 16 MiB 流式限流、禁止 URL 内嵌凭据与全链路脱敏）；`ModelCatalogCache` 提供 5 分钟 TTL、按有效超时隔离的并发去重与 `dispose()` 在途取消；打通 `GET /dsh-subcon/models`（含 `Sec-Fetch-Site` 拦截、严格 query 校验与断连中止）、`codex_subcontract_models` 工具、`node src/cli.ts models`（含参数校验与 `SIGINT`/`SIGTERM` 进程树回收）与前端面板 `ModelSelectorField` / `createModelCatalogController`（按渠道并行拉取、下拉+手动输入锁定防失焦、主槽 AGY 去重、保存/重置淘汰旧请求与卸载中止）。完成 1 轮独立 `codex_review` 并修复全部 14 项 P1/P2/P3，`npm run typecheck && npm run build && node --check src/client.js && npm test`（83/83）及实机 `node src/cli.ts models` 均通过。
- [x] npm + GitHub Release 双发与一键安装配置（2026-12-06 10:28）：新增 MIT `LICENSE`、补齐 `package.json` 开源/发包元数据并将 `prepack` 收敛为 `prepare: "npm run build"`、新增 `.github/workflows/ci.yml` 与 `.github/workflows/release.yml`（`verify-and-pack` → `github-release` + `npm-publish` 权限隔离双发，支持 `NPM_TOKEN` 与 OIDC Trusted Publishing，产物为版本 `.tgz` + 固定名 `dsh-subcon.tgz` + `SHA256SUMS.txt`）、重构 `README.md` 置顶 npm/Release 一键安装与升级说明；验证 `typecheck`/`build`/`npm test`（83/83）/`npm pack --dry-run` 清单校验与 YAML 语法全部通过。待提交推送、配置 npm 发布权限并打首个 tag 触发发布。
- [x] 侧边栏入口更名为 `Subcon`（2026-12-08 20:59）：`src/client.js` 将 `sidebar.panellist` 与 `plugins.item` 的 `label` 从 `Codex 外包` 改为 `Subcon`，同步更新 `test/web-ui.test.ts` 断言与 `README.md` 说明；`node --check src/client.js && npm run typecheck && npm run build && npm test`（83/83）通过；已重新打包并重装进本机 DSH `desktop` profile，核验解压后的 `src/client.js` 已生效，待重启 DeepSeek Harness 生效。
