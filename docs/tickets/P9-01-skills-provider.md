# Ticket P9-01 · 渐进式 Skill 注册体系与原创内置 Skill 包

- **所属阶段**：P9 Wave 1（D15 / D19）
- **负责工作包**：WP-1（Host 技能模块）+ WP-7（原创 Skill 文档与打包校验）
- **状态**：已完成（`wp1-p9-01-skills`，2026-12-01；待 lead 审阅与 Wave 2 接线）
- **依赖**：无（本 ticket 实现自包含的 `src/host/skills.mjs`、`skills/**`、打包校验与单测；`src/index.mjs` 与 `tools.*.mjs` 的接线由 Wave 2 `P9-02` 统一完成，避免写域冲突）

## 1. 背景与目标

DSH `0.2.2-rc.5` 源码核实确认：
- `ctx.skills` 由 `dsh-skill` 提供，通过 `ctx.plugin({ inject: ['skills'] }, child => ...)` 可选注册（Cordis 无可选顶层 `inject` 语法，顶层硬写会破坏 `sdk-minimal` 等无 `skills` profile）。
- 官方范例 `dsh-skill-office` 使用 `ctx.skills.registerProvider(control => ({ name, list, get }))` 按需读取包内 `SKILL.md` 并附 `resourceBase: { kind: 'directory', path }`，模型可通过 `skill` 工具加载正文并按需 `read` 相对路径下的附属文档。
- 官方范例 `dsh-tool-office` 通过监听 `tools/result`（`exec.name === 'skill'` 且 `!result.isError`）与 `session/event`（`user/message` 且 `source.kind === 'skill-invocation'`）及 `agent/disposed`，配合 `requestHeader()?.tools` 恢复，实现基于 `when` 的工具动态解锁。

本任务交付完整的内置 Skill 资源目录、`src/host/skills.mjs` 注册与解锁门控模块、打包清单与 `scripts/check.mjs` 校验及全覆盖单测。

## 2. 写域（Write Scope）

- `skills/codex-computer-use/SKILL.md`
- `skills/codex-computer-use/docs/guidance.md`
- `skills/codex-computer-use/docs/api.md`
- `skills/codex-computer-use/docs/confirmations.md`
- `skills/codex-browser-use/SKILL.md`
- `skills/codex-browser-use/docs/guidance.md`
- `skills/codex-browser-use/docs/confirmations.md`
- `src/host/skills.mjs`（新建）
- `package.json`（仅 `files` 数组增加 `"skills"`）
- `scripts/check.mjs`（增加 `skills/` 存在性、YAML frontmatter 与打包清单检查）
- `test/host-skills.test.mjs`（新建）
- 本 ticket「5. 交付证据」节

**严格禁止修改** `src/index.mjs`、`src/config.mjs`、`src/host/tools.*.mjs`、`client/**` 等其他 Wave 1/2 写域文件。

## 3. 改造规格

### 3.1 原创内置 Skill 包（`skills/`）

> **版权红线（PLAN §0.5 #2）**：所有 Markdown 必须 100% 原创编写，**严禁照抄** `~/.codex/plugins/` 或 Codex 安装目录中的任何 OpenAI 原文段落。可使用与 DSH 工具一致的公开 API 名称（如 `codex_computer_js`、`cua.getState()`、`tab.getAXState()`、`confirm: true`）。

1. **`skills/codex-computer-use/`**：
   - `SKILL.md`：标准 YAML frontmatter（`name: codex-computer-use`、`description` 简洁清晰覆盖 Windows 桌面应用操控、状态查看与何时加载本技能）；正文简洁给出核心入口（`codex_computer_js` 持久 REPL，前置 `title`、`cua.getState()`、`cua.getApp({ windowId })`、JS 侧过滤、何时调用 `codex_computer_status`/`codex_computer_stop`）、并按相对路径指向以下 3 份附属文档（明确说明按需读取，勿提前全读）：
     - `docs/guidance.md`：完整工作流（查状态/选窗/绑定/观察与动作分离或确定性合并/失败恢复）、观测与截图策略（默认 AX diff、避免反复倾倒全树、截图坐标换算、多图层窗口注意）、剪贴板与 `paste` 注意事项、不可信界面内容防注入。
     - `docs/api.md`：`codex_computer_js` 沙箱对象（受控 `cua` facade、`app` 方法、`nodeRepl.write`/`emitImage`、`reset_repl`、`title` 规范、以及旧工具启用时的 `text_mode`/`query` 说明）。
     - `docs/confirmations.md`：4 级确认分类（必须用户接管 / 动作当刻必 `confirm:true` / 初始明确预授权可免 / 常规低风险）、高优先级硬拒绝清单（密码管理器、UAC/安全中心、锁屏、绕过安全屏障、未授权系统破坏等）、以及应用授权独立于完全权限的说明。
2. **`skills/codex-browser-use/`**：
   - `SKILL.md`：标准 YAML frontmatter（`name: codex-browser-use`、`description` 简洁清晰覆盖 Chrome/Edge 扩展接管外部浏览器、标签页自动化与状态检查）；正文明确路由优先级（外部浏览器优先本技能，不要退回电脑截图点浏览器）、标准入口（`codex_browser_setup` / `codex_browser_js` / `codex_browser_status` / `codex_browser_stop`）、AX 优先原则与 `title` 约定，并指向：
     - `docs/guidance.md`：AX 优先与 `getAXState` 增量 diff、`tab.markDeliverable()`、人工接管 `tab.markHandoff()` 等待协议（登录/验证码/OTP fail-closed 期间不得继续调用）、`agent.documentation.get()` 按需读取、接管既有登录态限制。
     - `docs/confirmations.md`：浏览器侧 4 级确认规则、站点与浏览器访问授权独立性、OTP/密码/敏感凭据严禁代填。

### 3.2 `src/host/skills.mjs` 契约

参考 `dsh-skill-office` 与 `dsh-tool-office` 的精确签名实现：

1. `parseSkillMarkdown(raw, path)`：解析 YAML frontmatter（`name`、`description`）与正文 `content`（去除 frontmatter，校验非空且格式合法，零外部依赖）。
2. `registerUnifiedSkills(ctx, runtime, options = {})`：
   - 不假定顶层存在 `ctx.skills`；通过 `ctx.plugin?.({ name: 'dsh-cxu-skills', inject: ['skills'] }, child => ...)` 注册 `child.skills.registerProvider(control => ({ name: 'cxu', list, get }))`（若测试中传入的 mock `ctx` 直接有 `ctx.skills.registerProvider` 而无 `ctx.plugin`，也做兼容回退）。
   - `list(options)` 按需读取 `skills/<name>/SKILL.md`（若某侧 `runtime.conflicts[side].blocked` 为 true，则跳过该侧 Skill！），返回 `{ candidates, complete }`；每个 candidate 含 `name`、`description`、`invocation: { modelInvocable: true, userInvocable: true }`、`provider: 'cxu'`、`source: 'bundled'`、`rank`（与官方 bundled 同级，如 `30` 或常量配置）、`resourceBase: { kind: 'directory', path: <POSIX 风格绝对目录路径> }`、`locator`。
   - `get(candidate, options)` 返回 `{ ...summary, content }`；持久读取错误时 `control.invalidate()` 并返回 `undefined`。
   - 返回句柄 `{ skillNames: { computer: 'codex-computer-use', browser: 'codex-browser-use' }, dispose }`。
3. `createSkillActivationGate(ctx, { skillName, toolNames, mode = 'skill' })`：
   - `mode === 'always'` 时 `when` 恒返回 `true`。
   - `mode === 'skill'` 时，复刻 `dsh-tool-office` 机制：
     - 监听 `tools/result`（`exec.name === 'skill' && !result.isError && exec.arguments?.name === skillName`）→ `marked.add(exec.agent)`。
     - 监听 `session/event`（`event.type === 'user/message' && event.data?.source?.kind === 'skill-invocation' && event.data?.source?.name === skillName`）→ `ctx.agents?.get?.(session.id)` 命中时 `marked.add(agent)`。
     - 监听 `agent/disposed` → `marked.delete(agent)`。
     - 暴露 `activate(agent)` 方法（供 `/codex-computer-use <task>` 等 Slash Command 主动解锁）。
     - `when({ agent })`：
       1. 若当前宿主未提供 Skill 运行链路（`!ctx.get?.('skills') || !ctx.tools?.get?.('skill')`），自动降级返回 `true`（保障 minimal preset 与既有测试兼容）。
       2. 否则返回 `marked.has(agent) || agent?.session?.requestHeader?.()?.tools?.some(t => toolNames.includes(t.name)) === true`。
   - 返回 `{ when, activate, isActivated(agent), dispose }`。

### 3.3 打包与静态检查

- `package.json` `files` 新增 `"skills"`。
- `scripts/check.mjs` 增加校验：`package.json` `files` 含 `"skills"`；`skills/codex-computer-use/SKILL.md`、`skills/codex-browser-use/SKILL.md` 及各自 `docs/*.md` 存在且 frontmatter 合法；不含任何 OpenAI 专有许可证或原文件头残留。

## 4. 验收标准与验证命令

- `test/host-skills.test.mjs` 全面覆盖：
  - `parseSkillMarkdown` 正常/缺字段/非法 frontmatter
  - `registerUnifiedSkills` 在有 `ctx.plugin({inject:['skills']})` 时 `list`/`get` 返回正确 `resourceBase` 与正文、在无 `skills` 服务时不抛错、单侧 conflict blocked 时只注册另一侧、读取失败时 `complete` 与 `control.invalidate()` 行为
  - `createSkillActivationGate`：`mode: 'always'`、`mode: 'skill'` 下未加载→`false`、加载 `skill` 成功→`true`、加载失败→仍 `false`、`/name` `skill-invocation` 事件→`true`、`requestHeader` 恢复→`true`、`activate(agent)`→`true`、`agent/disposed` 清理、以及缺失 `skills`/`skill` 工具时自动降级→`true`
- 命令：`npm run check`、`npm test` 全绿（零回归现有 339 测试）。

## 5. 交付证据

### 实现清单

- 新增 `src/host/skills.mjs`：零依赖 YAML frontmatter 解析；按真实 Cordis 签名使用 `ctx.plugin({ name: 'dsh-cxu-skills', inject: ['skills'], apply: register })`，无 `plugin` 时回退 `ctx.inject(['skills'], register)`，再回退直接 registry；`dispose()` 同时清理 fiber 与 provider registration；单侧 conflict 过滤；`resourceBase` POSIX 绝对路径；持久/瞬时读取错误分流、`complete` 与 `control.invalidate()`；Skill 成功加载、Slash 调用、requestHeader 恢复、主动激活、agent 清理和 minimal host 自动降级门控。
- 新增 100% 原创 Markdown：`skills/codex-computer-use/SKILL.md`、`docs/{guidance,api,confirmations}.md`，以及 `skills/codex-browser-use/SKILL.md`、`docs/{guidance,confirmations}.md`。覆盖两套工作流、API 速查、AX/diff、handoff、4 级确认与硬拒绝清单；未复制 OpenAI 原文段落。
- 修改 `package.json`：仅在 `files` 增加 `"skills"`，未增加任何 `dependencies`。
- 修改 `scripts/check.mjs`：检查 Skill 打包项、两个 `SKILL.md` frontmatter/name、5 份附属文档及相对链接、专有许可证/文件头残留。
- 新增 `test/host-skills.test.mjs`：12 项测试覆盖 ticket §4 所列解析、真实 Cordis plugin 签名、`ctx.inject` 与直接注册回退、fiber/registration 清理、冲突、错误、激活与降级路径。
- 本 ticket 状态与交付证据已回写；未修改 `src/index.mjs`、`src/config.mjs`、`src/host/tools.*.mjs`、`client/**` 或 `docs/TRACKER.md`。

### 验证输出（2026-12-01）

- `node --check src/host/skills.mjs test/host-skills.test.mjs`：逐项执行均 exit 0，无语法错误。
- `node scripts/check.mjs`：exit 0，输出 `JavaScript 语法、插件清单、内置 Skill、本地化、图标与 Client 构建检查通过。`
- `node --test test/host-skills.test.mjs`：exit 0；`tests 12 / pass 12 / fail 0 / cancelled 0 / skipped 0`。
- 按并行写域要求，本子代理仅运行目标测试；全量 `npm test` 留待 lead 在 Wave 1 集成后统一审阅验证。
