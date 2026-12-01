---
name: codex-browser-use
description: 通过 ChatGPT 扩展接管本机 Chrome 或 Edge 外部浏览器，检查运行环境、选择标签页并以无障碍树优先的方式自动化网页任务。
---

# Codex Browser Use

外部浏览器任务优先使用本技能。不要因为网页上有点击目标就退回电脑截图坐标操作；只有浏览器运行时明确不可用时才报告阻塞并讨论替代方案。

## 工具入口

- `codex_browser_status`：只读检查运行时、浏览器、扩展、原生消息宿主和 worker；仅询问可用性时使用，不连接标签页。
- `codex_browser_setup`：有具体外部浏览器任务时初始化会话并申请浏览器访问授权，返回 backend 与已打开标签页。
- `codex_browser_js`：在持久 REPL 中观察和操作标签页。每次提供简短、非空的 `title`，说明当前页面任务。
- `codex_browser_stop`：用户明确要求结束本会话浏览器运行时与授权通道时使用。

## 操作基线

1. 通过 `cua.getState()`、`cua.getTab()` 或 `cua.createBrowserTab()` 取得目标标签页；未经授权不得接管既有登录态标签页。
2. 优先使用 `tab.getAXState()` 的编号和增量 diff，再选择 `tab.click`、`tab.paste`、`tab.typeText`、`tab.pressKey`、`tab.setValue` 等稳定接口。
3. 将确定动作与后续 `await tab.getAXState()` 合并；不要用固定等待或反复全页截图代替状态判断。
4. 需要用户保留完成页面时调用 `tab.markDeliverable()`。需要登录、验证码或其他人工步骤时按 handoff 协议停止。

按需阅读[浏览器操作规程](docs/guidance.md)了解 AX、人工接管和既有会话限制；提交、支付、凭据、权限或敏感数据操作前必须阅读[确认与安全规则](docs/confirmations.md)。不要提前加载不需要的文档。
