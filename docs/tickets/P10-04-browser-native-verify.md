# Ticket P10-04 · 浏览器侧原生 `control-chrome` 衔接、输出预算与文档验收

- **所属阶段**：P10 Wave 2（D23）
- **负责工作包**：WP-3（浏览器运行时）+ WP-1（浏览器工具描述）+ WP-7（发布文档与本地化）
- **状态**：待派发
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

> 待子代理完工后在此填写实现摘要、修改文件清单与上述命令实测输出。
