# Ticket P10-08 · 浏览器 IPC JSON 序列化清洗、跨轮生命周期诊断与卡片元数据修复

- **所属阶段**：P10 实机对照精修
- **负责工作包**：WP-3 / WP-1（浏览器 worker、LiveCapture 与 Host 生命周期/工具适配）
- **状态**：已完成（Lead 审阅通过，2026-12-02）
- **前置证据**：2026-12-02 实机对照原生 Codex（`rollout-2026-12-02T14-36-00-01a23577-9b5d-7e42-a891-b33d7b87ace6.jsonl`）与本插件（`session.v4.jsonl`）

## 1. 背景与实证根因

2026-12-02 实机对照「在 Edge 腾讯元宝新建对话并发送 `hello world`」发现 2 项阻断/高优缺陷（P0 + P1）：

1. **P0 · 所有浏览器写操作必报 `IPC 成功结果不是合法 JSON`，且连锁导致预览帧全灭**：
   - `@oai/browser-desktop/scripts/browser-service-core.mjs` 的 `afterSubmittedCodeHook` 在每次非只读动作（`tab.ax.click` / `tab.ax.typeText` 等）后调用 `nodeRepl.setResponseMeta(...)`，其中 `n7e()` 会构造 `history: { provider, browser_id, screenshot: ... || void 0 }`，当 `canPersist !== true` 时 `screenshot` 显式为 `undefined`。
   - `src/browser/node-repl-adapter.mjs:52-99` 的 `sanitizeResponseMeta()` 未剥离 `undefined` 对象键，也未将数组内 `undefined` 或非有限数值（`NaN`/`Infinity`）转为 `null`；`recordNotification()` 也未对对象做 JSON 清洗。
   - `src/shared/ipc.mjs:567` 在 worker 发送前执行 `validateWorkerMessage()` → `isJson(message.value)`，因 `isJson(undefined) === false` 在 `JSON.stringify` 之前抛出 `IPC_PROTOCOL_ERROR: 'IPC 成功结果不是合法 JSON。'`，被 `ipc.mjs:641` 转为错误帧回传。
   - 结果：3 次写操作（点击新建对话、输入文本、点击发送）明明都在 Edge 执行成功，却全部向模型报假错，同时丢弃了 `tab.ax.write()` 输出、`_cxu_preview.frame` 预览截图帧（全程 `0` 张 `frameRef`）和 `meta.cxu`，迫使模型多做 4 次只读补救步骤。
2. **P1-A · 跨 Turn 生命周期可观测性缺口 & 纯 JS 报错误标 `OUTCOMES.UNKNOWN`**：
   - `src/host/lifecycle.mjs:91-94` 用 `Promise.allSettled([browserPool.endTurn(...), computerPool.endTurn(...)])` 包裹 `endTurn`，静默吞掉了所有 `endTurn` 拒绝与钩子 `errors`；`disposeSession` 也不区分 `agent/disposed` 与 `session/disposed` 记录日志，导致跨轮间隙（142s）worker 为何被销毁重建无从排查。
   - `src/browser/worker.mjs` 在 `codex_browser_js` 尚未发出任何 `rawBrowserRpc` 就抛出同步 JS 异常（例如 worker 重启后首行 `ReferenceError: browser is not defined`）时，`describeBrowserError` 默认赋予 `OUTCOMES.UNKNOWN`，向模型输出误导性的「操作结果未知，禁止自动重试」。
3. **P1-B · `BrowserUseCard` 元数据质量缺陷**：
   - `tab_ax_get_state` 响应文本首行自带 `Browser tab: <id>, Title: "<title>", URL: "<url>".`，但 `LiveCaptureSession` 未解析，且不同 `codex_browser_js` 调用间不继承最近已知 `browserName` 和标签页 `(title, url)`，导致：
     - `L37`（`列出已打开的标签页`）与 `L65`（`检查会话状态`）丢失 `meta.cxu.app`；
     - `L70`、`L90`、`L95` 的 `meta.cxu.detail` 泄露底层内部 RPC 名 `"tab_ax_get_state"`。

## 2. 冻结规格

### 2.1 P0 · 严格 JSON 清洗（`src/browser/node-repl-adapter.mjs`）

1. **`sanitizeResponseMeta(value, depth = 0, ancestors = new Set())`**：
   - `value === null || typeof value === 'boolean'`：原样返回。
   - `value === undefined`：返回 `undefined`（由父容器裁剪）。
   - `typeof value === 'number'`：返回 `Number.isFinite(value) ? value : null`。
   - `typeof value === 'bigint'`：保持返回 `` `${value}n` ``；`string`、`ArrayBuffer.isView`、depth/circular 保护保持现有规则。
   - `Array.isArray(value)`：逐项递归，结果若为 `undefined` 转为 `null`（与 `JSON.stringify` 一致）。
   - 普通/对象值：遍历 `Object.entries(value)`，若 `v === undefined` 或递归结果 `sanitized === undefined` 则**跳过该键**，绝不写入 `out[k] = undefined`。若对象是 `Date`，转为合法 ISO 字符串（无效日期转 `null`）；若为 `URL`，转为字符串。
2. **`recordResponseMeta(meta)`**：
   - 对 `meta` 执行 `sanitizeResponseMeta(meta)`，仅在结果为非数组对象时逐键写入非 `undefined` 值到 `collector.responseMeta`。
3. **`recordNotification(item)`**：
   - 字符串保持现有 JSON 解析 / 截断逻辑；解析后的对象或直接传入的非字符串 `item` 经 `sanitizeResponseMeta()` 清洗，若清洗结果为 `undefined` 则忽略，确保 `collected.notifications` 永远通过 `isJson()`。

### 2.2 P1-A · 生命周期日志加固与零 RPC 错误 `outcome` 精确化

1. **`src/host/lifecycle.mjs`**：
   - `turn/end` 中检查 `Promise.allSettled([browserPool.endTurn(sessionId, turnId), computerPool.endTurn(sessionId, turnId)])` 的每项结果：
     - `status === 'rejected'` 时记录 `logger?.warn?.(...)`（标明 `browser`/`computer`、`turnId` 与精简错误信息）；
     - `status === 'fulfilled'` 且 `value?.errors?.length > 0` 时记录 `logger?.warn?.(...)`（标明面、`turnId`、钩子错误数与首条摘要）。
   - `disposeSession(sessionId, reason)` 区分 `agent/disposed` 与 `session/disposed` 触发源；当实际停掉了活跃的 browser 或 computer worker 时记录 `logger?.info?.(...)`。
   - **不修改 `TURN_TIMEOUT = 5000` 及 `agent/disposed` 清理契约**（保持 `docs/contracts/ipc.md` 与 `test/ipc.test.mjs` / `test/p6-lifecycle-regression.test.mjs` 全部约束不变）。
2. **`src/browser/worker.mjs`**：
   - 在 `handleJs()` 的调用上下文中统计本次调用是否执行过至少一次实际浏览器 RPC（`rpcCount`；预览截帧不计入或计入均可，但只在实际调用 `rawBrowserRpc` 发起命令时递增）。
   - 当 `evaluator.evaluate()` 失败且 `rpcCount === 0`（确认未发出任何浏览器 RPC）、且错误本身未显式指定 `outcome`（非 `UnifiedError`）时，向 `describeBrowserError` 传入/修正为 `OUTCOMES.NOT_EXECUTED`（例如 `ReferenceError: browser is not defined` 或语法/类型错），避免输出误导性的「操作结果未知，禁止自动重试」。
   - 一旦 `rpcCount > 0`，仍严格维持 `OUTCOMES.UNKNOWN`（fail-closed 不变）。

### 2.3 P1-B · `BrowserUseCard` 元数据持久与去噪

1. **`src/browser/live-capture.mjs` + `src/browser/worker.mjs`**：
   - **解析 `tab_ax_get_state` 头部**：在 `LiveCaptureSession.observeRpc()` 处理 `type === 'tab_ax_get_state'` 成功时，若返回文本（`typeof summary === 'string' ? summary : typeof summary?.state === 'string' ? summary.state : undefined`）首行匹配 `Browser tab: <id>, Title: "<title>", URL: "<url>"`（支持标题内包含转义引号 `\"` 或普通文本），提取 `title` 与 `url` 更新到 `selectTab({ browserId, tabId, title, url })`。
   - **同 worker 跨调用记忆**：`startBrowserWorker` 维护轻量的 `sessionMemory = { browserName: undefined, tabMeta: new Map() }`（`tabMeta` 上限 64 条 FIFO 淘汰，在 `releaseRuntime()` 时清空），通过可选构造参数传入 `LiveCaptureSession`（未传时默认独立内存，保证既有单测 100% 兼容）：
     - `rememberBrowser()` / `selectTab()` 更新 `sessionMemory.browserName`（当确定具体浏览器名时）与 `sessionMemory.tabMeta`（记录/更新对应 `tabKey` 的 `{ title, url }`；导航类 RPC 清除旧值）。
     - 当 `selectTab()` 命中已有 `tabKey` 且本次未带 `title`/`url`（非导航清空）时，从 `sessionMemory.tabMeta` 回填该标签页的 `title`/`url`。
     - `preview()` 若本轮没有产生 `browserName`，但 `sessionMemory.browserName` 存在（或 `browserNames.size === 1`），则回填 `browserName`，使 `meta.cxu.app` 在无 `browser_get`/`tab_*` RPC 的调用中保持稳定。
   - **保持 `capture.preview().lastAction` 字段语义不变**（兼容 `test/browser-worker.test.mjs:205` 等单测）。
2. **`src/host/tools.browser.mjs`**：
   - 构造 `extras.detail` 时优先 `preview.pageTitle || preview.pageUrl`；当两者都缺失而回退到 `preview.lastAction` 时，过滤掉内部机器 RPC 名（匹配 `/^(?:tab_|browsers?_|playwright_)/i`），不向 `meta.cxu.detail` 泄露 `"tab_ax_get_state"`、`"tab_screenshot"` 等内部命令名；保留 `click` / `navigate` 等可读动词（兼容 `test/host-tools.test.mjs:376`）。

## 3. 写域（Write Scope）

- `src/browser/node-repl-adapter.mjs`
- `src/browser/live-capture.mjs`
- `src/browser/worker.mjs`
- `src/host/lifecycle.mjs`
- `src/host/tools.browser.mjs`
- `test/browser-config-repl-images.test.mjs`
- `test/browser-live-capture.test.mjs`
- `test/browser-worker.test.mjs`
- `test/host-lifecycle.test.mjs`
- `test/host-tools.test.mjs`
- `docs/tickets/P10-08-browser-ipc-json-and-meta-fixes.md`（回填交付证据）

**禁止修改**：`client/`、`src/shared/ipc.mjs`（保持 IPC 协议校验严格性不变）、`docs/TRACKER.md`（由 lead 审阅后统一更新）、`~/.codex` 与 Codex 安装目录。

## 4. 验收标准

1. **P0 端到端回归测试**：在 `test/browser-worker.test.mjs` 中模拟真实 `@oai/browser-desktop` 的 `afterSubmittedCodeHook` 调用 `nodeRepl.setResponseMeta({ 'codex/browserUse': true, 'codex/toolSurface': { kind: 'browserUse', backend: 'chrome', browserFamily: 'edge', browserId: '1', history: { provider: 'chrome', browser_id: '1', screenshot: undefined } } })` + `tab.ax.click` + `captureFrame`，经 `startBrowserWorker` + `createWorkerProtocol` + `validateWorkerMessage`（`isJson`）全程成功返回，无 `IPC_PROTOCOL_ERROR`，且 `outputs` 与 `_cxu_preview.frame` 完整保留。
2. **`sanitizeResponseMeta` / `recordNotification` 单测**：覆盖对象 `undefined` 键剔除、数组 `undefined` → `null`、`NaN`/`Infinity` → `null`、嵌套 `history.screenshot: undefined`、`Date`/`URL` 与 `emitContentItem` 含 `undefined` 对象，验证所有输出均通过严格 JSON 校验。
3. **P1-A 单测**：
   - `lifecycle.test.mjs` 验证 `browserPool.endTurn` 拒绝或返回非空 `errors` 时写入 `logger.warn`，`agent/disposed`/`session/disposed` 实际停止 worker 时写入 `logger.info`；
   - `browser-worker.test.mjs` 验证未发 RPC 前的 `ReferenceError: browser is not defined` 返回 `outcome: 'not_executed'`（不提示“操作结果未知”），而发过 RPC 后的错误仍保持 `outcome: 'unknown'`。
4. **P1-B 单测**：
   - `browser-live-capture.test.mjs` 验证 `tab_ax_get_state` 头部解析出 `pageTitle` / `pageUrl`（含中文与引号）、跨调用保留 `browserName` 与标签页标题/URL、导航正确清空旧标题；
   - `host-tools.test.mjs` 验证 `preview.lastAction = 'tab_ax_get_state'`（无标题/URL）不会泄露到 `meta.cxu.detail`，而 `lastAction = 'navigate'` 仍保留 `detail: 'navigate'`。
5. **全量门禁**：`npm run check` exit 0、`npm test` 全部通过（0 失败）。

## 5. 交付证据（子代理完工后填写）

### 5.1 变更文件清单（均在 §3 写域内）

- **源码（5 个）**：
  - `src/browser/node-repl-adapter.mjs`：
    - `sanitizeResponseMeta()` 严格 JSON 清洗：剥离对象中的 `undefined` 键（不再写入 `out[k] = undefined`），数组（含稀疏数组）中 `undefined` 及非有限数值（`NaN`/`±Infinity`）转为 `null`，`Date` 转为 ISO 字符串（无效日期转 `null`），`URL` 经字符串规则清洗。
    - `recordResponseMeta()` 仅接受经清洗后的非数组对象并逐键写入非 `undefined` 值；`recordNotification()` 对 JSON 解析结果及非字符串对象同样经 `sanitizeResponseMeta()` 清洗并忽略 `undefined` 项；`runAfterSubmittedCodeHooks()` 统一以 `error?.message ?? String(error)` 收集钩子告警。
  - `src/browser/live-capture.mjs`：
    - 新增 `parseAxStateHeader()` 解析 `tab_ax_get_state` 响应文本首行 `Browser tab: <id>, Title: "<title>", URL: "<url>"`（支持中文与转义/普通引号），提取结果继续经由 `label()` 清理控制字符与 `cleanUrl()` 剥离凭据/query/hash 并限制 `http:`/`https:`。
    - `LiveCaptureSession` 接受可选 `sessionMemory`（默认独立 `{ browserName: undefined, tabMeta: new Map() }`，兼容既有单测）：在 `observeRpc()` / `selectTab()` 同步更新 `sessionMemory.browserName` 与 `sessionMemory.tabMeta`（上限 64 条 FIFO 淘汰，导航类 RPC 清除陈旧标题/URL），在无 `title`/`url` 入参时按 `tabKey` 回填；`preview()` 与 `action-start` 在本轮未产生 `browserName` 时回填 `sessionMemory.browserName`（或唯一 `browserNames`）。
  - `src/browser/worker.mjs`：
    - 维护同 worker 级 `sessionMemory` 传入 `LiveCaptureSession`，并在 `releaseRuntime()` 时连同 `browserNames` 一并清空。
    - 在 `onRpc` / `handleJs()` 追踪非预览 `rpcCount`；`evaluator.evaluate()` 失败且 `rpcCount === 0` 且错误未显式指定 `outcome`（非 `UnifiedError` / 非 `ACTION_OUTCOME_UNKNOWN`）时将 `outcome` 精确标为 `OUTCOMES.NOT_EXECUTED`；`rpcCount > 0` 维持 `OUTCOMES.UNKNOWN`。
  - `src/host/lifecycle.mjs`：
    - 新增 `briefDiagnostic()`（单行截断并经 `sanitizeDiagnosticText()` 脱敏 URL/凭据/token）。
    - `turn/end` 检查 `Promise.allSettled([browserPool.endTurn(...), computerPool.endTurn(...)])`：对 `rejected` 与非空 `value.errors` 分别输出 `logger?.warn?.(...)`（标明 `browser`/`computer`、`turnId`、错误数与首条摘要）。
    - `disposeSession(sessionId, reason)` 区分 `agent/disposed` 与 `session/disposed`，仅在实际停止活跃 `computer`/`browser` worker 时记录 `logger?.info?.(...)`（异常时记录 `logger?.warn?.(...)`），不改变 `TURN_TIMEOUT` 及既有清理契约。
  - `src/host/tools.browser.mjs`：
    - 构造 `extras.detail` 回退 `preview.lastAction` 时过滤 `/^(?:tab_|browsers?_|playwright_)/i` 内部 RPC 动词，保留 `click`/`navigate` 等可读动词。
- **测试（5 个）**：
  - `test/browser-config-repl-images.test.mjs`：新增 `P10-08 sanitizeResponseMeta and recordNotification produce strict IPC-valid JSON`（覆盖 `undefined` 键剔除、稀疏数组/`undefined`/`NaN`/`±Infinity` → `null`、`Date`/`URL`、`recordResponseMeta`/`recordNotification` 与 `validateWorkerMessage` 严格校验）。
  - `test/browser-live-capture.test.mjs`：新增 `P10-08 parses tab_ax_get_state header...` 与 `P10-08 persists browserName and tab metadata across LiveCaptureSession instances and clears on navigation`（含中文、转义引号、控制字符、URL 脱敏与协议过滤、跨调用记忆、导航清空、64 条 FIFO 淘汰）。
  - `test/browser-worker.test.mjs`：新增 P0 端到端回归测试（模拟 `afterSubmittedCodeHook` 写入含 `history.screenshot: undefined` 的 `response_meta` + `tab.ax.click` + `captureFrame` + `validateWorkerMessage`）与 P1-A 零 RPC `not_executed` vs 有 RPC `unknown` 回归测试；按 P10-08 规格更新既有两处断言（L210 后续纯 JS 仅继承 `{ browserName: 'fixture' }`；L448 零 RPC 抛错返回 `not_executed`）。
  - `test/host-lifecycle.test.mjs`：新增 `P10-08 lifecycle logs endTurn rejections/hook errors and distinguishes agent/session disposal of active workers`（验证 `warn` 脱敏、错误数摘要以及 `agent/disposed`/`session/disposed` 活跃停机 `info` 与空闲无噪音）。
  - `test/host-tools.test.mjs`：新增 `P10-08 filters internal browser RPC names from card detail while keeping readable verbs`（验证内部 RPC 不泄露而 `click`/`navigate` 保留）。

### 5.2 验证命令与结果

- `npm run check`：exit 0（`JavaScript 语法、插件清单、原生 Skill 镜像契约（D23）、本地化、图标与 Client 构建检查通过。`）
- `npm test`：exit 0，**445/445 通过（0 失败、0 跳过、0 取消）**。
- **Lead 复审与发包验收（2026-12-02）**：
  - 逐行复核 5 个源码文件 diff：严格符合 §2 规格与 §3 写域；`sanitizeResponseMeta`/`recordNotification` 消除全部 `undefined`/非有限数值；`parseAxStateHeader` 限制首行 4096 字符并经 `label()`/`cleanUrl()` 清洗；`rpcCount === 0` 精确区分 `not_executed` 而不削弱发过 RPC 后的 `unknown` fail-closed；`lifecycle.mjs` 脱敏日志不改动 `TURN_TIMEOUT` 与清理契约。
  - 独立复跑 `npm run check` exit 0、`npm test` **445/445 全绿**。
  - 重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（58 文件 / `214.5 kB`，SHA-1 `425228dea091793721b44e13fa247d8fe7b97a50`，含 `lib/client.js`，零 `skills/` 与 `commands.mjs`）。
