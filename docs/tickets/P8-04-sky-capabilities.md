# Ticket P8-04 · 电脑侧 `@oai/sky` 高价值能力补齐（合并入 P9 Wave 2 `P9-02`）

- **所属阶段**：P9 Wave 2（原 P8-04，D18 合并入 `P9-02` 同写域收口）
- **负责工作包**：WP-1（Host 工具）+ WP-2（电脑运行时）
- **状态**：已完成（随 `P9-02` / `P9-04` 合并收官并审阅通过，2026-12-01）
- **依赖**：`P9-S1`（确认本机 `@oai/sky 0.7.26` Window2 vs Window3 实际实例上 `paste` / `get_window` / `disable_diff` 可用性）

## 1. 背景与实测根因（经 Review 补充）

`res-codex-cua` 源码核实确认：`get_window` 存在于 Window2/3，`paste` 与 `disable_diff` 存在于 Window3（`CUA` 将 `disableDiffing` 映射为 Window3 `disable_diff`）。主路径 `codex_computer_js` 将天然暴露这些能力；本 ticket 负责在 `sky-loader` 与旧离散工具（`computer.legacyTools: true`）中也向后兼容透出。

## 2. 写域（Write Scope，与 `P9-02` 共享由同一子代理收口）

- `src/computer/sky-loader.mjs`
- `src/computer/controller.mjs`
- `src/host/tools.computer.mjs`
- `test/computer-*.test.mjs`
- （`paste` 的 Client 文案已在 Wave 1 `P8-03` 中预埋）

## 3. 改造规格

1. **依据 `P9-S1` 探针结果非必需探测**：
   - `sky-loader.mjs` 对 `paste`/`get_window`/`disable_diff` 保持可选探测，不因旧版 `@oai/sky` 缺少 Window3 方法而阻断加载。
2. **`paste` 能力与剪贴板副作用说明（Review 补充项）**：
   - 若运行时实例支持 `paste`，在 `codex_computer_action` 与 `codex_computer_js` 透出 `paste`（走与 `type_text` 一致的 `observation_id`/审批链/敏感应用校验）；不支持时返回清晰不可用提示并建议改用 `type_text`。
   - **剪贴板副作用**：`paste` 会修改系统剪贴板；须核实原生 `@oai/sky` Window3 `paste` 是否自动保存/恢复剪贴板，若否，则在 Skill 文档与工具说明中明确提醒剪贴板会被覆盖（必要时加文件锁串行，参照官方 `dsh-cua` `dsh-cua-system-clipboard` 模式）。
3. **`get_window` 与 `disable_diff`**：
   - 仅当 `P9-S1` 实证 `disable_diff` 对应默认开启增量 diff 时透传 `disable_diff`（boolean）；若 Window2 默认无 diff 则不盲目暴露无用开关。
   - 在 `controller.mjs` 窗口句柄恢复路径优先用 `sky.get_window` 替代重扫 `list_windows()`（若存在且不放宽 `allowedApps`/敏感应用/窗口归属校验）。

## 4. 验收标准与验证命令

- 单元测试覆盖：`paste` 可用与不可用降级、`disable_diff` 透传、`get_window` 句柄校验与异常回退；零回归现有测试。
- 命令：`npm run check`、`npm test` 全绿。

## 5. 交付证据（完成后填写）

- 已按 [P9-S1-cua-computer.md](../spikes/P9-S1-cua-computer.md) 能力协商结论随 [P9-02-computer-repl-toolsets.md](P9-02-computer-repl-toolsets.md) 与 [P9-04-warm-helper-lifecycle.md](P9-04-warm-helper-lifecycle.md) 合并落地于 [sky-loader.mjs](../../src/computer/sky-loader.mjs)、[controller.mjs](../../src/computer/controller.mjs)、[computer-cua.mjs](../../src/computer/computer-cua.mjs)、[ipc.mjs](../../src/shared/ipc.mjs) 与 [ipc.md](../contracts/ipc.md)：动态协商 Window2 vs Window3 能力（实机 Window2 下不虚报 Window3 `paste`/`disable_diff`，Window3 按契约透传，可选使用 `get_window`）。
- 验证：`test/computer-controller.test.mjs`、`test/computer-cua-repl.test.mjs` 与全量 `npm test`（399/399）全绿。
