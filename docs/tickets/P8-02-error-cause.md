# Ticket P8-02 · 错误根因透传、`set_value` 预检与提示去重（合并入 P9 Wave 2 `P9-02`）

- **所属阶段**：P9 Wave 2（原 P8-02，D18 合并入 `P9-02` 同写域收口）
- **负责工作包**：WP-1（共享错误）+ WP-2（电脑运行时）
- **状态**：已完成（随 `P9-02` 合并收官并审阅通过，2026-12-01）
- **依赖**：Wave 1 与 `P9-S1`

## 1. 背景与实测根因（经 Review 增强）

详见 [2026-12-01-codex-parity.md](../diagnostics/2026-12-01-codex-parity.md) §3.2：
- DSH 实测 Step 7 对不带 `(settable, string)` 的控件调用 `set_value` 报错。
- [controller.mjs:188–195](../../src/computer/controller.mjs#L188-L195) 覆盖了原始异常消息，[errors.mjs:97–107](../../src/shared/errors.mjs#L97-L107) `toWireError()` 丢弃 `cause.message`，[tools.computer.mjs:79–85](../../src/host/tools.computer.mjs#L79-L85) `hinted()` 又拼接 `formatModelHint()`，导致模型只看到两遍重复空话。

## 2. 写域（Write Scope，与 `P9-02` 共享由同一子代理收口）

- `src/computer/controller.mjs`
- `src/shared/errors.mjs`
- `src/host/tools.computer.mjs`
- `docs/contracts/ipc.md`（增补可选脱敏 `cause` / `wireDetails` 说明）
- `test/computer-*.test.mjs`、`test/shared-errors*.test.mjs`

## 3. 改造规格

1. **`set_value` 派发前预检（Review 增强项）**：
   - 在 `controller.mjs` `set_value` 分支派发给 `sky` 之前，检查 `this.observation.state.accessibility` 中对应 `element_index` 是否具备可设值能力（如控件树中标有 `settable` / 可编辑标记）；若明确不可设值，以 `OUTCOMES.NOT_EXECUTED`（`ERROR_CODES.INVALID_ARGUMENT`）直接拒绝，并提示改用 `click` + `type_text` / `paste`，避免将已知不可执行的操作误归为 `ACTION_OUTCOME_UNKNOWN`。
2. **透传脱敏后的原生根因**：
   - 在 `#perform()` catch 分支提取 `cause?.message`，经 `sanitizeDiagnosticText` 脱敏并截断（≤ 240 字符），通过 `wireDetails` / 错误消息传回 Host 与模型（不得泄露敏感路径或密钥）。
   - 保持 `ACTION_OUTCOME_UNKNOWN` / `ACTION_REFRESH_FAILED` 与 `OUTCOMES.UNKNOWN` / `OUTCOMES.EXECUTED` 的安全语义不变，禁止自动静默重试。
3. **消除双份重复文案**：
   - 统一由 `formatModelHint()` 或错误本体承担单次“操作结果未知，禁止自动重试”提示，断言最终模型可见文本中该提示最多出现一次。

## 4. 验收标准与验证命令

- 单元测试覆盖：`set_value` 不可设值控件派发前预检返回 `NOT_EXECUTED`、底层抛 `Element does not support ValuePattern` 透传脱敏根因、执行后 `refresh` 抛错、原生 `Computer Use was stopped`、含路径/敏感信息脱敏、以及重复提示断言。
- 命令：`npm run check`、`npm test` 全绿。

## 5. 交付证据（完成后填写）

- 已随 [P9-02-computer-repl-toolsets.md](P9-02-computer-repl-toolsets.md) 与 [P9-04-warm-helper-lifecycle.md](P9-04-warm-helper-lifecycle.md) 合并落地于 [errors.mjs](../../src/shared/errors.mjs)、[controller.mjs](../../src/computer/controller.mjs)、[tools.computer.mjs](../../src/host/tools.computer.mjs) 及 [ipc.md](../contracts/ipc.md)：实现 `set_value` 不可设值派发前 `NOT_EXECUTED` 预检、脱敏截断 `details.cause`（≤240 字符）透传与 `formatErrorWithHint` 单次重试警告去重。
- 验证：`test/shared-errors.test.mjs`、`test/computer-controller.test.mjs` 与全量 `npm test`（399/399）全绿。
