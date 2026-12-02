# Ticket P10-09 · 修复 `toolActivation: 'skill'` 门控作用域失效与 `codex_browser_setup` IPC 非法 JSON

- **所属阶段**：P10 实机对照精修
- **负责工作包**：WP-1 / WP-3（Skill 门控 + 浏览器 Worker IPC 返回边界）
- **状态**：已完成（Lead 审阅通过，2026-12-02）
- **前置证据**：2026-12-02 P10-08 后实机复测导出 `dsh-session-session-3d640f10-b4df-4d6c-829b-6729b1574b33/session.v4.jsonl` 与本机 DSH `0.2.2-rc.5` 源码核实

## 1. 背景与实证根因

P10-08 复测证实 `codex_browser_js` 已实现 20/20 零报错、恢复 4 张 `1699×789` 预览帧且 `meta.cxu` 零内部 RPC 动词泄露，但同时暴露出导致单轮膨胀到 23 次工具调用 / 91.8s 的 2 处 P0 根因：

1. **Bug 1 · `toolActivation: 'skill'` 门控在真实 DSH Desktop 中失效**：
   - 新旧两份会话的 Turn 1 `request/header` 均在未调用 `skill` 工具前就把 7 个 `codex_*` 工具全部暴露给模型，导致模型跳过 `skill("codex-browser-use")` 直接进工具盲探 API。
   - 根因在 `src/host/skills.mjs:311-319` 与 `src/index.mjs:89-94`：
     - 本机 `@deepseek-ai/dsh-tools/src/index.ts:239-240` 中 `ctx.tools.get(name, scope)` 省略 `scope` 时仅查询全局视图；而 `@deepseek-ai/dsh-tool-skill/src/index.ts:224` 按 `ctx.tools.get('skill', agent)` 校验 preset/agent 作用域内的 `skill` 工具。`skills.mjs` 无参调用 `ctx.tools.get('skill')` 恒返回 `undefined`。
     - 本机 `@deepseek-ai/cordis` 的 `ctx.get(name, strict = true)` 对未在顶层 `inject` 声明的服务（如 `skills`、`agents`）默认按严格模式查找；`gateContext` 透传 `ctx.get(key)` 未传 `strict = false`，也未复用 `registerUnifiedSkills` 的 `ctx.plugin({ inject: ['skills'] })` 挂载状态。
   - 结果：`skillsAvailable()` 在真实 Desktop 恒返回 `false` → `when()` 恒返回 `true` → 门控退化为常驻。

2. **Bug 2 · `codex_browser_setup` 漏网触发 `Error: IPC 成功结果不是合法 JSON。`**：
   - 复测中唯一报错为 `L34` `codex_browser_setup({ browser_id: "edge", ... })` 报 `IPC 成功结果不是合法 JSON。`，使跳过 Skill 的模型连兜底的 `quick_start` 和 `open_tabs` 也没拿到，触发 14 步 API 盲探。
   - 根因在 `src/browser/worker.mjs:226-318`（`handleSetup()`）：P10-08 只清洗了 `handleJs()` 的 `response_meta`/`notifications`，但 `handleSetup()` 直接返回 `{ ...info, open_tabs: openTabs }`（原生 `agent.browsers.list()` 返回对象携带 `undefined` 可选字段如 `metadata.codexSessionId: undefined` / `profileName: undefined`），未经严格 JSON 清洗即撞上 `src/shared/ipc.mjs:117` 的 `isJson(message.value)`。

## 2. 冻结规格

### 2.1 修复 `createSkillActivationGate` 与 `gateContext` 作用域查找（`src/host/skills.mjs` + `src/index.mjs`）

1. **`src/host/skills.mjs`**：
   - `registerUnifiedSkills` 追踪内部 `skillsMounted` 状态（在 `register(skillCtx)` 中置 `true`，经 `skillCtx.effect?.(() => () => { skillsMounted = false; })` 与 `dispose()` 复位 `false`），在返回对象中暴露只读方法 `isSkillsMounted: () => skillsMounted && !disposed`。
   - `createSkillActivationGate(ctx, { skillName, toolNames, mode = 'skill', hasSkillsService } = {})`：
     - `skillsAvailable(agent)` 接收当前 `agent`：
       - `hasSkills`：依次检查 `hasSkillsService?.()`、`safeGet(ctx, 'skills')`（先尝试 `ctx?.get?.('skills', false)` 再兜底 `ctx?.get?.('skills')`）、`safeGet(agent?.ctx, 'skills')`；
       - `hasSkillTool`：先查 `agent !== undefined && ctx?.tools?.get?.('skill', agent)`，再兜底 `ctx?.tools?.get?.('skill')`；
       - 两者皆为真才返回 `true`；任一为假时仍保持最小宿主降级放行（`when()` 返回 `true`）。
     - `when({ agent } = {})` 调用 `skillsAvailable(agent)`。
2. **`src/index.mjs`**：
   - `gateContext`：
     - `get: (key, strict) => ctx.get?.(key, strict)`（保留两参转发，兼容非严格查找与单参 mock）；
     - `get agents() { return ctx.get?.('agents', false) ?? ctx.get?.('agents'); }`（确保用户 `/codex-browser-use` / `/codex-computer-use` `skill-invocation` 在严格 Cordis 下也能查到 `agent`）。
   - `skillRegistration` 与 `skillGates` 衔接：将 `hasSkillsService: () => Boolean(skillRegistration?.isSkillsMounted?.())` 传入 `computer` / `browser` 两个 gate（确保顺序合理，无未定义引用）。

### 2.2 浏览器 Worker IPC 返回体统一非截断严格 JSON 清洗（`src/browser/worker.mjs`）

1. 在 `src/browser/worker.mjs` 新增并导出 `toStrictJson(value, ancestors = new Set())`：
   - **绝不截断字符串、绝不省略 base64**：`null` / `boolean` / `string` 原样返回（保证 `documentation` 160K、`outputs`、`screenshots` base64 字节零损）。
   - `undefined` → 返回 `undefined`（对象属性跳过不写，数组/稀疏数组元素转 `null`）。
   - `number` → `Number.isFinite(value) ? value : null`。
   - `bigint` → `` `${value}n` ``；`Date` → 有效日期转 ISO 字符串、无效转 `null`；`URL` → `value.href`；`ArrayBuffer.isView` → `[Binary ${value.byteLength} bytes]`；循环引用 → `'[Circular]'`。
   - 所有对象（含非普通原型实例）均递归输出为纯对象 `{}`，跳过值为 `undefined` 的键，保证输出 100% 通过 `src/shared/ipc.mjs` 的 `isJson()`。
2. `handleSetup()`：
   - 标量可选字段显式空合并（`runtime_version: runtime.version ?? null`、`runtime_source: runtime.source ?? null`、`codex_app_version: codexAppVersion ?? null`、`available_backends: availableBackends ?? ''`），对 `browsers` 与整个返回值做严格 JSON 清洗。
3. `startBrowserWorker` 的 `onCall` 返回前统一经 `toStrictJson(...)` 归一（同时保留 `handleJs()` 中 `sanitizeResponseMeta` 对 `response_meta`/`notifications` 的 8 KB 截断、深度限制与 data URL 脱敏）。

## 3. 写域（Write Scope）

- `src/host/skills.mjs`
- `src/index.mjs`
- `src/browser/worker.mjs`
- `test/host-skills.test.mjs`
- `test/browser-worker.test.mjs`
- `docs/tickets/P10-09-skill-gate-scope-and-setup-json.md`（回填交付证据）

**禁止修改**：`src/shared/ipc.mjs`、`client/`、`docs/TRACKER.md`（由 lead 统一更新）、`~/.codex` 与 Codex 安装目录。

## 4. 验收标准

1. **Skill 门控作用域回归测试（`test/host-skills.test.mjs`）**：
   - 模拟真实 DSH Desktop 行为：`ctx.tools.get('skill')`（无 `scope`）返回 `undefined`，仅 `ctx.tools.get('skill', agent)` 返回 `skill` 工具；且 `ctx.get('skills', true)` 返回 `undefined`、仅 `ctx.get('skills', false)` 或 `hasSkillsService()` 返回 truthy。
   - 验证 `when({ agent })` 在未加载对应 Skill 前严格返回 `false`，收到匹配 `tools/result`（或 `skill-invocation`）后翻转为 `true`。
   - 验证当 `agent` 作用域和全局作用域均无 `skill` 工具时，仍正确降级放行（`when({ agent }) === true`）。
2. **`codex_browser_setup` IPC JSON 回归测试（`test/browser-worker.test.mjs`）**：
   - 模拟 `agent.browsers.list()` 返回带 `undefined` 可选字段的浏览器对象（如 `{ id: '1', name: 'Edge', type: 'extension', family: 'edge', profileName: undefined, metadata: { extensionInstanceId: 'inst-1', codexSessionId: undefined } }`）及带 `undefined`/`NaN`/`Date` 的 `openTabs` 字段，经 `startBrowserWorker` + `createWorkerProtocol` + `validateWorkerMessage` 执行 `action: 'setup'`，验证：
     - 零 `IPC_PROTOCOL_ERROR`，返回 `initialized: true`、`browsers[0].open_tabs`、`quick_start` 完整无缺；
     - `toStrictJson` 对超过 100 KB 的 `documentation` 字符串与 base64 字段零截断、零修改。
3. **全量门禁**：`npm run check` exit 0、`npm test` 全部通过（0 失败）。

## 5. 交付证据（子代理完工后填写）

- **完成时间**：2026-12-02（子代理 `wp1-p10-09-skill-gate-setup-json`）
- **改动文件（严格在 §3 写域内）**：
  1. `src/host/skills.mjs`：
     - `registerUnifiedSkills` 新增 `skillsMounted` 状态追踪（`register(registryCtx)` 置 `true`，通过 `registryCtx.effect?.(() => () => { skillsMounted = false; })` 与 `dispose()` 复位 `false`），并在返回对象暴露 `isSkillsMounted: () => skillsMounted && !disposed`。
     - `createSkillActivationGate` 支持 `hasSkillsService` 选项；`skillsAvailable(agent)` 按 `hasSkillsService?.()` → `safeGet(ctx, 'skills')`（先非严格 `get('skills', false)` 后兜底 `get('skills')`）→ `safeGet(agent?.ctx, 'skills')` 判定 `skills` 服务，并优先用 `ctx.tools.get('skill', agent)`（再兜底 `ctx.tools.get('skill')`）判定当前作用域是否存在 `skill` 工具；任一缺失仍保持最小宿主降级放行。
     - `when({ agent } = {})` 调用 `skillsAvailable(agent)`。
  2. `src/index.mjs`：
     - `gateContext.get` 转发全部参数 `(key, ...rest) => ctx.get?.(key, ...rest)`；`gateContext.agents` 优先非严格 `ctx.get?.('agents', false)` 再兜底 `ctx.get?.('agents')`。
     - 通过 `hasSkillsService: () => Boolean(skillRegistration?.isSkillsMounted?.())` 将 `registerUnifiedSkills` 的挂载状态衔接至 `computer` / `browser` 两个 `skillGates`。
  3. `src/browser/worker.mjs`：
     - 新增并导出非截断的 `toStrictJson(value, ancestors = new Set())`：保留 `null`/`boolean`/`string` 原值（绝不截断长文档或 base64），剔除对象 `undefined`/函数/symbol 键，数组与稀疏槽位的 `undefined`/非有限数转为 `null`，`bigint` 转 `${value}n`，有效 `Date` 转 ISO / 无效转 `null`，`URL` 转 `.href`，`ArrayBufferView`/`ArrayBuffer` 转 `[Binary N bytes]`，循环引用转 `'[Circular]'`，所有非普通原型实例归一为纯对象 `{}`。
     - `handleSetup()` 对 `runtime_version`/`runtime_source`/`codex_app_version`/`available_backends` 显式空合并，并对 `browsers` 项及整体返回值经 `toStrictJson` 清洗。
     - `startBrowserWorker` 的 `onCall` 返回前统一经 `toStrictJson(result) ?? null` 清洗，同时保留 `handleJs()` 中 `sanitizeResponseMeta` 对 `response_meta`/`notifications` 的 8 KB 截断、深度限制与 data URL 脱敏。
  4. `test/host-skills.test.mjs`：
     - 新增 `P10-09 skill gate resolves agent-scoped skill tool and non-strict/mounted skills service in DSH Desktop` 与 `P10-09 registerUnifiedSkills exposes isSkillsMounted lifecycle and createUnifiedPlugin wires strict Cordis gate` 两条回归测试，覆盖 `ctx.tools.get('skill', agent)`、非严格 `ctx.get('skills', false)` / `ctx.get('agents', false)`、`isSkillsMounted()` 挂载/卸载/dispose 生命周期、`tools/result` 与 `skill-invocation` 解锁以及无 `skill` 工具时的降级放行。
  5. `test/browser-worker.test.mjs`：
     - 新增 `P10-09 codex_browser_setup sanitizes undefined/NaN/Date fields in browsers and open_tabs without IPC_PROTOCOL_ERROR` 与 `P10-09 toStrictJson preserves >100 KB documentation and base64 verbatim while normalizing non-JSON types` 两条回归测试，覆盖 `agent.browsers.list()` 非普通原型实例 + `undefined`/`NaN`/`Date` 字段、`open_tabs` 异常字段经 `startBrowserWorker` + `validateWorkerMessage` 零报错返回 `initialized: true`/`open_tabs`/`quick_start`，以及 >100 KB `documentation` 与 base64 零截断验证。
- **验证命令与结果**：
  - `node --test test/host-skills.test.mjs test/browser-worker.test.mjs test/host-tools.test.mjs`：79/79 通过（0 失败）。
  - `npm run check`：exit 0（JavaScript 语法、插件清单、原生 Skill 镜像契约（D23）、本地化、图标与 Client 构建检查通过）。
  - `npm test`：449/449 通过（0 失败，耗时 ~70.9s）。
- **Lead 复审与发包验收（2026-12-02）**：
  - 实地核实本机 DSH `0.2.2-rc.5` `@deepseek-ai/dsh-web-app/cordis.patch.yml:547-554` 确认 Web/Desktop 表面禁用了全局 `tool-skill` 行并改由各 Agent Preset 在作用域层挂载 `tool-skill`，坐实旧版无参 `ctx.tools.get('skill')` 在 Desktop 恒返回 `undefined` 导致门控退化常驻的根因；复核 `src/host/skills.mjs`、`src/index.mjs`、`src/browser/worker.mjs` diff 严格符合 §2/§3 规格。
  - 独立复跑 `npm run check` exit 0、`npm test` **449/449 通过（0 失败、0 跳过）**。
  - 重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（58 文件 / `215.5 kB`，SHA-1 `3206938d95c362148abc08ee62cbd5e46067d0c1`，含 `lib/client.js`，零 `skills/` 与 `commands.mjs`）。
