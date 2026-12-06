# 可复用注意事项

- `test/web-ui.test.ts` 通过 `vm.runInNewContext` 加载 `src/client.js`，沙箱必须显式注入 `AbortController`（浏览器有、VM 没有），否则轮询路径抛 `ReferenceError`。
- 断言定时器清理要观察假时钟里的活动句柄数；只断言 `fetchCalls` 无法区分「已 clearInterval」与「连接为 live 时提前返回」。
- Node.js 原生 TypeScript 类型剥离不允许加载 `node_modules/` 路径下的 `.ts` 文件（报 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`）；发包或以 `.tgz` 安装进 DSH profile 的 `node_modules/` 时，必须通过 `tsconfig.build.json` 编译输出 `dist/*.js` 作为包入口。
- 从 `link:` 切换为 `file:` `.tgz` 安装时，需先 `dsh plugin --profile desktop remove dsh-subcon` 再 `add`，否则 pnpm 可能因版本号未变而保留旧软链。
