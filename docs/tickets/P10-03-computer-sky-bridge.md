# Ticket P10-03 · 电脑侧受控 `sky` 兼容层（彻底统一至 `import("@oai/sky")`）

- **所属阶段**：P10 Wave 2（D23）
- **负责工作包**：WP-2（电脑运行时）+ WP-1（电脑工具注册与状态映射）
- **状态**：已完成（Lead 审阅通过，2026-12-01）
- **依赖**：Wave 1 `P10-01` 与 `P10-02` 审阅通过

## 1. 背景与目标

按 **D23** 裁定（均采用方案一）：
- 桌面侧 Skill 已直接复用本机 Codex 原生 `plugins/computer-use`（`SKILL.md` + `docs/{guidance,api,confirmations}.md`），其全文面向 **`await import("@oai/sky")` → `sky.*`（Window2/Window3 API）**。
- 电脑侧 `codex_computer_js` 沙箱彻底统一为受控 **`import("@oai/sky")` → `{ sky }`**，**移除 `globalThis.cua` 双接口**，避免模型和代码维护两套语义。
- 保留我们在 `P9-S1` / `P9-04` / `D22` 中验证通过的全部基础设施：`NodeReplHost` + `@oai/sky/service` 独立 computer worker、私有 `CODEX_HOME`（语义化 `pluginsDisabled` 检查）、`end_turn` 暖连接（`warmHelper`）、17 条敏感应用硬拦截、Win/Meta 键拦截、窗口防漂移、D22 三档权限策略与 ActivityRow 渲染契约。

## 2. 冻结契约（严格对齐原生 `computer-use/docs/api.md`）

### 2.1 VM 沙箱暴露面

- **唯一模块导入**：`await import("@oai/sky")`（经 `P10-02` `__cxuImport` 在 VM 领域内构造并冻结 `{ sky }`）；导入任何其他模块名抛出 `UnifiedError`（`INVALID_ARGUMENT` / 安全策略拒绝）。
- **不再暴露 `globalThis.cua`**；原有 `nodeRepl.write(...)` / `nodeRepl.emitImage(...)` 保持只读可用；严禁暴露原始 `sky`、原始 `cua.computer`、原始 `nodeRepl.rpc`、`process`、`require` 或 Host 函数/Error。
- **受控 `sky` 对象（`Object.freeze`）方法签名**：
  - `target`: `'windows'`
  - `list_apps(): Promise<ListAppsApp[]>`
  - `list_windows(): Promise<Window[]>`
  - `get_window({ id, app? }): Promise<Window>`
  - `launch_app({ app }): Promise<void>`
  - `get_window_state({ window, include_screenshot = true, include_text = false, disable_diff? }): Promise<WindowState>`
  - `click({ window, element_index?, x?, y?, click_count?, mouse_button?, screenshotId? }): Promise<void>`
  - `press_key({ window, key }): Promise<void>`
  - `type_text({ window, text }): Promise<void>`
  - `scroll({ window, x, y, scrollX, scrollY, screenshotId? }): Promise<void>`
  - `set_value({ window, element_index, value }): Promise<void>`
  - `drag({ window, from_x, from_y, to_x, to_y, screenshotId? }): Promise<void>`
  - `perform_secondary_action({ window, element_index, action }): Promise<void>`
  - `activate_window({ window }): Promise<void>`
  - **Window3 动态协商附加方法**（仅当 `capabilities.protocol === 'window3'` 且 `setup.methods` 包含时暴露，与 `P9-S1` 一致不虚报）：`paste`、`select_text`、`move`。

### 2.2 `get_window_state` 截图与返回值契约（对齐原生 `guidance.md:144,209`）

- 默认 `include_screenshot = true`、`include_text = false`（完全对齐 `api.md:55-56`）。
- 底层返回截图二进制时：
  1. 自动通过 `host.recordScreenshot(...)` 记录，随本次 `codex_computer_js` 结果自动作为 DSH 图片附件返回给模型与 UI；
  2. 返回给 VM JS 侧的 `state.screenshots` **剥离所有二进制 / base64 载荷**，仅保留轻量化元数据：`{ id, width?, height?, zIndex?, label?, mediaType, bytes }`，使原生范例 `const screenshotId = observation.screenshots?.[0]?.id` 直接可用，且绝不因 JSON 序列化爆炸上下文。
- `state.accessibility`：请求 `include_text: true` 时原样透出结构化字段（`tree`、`focused_element`、`selected_text`、`selected_elements`、`document_text` 等），请求 `include_text: false` 时返回 `null`。
- `state.window`：返回经过校验的 `{ id, app, displayName?, title? }`。

### 2.3 Worker IPC 返回字段（保持 `contracts/ipc.md` 零破坏）

`action === 'js'` 返回结构保持不变：
```js
{
  ok: true,
  has_result: boolean,
  result?: unknown,
  outputs: string[],
  screenshots: [{ id, base64, mediaType, width?, height?, zIndex?, label? }],
  window?: { id?, app?, displayName?, title? },
  action?: string, // 最近一次主要动作名，便于 ActivityRow 精准展示
  capabilities: { protocol: 'window2' | 'window3', paste: boolean, disable_diff: boolean },
  reset_performed: boolean,
}
```

## 3. 写域（Write Scope）

- `src/computer/computer-cua.mjs`
- `src/computer/worker.mjs`
- `src/host/tools.computer.mjs`
- `src/host/status.mjs`
- `test/computer-cua-repl.test.mjs`
- `test/computer-worker.test.mjs`
- `test/host-tools.test.mjs`（仅更新涉及电脑工具描述或电脑 REPL 断言的段落；严禁修改浏览器断言段）
- `test/p6-lifecycle-regression.test.mjs`（仅更新 `READONLY_STATE_CODE` 适配原生 `import("@oai/sky")` → `sky.list_apps()`）
- 本 ticket「6. 交付证据」节

**严格禁止修改**：`src/shared/repl-eval.mjs`、`src/shared/discovery.mjs`、`src/host/skills.mjs`、`src/host/native-skills.mjs`、`src/browser/**`、`src/host/tools.browser.mjs`、`client/**`、`docs/TRACKER.md`、`docs/PLAN.md`。

## 4. 详细规格与安全要求

1. **底层驱动复用（零风险保留暖连接）**：
   - 继续沿用 `P9-S1` 已实证的 `NodeReplHost` + `@oai/sky/service`（私有 `CODEX_HOME`、语义化 `pluginsDisabled` 检查、`withSuspendedTimeout`、`end_turn` 暖连接与 worker 退出零残留）；不新增外部依赖、不引入 `SKY_CUA_NATIVE_PIPE`、不初始化任何 browser service，且 `status()` 字段向后兼容。
2. **完整安全守卫迁移至受控 `sky` 桥接**：
   - `list_apps()`：过滤掉敏感应用（`isSensitiveApp`）与不在 `allowedApps` 中的项，同时过滤各 `app.windows` 中的敏感窗口；缓存已知合法窗口表供后续校验。
   - `list_windows()`：仅返回 `visibleWindow(w)` 过滤后的窗口并记录已知窗口。
   - `get_window({ id, app })`：校验 `id` 合法性；禁止针对敏感应用或未放行 `allowedApps` 换取窗口；返回后经过敏感应用校验并更新已知窗口。
   - `launch_app({ app })`：校验 `app` 为非空字符串、通过 `assertNotSensitiveApp` 与 `allowedApps` 检查，走 `host.onAppApproval` 授权后执行。
   - 所有带 `{ window }` 的读/写动作：校验 `window` 来自真实返回（`idValid`、`app` 非空），通过 `assertNotSensitiveApp(window)`、`allowedApps`、窗口身份防漂移检查与会话 owner 一致性校验；输入类动作同时校验 `screenshotId`（若传入，须属于当前窗口最新有效观察）、`element_index`（须为非负整数；`set_value` 保留不可设值预检返回 `NOT_EXECUTED`）、`press_key` 硬拦截 `Win/Meta/Super/Cmd/Command/OS` 键（含大小写与组合键，与 `security-policy.mjs` 一致）。
   - `reset_repl: true`：仅重建 VM 上下文（清理 `globalThis.sky`/`state` 等 JS 变量）与瞬态观察缓存，不销毁原生 helper 进程。
   - `runTurnEnded()`：清理瞬态观察并运行注册的 `end_turn` handler（保持 `warmHelper` 行为不变）。
3. **工具描述与 UI 卡片元数据对齐**：
   - `src/host/tools.computer.mjs`：`codex_computer_js` 的 `description` 更新为指向原生 `import("@oai/sky")` / `sky` 与 `codex-computer-use` Skill（移除旧 `cua` facade 文案）；保持 `title` 必填且前置、保持 PTC 兼容的 `output.schema`。
   - `src/host/status.mjs`：确认 `codex_computer_js` 的 `buildCardMeta` 能正确读取 `window` 的可读应用名与最近动作，ActivityRow 标题、图标、主窗口 `frameRef` 与 `failed` 状态零回归。
4. **旧离散工具兼容不变**：
   - `computer.legacyTools: true` 时的 `codex_computer_read` / `codex_computer_action` 及其 `controller.mjs` 逻辑保持完全不变。

## 5. 验收标准与验证命令

- `test/computer-cua-repl.test.mjs` 全面重写/覆盖：
  - 原生 `computer-use/SKILL.md` 初始化代码（`if (!globalThis.sky) { const { sky } = await import("@oai/sky"); globalThis.sky = sky; }`）与 `docs/guidance.md` 典型双 cell 流程（选窗 → `get_window` → `activate_window` → `get_window_state` 观察 → `click` / `type_text` / `press_key` / `scroll` / `drag` / `set_value` / `perform_secondary_action` → 刷新）；
  - 验证 `globalThis.cua` 不再暴露，非 `'@oai/sky'` 模块导入全部拒绝，VM 构造器逃逸全部失败；
  - 验证 `get_window_state` 默认 `include_screenshot: true, include_text: false`，截图二进制进入 `result.screenshots` 而 VM 返回值中不含 base64 且保留 `id` 供 `click({ screenshotId, x, y })` 复用；
  - 验证敏感应用（17 条规则 + `LockApp.exe`）过滤与硬拒绝、`allowedApps` 限制、`Win/Meta` 键拦截、窗口漂移拒绝、D22 权限透传、`reset_repl` 与 `end_turn` 清理、Window2 vs Window3 能力协商。
- 验证命令：
  - `node --check src/computer/computer-cua.mjs src/computer/worker.mjs src/host/tools.computer.mjs src/host/status.mjs`
  - `node --test test/computer-cua-repl.test.mjs test/computer-worker.test.mjs test/computer-controller.test.mjs test/host-tools.test.mjs test/p6-lifecycle-regression.test.mjs`

## 6. 交付证据

> 子代理：`wp2-p10-03-sky-bridge`；完成时间 2026-12-01；未 `git commit`（由 lead 审阅后统一提交）。

### 6.1 实现摘要

**① 受控 `sky` 模块（`facadeSource()`，VM 领域内构造）**

- `src/computer/computer-cua.mjs` 的 `FACADE_SOURCE` 常量改为 `facadeSource({ methods, capabilities })` 生成器：按 `setup.methods` 与协商出的 `capabilities` 决定暴露哪些方法，**不再定义 `globalThis.cua`**（D23 方案一）。
- 在 VM 领域内 `Object.defineProperty(globalThis, '__cxuImport', { writable: false, enumerable: false, configurable: false })`：
  - 仅放行 `specifier === '@oai/sky'`，返回 `apply(resolve, NativePromise, [skyModule])`（VM 领域 Promise）；
  - `skyModule = Object.freeze({ sky: Object.freeze({ target: 'windows', …方法 }) })`，模块对象与 `sky` 均 `Object.freeze`，跨 cell 恒为同一实例；
  - 其余模块名/非字符串入参返回 **rejected VM `SafeError` Promise**（`error.code = 'INVALID_ARGUMENT'`，消息 `Module import is not allowed: <specifier>`），并按 P10-02 的写法挂 no-op 拒绝处理器，未 `await` 的 `import(...)` 不会变成 unhandled rejection 拖垮 worker；`await` / `.catch()` 仍能观察到拒绝。
- 方法集：`target`、`list_apps`、`list_windows`、`get_window`、`launch_app`、`get_window_state`、`click`、`press_key`、`type_text`、`scroll`、`set_value`、`drag`、`perform_secondary_action`、`activate_window`；**仅当 `capabilities.protocol === 'window3'` 且 `setup.methods` 含该方法时**追加 `paste` / `select_text` / `move`（本机 Window2 fallback 下三者均 `undefined`，不虚报）。
- `Promise<void>` 方法（`launch_app` 与全部输入类动作）在 VM 内 resolve 为 `undefined`，因此裸 `await sky.click(...)` cell 的 `has_result` 为 `false`（与原生 API 语义一致，不会把 `null` 当结果返回）。
- 原样保留 bootstrap 的 `nodeRepl.write` / `nodeRepl.emitImage`；`process` / `require` / `__bridge` / 原始 `sky` / 原始 `cua.computer` / `nodeRepl.rpc` 均不可见（`typeof` 全为 `undefined`）。

**② `ControlledComputerBridge`（Host 侧受控桥，`dispatch` 方法名 `sky.<method>`）**

- 底层零风险复用 `P9-S1` 链路：`NodeReplHost` + `@oai/sky/service` 独立 computer worker、私有 `CODEX_HOME`（语义化 `pluginsDisabled`）、`withSuspendedTimeout`、`end_turn` 暖连接与 worker 退出清理；**新增零外部依赖、未引入 `SKY_CUA_NATIVE_PIPE`、未初始化任何 browser service**，`status()` 字段向后兼容（仅 `note` 文案改为「受控 sky 桥」）。
- 原生调用统一走 `rawCua.computer[method](input)`（即 `@oai/sky` window2 客户端，签名与原生 `api.md` 一致）；`handleRpc` 作为第二层：`setup` 透传、`list_apps`/`list_windows` 放行、`launch_app` 需受控启动作用域、`get_window` 需受控核对作用域且返回窗口 id 必须一致、其余只放行 `WINDOW_RPC` 白名单且 `input.window` 必须与受控窗口身份一致；`get_window_state` 时按 `host.recordImage(shot.url, shot)` 记录每张截图并把 `{ id, mediaType, bytes }` 回填给 dispatch。
- 完整安全守卫迁移：
  - **敏感应用**：`list_apps`/`list_windows` 用 `isSensitiveApp` 过滤（17 条规则 + `LockApp.exe` + 标题规则），`launch_app`/`get_window`/所有带 `{ window }` 的动作用 `assertNotSensitiveApp` 硬拒绝；
  - **`allowedApps`**：列表过滤 + 动作前校验；
  - **窗口身份防漂移**：`list_apps`/`list_windows`/`get_window` 缓存「已知合法窗口表」；带 `{ window }` 的动作要求窗口来自本次会话真实返回（`idValid` + `app` 非空 + 已知表命中 + `app` 一致），`owner` 仅留在 Host 侧并与原生返回的 `state.window` 复核，VM 侧只看到 `{ id, app, displayName?, title? }`；
  - **观察时效**：`get_window_state` 记录 `{ at, screenshots:Set, accessibility }`；输入类动作要求该窗口存在未过期观察（`observationTtlMs`），**任何输入（含 `activate_window`）在派发前先清空观察**，杜绝重放；
  - **`screenshotId`**：仅 `click`/`scroll`/`drag`/`move` 接受，且必须属于当前窗口最新一次观察；`element_index` 必须为非负整数且要求观察带 `accessibility`；
  - **`press_key`**：硬拦截 `Win/Meta/Super/Cmd/Command/OS`（含 `_l`/`_r` 与组合键，大小写不敏感）；
  - **`set_value` 不可设值预检**：沿用 legacy controller 的判定逻辑（`settable/editable/can_set_value === false`、树行 `read-only`、`button/checkbox/radio/menuitem/link` 无 `edit/settable`），命中时以 `INVALID_ARGUMENT` + `outcome: not_executed` 抛出且**不派发任何输入**；
  - **`get_window` 防探测**：无 `app` 时 id 必须已在本会话真实返回过，否则直接拒绝（不触达原生）；
  - **D22 权限透传**：`launch_app` 与全部输入仍走原生 `createElicitation` → `NodeReplHost.createElicitation` → `host.onAppApproval`（OTP/表单/外部 schema fail-closed 逻辑未改动）；
  - **`reset_repl`**：仅重建 VM 上下文 + 清空已知窗口/观察/`lastWindow`/`lastAction`，**不销毁 helper 进程**（测试断言 `importModule` 次数不变）；
  - **`runTurnEnded()`**：清空观察后运行注册的 `end_turn` handler（`warmHelper` 行为不变）。
- `execute()` 返回值按 ticket §2.3：新增可选 `action`（最近一次 sky 动作名，供 ActivityRow 精准展示），`window` 仍为 `{ id, app, displayName?, title? }`，其余字段与 `contracts/ipc.md` §3.1.1 完全一致。

**③ `get_window_state` 截图与返回值契约（对齐原生 `guidance.md:144,209`）**

- 默认 `include_screenshot: true`、`include_text: false`（`include_screenshot === false` 时判定，`include_text === true` 时判定），两者同时为 false 直接拒绝（原生亦抛 TypeError）。
- 原生客户端内部对每张截图执行 `nodeRepl.emitImage(url)`（已被 `onNativeImage` no-op 吞掉），桥接层再 `host.recordImage(shot.url, shot)` → 二进制只进入本次 `codex_computer_js` 的 `result.screenshots`（Host 保存为 DSH 图片附件）。
- 返回给 VM 的 `state.screenshots[]` **剥离全部二进制/base64/url**，仅保留 `{ id, width?, height?, zIndex?, label?, mediaType, bytes }`；测试断言 `JSON.stringify(state)` 既不含 `base64` 也不含 `data:image`，且 `observation.screenshots[0].id` 可直接用于 `click({ screenshotId, x, y })`（原生 guidance 坐标路径）。
- `state.accessibility`：`include_text: true` 时原样透出 `tree`/`focused_element`/`selected_text`/`selected_elements`/`document_text`，否则为 `null`。
- `state.window` 为经身份校验的 `{ id, app, displayName?, title? }`；原生返回的窗口 id/app 与受控窗口不一致时立刻以「窗口身份已变化」拒绝。

**④ 工具描述与 UI 卡片元数据**

- `src/host/tools.computer.mjs`：`codex_computer_js` 的 `description` 改为指向 `const { sky } = await import("@oai/sky")` → `sky` 与 `codex-computer-use` Skill（移除 `cua` facade 文案）；`code` 参数描述同步；`title` 仍为第一个必填参数、PTC 兼容 `output.schema` 保持，新增可选 `action: { type: 'string' }`。
- `src/host/status.mjs`：`buildCardMeta` 在 `action === 'js'` 时以 `value.action` 作为 `detail` 兜底，应用名/标题/`frameRef`/`failed` 逻辑未变。
- `src/computer/worker.mjs` **无需改动**：`js` 结果原样透传（`action` 自动随 `value` 回到 Host），旧离散动作模式与 `paste` 动作表完全不变。

### 6.2 关键设计决策（需 lead 知悉）

1. **`get_window` 防探测**：原生 `get_window({ id, app? })` 的 `app` 可选，若允许任意 id 换取窗口，模型代码即可枚举本会话未返回过的窗口。实现改为「`app` 缺失时 id 必须已在本会话真实返回过」，既保住原生 guidance 的恢复路径（`sky.get_window({ id, app })` 用早前返回的 id+app），又阻止 id 探测。命中敏感标题（如 `Windows Security`）的窗口仍需先取回才能判定，此时一律在返回前拒绝（已测）。
2. **`disable_diff` 能力门控**：本机 `@oai/sky 0.7.26` 的 Windows 客户端 `get_window_state` 入参只有 `{ window, include_screenshot, include_text }`（已核对安装目录源码），`setup.methods` 无 `select_text`/`move`/`paste`，故协商为 **Window2**：`disable_diff` 传入即被静默降级（不虚报、不报错），Window3 环境才透传。
3. **`Promise<void>` 语义**：为避免裸 `await sky.click(...)` 把 JSON `null` 当作结果，facade 对 void 方法做 `then(() => undefined)`（并给派生 Promise 挂 no-op 拒绝处理器）。因此这类 cell 的 `has_result` 为 `false`。
4. **`action` 是 `contracts/ipc.md` §3.1.1 表的**新增可选字段**（ticket §2.3 已列，属向后兼容的加法）；`docs/contracts/ipc.md` 不在本 ticket 写域，建议 lead 审阅时补一行 `action?` 说明。
5. **`list_apps` 不再 emit 原生状态文本**：旧 facade 的 `cua.getState()` 会 `nodeRepl.write(state)`（`cua.state` 去重），新 facade 由模型显式 `nodeRepl.write`，`has_result` 只看 cell 自身完成值。

### 6.3 修改文件清单（严格限于 ticket §3 写域）

| 文件 | 变更 |
| --- | --- |
| `src/computer/computer-cua.mjs` | 重写（+558 / −244 行级）：`facadeSource()` 受控 `import("@oai/sky")` 模块 + `ControlledComputerBridge` 全量 `sky.*` 分发与安全守卫 + `get_window_state` 截图记录/剥离 + `action` 透出；移除 `cua.getState`/`cua.getApp`/`bindingId` 双接口 |
| `src/computer/worker.mjs` | **未改动**（无需变更，已核对 `js` 结果透传与 legacy 模式） |
| `src/host/tools.computer.mjs` | 工具描述/`code` 描述改为 `import("@oai/sky")` → `sky`；`computerJsOutputSchema` 增可选 `action` |
| `src/host/status.mjs` | `buildCardMeta` 为 `js` 增加 `value.action` 详情兜底（+5 / −1） |
| `test/computer-cua-repl.test.mjs` | 全面重写（9 用例，见 §6.4） |
| `test/computer-worker.test.mjs` | `js` 代码样例改为原生 `import("@oai/sky")`；新增 `action` 透传断言 |
| `test/host-tools.test.mjs` | 仅更新 `codex_computer_js` 的 `code` 样例字符串（浏览器断言段未触碰） |
| `test/p6-lifecycle-regression.test.mjs` | 仅 `READONLY_STATE_CODE` 改为 `const { sky } = await import("@oai/sky"); const apps = await sky.list_apps(); apps.length`（+3 / −1） |
| `docs/tickets/P10-03-computer-sky-bridge.md` | 回写本节证据 + 状态栏 |

未触碰：`src/shared/**`、`src/host/skills.mjs`、`src/host/native-skills.mjs`、`src/browser/**`、`src/host/tools.browser.mjs`、`client/**`、`docs/TRACKER.md`、`docs/PLAN.md`、`docs/contracts/ipc.md`。

### 6.4 测试覆盖（`test/computer-cua-repl.test.mjs`，9 用例）

1. **原生 SKILL 初始化 + 受控 sky 面**：逐字执行 `computer-use/SKILL.md` 的 `if (!globalThis.sky) { const { sky } = await import("@oai/sky"); globalThis.sky = sky; }`；断言 `typeof globalThis.cua === 'undefined'`、`sky.target === 'windows'`、`Object.isFrozen(sky)`、`globalThis.sky === sky`、`process/require/__bridge` 均 `undefined`、`nodeRepl.write/emitImage` 可用；`list_apps` 过滤后只剩允许应用且窗口被裁剪为 `{ id, app, displayName, title? }`。
2. **截图契约**：默认 `include_screenshot: true, include_text: false`；`result.screenshots[0]` 含 `base64`，VM 侧 `state.screenshots[0]` 仅 `{ id, width, height, zIndex, mediaType, bytes }` 且序列化不含 `base64`/`data:image`；`state.accessibility === null`；`click({ screenshotId: state.screenshots[0].id, x, y })` 直通；`reset_repl` 只重建 VM（`importModule` 次数不变、`typeof sky/state === 'undefined'`）；`runTurnEnded` 两次返回 `{ran:1}` / `{ran:0}` 且 `end_turn` handler 收到规范化 turn 元数据。
3. **模块白名单与逃逸**：`node:fs`/`42`/`@oai/cua`/`constructor`/`import()` 全部 `Module import is not allowed`；`typeof import("node:fs").then === 'function'`（Promise 语义）、`.catch()` 可读原因、未 `await` 不产生 unhandled rejection；模块对象 `Object.isFrozen`、`(await import("@oai/sky")).sky === sky`；5 类构造器逃逸全部 `Code generation from strings disallowed`；`__cxuImport` 描述符 `writable/enumerable/configurable === false` 且覆写/删除无效。
4. **敏感应用 / `allowedApps` / 启动授权 / 窗口恢复**：`list_apps`、`list_windows` 过滤 `other.exe`、`LockApp.exe` 与标题命中 `Windows Security` 的窗口；4 类 `launch_app` 目标全部 `INVALID_ARGUMENT` 且零原生调用、零授权弹窗；id 探测（8/9/42）与敏感/未放行 `app` 均拒绝且不触达原生；敏感标题窗口在取回后拒绝；`get_window({id, app})` 正常恢复；合法 `launch_app` 走一次 `onAppApproval`（`{ app:'fixture.exe', displayName:'fixture.exe' }`）；伪造/漂移/非对象 window 全部拒绝且不触达原生。
5. **输入守卫**：无观察即输入 → `/观察/`；`include_text: true` 观察透出 `tree`；`screenshotId` 不属于最新观察 → 拒绝；`element_index` 与坐标同传、负数、小数全部拒绝；`Super_L+r` / `Control_L+Win+x` / `OS` 全部 `/Meta/` 拒绝；`set_value` 命中 `2 button` 预检 → `INVALID_ARGUMENT` + `outcome: 'not_executed'` 且零 `set_value` 原生调用，可编辑元素（`1 edit`）正常派发；TTL 过期 → `/过期/`；换 owner 后 VM 重建（`/is not defined/`）。
6. **窗口漂移**：观察后原生窗口 app 改变 → `get_window_state` 与伪造 `{ id, app:'drifted.exe' }` 均 `/身份已变化/`，`list_windows` 不再返回该窗口。
7. **Window2 vs Window3 能力协商**（`for window3 of [false,true]`）：`status().capabilities` 精确等于 `{ protocol, paste, disable_diff }`；`paste/select_text/move` 仅在 Window3 下为 `function`；`disable_diff: true` 仅 Window3 透传到原生入参（Window2 为 `undefined`，按能力降级）；Window3 下 `paste`/`select_text`/`move` 原生入参与方法名逐项校验。
8. **原生停止 / 结果未知**：`try { await sky.press_key(...) } catch {}` 后继续 `sky.list_apps()` 必须以 `ACTION_OUTCOME_UNKNOWN` / `CODEX_COMPUTER_USE_STOPPED` 终止且不再产生新的原生调用（`call.failure` 锁）。
9. **computer-only host 边界**：`rpc('browser', …)` → `NODE_REPL_ADAPTER_FAILED`；OTP elicitation 与外部 `requestedSchema` 均 `USER_DENIED` 且零应用授权。

### 6.5 实测命令输出

```console
$ node --check src/computer/computer-cua.mjs src/computer/worker.mjs src/host/tools.computer.mjs src/host/status.mjs
$ echo $?
0
```

```console
$ node --test test/computer-cua-repl.test.mjs test/computer-worker.test.mjs test/computer-controller.test.mjs test/host-tools.test.mjs test/p6-lifecycle-regression.test.mjs
✔ native SKILL init cell, controlled sky surface, screenshot stripping and VM-only reset (74.5ms)
✔ controlled module loader rejects every other specifier and keeps constructor escapes blocked (33.5ms)
✔ sensitive apps, allowedApps, launch approvals and window recovery stay hard-enforced (36.1ms)
✔ input guards: observations, screenshot ownership, element indexes, Windows keys and set_value pre-check (39.5ms)
✔ window identity drift is rejected before any further input is dispatched (22.0ms)
✔ setup-method negotiation exposes Window2 sky methods without lying (22.5ms)
✔ setup-method negotiation exposes Window3 sky methods without lying (24.6ms)
✔ native stop and uncertain input survive REPL catch and prevent further native work (24.0ms)
✔ computer-only host rejects non-Sky RPC, OTP and foreign forms (20.0ms)
…（computer-worker / computer-controller / host-tools 全部通过）…
✔ P6 native workers clean up after readonly status/list_windows and empty-backend browser setup (11242.5ms)
ℹ Sky 0.7.26 PID 26484, Browser Desktop 0.1.1 PID 2272, 3 windows (count only), pipe \\.\pipe\dsh-codex-browser-access-3656-ba145091efd897b0. Both worker PIDs are ESRCH and Browser Access is closed.
✔ P9-04 原生 codex_computer_js 冷模式：turn/end 后 worker 干净退出，下一轮重新 fork，零新增残留 (19536.2ms)
ℹ cold codex_computer_js: first worker PID 5608 exited with code 0 after turn/end; second turn forked PID 5476
✔ P9-04 原生 codex_computer_js 暖模式：同 owner 跨轮复用同一 PID，切换/停止/卸载立即退出且零残留 (25614.7ms)
ℹ warm codex_computer_js: PID 6864 served turns 1-2; cross-session switch forked PID 2724; codex_computer_stop exited it; unload exited PID 17648
ℹ tests 89
ℹ pass 89
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

**附加全量回归**（含并行 `P10-04` 工作区改动）：

```console
$ node --test test/*.test.mjs
ℹ tests 436
ℹ pass 436
ℹ fail 0

$ node scripts/check.mjs
JavaScript 语法、插件清单、原生 Skill 镜像契约（D23）、本地化、图标与 Client 构建检查通过。
$ echo $?
0
```

> 一次并发运行中 `P6 native workers clean up after readonly status/list_windows …`（legacy `list_windows` + 浏览器 desktop 双原生用例，与本次改动无交集）在 40s 超时被判 `cancelled`；单独重跑 11.6s 通过、随后整组重跑亦全绿——判定为与并行 `P10-04` 原生用例争抢本机 helper/CPU 的瞬时抖动，非回归。

### 6.6 原生实测事实（`@oai/sky 0.7.26`，只读核对安装目录源码 + P9-04 原生用例）

- Windows 客户端自有方法 = `target` + `list_apps`/`list_windows`/`get_window`/`get_window_state`/`launch_app`/`click`/`scroll`/`drag`/`press_key`/`type_text`/`set_value`/`perform_secondary_action`/`activate_window`（+ 默认删除的 audio 方法）；**无 `paste`/`select_text`/`move`** → `setup.methods` 协商为 **Window2**，`capabilities = { protocol:'window2', paste:false, disable_diff:false }`。
- `get_window_state({ include_screenshot = true, include_text = false, window })` 入参无 `disable_diff`；内部对每张截图调用 `globalThis.nodeRepl.emitImage(url)`；返回 `{ window, screenshots:[{ id, zIndex, url, width?, height?, originX?, originY? }], accessibility }`。
- `click` 在带 `element_index` 时原生走 `click_element`，坐标点击才带 `screenshotId` —— 与桥接层的「`element_index` / 坐标二选一 + `screenshotId` 可选」一致。
- `P9-04` 原生用例已用真实 Codex 运行时跑通 `const { sky } = await import("@oai/sky"); const apps = await sky.list_apps(); apps.length`：冷/暖两条链路均 `ok:true`、`capabilities.protocol ∈ {window2,window3}`、PID 零残留。

### 6.7 未覆盖 / 待 lead 与用户

1. **真实桌面截图链路未在本机实跑**：`get_window_state` 的截图记录/剥离已用 fixture 全覆盖；真实截图会在用户桌面捕获窗口内容，按 AGENTS.md「桌面操作先征得用户同意」留给用户 desktop 终验（与 `P9-G` 口径一致）。
2. **真正 Window3 helper 上的 `paste`/`select_text`/`move`** 仍无法实测（本机 Window2 fallback）；桥接层已按能力协商暴露并校验，但原生入参细节（如 `move` 是否接受 `window`）需在 Window3 环境复核。
3. `docs/contracts/ipc.md` §3.1.1 建议补可选 `action?` 行（见 §6.2-4）。
