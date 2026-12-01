# Ticket P8-03 · 对话流 ActivityRow 渲染修复与 `title` 流式展示（前置至 P9 Wave 1）

- **所属阶段**：P9 Wave 1（原 P8-03，D18 前置并行）
- **负责工作包**：WP-1（Host 元数据/截图）+ WP-4（Client ActivityRow 与 BrowserToolView）
- **状态**：实现完成，待 lead 审阅（定向与视觉验证全绿；全量测试仅余 1 个写域外旧断言待同步，见第 5 节）
- **依赖**：无（与 `P9-S1` / `P9-01` / `P9-03` 写域完全不相交；`tools.computer.mjs` / `tools.browser.mjs` 参数接线由 Wave 2 `P9-02` 完成）

## 1. 背景与实测根因

详见 [2026-12-01-codex-parity.md](../diagnostics/2026-12-01-codex-parity.md) §3.3 与 DSH `0.2.2-rc.5` toolview 源码核实：
1. **应用名全部退化为「应用」**：[status.mjs:44](../../src/host/status.mjs#L44) 直接写入 `Microsoft.Paint_8wekyb3d8bbwe!App` 或 `C:\Windows\System32\mspaint.exe`，命中 [activity-map.ts:40–55](../../client/src/computer/activity-map.ts#L40-L55) 的 `isInternalWindowsApp()` 后全部回退到 [locale.ts:47](../../client/src/locale.ts#L47) 的「应用」。
2. **失败步误显示为「已完成」且无错误态样式**：[activity-map.ts:98](../../client/src/computer/activity-map.ts#L98) 将 `state === 'failed'` 走 `.completed` 分支（失败的 `set_value` 渲染成「已设为“hello world”」），且 [activity-row.css](../../client/src/computer/activity-row.css) 无 `[data-state="failed"]` 样式。
3. **`frameRef` 错选悬浮小浮窗而非主窗口**：[screenshots.mjs:34–52](../../src/host/screenshots.mjs#L34-L52) `buildFrameRef()` 倒序遍历，多图层窗口下把 `1145×744` 主窗口（`screenshot-0`, `zIndex: 0`）错选为 `770×68` 文本工具条（`screenshot-1`, `zIndex: 1`）。
4. **运行态缺语义 `title` 且未适配新工具名**：DSH toolview 在 `preparing / start / result` 三阶段均可通过 `block.args.text('title')` 流式读取前置 `title` 参数；需要提前为 P9 新工具 `codex_computer_js`、`codex_computer_status`、`codex_computer_stop` 注册 `ActivityRow` toolview（同时永久保留 `codex_computer_read`、`codex_computer_action` 兼容历史日志），并在 `BrowserToolView` 支持 `codex_browser_js` 的流式 `title`。

## 2. 写域（Write Scope）

- `src/host/status.mjs`
- `src/host/screenshots.mjs`
- `client/src/computer/ComputerToolView.tsx`
- `client/src/computer/ActivityRow.tsx`
- `client/src/computer/activity-map.ts`
- `client/src/computer/activity-row.css`
- `client/src/browser/BrowserToolView.tsx`
- `client/src/locale.ts`
- `client/src/types.ts`
- `client/src/index.tsx`
- `lib/client.js`（通过 `npm run build:client` 重新构建）
- `docs/contracts/card-meta.md`（同步增补可读 `app`、可选 `title`、电脑主窗口 `frameRef` 规则与新工具 wire name）
- `scripts/visual/**`
- `test/activity-map.test.mjs`、`test/client-build.test.mjs`、`test/browser-ui.test.mjs`
- 本 ticket「5. 交付证据」节

**严格禁止修改** `src/index.mjs`、`src/config.mjs`、`src/computer/**`、`src/host/tools.*.mjs`、`src/shared/**`、`package.json` 等其他 Wave 1/2 写域文件。

## 3. 改造规格

### 3.1 Host 可读应用名与主窗口 `frameRef`

1. **`src/host/screenshots.mjs`**：
   - 扩展 `buildFrameRef(screenshots, { surface } = {})`（默认保持向后兼容）：
     - `surface === 'computer'`：优先选择合法帧中 `zIndex === 0`（若多个 `zIndex === 0` 则取面积 `width * height` 最大者）；若均无 `zIndex` 字段，则取面积 `width * height` 最大者（面积相同取第一张主窗口帧）。
     - `surface === 'browser'` 或未传 `surface`：维持倒序取最新合法动作帧的既有行为。
2. **`src/host/status.mjs`**：
   - 新增可读应用名解析 `resolveReadableComputerApp({ app, displayName, windowTitle, appNames })`：
     1. 优先使用显式非内部名 `displayName`（如 `value?.window?.displayName` / `extras.app`）。
     2. 其次解析 `windowTitle`（如 `"无标题 - 画图"` / `"Untitled - Notepad"` 按 ` - ` / ` — ` 取末段应用名，过滤空/纯符号）。
     3. 其次对 UWP AUMID（如 `Microsoft.Paint_8wekyb3d8bbwe!App` → `Paint`）与 `.exe` 路径/进程名（内置常见 Windows 应用友好名映射表如 `mspaint.exe`→`Paint`/`画图`、`notepad.exe`→`Notepad`、`explorer.exe`→`File Explorer`、`calc.exe`/`CalculatorApp.exe`→`Calculator`、`code.exe`→`VS Code`、`msedge.exe`→`Microsoft Edge`、`chrome.exe`→`Google Chrome`，未命中则清洗去路径和 `.exe` 后缀）。
   - `buildCardMeta({ surface, action, args, value, extras })`：
     - 电脑侧传入 `buildFrameRef(value?.screenshots, { surface: 'computer' })`；浏览器侧传 `{ surface: 'browser' }`。
     - 电脑侧写入清洗后的可读 `app`（仍限制长度 ≤ 120），并透传可选精简 `title`（取 `extras.title ?? args?.title` 截断 ≤ 120）。
     - 浏览器侧透传可选 `title`（取 `extras.title ?? args?.title`）。

### 3.2 Client ActivityRow 失败态、流式 `title` 与新工具支持

1. **`failed` 态文案与视觉样式**：
   - `client/src/computer/activity-map.ts` 与 `client/src/locale.ts`：
     - 新增 `failed` 状态分支（严禁再走 `.completed` 成功文案！）。
     - 中英双语覆盖常见动作失败文案及通用兜底（如中文「在 {appName} 中{action}失败」/「设置“{detail}”失败」/「电脑操作失败」，英文 `Failed to ...`）；若存在语义 `title`，失败态展示「{title}（失败）」/`{title} (failed)` 或对应错误前缀，绝不伪装为「已完成」。
   - `client/src/computer/activity-row.css`：
     - 新增 `[data-state="failed"]` 样式（兼容 `appearance: codex` 与 `host`，使用 `--cxu-` token 或 `--dsw-alias-` 错误色变量，绝不覆盖 `--dsw-*`，所有类名保留 `cxu-` 前缀）。
     - 检查 `ActivityRow.tsx` 图标/颜色在 `failed` 态下清晰可辨且符合无障碍对比度。
2. **三阶段流式 `title` 支持（DSH `preparing / start / result`）**：
   - 在 `ComputerToolView.tsx` 与 `BrowserToolView.tsx` 中，从 `block.args?.text?.('title')`（兼容对象 `args.title` 与终态 `meta.cxu.title`）读取语义 `title`：
     - `ComputerToolView`：当存在非空 `title` 时，运行态/完成态/失败态优先以 `title` 作为主摘要（结合状态图标与失败标记），无 `title` 时退回 `formatComputerActivity` 规范化模板（使用可读 `appName`）。
     - `BrowserToolView`：`codex_browser_js` 在运行态/完成态有 `title` 时作为卡片优先标题，无 `title` 时维持原有标题回退逻辑。
3. **新工具 wire name 注册（永久保留旧工具兼容）**：
   - `client/src/index.tsx` 与 `ComputerToolView.tsx`、`activity-map.ts`：
     - 新增注册 `codex_computer_js`、`codex_computer_status`、`codex_computer_stop` 的 `tool.call.toolview`（`priority: -1`，key 严格等于 wire name）。
     - **完整保留** `codex_computer_read`、`codex_computer_action` 的 `tool.call.toolview` 注册，确保 v1.0 历史会话日志与 `legacyTools: true` 正常渲染。
     - `activity-map.ts` 增加 `js` / `status` / `stop`（以及 `paste`）动作映射与中英文案。

## 4. 验收标准与验证命令

- 单元测试覆盖（`test/activity-map.test.mjs`、`test/client-build.test.mjs`、`test/browser-ui.test.mjs` 等）：
  - UWP AUMID、`.exe` 路径、`window.title` 可读应用名解析
  - `failed` 态中英文案（含 `set_value` 失败绝不出现「已设为」/「Set ...」）
  - `buildFrameRef` 多图层场景：`computer` 选 `zIndex: 0`（或最大面积）主窗口、`browser` 保持倒序最新帧
  - 流式 `title` 读取（`block.args.text('title')`）与新工具 `codex_computer_js`/`_status`/`_stop` 注册
- 构建与回归：
  - `npm run build:client && npm run build:harness && npm run check` exit 0
  - `npm test` 全绿（含所有既有 339+ 测试零回归）
  - 视觉 Harness 断言（若新增 `failed` 态/可读名断言）保持 `A-01..A-15` 与 `B-01..B-22` 零回归（若需更新自回归基线须记录原因并在报告说明）。

## 5. 交付证据（完成后填写）

- **实现（2026-12-01，`wp4-p8-03-ui`）**：
  - Host：`src/host/status.mjs` 新增 `resolveReadableComputerApp()`，按显式 `displayName` → 带分隔符的窗口标题 → `appNames` / UWP / `.exe` 映射解析可读名；`buildCardMeta()` 为 computer/browser 透传 ≤120 字符的 `title`，并按 surface 选择帧。`src/host/screenshots.mjs` 的 computer 分支优先最大面积 `zIndex: 0` 主窗口，无图层字段时选最大面积且同面积保留第一张；默认与 browser 仍倒序取最新合法帧。
  - Client：`client/src/computer/tool-title.ts` 统一读取 `block.args.text('title')`、对象 `args.title` / `call.args` 与合法终态 `meta.cxu.title`；`ComputerToolView.tsx` 在 preparing/start/result 优先展示语义标题，failed 以「（失败）」/`(failed)` 标记，无标题回退规范化文案，并从新 wire name 推导 `js/status/stop`。`activity-map.ts` + `locale.ts` 增加独立 failed 中英文案（含 `set_value`）及 `js` / `status` / `stop` / `paste`。
  - 样式与注册：`activity-row.css` 为 failed 的摘要和图标提供亮暗主题错误色，兼容 codex/host，hover/focus 不降回成功色；`index.tsx` 注册 `codex_computer_js` / `_status` / `_stop`，完整保留 `codex_computer_read` / `_action`，全部 key 等于 wire name 且 `priority:-1`。`BrowserToolView.tsx` 在 browser JS 运行态/完成态优先显示语义标题。`types.ts` 与 `docs/contracts/card-meta.md` 已同步可选 `title`、可读 `app`、主窗口帧和新 wire name 规则；`lib/client.js` 已重建。
  - 测试/视觉：扩充 `test/activity-map.test.mjs`、`test/client-build.test.mjs`、`test/browser-ui.test.mjs`；新增视觉 A-16（failed 亮暗 + codex/host、可读应用名、中英文标题）和 §4.4-7（computer/browser 流式标题及 browser 重放标题），并同步 runner 与 DPI 计数。既有 A-01..A-15、B-01..B-22 未改编号且全部通过。
- **命令证据**：
  - `npm run build:client` → exit 0；`npm run build:harness` → exit 0。
  - `node --check src/host/status.mjs`、`node --check src/host/screenshots.mjs`、`node --check lib/client.js` → 均 exit 0。
  - `node --test test/activity-map.test.mjs test/client-build.test.mjs test/browser-ui.test.mjs` → **53/53 通过，0 failed**。
  - `npm run check` → exit 0（JavaScript 语法、插件清单、内置 Skill、本地化、图标与 Client 构建检查通过）。
  - `node scripts/visual/run-activity-assertions.mjs --summary` → **16/16**（A-01..A-16 全绿）。
  - `node scripts/visual/run-browser-assertions.mjs --summary` → **B 22/22，regression 7/7**（含新增 §4.4-7）。
  - `npm test` → **363/364 通过**；唯一失败为写域外旧断言 `test/host-tools.test.mjs:158` 仍期待 `computerMeta.cxu.app === 'notepad.exe'`，实际按本 ticket 新规格得到 `'Notepad'`。需 lead 安排将该旧断言同步为 `'Notepad'` 后复跑；本代理未越权修改该文件。

