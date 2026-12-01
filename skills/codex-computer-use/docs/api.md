# 电脑使用 API 速查

## 1. Host 工具

### `codex_computer_js`

在电脑专用 worker 的持久 JS REPL 中执行代码。

| 参数 | 规则 |
|---|---|
| `title` | 必填、非空。用一句短语描述当前意图，包含目标应用；不要在标题中放秘密或大段结果。 |
| `code` | 必填 JavaScript，支持顶层 `await`。顶层变量可跨调用复用，重复声明由 REPL 处理。 |
| `reset_repl` | 可选。为 `true` 时清空 JS 变量绑定；不等于停止 worker，也不应被用来绕过审批或观察失效。 |
| `timeout_ms` | 可选，限制本次代码执行时间；不要把长等待当作同步界面的首选方式。 |
| `confirm` | 高风险动作当刻设为 `true`，强制人工确认。 |
| `reason` | 配合操作目的与影响范围，尤其在 `confirm: true` 时写清楚。 |

`codex_computer_status` 只做运行时与 worker 诊断；`codex_computer_stop` 只显式停止当前会话的电脑 worker。两者都不是每个任务的固定前后置步骤。

## 2. 受控 `cua` facade

常用入口：

- `await cua.getState()`：获取应用、窗口和初始 UI 状态（结构为 `{ apps, browsers }`，窗口在 `apps[].windows` 内）。
- `await cua.getApp({ windowId })`：绑定清单中已有窗口，返回受控 `app`。
- `await cua.launchApp('mspaint.exe')`：受控启动应用；返回启动后的窗口清单，敏感应用仍被硬拦截。
- `cua.listApps()` / `cua.listWindows()`：运行时文档明确提供时用于补充清单；仍在 JS 中过滤输出。

沙箱只开放受控接口。不要尝试取得原始 `sky`、原始电脑客户端、任意 RPC、原生管道或进程环境；这些不是模型 API。

## 3. `app` 观察与动作

观察：

- `await app.getAXState(options?)`：读取无障碍状态，默认尽可能返回增量 diff；在 JS 内过滤 AX 树时传 `{ emit: false }` 可避免整树输出刷屏。
- `await app.getScreenshot()`：获取视觉状态。
- `await app.getAXStateAndScreenshot(options?)`：确实同时需要两类信息时使用。
- `disableDiffing: true`：仅在当前 diff 不足以定位问题、确需完整状态时传入。

动作：

- `click`、`drag`、`scroll`
- `paste`、`pressKey`、`typeText`

参数以运行时返回文档为准。观察 API 自带稳定等待与输出，不要再包裹固定 `setTimeout`，也不要对同一结果重复打印。动作完成后用新观察验证。

## 4. 文本与图片输出

- `nodeRepl.write(value)`：输出简洁文本或经过筛选的结构化值。
- `await nodeRepl.emitImage(image)`：输出运行文档允许的图片输入。
- 原生观察方法已经产生的输出不要再次包装；不要转储图片字节、base64 或大型状态对象。
- 在 JS 侧做 `find` / `filter` / 字段裁剪，只写回决策所需的信息。

## 5. REPL 生命周期

变量持久化用于保留 `app`、筛选结果和少量任务状态，不用于永久保存凭据或敏感数据。绑定失效时重新观察，不要用 `reset_repl` 伪装成新授权。用户停止会话后，所有旧变量和观察都视为不可继续使用。

## 6. 旧离散工具（仅显式启用时）

`codex_computer_read` / `codex_computer_action` 是兼容入口，不是默认主路径。启用旧工具时：

- `text_mode: 'focus'` 默认只返回焦点和常用控件摘要；worker 仍保留控件索引供后续动作使用。
- `text_mode: 'tree'` 返回更完整控件树；`text_mode: 'none'` 不向模型返回树文本。
- `query` 按控件或窗口的关键字段做大小写不敏感过滤，用来缩小结果，不应反复倾倒全树。
- 旧工具中的 `element_index`、截图 id 和观察引用同样会过期；动作前检查最近一次观察。
