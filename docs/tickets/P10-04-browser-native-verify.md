# Ticket P10-04 · 浏览器侧原生 `control-chrome` 衔接、输出预算与文档验收

- **所属阶段**：P10 Wave 2（D23）
- **负责工作包**：WP-3（浏览器运行时）+ WP-1（浏览器工具描述）+ WP-7（发布文档与本地化）
- **状态**：已完成（Lead 审阅通过，2026-12-01）
- **依赖**：Wave 1 `P10-01` 与 `P10-02` 审阅通过（文档验收与全量回归待 `P10-03` 合入后统一收口）

## 1. 背景与目标

按 **D23** 裁定，外部浏览器侧直接复用本机 Codex 原生 `plugins/chrome/skills/control-chrome/SKILL.md`（排除 `plugins/browser` IAB）。由于 [src/browser/worker.mjs](../../src/browser/worker.mjs) 底层本来就运行原生 `browser-client.mjs` 并已将 `agent` 注入 REPL、`decorateTab` 挂接在 `setupBrowserRuntime` 上，浏览器侧只需完成以下最小化衔接即可原汁原味跑通原生 `control-chrome` 流程：

1. 在 `codex_browser_js` 的 `ReplEvaluator` 接入白名单 `importResolver`：拦截原生 `await import("<plugin root>/scripts/browser-client.mjs")` 并返回冻结 `{ setupBrowserRuntime: async () => agent }`，无缝复用当前受控 worker 会话，绝不绕过 `BrowserAccessBroker` 授权管道、D22 审批策略或 `LiveCaptureSession` 实时预览。
2. 提升输出预算至 `160_000` 字符，满足原生 `control-chrome/SKILL.md:164` “首次连接后一次性完整输出 `nodeRepl.write(await <browser>.documentation())` 不截断”的硬约束。
3. 同步更新浏览器工具描述、项目文档（`README.md`、`MIGRATION.md`、`third-party-notices.md`、`validation.md`、`locale/{zh,en}.json`），完成全量回归测试。

## 2. 冻结契约

1. **浏览器 REPL 白名单 `importResolver`（`src/browser/worker.mjs`）**：
   - 允许的 `specifier` 判定（大小写不敏感、统一将 `\` 规范为 `/` 后判断）：
     - 精确匹配当前运行时 `runtime.clientEntry`（或对应 `file://` URL）；或
     - 为合法绝对路径（或 `file://` URL）且以 `/scripts/browser-client.mjs` 结尾（涵盖镜像目录 `<pluginDataDir>/native-skills/<ver>/chrome/scripts/browser-client.mjs` 与本机 Codex 安装目录路径），且不包含 `..` 路径穿越段。
   - 命中白名单时返回冻结对象：
     ```js
     Object.freeze({
       setupBrowserRuntime: async () => agent,
     })
     ```
     （注意：`setupBrowserRuntime` 忽略调用方传入的参数或仅校验无副作用，始终返回当前 worker 已安装 `decorateTab` 和受控 `NodeReplAdapter` 的同一个 `agent` 实例，不重复初始化、不覆盖全局 `nodeRepl`。）
   - 非白名单 `specifier`（如 `node:fs`、`node:child_process`、任意外部文件）一律抛出明确安全拒绝 `BrowserUseError`（`code: ERROR_CODES.INVALID_ARGUMENT`）。
2. **输出预算**：
   - `src/browser/node-repl-adapter.mjs`：`MAX_OUTPUT_CHAR_BUDGET = 160_000`（原 `120_000`）。
   - `src/browser/worker.mjs`：`clipDoc` 上限同步调为 `160_000`（原 `120_000`）。
3. **向后兼容**：
   - `codex_browser_setup`、`codex_browser_status`、`codex_browser_stop` 与 REPL 中已预注入的 `agent`、`cua` 快捷对象保持 100% 兼容，现有测试与既有脚本零破坏。
   - 原生 `agent.browsers.get("chrome" | "edge" | "extension")`、`getDefault()`、`getForUrl(...)` 获取的 `browser` / `tab` 仍完整触发 `decorateTab` 的 `LiveCaptureSession` 实时帧、`markDeliverable()` 与 `markHandoff()`。

## 3. 写域（Write Scope）

- `src/browser/worker.mjs`
- `src/browser/node-repl-adapter.mjs`
- `src/host/tools.browser.mjs`
- `test/browser-worker.test.mjs`
- `test/browser-config-repl-images.test.mjs`
- `README.md`
- `docs/MIGRATION.md`
- `docs/third-party-notices.md`
- `docs/validation.md`（仅追加 P10 验证节，不改历史章节）
- `locale/zh.json`、`locale/en.json`
- 本 ticket「6. 交付证据」节

**严格禁止修改**：`src/shared/repl-eval.mjs`、`src/shared/discovery.mjs`、`src/host/skills.mjs`、`src/host/native-skills.mjs`、`src/computer/**`、`src/host/tools.computer.mjs`、`src/host/status.mjs`、`client/**`、`docs/TRACKER.md`、`docs/PLAN.md`。

## 4. 详细规格

### 4.1 浏览器 Worker 衔接（`src/browser/worker.mjs` + `src/browser/node-repl-adapter.mjs`）

1. 在 `initialize()` 构造 `ReplEvaluator` 时传入 `importResolver`：
   - 规范化 `specifier`（支持普通 Windows/POSIX 绝对路径及 `file:///` URL）；拒绝相对路径、包含 `..` 的路径与非 `/scripts/browser-client.mjs` 结尾的路径。
   - 返回 `Object.freeze({ setupBrowserRuntime: async () => agent })`。
2. 确保当模型绕过 `codex_browser_setup` 直接调用 `codex_browser_js` 并执行原生 `control-chrome/SKILL.md` 的初始化片段时：
   ```js
   const { setupBrowserRuntime } = await import("<mirror>/chrome/scripts/browser-client.mjs");
   const agent = await setupBrowserRuntime();
   const browser = await agent.browsers.get("extension");
   nodeRepl.write(await browser.documentation());
   ```
   - `ensureInitialized()` 已先行完成 `BrowserAccessBroker` 验证、`NodeReplAdapter` 安装与 `setupBrowserRuntime`；
   - `const agent = await setupBrowserRuntime()` 不会因 `agent` 已存在全局上下文而报 `Identifier 'agent' has already been declared`（依靠 `rewriteTopLevelDeclarations` 与 REPL 绑定兼容）；
   - `nodeRepl.write(await browser.documentation())` 在 `160_000` 预算内完整输出且 `outputs_truncated` 为 `false`。
3. 校验 `availableBackends` 继续明确排除 `iab`（[node-repl-adapter.mjs:180-184](../../src/browser/node-repl-adapter.mjs#L180-L184)），与 D23 一致。

### 4.2 工具描述与文档同步

1. `src/host/tools.browser.mjs`：
   - 更新 `codex_browser_js` 的 `description`，说明支持原生 `control-chrome`（`codex-browser-use` Skill）与 `agent`/`cua` 外部浏览器操作，优先 AX 编号，不依赖 `codex_browser_setup` 前置强制调用；
   - `codex_browser_setup` 保留作为便捷预检/快捷初始化入口。
2. 文档更新：
   - `README.md`：说明两套 Skill（`codex-computer-use` / `codex-browser-use`）在运行时从本机已安装的 Codex Desktop 只读镜像加载（不随插件分发、无降级回退、排除 IAB），以及 `codex_computer_js` 统一为原生 `import("@oai/sky")` 入口。
   - `docs/MIGRATION.md`：新增 P10 迁移说明（原生 Skill 镜像路径 `<pluginDataDir>/native-skills/<ver>/`、无 Codex 安装时不再注册 Skill、电脑侧 `codex_computer_js` 从 `cua` 切换为原生 `sky`）。
   - `docs/third-party-notices.md`：移除已删除的 `skills/**` 列表，明示插件包不含任何 OpenAI 原生 Skill/文档，仅在本地运行时由宿主只读镜像到私有数据目录。
   - `locale/zh.json`、`locale/en.json`：核查并同步涉及 Skill / 电脑 REPL 入口的说明文案，确保中英文键集严格一致。
   - `docs/validation.md`：追加 `## P10 · 原生 Codex Skill 运行时复用与双侧兼容层` 验证证据节。

## 5. 验收标准与验证命令

- `test/browser-worker.test.mjs` & `test/browser-config-repl-images.test.mjs` 新增覆盖：
  - 原生 `control-chrome/SKILL.md` 初始化代码（`const { setupBrowserRuntime } = await import("C:\\...\\scripts\\browser-client.mjs"); const agent = await setupBrowserRuntime();`）在 `codex_browser_js` 中直接跑通且可跨 cell 复用 `agent` / `browser`；
  - `file:///` 形式路径与镜像路径命中白名单；`node:fs`、相对路径、`..` 路径穿越与任意其他 `.mjs` 路径全部被拒绝；
  - `MAX_OUTPUT_CHAR_BUDGET = 160_000` 边界测试（140,000 字符文档完整输出不截断，超 160,000 字符正确置 `outputs_truncated: true`）；
  - 通过原生 `agent.browsers.get(...)` 路径获取的 `tab` 仍正确触发 `decorateTab` 的 `handoff` / `deliverable` / `LiveCaptureSession` 预览钩子。
- 验证命令：
  - `node --check src/browser/worker.mjs src/browser/node-repl-adapter.mjs src/host/tools.browser.mjs`
  - `node --test test/browser-worker.test.mjs test/browser-config-repl-images.test.mjs test/browser-cua.test.mjs test/browser-live-capture.test.mjs`
  - 全量验证（待 `P10-03` 同步完成后）：`npm run check && npm test`

## 6. 交付证据

> 子代理：`wp3-p10-04-browser-native`；完工时间 2026-12-01；未 `git commit`（等 lead 审阅 diff 后统一处理）。

### 6.1 实现摘要

**① 白名单 `importResolver`（`src/browser/worker.mjs`，+78 行）**

- 新增导出 `normalizeModuleSpecifier(specifier)`：把动态导入 specifier 归一为 POSIX 风格绝对路径，非白名单形态返回 `null`。
  - 支持 Windows 绝对路径（`C:\dir\x.mjs`）、POSIX 绝对路径（`/dir/x.mjs`）与 `file:///` URL（`fileURLToPath` 解码，含 `%20` 空格）。
  - `\` → `/` 归一；比较时统一 `.toLowerCase()`（大小写不敏感）。
  - **拒绝**：相对路径（`./x`、`x`）、`..` 穿越段（raw 与 file URL 两种形态都在 URL 归一化**之前**检查，避免 `..` 被 URL 解析吃掉）、`node:`/`data:`/`https:` 等非路径 scheme、空串/非字符串、非法 `file://` URL。
- 新增导出 `createNativeBrowserImportResolver({ getAgent, clientEntry })`：
  - 命中条件：归一后与当前运行时 `runtime.clientEntry` 精确相等（大小写不敏感）**或**以 `/scripts/browser-client.mjs` 结尾的合法绝对路径（覆盖镜像目录 `<pluginDataDir>/native-skills/<ver>/chrome/scripts/browser-client.mjs` 与本机 Codex 安装目录）。
  - 命中返回 `Object.freeze({ setupBrowserRuntime: async () => getAgent() })`：忽略调用方参数，**始终返回当前 worker 已挂载 `decorateTab` 与受控 `NodeReplAdapter` 的同一个 `agent`**，不重复初始化、不替换全局 `nodeRepl`、不绕过 `BrowserAccessBroker` 授权管道 / D22 审批 / `LiveCaptureSession`。
  - 未命中抛 `BrowserUseError`（= `UnifiedError`，`code: ERROR_CODES.INVALID_ARGUMENT`，`stage: backend_command`，`outcome: not_executed`）；因 `__cxuImport` 为 `async`，对外表现为 **Promise 拒绝**而非同步 throw（符合 ECMAScript `import()` 语义）。
- `initialize()` 中把 `importResolver: createNativeBrowserImportResolver({ getAgent: () => agent, clientEntry: runtime.clientEntry })` 传入 `ReplEvaluator`；`P10-02` 契约负责只读挂载 `globalThis.__cxuImport` 与 `rewriteTopLevelDeclarations` + `rewriteDynamicImports`，因此原生 `control-chrome/SKILL.md` 的 `const { setupBrowserRuntime } = await import(...)` / `const agent = await setupBrowserRuntime()` 跨 cell 重声明不再报 `Identifier 'agent' has already been declared`。

**② 输出预算 120,000 → 160,000**

- `src/browser/node-repl-adapter.mjs`：`MAX_OUTPUT_CHAR_BUDGET = 160_000`（并 `export` 供测试断言，防止文档/实现漂移）。
- `src/browser/worker.mjs`：新增 `MAX_DOCUMENTATION_CHARS = 160_000`，`clipDoc` 改用它（与 adapter 预算同源同步）。
- `recordOutput` 两处行为修正（保证原生「首次连接一次性完整输出 `documentation()`」硬约束）：
  1. 单条输出不再被 `truncateText` 的默认 `40_000` 提前截断，改为允许用满 `MAX_OUTPUT_CHAR_BUDGET`；
  2. 任何因预算裁剪的输出都会置 `collector.outputsTruncated = true`（原实现只在**下一次**写入时才标记，单条超预算不置位）。

**③ 工具描述与文档同步**

- `src/host/tools.browser.mjs`：`codex_browser_js` 描述改为「复用当前会话已初始化的原生 Codex 外部浏览器运行时（预注入 `agent`/`cua`）……可直接跑通原生 `control-chrome`（`codex-browser-use` Skill）流程：`await import("<plugin root>/scripts/browser-client.mjs")` 由白名单解析器返回受控 `setupBrowserRuntime`，无需先调 `codex_browser_setup`……优先 AX 编号、动作与观察合并」；`codex_browser_setup` 描述标注为便捷预检/快捷初始化入口。
- `README.md`：免责声明、核心特性（新增「原生 Skill 运行时镜像（D23）」条目，重写电脑/浏览器 REPL 两条）、环境要求、工具表、Skill 与工具解锁、已知限制全部改为「运行期只读镜像、不随包分发、无降级回退、排除 IAB」，电脑侧统一 `import("@oai/sky")` 入口，浏览器侧说明白名单 `import` 与 160,000 输出预算。
- `docs/MIGRATION.md`：新增 `## 2. 从 P9 升级到 P10（原生 Codex Skill 运行时复用与双侧兼容层）`（2.1 镜像路径 `<pluginDataDir>/native-skills/<codexVersion>/` 与无 Codex 时不注册 Skill；2.2 电脑侧 `cua` → `sky` 迁移对照；2.3 浏览器侧白名单 `import` 与 160,000 预算），后续章节顺延为 §3–§6，并在 §6 追加「P10 升级检查」。
- `docs/third-party-notices.md`：§1 重写为「原生 Skill 文档（运行期只读镜像，不随包分发）」，移除已删除的 `skills/**` 列表，明示插件包不含任何 OpenAI 原生 Skill/文档、排除 `plugins/browser`（IAB）、`browser-client.mjs` 仅 2 行纯注释占位桩；§3 许可证边界与 §5 本地目录边界同步。
- `locale/zh.json` / `locale/en.json`：`meta.description` 与 `settings.toolActivation.description` 同步为原生镜像口径；**中英键集逐键一致（11/11）**。
- `docs/validation.md`：末尾追加 `## P10 · 原生 Codex Skill 运行时复用与双侧兼容层`（P10-01 / P10-02 / P10-04 浏览器侧与文档侧证据），并明确「待 `P10-G` 总复验追加全量汇总」。

### 6.2 修改文件清单（严格限于 ticket §3 写域）

| 文件 | 变更 |
| --- | --- |
| `src/browser/worker.mjs` | 修改（+78 / −3）：`normalizeModuleSpecifier`、`createNativeBrowserImportResolver`、`MAX_DOCUMENTATION_CHARS`、`clipDoc` 160,000、`initialize()` 注入 `importResolver`、`fileURLToPath` 导入 |
| `src/browser/node-repl-adapter.mjs` | 修改（+18 / −5）：`MAX_OUTPUT_CHAR_BUDGET = 160_000`（导出）、`recordOutput` 单条预算与 `outputsTruncated` 修正 |
| `src/host/tools.browser.mjs` | 修改（+2 / −2）：`codex_browser_js` / `codex_browser_setup` 描述 |
| `test/browser-worker.test.mjs` | 修改（+130 / −2）：fixture 新增 `documentation` 选项；6 条新用例（原生初始化 cell 与跨 cell 复用、白名单拒绝矩阵、`decorateTab` 原生路径钩子、输出预算 140k/>160k、setup 文档裁剪 140k/170k） |
| `test/browser-config-repl-images.test.mjs` | 修改（+114 / −3）：5 条新用例（预算边界、IAB 排除、`normalizeModuleSpecifier` 矩阵、resolver 冻结与拒绝、`ReplEvaluator` + resolver 跨 cell 原生 bootstrap） |
| `README.md` | 修改（+14 / −7） |
| `docs/MIGRATION.md` | 修改（+41 / −4，新增 §2 并顺延编号 + §6 P10 检查） |
| `docs/third-party-notices.md` | 修改（+11 / −9） |
| `docs/validation.md` | 追加 `## P10 · …` 节（不改历史章节） |
| `locale/zh.json`、`locale/en.json` | 修改（各 2 处文案，键集不变） |
| `docs/tickets/P10-04-browser-native-verify.md` | 状态栏 + 本节证据 |

未触碰（另一路子代理 `P10-03` 在途）：`src/shared/**`、`src/host/skills.mjs`、`src/host/native-skills.mjs`、`src/computer/**`、`src/host/tools.computer.mjs`、`src/host/status.mjs`、`test/host-tools.test.mjs`、`test/computer-cua-repl.test.mjs`、`test/p6-lifecycle-regression.test.mjs`、`client/**`、`docs/TRACKER.md`、`docs/PLAN.md`。

### 6.3 新增测试覆盖（ticket §5 全部落点）

`test/browser-worker.test.mjs`（6 条，端到端）：
1. `browser JS runs the native control-chrome init cell and reuses the worker agent across cells`：`const { setupBrowserRuntime } = await import("C:\\…\\scripts\\browser-client.mjs"); const agent = await setupBrowserRuntime()` 直接跑通、返回同一 `agent`；`file:///` 镜像路径（含 `%20` 空格）在后续 cell 命中；同一 cell 形状重复执行不报重声明；`setupBrowserRuntime` 仅被初始化 1 次（不重复初始化）。
2. `browser JS rejects every non-whitelisted native module specifier as a security error`：`node:fs`、`node:child_process`、相对路径（`./…`、裸 `…`）、`..\` 穿越、`C:\codex\..\evil\…`、其他 `.mjs`、`…browser-client.js`、`https:`、`file:///…other.mjs`、空串共 11 条全部 `INVALID_ARGUMENT`；`.catch()` 与 `await` 两种形态；`__cxuImport` 只读不可删（`writable: false`）。
3. `native agent.browsers.get tabs keep decorateTab handoff, deliverable and live preview hooks`：原生 `agent.browsers.get` → `browser.tabs.list()` 的 `tab` 触发 `markDeliverable` / `markHandoff` 与 `LiveCaptureSession` 帧，feed 序列 `status → handoff → action-start → frame → action-end`，`_cxu_preview.frame` 正常。
4. `browser JS output budget keeps a 140,000-char documentation dump intact and flags >160,000`：140,000 完整且无 `outputs_truncated`；170,000 → 160,015（含 `... [truncated]`）+ `outputs_truncated: true`；预算按调用重置。
5. `codex_browser_setup returns a 140,000-char documentation dump in full`：`clipDoc` 140,000 不截断。
6. `codex_browser_setup clips documentation above the 160,000-char budget`：170,000 → `160,000 + "\n... [truncated 10000 chars]"`。

`test/browser-config-repl-images.test.mjs`（5 条，单元/契约）：
1. `NodeReplAdapter output collector enforces the raised 160,000-char per-call budget`：`MAX_OUTPUT_CHAR_BUDGET === 160_000`；140,000 完整；剩余 20,000 处裁剪并置位；恰好 160,000 不置位、再写一条即置位；单条 161,000 裁剪到 `160,000 + "... [truncated]"` 并置位。
2. `NodeReplAdapter keeps excluding the IAB backend (D23)`：`edge, iab, IAB ,chrome` → `edge,chrome`；纯 `iab` → `''`。
3. `normalizeModuleSpecifier accepts only absolute browser-client paths and file URLs`：Windows/POSIX 绝对路径与 `file:///` 放行；14 条非法输入全部 `null`。
4. `createNativeBrowserImportResolver freezes the setupBrowserRuntime facade and rejects everything else`：5 种白名单形态（原样 / POSIX / 全大写 / 镜像 `file:///` / POSIX 镜像）均返回冻结模块与同一 `agent`（参数被忽略）；7 条非白名单抛 `UnifiedError` / `INVALID_ARGUMENT`。
5. `ReplEvaluator importResolver runs the native control-chrome bootstrap across cells`：跨 cell 复用 `agent`、`node:fs` 拒绝、`__cxuImport` 只读。

### 6.4 实测命令输出

```console
$ node --check src/browser/worker.mjs src/browser/node-repl-adapter.mjs src/host/tools.browser.mjs
$ echo $?
0
```

```console
$ node --test test/browser-worker.test.mjs test/browser-config-repl-images.test.mjs test/browser-cua.test.mjs test/browser-live-capture.test.mjs
…
✔ browser JS runs the native control-chrome init cell and reuses the worker agent across cells (6.9904ms)
✔ browser JS rejects every non-whitelisted native module specifier as a security error (11.4833ms)
✔ native agent.browsers.get tabs keep decorateTab handoff, deliverable and live preview hooks (5.8305ms)
✔ browser JS output budget keeps a 140,000-char documentation dump intact and flags >160,000 (5.0172ms)
✔ codex_browser_setup returns a 140,000-char documentation dump in full (4.2631ms)
✔ codex_browser_setup clips documentation above the 160,000-char budget (4.0641ms)
ℹ tests 53
ℹ suites 0
ℹ pass 53
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 782.7452
```

```console
$ node scripts/check.mjs
JavaScript 语法、插件清单、原生 Skill 镜像契约（D23）、本地化、图标与 Client 构建检查通过。
$ echo $?
0
```

**附加回归（证明本 ticket 零回归）**：排除并行 `P10-03` 在途文件的其余测试全绿：

```console
$ node --test <test/*.test.mjs 去掉 computer-cua-repl.test.mjs 与 p6-lifecycle-regression.test.mjs>
ℹ tests 409
ℹ pass 409
ℹ fail 0
ℹ skipped 0
```

```console
$ node --test test/*.test.mjs        # 含并行 P10-03 在途改动
ℹ tests 436
ℹ pass 434
ℹ fail 2
```

> 2 条失败全部落在并行 `P10-03` 在途的 `test/p6-lifecycle-regression.test.mjs`（P9-04 冷/暖模式真实原生生命周期用例），与本 ticket 改动无关（本 ticket 未触碰 `src/computer/**` 与 `test/p6-lifecycle-regression.test.mjs`），待 `P10-03` 落盘后应恢复全绿。首轮全量运行（`P10-03` 更早的在途状态）曾出现 6 条失败：上述 2 条 + `test/computer-cua-repl.test.mjs` 的 4 条 `cua is not defined`（`src/computer/computer-cua.mjs` 已移除 `globalThis.cua` 而测试尚未同步），随 `P10-03` 推进已消失。

### 6.5 交接备注

- 未执行 `git commit`，等 lead 审阅 diff 后统一处理；`docs/TRACKER.md` / `docs/PLAN.md` 未改动（按 AGENTS.md 收工约定由 lead 勾选与追加日志）。
- 全量 `npm run check && npm test` 收口待 `P10-03` 合入后由 `P10-G` 统一执行；`docs/validation.md` 的 P10 节已按此预留「待 P10-G 总复验追加」。
- `MAX_OUTPUT_CHAR_BUDGET` 与 `MAX_DOCUMENTATION_CHARS` 是两个文件里的同值常量（adapter / worker 分处不同模块，worker 的 `clipDoc` 不 import adapter 常量以避免把 adapter 的完整依赖链拉进文档裁剪路径）；两者均已加注释互相指向，且 `test/browser-config-repl-images.test.mjs` 断言 `MAX_OUTPUT_CHAR_BUDGET === 160_000`。
