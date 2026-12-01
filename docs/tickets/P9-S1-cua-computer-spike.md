# Ticket P9-S1 · Spike：computer-only `@oai/cua/tinyskyAlt` 原生 REPL 与 `end_turn` 暖连接验证

- **所属阶段**：P9 Wave 1（阻断 `P9-02` 方案选型与 `P9-04` 暖连接方案）
- **负责工作包**：WP-2（电脑运行时 Spike）
- **状态**：已完成（`wp2-p9-s1-spike`，2026-12-01；方案 A + 加固受控 facade，详见交付证据）
- **依赖**：无

## 1. 背景与目标

原生 Codex 调研确认 `unified-computer-use` 通过 `@oai/cua/tinyskyAlt` + `NODE_REPL_TRUSTED_SERVICES={"sky":"@oai/sky/service"}` + `CUA_REPL_ENABLED_SURFACES=computer` 在 Node REPL 中提供电脑侧高层 `cua` API（`cua.getState()`、`cua.getApp({ windowId })`、`getAXState` 增量 diff、`getScreenshot`、Window3 `paste`/`disableDiffing`），并在 `turn_ended` 时经 `WindowsHelperTransport` 发送 `end_turn` RPC 而非 `close()`。

本 Spike 在**不动用户桌面（纯只读调用，禁止点击/输入/启动真实应用）**且**不修改 `src/` 与 `client/` 生产代码**的前提下，用最小独立探针实证验证以下 6 项未知前提，为 `P9-02`（方案 A 原生 `@oai/cua/tinyskyAlt` vs 方案 B 直连 sky + 自制 CUA facade）与 `P9-04`（`end_turn` 保活）提供可复现证据。

## 2. 写域（Write Scope）

- `spikes/p9-s1/**`（最小探针脚本；不修改 `src/`、`client/`、`package.json`、`test/`）
- `docs/spikes/P9-S1-cua-computer.md`（Spike 实证报告与方案 A/B 裁定建议）
- 本 ticket「5. 交付证据」节

## 3. 验证清单（逐项给实测输出）

1. **包与导出发现**：验证从本机 Codex 安装目录 `cua_node/bin/node_modules/@oai/` 定位 `@oai/cua`（`./tinyskyAlt` 入口）与 `@oai/sky`（主入口与 `./service` 入口），检查各自导出签名（如 `handleRpc`、Window2 vs Window3 客户端）。
2. **Computer-only 隔离加载**：在临时私有 `CODEX_HOME`（带 `config.toml` `plugins=false`，严禁写入 `~/.codex`）下设置 `CUA_REPL_ENABLED_SURFACES=computer`、`CODEX_CLI_PATH`、以及最小 `globalThis.nodeRepl` 垫片（实现 `rpc("sky", ...)`、`env`、`config`、`requestMeta`、`write`、`emitImage`、`createElicitation`、`addTurnEndedHandler`、`withSuspendedTimeout`）；**不设** `SKY_CUA_NATIVE_PIPE=1`、**不初始化 browser**。实证 `await import('@oai/cua/tinyskyAlt')` 是否成功、是否零触发 browser 逻辑。
3. **只读 API 实测（零桌面操作）**：
   - 调用 `await cua.getState()`，记录返回结构（`apps`/`windows`/`browsers`/`errors` 字段与长度）、Window3 能力探测（`get_window`/`paste`/`disable_diff`/`disableDiffing` 在实际返回实例上是否存在）。
   - 若可安全只读获取非敏感只读窗口元数据（不调用 `activate_window`/任何输入动作、不弹窗），检查 `cua.getApp` 返回对象的方法列表与 `disableDiffing` 签名；若 `getApp` 会触发审批弹窗或激活窗口，改为源码核实方法签名并在报告中注明原因，**不得在用户桌面产生可见干扰**。
4. **`withSuspendedTimeout` 与取消语义**：确认 `@oai/sky` Window3 在何处调用 `nodeRepl.withSuspendedTimeout`，验证如何与我们 `ipc.mjs` 审批暂停计时机制衔接。
5. **`end_turn` 暖连接 vs `close()` 零残留**：触发注册的 `turnEnded` handler（发送 `end_turn`），验证 helper 进程是否存活且可复用第二次 `cua.getState()`；随后执行 `close()` / 退出探针，验证 **0 残留** `codex-computer-use*` / `codex.exe` / `git.exe` 子进程，临时私有 `CODEX_HOME` 目录可无 `EBUSY` 干净删除。
6. **受控 Facade 安全边界与 `reset_repl`**：
   - 验证在 `vm` 沙箱（类似 `src/browser/repl-eval.mjs`）中向模型代码暴露包装后的受控 `cua` facade（隐藏原始 `cua.computer`/`sky` 与 `globalThis.nodeRepl`、强制 `allowedApps` / 敏感应用拦截 / `LockApp.exe` / 观察失效）的可行性，以及动态 `import("@oai/sky")` 能否被阻止或须如何约束。
   - 验证 `reset_repl` 仅重置 VM 上下文而不销毁底层 `@oai/cua` / helper 会话是否可行。

## 4. 验收标准

- `docs/spikes/P9-S1-cua-computer.md` 包含上述 6 项的逐项实测结果、原始结构摘要、明确推荐结论（方案 A 或 B）以及给 `P9-02` 与 `P9-04` 的精确接口约束。
- 探针运行完毕后本机零残留进程、零残留临时目录、未写入 `~/.codex`、未在用户桌面点击或输入。
- `git status` 仅新增 `spikes/p9-s1/**`、`docs/spikes/P9-S1-cua-computer.md` 及本 ticket 更新。

## 5. 交付证据（完成后填写）

- **报告与原始证据**：完整裁定和 P9-02/P9-04 接口约束见 [P9-S1-cua-computer.md](../spikes/P9-S1-cua-computer.md)；探针说明见 [spikes/p9-s1/README.md](../../spikes/p9-s1/README.md)，原始结果为 [native-evidence.json](../../spikes/p9-s1/native-evidence.json) 与 [facade-evidence.json](../../spikes/p9-s1/facade-evidence.json)（均 `success:true`）。
- **复现命令**：`node spikes/p9-s1/run-native.mjs`；`node spikes/p9-s1/facade-probe.mjs`。真实 RPC 守卫仅允许 `setup` / `list_apps`，真实 `getApp`、`paste`、点击、输入、激活窗口、启动应用均未执行。
- **① 包与导出**：实测 Codex `26.1120.6357.1`、`@oai/cua 0.2.8`、`@oai/sky 0.7.26`；定位 main、`tinyskyAlt`、`service`、`repl` 和 `codex.exe`。导出为 `cua`、`sky`、`handleRpc(function/1)`、`get_computer(function/0)`。
- **② computer-only**：临时私有 `CODEX_HOME` + `config.toml [features] plugins=false`，仅启用 computer 与 sky trusted service，无 native pipe、无 `BROWSER_USE_*`。导入成功；browser API keys=`[]`、`agent` 未安装、RPC services 仅 `["sky"]`。
- **③ 只读 API 与能力协商**：真实 `getState()` 返回 keys=`[apps,browsers]`，40 apps、10 个 `apps[].windows`、0 browsers、0 errors；顶层无 `windows` 字段。helper 的 `service_info` 实测为 `unsupported method: service_info`，随后关闭 transport 并走 **Window2 fallback**；真实实例无 `paste/select_text/move`。合成 Window3 工厂有这些方法；合成 Window3 `disableDiffing:true → disable_diff:true`，Window2 则忽略该字段。Window3 `Paste.d.ts:11` 明确承诺恢复旧剪贴板，但遵守零输入约束未真实执行 paste；Window2 CUA `paste` 合成验证走 `type_text`，不经过剪贴板。
- **④ 暂停与取消**：四次只读 `list_apps` 均经过 `withSuspendedTimeout`，最大深度 1；Window2/Window3 静态调用点均已定位。P9 使用 `config.createElicitation` 接 IPC approval，由 `ipc.mjs` 在交互期间暂停业务 deadline、完成后以至少 10 s 恢复；取消仍由 WorkerChannel 终止 worker/native 请求，不能把该包装当 AbortSignal。
- **⑤ 暖连接与零残留**：`end_turn` handler（4000 ms）成功后，第二次 `getState()` 复用 helper PID 37224；reset 后也保持同 PID。Window3 service/远程对象均无公开 `close()`，故按 ticket 允许的退出路径验证：子 worker `exit(0)` 后 `freshRemainingImmediatelyAfterChildExit=[]`、`forcedCleanup=[]`、`freshResidualProcesses=[]`、`temporaryRootRemoved=true`。最终没有新增 `codex-computer-use*` / `codex.exe` / `git.exe`；基线已有 PID 17628、17960、28224 保持不动，无 `EBUSY`。Overlay 视觉消失留 P9-04 授权实机验收。
- **⑥ facade 与 reset**：合成加固 VM 隐藏 `process/require/sky/cua.computer`/原始 `nodeRepl.rpc`，拒绝动态 import、Function/eval 与构造器逃逸；非 allowedApps、`LockApp.exe` 在 native 调用前拒绝，无观察/二次动作/TTL 过期均拒绝。实测当前 `ReplEvaluator` 原样可 `import("node:fs")` 且 Host `Buffer`/函数 constructor 可逃逸，故 P9-02 必须改为 Host JSON 桥 + VM 内 Promise/对象 + 禁字符串代码生成，不能只隐藏字段。真实 reset 后变量清空、`getState()` 成功且 helper 不变；合成 native session 同样保持、`closeCalls=0`。
- **方案裁定**：推荐 **方案 A（原生 `tinyskyAlt` + 独立 worker）+ 受控 facade/加固 VM**；不推荐直接暴露原生 `cua`，也不建议为方案 B 重写文档、状态聚合、窗口绑定与暖连接语义。

