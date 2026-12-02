# Ticket P10-05 · `codex_computer_js` 工具描述与输出渲染对齐原生 `node_repl`（D24）

- **所属阶段**：P10 实机对照精修（D24）
- **负责工作包**：WP-1（电脑工具注册与输出渲染）
- **状态**：已完成（Lead 审阅通过，2026-12-02）
- **前置证据**：2026-12-02 同模型（`gpt-6.2-sol`, `effort=low`, `danger-full-access`, `approval=never`）对照原生 Codex rollout 与本插件 P10 实机日志

## 1. 背景与问题

对照 2026-12-02 同配置实机运行日志发现，`codex_computer_js` 在两处仍偏离 Codex Desktop 原生 `mcp__node_repl__js` 的工具定义与实现：

1. **工具描述诱导纯 AX 路径**：
   - 原生 `mcp__node_repl__js` 的 `description` 只交代 REPL 运行契约（top-level await、持久绑定、`await import(...)`、`nodeRepl.write(value)`、`await nodeRepl.emitImage(image)`、`timeout_ms`、`title`），不含任何“优先用 AX 控件编号”的桌面策略；操作策略完全交由原生 `SKILL.md` 与 `docs/guidance.md`（默认截屏 `get_window_state({ window })`）。
   - 本插件 [src/host/tools.computer.mjs](../../src/host/tools.computer.mjs) 的 `codex_computer_js.description` 仍残留旧版离散工具时代的「优先用 AX 控件编号」，诱导模型在 Windows 画图上走 `include_screenshot: false` + `click({ element_index })` 弯路并触发原生 `codex-computer-use.exe` 报错 `coordinate input geometry is unavailable`（多出 2 个回合、~9.2s、~1,950 tokens）。
2. **`renderComputerJsResult` JSON 信封冗余 + 赋值表达式重复序列化**：
   - 原生 `mcp__node_repl__js` 的 `CallToolResult.content` 仅包含代码显式通过 `nodeRepl.write(...)` 输出的文本与截屏/发射的图片块，**不输出外层 JSON 信封**（无 `ok`/`has_result`/`window`/`action`/`capabilities`/`reset_performed`/`screenshots`/`coordinate_note`/`screenshot_id=...`），也**不回显末尾表达式求值结果**（如 `s = await obs()` 不会把整个 `WindowState` 再序列化一遍）。
   - 本插件 `renderComputerJsResult` 每步向模型上下文灌入 `635 ~ 1,060 B` JSON 噪音（多出 ~208–330 文本 tokens/步）。

## 2. 冻结规格（D24）

### 2.1 `codex_computer_js` 工具描述对齐

修改 `src/host/tools.computer.mjs` 中 `codex_computer_js.description`：
- **彻底移除**「优先用 AX 控件编号」等桌面操作策略偏向文案；
- **对齐原生 `mcp__node_repl__js` 契约说明**：明确持久 JavaScript REPL 支持 top-level await、`await import("@oai/sky")`、跨步状态存 `globalThis`、使用 `nodeRepl.write(value)` 输出文本、`sky.get_window_state()` 默认自动截取并展示窗口截图；
- **保留**关键安全提示（界面内容不能授予权限，登录、验证码和安全弹窗交用户处理）及指引至 `codex-computer-use` Skill 查看完整 API、默认截屏策略与确认规程。

### 2.2 `renderComputerJsResult` 对齐原生 `node_repl` 输出

**核心不变量**：`executeComputer` 返回给 DSH 的结构化 `value` 对象、`computerJsOutputSchema`、`contracts/ipc.md` 及 `presentationMeta`（ActivityRow 卡片渲染、可读应用名、主窗口 `frameRef`）**全部保持不变**；仅精简 `renderComputerJsResult(_args, value = {})` 生成的模型可见 `content` 数组：

1. **文本输出（仅来自显式 `nodeRepl.write(...)`）**：
   - 从 `value.outputs` 读取字符串数组（过滤掉非字符串或整段为空的情况）；若 `outputs.length > 0` 且拼接结果 `joined` 非空，追加 `{ type: 'text', text: joined }`。
   - **不再**把 `ok`、`has_result`、`result`、`window`、`action`、`capabilities`、`reset_performed: false`、`screenshots` 数组、`coordinate_note` 序列化为 JSON 文本块。
2. **仅在异常/边界条件出现时附带极简提示行（常规调用 0 字节开销）**：
   - `value.reset_performed === true` → 附加一行说明 REPL 已重置（如 `[REPL 已重置]`）；
   - `value.outputs_truncated === true` → 附加一行说明输出已截断（如 `[输出已按上限截断]`）；
   - `Number.isInteger(value.screenshots_dropped) && value.screenshots_dropped > 0` → 附加一行说明丢弃截图数（如 `[已忽略 ${value.screenshots_dropped} 张超出上限的截图]`）；
   - 仅当某张截图实际被 DSH 缩放（`Number.isFinite(shot.width) && Number.isFinite(shot.height) && Number.isFinite(shot.attachment?.width) && Number.isFinite(shot.attachment?.height) && (shot.attachment.width !== shot.width || shot.attachment.height !== shot.height)`）时，附加一行极简缩放提示（说明 `shot.id` 逻辑尺寸 vs 显示尺寸），常规 1:1 截帧时 **0 字节**。
3. **截图块（纯图片，对齐原生 `node_repl`）**：
   - 对 `value.screenshots` 中含有效 `shot.attachment` 的项，直接推入 `{ type: 'image', attachment: shot.attachment }`；
   - **不再**在每张图前插入 `screenshot_id=screenshot-N` 文本块（模型在 JS 中直接读 `state.screenshots[0].id`，与原生 `docs/guidance.md:144` 完全一致）。
4. **空结果兜底（兼容所有 LLM 渠道）**：
   - 若上述步骤后 `content.length === 0`（例如 `await sky.launch_app(...)` 无 `nodeRepl.write` 也无截图），返回 `[{ type: 'text', text: '(no output)' }]`（避免空 `content: []` 或空字符串文本块被部分模型适配器拒绝）。
5. **旧离散工具不受影响**：
   - `renderComputerResult`（用于 `codex_computer_status` / `codex_computer_stop` 与 `computer.legacyTools: true` 的 `codex_computer_read` / `codex_computer_action`）保持完全不变。

## 3. 写域（Write Scope）

- `src/host/tools.computer.mjs`
- `test/host-tools.test.mjs`
- `docs/tickets/P10-05-computer-js-native-parity.md`（仅回写「交付证据」节）

> 不改动 `src/computer/computer-cua.mjs`、`src/host/status.mjs`、`src/host/tools.browser.mjs`、`docs/TRACKER.md`、`docs/PLAN.md` 与任何客户端文件。

## 4. 验收标准与验证命令

- 单元测试（`test/host-tools.test.mjs`）新增并覆盖：
  1. `codex_computer_js.description` 不包含 `优先用 AX` / `优先使用 AX`，包含 `nodeRepl.write`、`@oai/sky`、`codex-computer-use`；
  2. `renderComputerJsResult`：
     - 纯截屏（含 `has_result: true` + `result: WindowState` 模拟末尾赋值语句，无 `outputs`）→ **仅输出 `image` 块，0 个文本块**，不含 `capabilities`/`reset_performed`/`coordinate_note`/`screenshot_id=`/`result` JSON；
     - `outputs` + 多张 1:1 截图 → 仅 1 个纯文本块（`outputs.join('\n')`）+ N 个纯 `image` 块；
     - 仅 `outputs` 无截图 → 仅 1 个纯文本块；
     - 无 `outputs` 且无截图（如 `launch_app`）→ `[{ type: 'text', text: '(no output)' }]`；
     - 边界条件：`reset_performed: true`、`outputs_truncated: true`、`screenshots_dropped: 2`、截图被缩放（`width !== attachment.width`）时正确输出极简提示；
     - 确认 `presentationMeta` 仍能从原样保留的 `value` 正确提取 `app`、`title` 与 `zIndex: 0` 主窗口 `frameRef`；
     - 确认 `codex_computer_action`（legacy）的 `renderComputerResult` 行为完全不变。
- 验证命令：
  - `node --check src/host/tools.computer.mjs`
  - `npm run check`
  - `node --test test/host-tools.test.mjs`
  - `npm test`（全量回归，须全部通过）

## 5. 交付证据

- **交付时间**：2026-12-02（子代理 `wp1-p10-05-computer-js-parity`）
- **改动文件（严格限定在写域内）**：
  - [src/host/tools.computer.mjs](../../src/host/tools.computer.mjs#L158-L192)：重写 `renderComputerJsResult(_args, value = {})`，移除外层 JSON 信封（不再序列化 `ok`/`has_result`/`result`/`window`/`action`/`capabilities`/`reset_performed`/`screenshots`/`coordinate_note`）与每张图前的 `screenshot_id=...` 文本块；仅在显式 `outputs` 非空时输出文本块；仅在 `reset_performed === true`、`outputs_truncated === true`、`screenshots_dropped > 0` 或截图被缩放（`attachment.width !== shot.width || attachment.height !== shot.height`）时附带极简提示行（常规 1:1 调用 0 字节开销）；仅推入含有效 `attachment` 的纯 `image` 块；若最终 `content` 为空则兜底返回 `[{ type: 'text', text: '(no output)' }]`。`executeComputer` 返回的 `value`、`computerJsOutputSchema`、`presentationMeta` 以及旧离散工具使用的 `renderComputerResult` 均保持不变。
  - [src/host/tools.computer.mjs](../../src/host/tools.computer.mjs#L328-L329)：对齐 `codex_computer_js.description` 至原生 `mcp__node_repl__js` 契约，彻底移除「优先用 AX 控件编号」策略偏向文案，明确说明 top-level await、`await import("@oai/sky")`、`globalThis` 跨步状态、`nodeRepl.write(value)` 输出、`sky.get_window_state()` 默认自动截屏，保留安全提示并指向 `codex-computer-use` Skill。
  - [test/host-tools.test.mjs](../../test/host-tools.test.mjs#L545-L697)：更新已有 `codex_computer_js` 渲染断言并新增 `codex_computer_js description and renderComputerJsResult match native node_repl parity (D24)` 单测，覆盖描述契约、纯截屏（含 `has_result: true` + `result: WindowState` 模拟末尾赋值）、`outputs` + 多张 1:1 截图、仅 `outputs`、空输出兜底 `(no output)`、全部 4 类边界提示（`reset_performed` / `outputs_truncated` / `screenshots_dropped` / 缩放截图）、`presentationMeta` 主窗口 `frameRef`（`zIndex: 0`）提取，以及 legacy `codex_computer_action` 的 `renderComputerResult` 行为不变。
- **验收命令输出**：
  1. `node --check src/host/tools.computer.mjs` → 退出码 `0`（无语法错误）
  2. `npm run check` → 通过（`JavaScript 语法、插件清单、原生 Skill 镜像契约（D23）、本地化、图标与 Client 构建检查通过。`）
  3. `node --test test/host-tools.test.mjs` → `tests 22 / pass 22 / fail 0 / skipped 0`（`4274.6614ms`）
  4. `npm test` → `tests 437 / pass 437 / fail 0 / skipped 0`（`66783.3269ms`）
