# Verification Checklist

- [x] Node.js `node --test test/*.test.ts` 全部 28 项单元测试、Web API 安全与持久化测试及客户端模块加载测试通过
- [x] 在本机 `/Applications/DeepSeek Harness.app` 的真实 Cordis + `@deepseek-ai/dsh-tools` + `@deepseek-ai/dsh-system-prompt` + `webServer` 运行时中验证 `dsh-subcon` 零报错加载，确认 `src/client.js`、`assets/icon.svg`、6 个 `/dsh-subcon/*` 路由与 4 个工具全部就绪
- [x] 通过本机 `dsh plugin --profile desktop add link:/Volumes/SamsungSSD990PRO/GitHub/dsh-Subcon` 完成软链接安装（新增前端面板与图标已直接同步生效）
- [ ] 待用户重启 DeepSeek Harness 桌面端后在「设置 → 插件管理 → Codex 外包 / dsh-subcon」查看界面并验收

## 实时外包进度与中止

- 实际子进程测试覆盖事件转换、文本上限、自定义 provider 和隔离环境凭据脱敏、回调异常隔离及续跑、审查中止。
- 工具、运行时和本地 HTTP 测试覆盖实时进度、并发中止、终态隔离、SSE 鉴权、连接限制、推送和卸载。独立 HTTP 检查收到 25 秒心跳，确认插件卸载后 SSE 收到 EOF。
- `npm test` 43 项通过，涵盖设置重载后的配置恢复与运行记录清空。`git diff --check` 通过，`src/client.js` 无改动。
- `tsc --noEmit` 仅报告 `src/neutralize.ts:156` 的 TS4104，同一编译器在改动前基线复现该诊断。
