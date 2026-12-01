# Ticket P9-02 · 电脑侧持久 REPL（`codex_computer_js`）、Toolset 对齐与 P8-01/02/04 协同收口

- **所属阶段**：P9 Wave 2A（D18 / D19 / D20 / D21）
- **负责工作包**：分两路不相交写域并行：`wp2-p9-02-runtime`（共享加固 REPL/错误/发现 + 电脑运行时 + P8-01/02/04）与 `wp1-p9-02-host`（Host 入口 + 双侧 Toolset + `when` 解锁 + `guard` + 结构化 `output.schema` + commands/conflicts）
- **状态**：已完成（Lead 审阅通过，2026-12-01）
- **依赖**：`P9-S1`（已完成，D21 裁定方案 A）、`P9-01`（已完成）、`P9-03`（已完成）、`P8-03`（已完成）

## 1. 冻结契约（`wp2-p9-02-runtime` ↔ `wp1-p9-02-host` 并行边界）

1. **`src/shared/errors.mjs` 导出**：
   - `toWireError(error)` 保留脱敏截断的 `cause.message`（≤240 字符）于 `details.cause`（当 `cause?.message` 存在且不同于 `error.message` 时）；`fromWireError` 还原 `details.cause`。
   - 新增导出 `formatErrorWithHint(error, surface)`：将主错误消息、脱敏根因（若不在主消息中）与 `formatModelHint(error, surface)` 合并为单段清晰文本，**严格去重**确保“操作结果未知，禁止自动重试”/“操作已执行，结果刷新或保存失败。禁止重复输入。”等提示句最多出现一次。
2. **`src/computer/controller.mjs` 导出**：
   - `READ_ACTIONS = ['list_windows', 'list_apps', 'get_window_state']`
   - `INPUT_ACTIONS = ['launch_app', 'click', 'press_key', 'type_text', 'paste', 'scroll', 'set_value', 'drag', 'perform_secondary_action', 'activate_window']`
   - `TEXT_MODES = ['none', 'focus', 'tree']`
3. **`src/computer/worker.mjs` IPC `onCall` 协议**：
   - `action === 'js'`：`args = { code, reset_repl?, title? }` → 返回：
     ```js
     {
       ok: true,
       has_result: boolean,
       result?: unknown,            // 可 JSON 序列化结果（未自动输出时）
       outputs: string[],           // nodeRepl.write / console 文本输出
       screenshots: [{ id, base64, mediaType, width?, height?, zIndex?, label? }],
       window?: { id?, app?, displayName?, title? },
       capabilities: { protocol: 'window2' | 'window3', paste: boolean, disable_diff: boolean },
       reset_performed: boolean,
     }
     ```
   - `action === 'status'`：返回 `{ runtime_loaded, native_call_verified, platform: 'windows', runtime_version, runtime_path, cua_version?, cua_path?, codex_cli_path, connection, app_approval, capabilities?, note }`（移除诱导废步的 `next_action: 'list_windows'`）。
   - 旧离散动作（`READ_ACTIONS` / `INPUT_ACTIONS`）：支持 `query`（`list_apps`/`list_windows`/`get_window_state`）、`text_mode: 'none' | 'focus' | 'tree'`（默认 `'focus'`，worker 内部照常保留完整控件树供 `element_index` 与 `set_value` 预检）、`disable_diff`（仅 Window3 能力具备时透传）、`paste`（能力协商+不可用降级提示）。
4. **DSH `output.schema` 校验约定**：
   - DSH `dsh-tools` 使用标准 JSON Schema 对成功 canonical value 执行 `validateJsonSchemaValue`。所有工具必须使用 `{ type: 'object', properties: { ... }, additionalProperties: true }` 结构化对象 schema；可能为 `null` 的字段必须声明 `oneOf: [{ type: '...' }, { type: 'null' }]` 或省略 `null`，任意 JSON 值（如 `result`）声明 `{}`，确保 100% 不触发 `ToolOutputError` 且为 PTC 生成精确类型。

## 2. 子路 A：`wp2-p9-02-runtime` 写域与规格

### 写域
- `src/shared/discovery.mjs`
- `src/shared/errors.mjs`
- `src/shared/repl-eval.mjs`（新建，支持 `hardened: true` VM/JSON 桥模式）
- `src/shared/node-repl-host.mjs`（新建，computer-only `NodeReplHost` 最小面）
- `src/browser/repl-eval.mjs`（薄重导出 `src/shared/repl-eval.mjs`，保持所有 browser 单测零回归）
- `src/computer/computer-cua.mjs`（新建，方案 A：`@oai/cua/tinyskyAlt` + `@oai/sky/service` + 受控 Host facade + 加固 VM）
- `src/computer/controller.mjs`（合并 `P8-01` / `P8-02` / `P8-04` + 敏感应用校验）
- `src/computer/sky-loader.mjs`（可选能力探测，支持 Window2/Window3）
- `src/computer/worker.mjs`（接入 `js` REPL、新 `status` 与旧离散动作，模式互斥避免双 helper）
- `docs/contracts/ipc.md`（同步脱敏 `cause` 与电脑 `js` REPL 契约）
- `test/discovery.test.mjs`、`test/shared-errors.test.mjs`（新建）、`test/computer-controller.test.mjs`、`test/computer-runtime.test.mjs`、`test/computer-worker.test.mjs`、`test/computer-cua-repl.test.mjs`（新建）、`test/browser-config-repl-images.test.mjs`

### 必须落实的 `P9-S1`（D21）10 项约束
1. `discovery.mjs` 增补 `@oai/cua`（`main` / `./tinyskyAlt`）与 `@oai/sky`（`main` / `./service` / `./repl`）动态发现，不硬编码 Store 版本。
2. 独立 computer worker 使用私有 `CODEX_HOME`（预写 `config.toml` `[features]\nplugins = false`），设置 `CUA_REPL_ENABLED_SURFACES=computer`、`NODE_REPL_TRUSTED_SERVICES={"sky":"@oai/sky/service"}`，不设 `SKY_CUA_NATIVE_PIPE`、不注入 `BROWSER_USE_*`。
3. `NodeReplHost` 提供 `env`、`config`（含 `createElicitation`）、`requestMeta`、`rpc("sky", ...)`（对其他 service fail-closed）、`write`、`emitImage`、`addTurnEndedHandler`、`withSuspendedTimeout`（衔接暂停计时）。
4. 按 `service_info`/`setup.methods` 动态协商 Window2 vs Window3 能力，Window2 fallback 下不虚报 Window3 `paste`/`disable_diff`。
5. 加固 VM/JSON 桥：`codeGeneration: { strings: false, wasm: false }`、拒绝动态 `import()`、所有暴露给模型的函数/Promise 在 VM 内创建并经 JSON 字符串跨界调用 Host 白名单（隐藏 `process`/`require`/`sky`/`cua.computer`/原始 `nodeRepl.rpc`，禁止 Host 函数/Buffer/Error 直接入 VM）。
6. 受控 facade 前置强制 `allowedApps`、`assertNotSensitiveApp`（含 `LockApp.exe`）、`Win/Meta` 键拦截、观察 owner/TTL/失效规则；`reset_repl` 仅重建 VM 并清理 facade 瞬态观察，不销毁原生 `cua`/helper。
7. 合并 `P8-01`（`text_mode: 'focus'` 默认 + worker 保留控件树 + `query` + 放宽 `type_text` 焦点门槛 + 去 `status` 废步提示）、`P8-02`（`set_value` 不可设值派发前返回 `NOT_EXECUTED` + 脱敏根因 `details.cause` + `formatErrorWithHint` 去重）、`P8-04`（可选 `paste`/`get_window`/`disable_diff`）。

## 3. 子路 B：`wp1-p9-02-host` 写域与规格

### 写域
- `src/index.mjs`
- `src/host/tools.computer.mjs`
- `src/host/tools.browser.mjs`
- `src/host/commands.mjs`
- `src/host/conflicts.mjs`
- `test/host-tools.test.mjs`、`test/host-conflicts.test.mjs`

### 规格要点
1. **`src/index.mjs`**：
   - 调用 `registerUnifiedSkills(ctx, runtime)` 注册内置 Skill。
   - 按 `config.toolActivation` 为电脑侧（`codex-computer-use`）与浏览器侧（`codex-browser-use`）创建 `createSkillActivationGate`。
   - 调用 `ctx.tools.guard?.(createToolGuard(config))` 挂载同步安全守卫。
   - 在卸载/dispose 时清理 skill provider、activation gates 与 guard disposer。
2. **`src/host/tools.computer.mjs`**：
   - 主工具集（始终随电脑侧注册）：
     - `codex_computer_js`：参数 **`title` 置于 `code` 之前**（必填简短现在进行时标题），以及 `code`（必填）、`reset_repl`、`timeout_ms`、`confirm`、`reason`；通过 `ctx.tools.register(tool, { when: computerGate.when })` 注册；`renderComputerJsResult` 输出文本、outputs、screenshots；`presentationMeta` 写入可读 `app`、`title`、主窗口 `frameRef`。
     - `codex_computer_status`：`isConcurrencySafe: () => true`，只读状态诊断，`when: computerGate.when`。
     - `codex_computer_stop`：显式停止本会话 computer worker，`when: computerGate.when`。
   - 旧离散工具 `codex_computer_read` / `codex_computer_action`：仅在 `config.computer.legacyTools === true` 时注册（并补齐 `text_mode`、`query`、`title`、`disable_diff`、`paste` 参数与 `when: computerGate.when`）。
   - 所有工具瘦身 `description`（遵循 `tool-design.md`，详细工作流交由 Skill），全部提供精确结构化 `output.schema`，错误统一使用 `formatErrorWithHint` 去重。
3. **`src/host/tools.browser.mjs`**：
   - `codex_browser_js` 新增前置 `title` 参数（排在 `code` 之前，可选或推荐简短标题以保持向后兼容，写入 `presentationMeta`）。
   - 瘦身 4 个浏览器工具 `description`，全部提供结构化 `output.schema`，通过 `{ when: browserGate.when }` 注册。
4. **`src/host/commands.mjs`**：
   - `/codex-computer-use <task>` 与 `/codex-browser-use <task>` 主动调用对应 `gate?.activate?.(agent)`，并在 steer 文本中引导使用 `/codex-computer-use` / `/codex-browser-use` 与 `codex_computer_js` / `codex_browser_js`。
5. **`src/host/conflicts.mjs`**：
   - 保持对旧插件 A/B 工具（含 `codex_computer_read`/`_action`）以及新工具（`codex_computer_js`/`_status`/`_stop`）的冲突检测（即使 `computer.legacyTools: false`）。
6. **`test/host-tools.test.mjs` & `test/host-conflicts.test.mjs`**：
   - 同步修复 `test/host-tools.test.mjs:158` 旧断言 `'notepad.exe'` → `'Notepad'`。
   - 覆盖新主工具集、`computer.legacyTools: true/false`、`when` 解锁与无 `skills` 自动降级、结构化 `output.schema`、`ctx.tools.guard` 接线、前置 `title` 与错误去重。

## 4. 验收标准

- 两路合并后：`npm run check` exit 0、`npm test` 全量 100% 通过（0 fail）。

## 5. 交付证据（完成后填写）

- **子路 A（`wp2-p9-02-runtime`）**：
  - 变更/新增：`src/shared/{discovery,errors,repl-eval,node-repl-host}.mjs`、`src/browser/repl-eval.mjs`（薄重导出）、`src/computer/{computer-cua,controller,sky-loader,worker}.mjs`、`test/{discovery,shared-errors,computer-controller,computer-runtime,computer-worker,computer-cua-repl,browser-config-repl-images}.test.mjs`。
  - 落实 D21 全部 10 项约束：加固 VM/JSON 桥（`codeGeneration: { strings: false, wasm: false }`、拒绝动态 `import()`、禁止 Host 对象直入 VM）、`NodeReplHost`（computer-only `rpc("sky",...)` + `withSuspendedTimeout`）、Window2/Window3 动态能力协商、受控 `cua.launchApp`/`activateWindow`/观察失效，以及合并 `P8-01`/`P8-02`/`P8-04`。
  - 验证：7 组目标测试 **66/66 通过，0 失败**；`node bin/cli.mjs doctor` 双只读探针通过（`cua 0.2.8` + `sky 0.7.26`、`window_count: 9`、零残留）。
- **子路 B（`wp1-p9-02-host`）**：
  - 变更：`src/index.mjs`、`src/host/{tools.computer,tools.browser,commands,conflicts}.mjs`、`test/host-{tools,conflicts}.test.mjs`。
  - 接线 `registerUnifiedSkills`、`createSkillActivationGate`（`when` 动态解锁 + minimal host 自动降级）、`ctx.tools.guard(createToolGuard(config))`；主工具 `codex_computer_js`（前置 `title`）/`_status`（零 worker 只读）/`_stop` + `computer.legacyTools` 可选旧工具；浏览器 `codex_browser_js` 前置 `title`；9 工具全部补齐结构化 JSON Schema `output.schema`。
  - 验证：目标测试 **32/32**、扩展 **48/48**、`npm run check` exit 0；安装版 DSH `0.2.2-rc.5` `assertSupportedJsonSchema` / `validateJsonSchemaValue` / PTC `renderToolsSdk` 9/9 全通过。
- **合并复核**：`npm test` 366/384 通过，唯一 18 项失败均为 `test/host-lifecycle.test.mjs` 与 `test/p6-lifecycle-regression.test.mjs` 尚未显式传 `computer.legacyTools: true`（连同 `docs/contracts/ipc.md` 同步转入 `P9-04` 统一收口）。
