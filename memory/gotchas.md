# 可复用注意事项

- `test/web-ui.test.ts` 通过 `vm.runInNewContext` 加载 `src/client.js`，沙箱必须显式注入 `AbortController`（浏览器有、VM 没有），否则轮询路径抛 `ReferenceError`。
- 断言定时器清理要观察假时钟里的活动句柄数；只断言 `fetchCalls` 无法区分「已 clearInterval」与「连接为 live 时提前返回」。
