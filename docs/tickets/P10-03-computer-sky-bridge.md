# Ticket P10-03 · 电脑侧受控 `sky` 兼容层（彻底统一至 `import("@oai/sky")`）

- **所属阶段**：P10 Wave 2（D23）
- **负责工作包**：WP-2（电脑运行时）+ WP-1（电脑工具注册与状态映射）
- **状态**：待派发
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

> 待子代理完工后在此填写实现摘要、修改文件清单与上述命令实测输出。
