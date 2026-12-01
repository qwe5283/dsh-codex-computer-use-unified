# Ticket P8-01 · 电脑侧旧工具上下文止血与观测优化（合并入 P9 Wave 2 `P9-02`）

- **所属阶段**：P9 Wave 2（原 P8-01，D18 合并入 `P9-02` 同写域收口）
- **负责工作包**：WP-1（Host 工具）+ WP-2（电脑运行时）
- **状态**：已完成（随 `P9-02` 合并收官并审阅通过，2026-12-01）
- **依赖**：Wave 1 与 `P9-S1`

## 1. 背景与实测根因（经 Review 校正）

详见 [2026-12-01-codex-parity.md](../diagnostics/2026-12-01-codex-parity.md) §2–§3 及 2026-12-01 lead Review 校正：
1. [controller.mjs:63–65](../../src/computer/controller.mjs#L63-L65) 将完整 `accessibility.tree`（10–11 KB/步）直接全量回传给模型，导致单步上下文剧增。**注意耦合修正**：若直接把抓取层 `include_text` 改为 `false`，会导致 `controller.mjs:114–117` 的 `element_index` 校验与 `set_value` 预检全部失败并迫使模型重抓整棵树！因此必须将**「worker 抓取保留」与「Host 回传投影」解耦**。
2. `list_apps` 无筛选参数，单次倾倒 40 条 JSON（7,263 字符），且未提示原生 40 条截断与 `.exe` 启动方式。
3. [controller.mjs:152](../../src/computer/controller.mjs#L152) 对 `type_text` 硬断言 `observation.state.accessibility?.focused_element`，在无 UIA 焦点的画布/自绘应用中直接拒绝输入。
4. [tools.computer.mjs:182](../../src/host/tools.computer.mjs#L182) 与 [worker.mjs:51–52](../../src/computer/worker.mjs#L51-L52)（`next_action: 'list_windows'` 与提示句）诱导模型开场必调 `status`、结尾手动调 `stop`（注：`status` 的冷启动耗时只是前移而非纯开销，但 `stop` 及多余引导仍造成废步）。

## 2. 写域（Write Scope，与 `P9-02` 共享由同一子代理收口）

- `src/computer/controller.mjs`
- `src/computer/worker.mjs`
- `src/host/tools.computer.mjs`
- `test/computer-*.test.mjs`、`test/host-tools*.test.mjs`

## 3. 改造规格（旧离散工具 `computer.legacyTools: true` 模式兼容修复）

1. **抓取与展示解耦（消除重复观察陷阱）**：
   - 新增可选参数 `text_mode: 'none' | 'focus' | 'tree'`（默认 `'focus'`；显式传 `include_text: true` 等价于 `'tree'`，显式传 `include_text: false` 等价于 `'none'`）。
   - worker 内部在 `text_mode !== 'none'` 时照常抓取控件树存入 `this.observation`（供 `element_index` 校验与 `P8-02` 的 `set_value` 预检使用）；向模型返回时：
     - `focus`（默认）：仅输出 `focused_element` + 可编辑/常用交互控件的精简摘要（严控字节数，如 ≤ 1.5 KB），并附简短提示可用 `text_mode: 'tree'` 或 `query` 筛选。
     - `tree`：返回完整 `accessibility.tree`（或按可选 `query` 过滤后的子树）。
     - `none`：不返回控件文本。
   - `include_screenshot` 仍默认 `true`；保留截图与文本不可同时关闭的防呆校验。
2. **`list_apps` / `list_windows` 过滤与截断提示**：
   - 新增可选字符串参数 `query`（大小写不敏感匹配 `id`/`displayName` 或 `app`/`title`）。
   - 当 `list_apps` 返回条数 `>= 40` 或未命中 `query` 时，附简短 `note` 提示原生列表可能截断、可直接传明确 `.exe` 路径或进程名启动。
3. **放宽 `type_text` 焦点硬门槛**：
   - 移除 `controller.mjs:152` 对 `focused_element` 的硬拦截；保持有效未过期 `observation_id`、窗口归属与敏感应用校验。
4. **清理废步诱导**：
   - 精简 `tools.computer.mjs` 描述与 `worker.mjs:51-52` `status` 返回的 `next_action`/`note`，去掉常规必走 `status`/`stop` 引导。

## 4. 验收标准与验证命令

- 单元测试覆盖：`text_mode: 'focus' | 'tree' | 'none'`、默认 `focus` 模式下仍能直接按 `element_index` 操作而无需重观察、`query` 过滤与截断提示、无 `focused_element` 下 `type_text` 成功。
- 模型无关指标（汇入 `P9-G`）：画图同剧本单步工具结果文本字节数相比 v1.0（~10–11 KB/步）下降 ≥ 75%。
- 命令：`npm run check`、`npm test` 全绿。

## 5. 交付证据（完成后填写）

- 已随 [P9-02-computer-repl-toolsets.md](P9-02-computer-repl-toolsets.md) 合并落地于 [controller.mjs](../../src/computer/controller.mjs)、[worker.mjs](../../src/computer/worker.mjs)、[tools.computer.mjs](../../src/host/tools.computer.mjs)：默认 `text_mode: 'focus'` 保留内部控件树供 `element_index`/`set_value` 使用、`list_apps`/`list_windows` `query` 过滤与 40 条截断提示、移除 `type_text` 焦点硬拦、清理 `status` 废步诱导。
- 验证：`test/computer-controller.test.mjs` 与全量 `npm test`（399/399）全绿。
