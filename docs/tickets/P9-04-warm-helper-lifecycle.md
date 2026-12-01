# Ticket P9-04 · 原生 Helper `end_turn` 暖连接保活与零残留生命周期回归

- **所属阶段**：P9 Wave 2（D15 / D18 / D21）
- **负责工作包**：WP-2（电脑运行时）+ WP-1（生命周期）+ WP-6（P6-04 回归）
- **状态**：已完成（`wp2-p9-04-lifecycle-r2`，2026-12-01，待 lead 审阅）
- **依赖**：`P9-S1`（已验证 `end_turn` 后 helper 可复用、worker 退出零残留）、`P9-02`（已交付 `codex_computer_js` / `NodeReplHost`）

## 1. 背景与目标

原生 `@oai/sky` 的 `WindowsHelperTransport` 在 `turn_ended` 时发送 `end_turn` RPC（保持 helper 常驻暖连接，省去下轮 ~4s 冷启动），而本插件此前在 `src/computer/worker.mjs` 的 `onTurnEnded` 里直接销毁 helper。

本任务在守住 P6-04 全量零残留回归的前提下：按 `P9-S1` 的实证结论（方案 A 可用、`@oai/sky/service` **无公开 `close()`**、最终清理只能靠 worker 进程退出触发内部 transport exit hook，D21）落地可配置的 `config.computer.warmHelper` 暖连接保活，并补齐主路径 `codex_computer_js` 的生命周期与零残留自动化回归。

## 2. 写域（Write Scope）

- `src/config.mjs`（`buildComputerWireConfig` 透传 `warmHelper` + 固定初始化指纹）
- `src/computer/worker.mjs`
- `src/shared/pools.mjs`
- `src/host/lifecycle.mjs`
- `docs/contracts/ipc.md`
- `test/host-lifecycle.test.mjs`、`test/p6-lifecycle-regression.test.mjs`、`test/computer-worker.test.mjs`、`test/config.test.mjs`
- 本 ticket

**写域外（已获 lead 逐项批准，理由见 §5.5）**：`src/shared/ipc.mjs`、`src/computer/computer-cua.mjs`。

## 3. 验收标准

- `npm run check`、`npm test`（含 `p6-lifecycle-regression.test.mjs` 全量与新增暖连接零残留用例）全绿。
- `node bin/cli.mjs doctor` 通过且零残留进程/临时目录。

## 4. 交付证据（摘要）

| 项 | 结果 |
|---|---|
| `npm run check` | ✅ 通过（语法 / 清单 / 内置 Skill / 本地化 / 图标 / Client 构建） |
| `npm test` | ✅ **399 tests / 399 pass / 0 fail / 0 skipped**（改造前基线 384 tests / **18 fail**；净增 15 个用例），连续两次干净运行均全绿 |
| `node bin/cli.mjs doctor` | ✅ `exit=0`，双探针 `browser.ok=true`、`computer.ok=true`（Sky `0.7.26`，9 窗口，只读） |
| 零残留 | ✅ 无新增 `codex-computer-use*`/`codex.exe`/`git.exe`，无 `cxu-*` 临时目录，无 sky/cua 命名管道 |
| 原生 `codex_computer_js` 端到端 | ✅ 冷模式 `turn/end` 后 PID 30872 退出码 0、下轮 fork PID 5040；暖模式 PID 36736 跨两轮复用，跨会话 fork 19448、`codex_computer_stop` 退出、卸载退出 32124 |

完整证据、契约变更与写域外改动说明见 §5。

## 5. 完整交付证据

### 5.1 暖连接保活实现

**配置与指纹（`src/config.mjs`）**

- `DEFAULT_CONFIG.computer.warmHelper = false`、`resolveConfig()` 布尔校验（P9-03 已建，本 ticket 启用）。
- `buildComputerWireConfig()` 透传 `warmHelper: warmHelper === true`。
- `getFixedConfigFingerprint('computer', …)` 追加 `config.warmHelper === true`：开关变化必须重建 worker，不得复用旧 helper。

**worker（`src/computer/worker.mjs`）**

- `initialize()` 在 repl 模式下记住 `warmHelper = config?.warmHelper === true`（缺省 `false`）。
- `onTurnEnded(message, signal)`：
  - repl 活跃 → `repl.runTurnEnded(message)`（`NodeReplHost` 已注册 handler，原生 4000 ms 超时，按 `(sessionId, turnId)` 去重，携带规范化 `session_id`/`turn_id`，并清空本轮观察与瞬态状态）。
  - `warmHelper !== true`（默认）→ 随后 `close()`，worker 进入关闭态；`warmHelper === true` → 不关闭 REPL，同 owner 下轮复用。
  - legacy 模式保持原有 `close()` 行为，零改动。
- 最终清理由 `onShutdown: close` → `repl.close()` → worker `exit(0)` 触发内部 transport exit hook（**没有任何 `cua.computer.close()` 或 `close` RPC 调用**）。

**池（`src/shared/pools.mjs` 的 `SingleOwnerPool`）**

- 构造参数 `{ warmIdleMs = 5 * 60 * 1000, ...channelOptions }`：暖连接空闲回收预算，单测可用极小值快速验证。
- `call()`：`warm` 取自 `config.warmHelper`；`#reusable()` 只在「同 sessionId + 同指纹 +（同 turnId 或暖释放后 `turnId === null` 且该 owner 是 repl 且两轮都 warm）」时复用，否则先 `channel.stop()` 再 fork（跨会话 / 跨轮次未暖释放 / 固定配置变化）。
- `endTurn()`：`turn-ended` 完成后，仅当 `owner.warm && owner.repl && channel.state === 'idle' && !stopError` 才保活（`owner.turnId = null` + 布防空闲定时器）；否则优雅 `channel.stop()` 让 worker 进程退出。`keepQueue` 在刻意停止期间保持 `true`，使已排队的下一轮任务等待停止完成后 fork 新 worker，而不是被误判失效。
- `#armWarmIdle()` / `#clearWarmIdle()`：空闲定时器（`unref`）在复用、停止、移除、卸载时立即清除。
- `stopIdleWarmOwner(activeSessionId, reason)`：桌面所有权独占，其它会话开始新轮时立即回收**空闲**暖 worker；忙态 owner（`turnId !== null`）永不被打断。

**Host 生命周期（`src/host/lifecycle.mjs`）**

- `turn/start` 增加 `computerPool.stopIdleWarmOwner(sessionId, '电脑 worker 的 owner 会话已切换。')`（`typeof` 守卫，兼容测试注入的假池）。
- 既有路径已覆盖其余强制回收：`turn/end` → `endTurn`；`agent/status idle` → `release`（暖模式保活并布防空闲定时器）；`session/disposed` / `agent/disposed` → `stopSession` + `forgetSession`；插件卸载 `ctx.effect` → `computerPool.dispose()`。

**强制立即退出清单（均已覆盖并有用例）**

| 触发 | 实现位置 | 用例 |
|---|---|---|
| 跨会话 owner 切换 | `#reusable` + `stopIdleWarmOwner` | host-lifecycle、p6 原生暖模式 |
| 固定配置/overlay 指纹变化（含 `warmHelper` 自身） | 指纹 + `#reusable` | host-lifecycle、config.test |
| `codex_computer_stop` | `stopSession` | host-lifecycle、p6 原生暖模式 |
| 原生停止锁 `CODEX_COMPUTER_USE_STOPPED` | `onStopping` 记 `nativeLocks` + 停止 | host-lifecycle |
| 调用取消 / 执行超时 / 未捕获异常 | `WorkerChannel#fail` → `onStopping` → 停止 | host-lifecycle |
| 空闲 TTL | `#armWarmIdle` | host-lifecycle |
| `session/disposed` / `agent/disposed` | lifecycle `disposeSession` | host-lifecycle、p6 |
| 插件卸载 `dispose` | `pool.dispose()` | host-lifecycle、p6 |

### 5.2 契约同步（`docs/contracts/ipc.md`）

1. **P8-02 脱敏 `details.cause`**：§5 增补 `cause?: string`（`sanitizeDiagnosticText` 清洗、**≤240 字符**、仅在根因消息与主消息不同时出现、禁止堆栈/绝对路径/审批内容/页面内容/凭据），并写明 `fromWireError` 还原 + `formatErrorWithHint` 去重语义。
2. **P9-02 电脑 `js` REPL**：新增 §3.1.1（`args = { code, reset_repl? }`、`reset_repl` 只重建 VM 不换 helper PID）+ 完整返回字段表（`ok` / `has_result` / `result?` / `outputs` / `screenshots` / `window?` / `capabilities` / `reset_performed`），§3.1 动作表补 `js` 与 `paste`，§3.2 `result` 交叉引用，并写明 `outcome = unknown` 与 Window2 不得虚报 Window3 能力。
3. **P9-04 `warmHelper` / `end_turn` 保活与回收**：§4.2 拆成冷/暖两条路径（冷：`end_turn` 后由池停止、最终清理由进程退出触发、禁止把 `close()` RPC 当 API；暖：同 owner 串行复用 + 默认 5 分钟 `warmIdleMs` + 8 类强制立即退出 + 按 PID/创建时间差分验收）；§6 配置表新增 `computer.warmHelper` 行并在 `call.config` 字段清单补 `warmHelper?: boolean`；§9 测试清单新增两条。
4. 依契约 §7「同一 `v` 只允许添加可忽略的可选字段」，`warmHelper` 属可选字段，不提升主版本。**建议 lead 在 `docs/TRACKER.md` 决策日志补记「P9-04 契约增补（可选字段，不升 v）」**（本 ticket 写域不含 TRACKER）。

### 5.3 测试（384 → 399，净增 15，全部在写域内）

`test/config.test.mjs`
- `buildComputerWireConfig()` 断言含 `warmHelper`（默认 `false`、显式 `true`）。
- 指纹：`warmHelper` 翻转必须改变指纹；`timeoutMs` 变化不改变指纹。

`test/computer-worker.test.mjs`
- `P9-04 warmHelper=false`：`turn-ended` 先跑 `end_turn`（带 `sessionId`/`turnId`）再 `close()`，后续调用 `WORKER_STOPPED`，`shutdown` 幂等、退出码 0。
- `P9-04 warmHelper=true`：`turn-ended` 只跑 `end_turn`、不关 REPL；同 owner 下一轮继续 `execute`；仅在 `shutdown` 关闭一次并 `exit(0)`。
- `P9-04/P8-04 IPC 动作表`：`js`、`status`、全部 `READ_ACTIONS`/`INPUT_ACTIONS`（含 `paste`）都能通过 `validateHostMessage`。
- `pluginsDisabled()` 语义校验：种子内容 / 原生重写注入 `notify` / 行内注释 → 通过；`plugins = true`、被注释掉、`[other]` 表、顶层键、空串 → 拒绝。

`test/host-lifecycle.test.mjs`
- 既有 fixture 显式传 `computer: { legacyTools: true }`（P9-02 后 `codex_computer_read`/`_action` 默认不注册），修复 4 个既有失败。
- 新增假 worker 进程（`FakeWorkerChild`，确定性、无真实桌面输入）覆盖 `SingleOwnerPool` 暖连接：
  - 冷模式 `turn/end` 后 worker 退出码 0、下一轮重新 fork；
  - 暖模式同 owner 跨两轮复用同一 worker、`stopSession` 才退出；
  - 跨会话切换立即退出旧 worker 再 fork；
  - `warmHelper` 指纹变化重建 worker；
  - `warmIdleMs` 空闲超时回收；
  - 取消 / 执行超时 / 原生停止锁 三种情况都立即退出，且原生停止锁拒绝同轮重建；
  - 池卸载退出暖 worker；
  - `stopIdleWarmOwner` 的忙态不打断 / 同会话复用 / 跨会话立即回收；
  - `turn/start` 触发空闲暖 worker 即时回收。

`test/p6-lifecycle-regression.test.mjs`
- 既有 fixture 显式传 `computer: { legacyTools: true }` + `warmIdleMs` 注入，修复 14 个既有失败。
- **原生只读 `codex_computer_js` 端到端零残留（真实 Sky/CUA，`await cua.getState()`，未点击/输入/激活窗口）**：
  - 冷模式：`codex_computer_status` 冷查询 `runtime_loaded=false` 且不启动 worker；`js` 成功后 `turn/end` → worker PID 30872 `ESRCH`、`exitCode 0`、owner 为 `null`；下一轮重新 fork（PID 5040）。
  - 暖模式：PID 36736 跨第 1/2 轮复用（`children` 中仅 1 个 computer worker）；跨会话切换时用 `forkChecks` 断言**旧 PID 已死才开始 fork**（新 PID 19448）；`codex_computer_stop` 后 PID `ESRCH`；卸载后当前 PID `ESRCH`。
  - 两条用例都在 `withPlugin` 之外做 **PID + 创建时间基线差分**（`freshNativeResidue`，只统计基线里不存在的 `codex-computer-use*`/`codex.exe`/`git.exe`，因此不会误伤用户已有进程），最终 `[]`。

### 5.4 验证命令输出

```text
$ npm run check
JavaScript 语法、插件清单、内置 Skill、本地化、图标与 Client 构建检查通过。

$ npm test
ℹ tests 399
ℹ pass 399
ℹ fail 0
ℹ skipped 0
ℹ duration_ms 57626.1983
（连续两次干净运行结果一致；改造前基线为 tests 384 / fail 18）

$ node bin/cli.mjs doctor   # exit=0
probes.browser.ok  = True   （空 backend 探针，brokerStats approvedCount=1，未读取真实标签页）
probes.computer.ok = True   （runtime_version 0.7.26，window_count 9，只读 status + list_windows）
probes.computer.note = 只读 status 与 list_windows 已完成；未点击、输入或激活窗口，临时私有 CODEX_HOME 已清理。
```

零残留复核（doctor 与全量测试结束后）：

```text
--- helper/codex/git 进程（仅 3 个基线进程，均早于本次会话）---
codex.exe                     17628  2026-12-01T08:53:00
codex.exe                     17960  2026-12-01T08:59:40
codex-computer-use-swift.exe  28224  2026-12-01T09:00:13
--- %TEMP%/cxu-* 临时目录 --- none
--- \\.\pipe\ 中 sky/cua 管道 --- none
```

### 5.5 写域外改动（均经 lead 明确批准）

1. **`src/shared/ipc.mjs` — computer `ACTIONS` 表缺 `'js'` 与 `'paste'`（P9-02/P8-04 的 IPC 层漏配）**
   - 现象：`codex_computer_js` 的任何调用在 `validateHostMessage()` 就被判 `INVALID_ARGUMENT`，P9-02 只测过 in-process `loadComputerCua`，从未测过 IPC；P8-04 新增的 `paste` 同样被拒。
   - 改动：`ACTIONS.computer` 补 `'js'`、`'paste'`。`READ_ACTIONS` 不变，故 `js` 的 `outcome` 仍为 `unknown`（正确）。
   - 回归：`test/ipc.test.mjs` 全绿；新增 §5.3 的动作表用例。
2. **`src/shared/ipc.mjs` — `validateWireConfig()` 白名单缺 `warmHelper`**
   - 现象：computer `call.config` 是严格白名单，多一个键即 `INVALID_ARGUMENT`；不透明白名单则本 ticket 的 wire 透传完全不可用。
   - 改动：白名单加 `'warmHelper'`，并加布尔类型校验。
3. **`src/computer/computer-cua.mjs` — 私有 `CODEX_HOME/config.toml` 由逐字节相等改为语义校验**
   - 现象（实测）：原生 Codex 运行时会**自己重写**该文件，实测一轮 `codex_computer_js` 之后内容为
     `notify = ['…\@oai\sky\bin\windows\codex-computer-use.exe', "turn-ended"]\n\n[features]\nplugins = false\n`
     （该 `notify` 正是驱动 `end_turn` 的原生钩子，不能删）。原校验 `text.trim() !== '[features]\nplugins = false'` 因此让**同一私有 `CODEX_HOME` 的第二次 worker fork 必定 `RUNTIME_DISCOVERY_FAILED`**，直接打死「冷模式下一轮重新 fork」「暖模式空闲回收/跨会话后重建」「插件重载」全部路径；既有 P6 原生用例只跑一次 computer 调用，所以一直未暴露。
   - 改动：新增并导出 `pluginsDisabled(text)`（TOML 行扫描：`[features]` 表内 `plugins = false`，允许前置 `notify` 等原生注入键与行内注释），`loadComputerCua` 改用语义校验；`test/computer-worker.test.mjs` 覆盖三种形态。`test/computer-cua-repl.test.mjs` 的 `importModule` 断言读的是**首次写入**（原生重写之前）的内容，不受影响。

### 5.6 `P9-S1`「给 P9-04 的精确接口约束」5 条对照

1. **`turn/end` 调已注册 handler（4000 ms）+ 规范化 session/turn + 按 turn 去重 + 清观察/瞬态审批态** → 复用 P9-02 的 `NodeReplHost.runTurnEnded`（`turnRuns` 去重、handler `timeoutMs: 4000`）+ `ComputerCuaRuntime.runTurnEnded`（`bridge.clearObservations()`）；worker `onTurnEnded` 在 `callContext` 内调用。用例：`computer-cua-repl.test.mjs`（既有）+ `computer-worker.test.mjs` 新增两条。
2. **暖连接只允许同 owner 串行复用；跨会话/取消/超时/Esc 原生停止/空闲 TTL/会话销毁/插件停用必须回收** → §5.1 的强制退出清单，逐项有用例。
3. **不把 `cua.computer.close()` / `close` RPC 当可用 API；最终清理靠 worker 正常退出** → worker 侧无任何 close RPC；`onShutdown: close` + `pool.channel.stop()` 优雅退出，退出码 0 为释放判据（`WorkerChannel#finishStop` 的 `released()` 只接受 `[0, 76, 78]`）。
4. **回收验收按 PID + 创建时间差分，覆盖 `codex-computer-use*`/`codex.exe`/`git.exe`、临时目录与管道；`plugins=false` 必备** → `freshNativeResidue`/`assertNoFreshResidue` + `withPlugin` 既有 `nativeDescendantTracker`（含 `GIT_TRACE2_EVENT` 追踪 `git.exe`）+ 私有 `CODEX_HOME` 目录删除断言；`plugins=false` 改为语义校验（§5.5.3），语义更严格且不再误杀。
5. **仍需 overlay 消失的授权实机验收 + 真正 Window3 helper 上重跑 paste/diff/warm 矩阵** → **本 ticket 未覆盖**（需要用户本人在桌面环境授权验收，且本机实机为 Window2 fallback）。已如实记录，留给 `P9-G` / 用户实机验收。

### 5.7 遗留与后续建议

- **overlay 视觉验收**：`end_turn` RPC 成功 ≠ 已证明蓝色顶栏消失。需用户在授权实机环境确认「暖模式 `turn/end` 后 overlay 消失、下轮重新出现」。
- **Window3 能力矩阵**：本机 `service_info` 返回 `unsupported method` → Window2 fallback；`paste`/`disable_diff`/真 Window3 暖连接仍需在支持环境另验。
- **默认值**：`warmHelper` 保持默认 `false`（合入即零行为变化）。开启后单轮节省 ~4s 冷启动，但会保留一个空闲 helper 进程最长 5 分钟；是否在设置页暴露该开关由 P9-G 决定（`client/**`、`locale/**` 不在本 ticket 写域）。
- **建议 TRACKER 补记**：① 契约增补（`warmHelper` 可选字段，不升 v）；② 上述 3 处写域外修复作为 P9-02/P8-04 的回归收口记录。
