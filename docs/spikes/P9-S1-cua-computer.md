# P9-S1 Spike：computer-only CUA REPL、暖连接与受控 facade

- 日期：2026-12-01
- 环境：Windows；Codex Desktop `26.1120.6357.1`；Node `v24.14.0`
- 实测包：`@oai/cua 0.2.8`、`@oai/sky 0.7.26`
- 原始证据：[native-evidence.json](../../spikes/p9-s1/native-evidence.json)、[facade-evidence.json](../../spikes/p9-s1/facade-evidence.json)
- 探针：[run-native.mjs](../../spikes/p9-s1/run-native.mjs)、[native-probe.mjs](../../spikes/p9-s1/native-probe.mjs)、[facade-probe.mjs](../../spikes/p9-s1/facade-probe.mjs)

## 结论先行

**裁定建议：选方案 A，但必须是“原生 `tinyskyAlt` + 独立 computer worker + Host 侧安全适配器 + 加固 VM/JSON 桥”，不能把原始 `cua` / `cua.computer` / `nodeRepl` 直接交给模型。**

方案 A 已成功完成 computer-only 加载、真实 `getState()`、跨 `end_turn` 暖连接复用、worker 退出零新增残留和 reset 后原生会话复用。方案 B（直连 sky + 重写 CUA facade）仍需自行复制文档、状态聚合、窗口绑定与回合结束语义，且并不会自动解决 VM 逃逸或应用授权问题，因此没有足够收益抵消兼容性成本。

两个重要的限定：

1. **本机真实链路不是 Window3，而是 Window2 fallback。** helper 对 `service_info` 返回 `unsupported method: service_info`，随后 transport 关闭一次并回退；真实 `setup.methods` 没有 `move` / `select_text` / `paste`。因此本机不得宣称已具备 Window3 AX diff 或原生 Window3 `paste`。
2. **Window3 经 `@oai/sky/service` 没有可调用的公开 `close()`。** 真正的 `close()` 位于内部 `WindowsHelperTransport`；service 只分发 `setup` / `execute`，Window3 工厂对象和远程 `cua.computer` 均无 `close`。本次按 ticket 允许的替代路径，以 **worker 正常退出** 完成零残留验证。

## 安全与复现

```powershell
node spikes/p9-s1/run-native.mjs
node spikes/p9-s1/facade-probe.mjs
```

真实探针的 RPC 守卫只允许 `setup` 与 `list_apps`；未调用真实 `getApp`、`paste`、点击、输入、激活窗口或启动应用。授权入口位于 `nodeRepl.config.createElicitation`（并另设根级兼容入口），统一无 UI `decline`。未设置 `SKY_CUA_NATIVE_PIPE`，未初始化 browser service。

私有目录为 `%TEMP%/p9-s1-cua-computer-*/codex-home`，`config.toml` 为：

```toml
[features]
plugins = false
```

运行时只读定位 Codex 安装目录；没有写入 `~/.codex`。父 runner 使用 PID + 创建时间做基线差分，避免把用户已有进程误判为本次残留。

## 1. 包与导出发现：通过

`discoverOaiPackages()` 与 `discoverCodexCli()` 从当前 Store 包定位了以下入口：

| 包 | 入口/导出 | 实测 |
|---|---|---|
| `@oai/cua` | `main` → `dist/lib/js/oai_js_cua/src/index.js` | 导出 `cua` |
| `@oai/cua/tinyskyAlt` | `dist/lib/js/oai_js_cua/src/tinysky_alt/globals.js` | 可导入，安装 `globalThis.cua` |
| `@oai/sky` | `dist/project/cua/sky_js/src/index.js` | 导出 `sky` |
| `@oai/sky/service` | `dist/project/cua/sky_js/src/service.js` | `handleRpc:function`，arity 1 |
| `@oai/sky/repl` | `dist/project/cua/sky_js/src/repl.js` | `get_computer:function`，arity 0 |

`codex.exe` 定位为当前包的 `app/resources/codex.exe`。证据：`native-evidence.json` 的 `discovery` / `exports`。

静态签名交叉核实：

- `types/Window3.d.ts:20-42`：Window3 有 `get_window`、`get_window_state`、`paste`、`select_text` 等；`paste` 是方法，`disable_diff` 不是方法。
- `types/window3/GetWindowState.d.ts:10-20`：`disable_diff?: boolean` 是 `get_window_state` 输入字段，用于重置 diff baseline 与分页。
- `types/window/Paste.d.ts:11`：公开契约明确声明 paste 后恢复先前剪贴板内容。
- `service.js:1`：`setup.methods` 来自实际客户端对象的 enumerable function keys；不能由 `.d.ts` 推断当前协商结果。

## 2. Computer-only 隔离加载：通过

最终实测环境：

- `CUA_REPL_ENABLED_SURFACES=computer`
- `NODE_REPL_TRUSTED_SERVICES={"sky":"@oai/sky/service"}`
- `CODEX_HOME=<系统临时目录>/codex-home`
- `CODEX_CLI_PATH=<当前包>/codex.exe`
- `SKY_CUA_NATIVE_PIPE` / pipe directory 均未设置
- `BROWSER_USE_*` 为空

导入后：

- `cua` keys：`computer,getApp,getState,initialize,listApps,listWindows,rewriteDocumentation`
- 浏览器 API keys：`[]`
- `globalThis.agent`：未安装
- RPC service 集合：仅 `["sky"]`
- 注册 turn-ended handler：1 个

这证明 computer-only 路径不需要 browser 初始化，也不需要原生命名管道。发现 browser 包时的 manifest 读取不属于 browser runtime 初始化；没有 `rpc("browser",...)`。

## 3. 只读 API、实际协商与 paste/diff：通过（含明确能力边界）

### 3.1 真实 `cua.getState()`

最终一次运行返回结构摘要：

```text
keys = [apps, browsers]
apps = 40
顶层 windows 字段 = 不存在
apps[].windows 合计 = 10
browsers = 0
errors = 0（无 errors 字段；汇总器按 0 记录）
app keys = [displayName,id,isRunning,windows]
window keys = [app,id,title]
```

窗口数随用户桌面变化，不是固定验收值。窗口清单应从 `apps[].windows` 聚合，不能依赖顶层 `state.windows`。

为避免审批弹窗与应用读取副作用，**未调用真实 `cua.getApp()`**；其绑定后方法列表和参数映射用合成 Window2/Window3 客户端验证。

### 3.2 实际为 Window2 fallback

运输层诊断实测：

```text
service_info → "unsupported method: service_info"
transport.close 次数（首次状态前）= 1
真实 move/select_text/paste = 均不存在
classification = window2-fallback
```

真实 `setup.methods` 为：

```text
activate_window, click, drag, get_window, get_window_state, launch_app,
list_apps, list_windows, perform_secondary_action, press_key, scroll,
set_value, type_text
```

相对地，用返回 `capabilities:["window3_v1"]` 的合成 transport 调用同一个 `create_window_client` 工厂，可得到 `move`、`paste`、`select_text`；工厂对象仍无 `close`。这把“工厂支持 Window3”与“本机 helper 实际协商 Window3”明确区分开。

### 3.3 `disable_diff` / `disableDiffing`

- 真实远程 `cua.computer.disable_diff` 与 `disableDiffing`：均 `undefined`，它们不是独立方法。
- 合成 Window3 绑定：`app.getAXState({disableDiffing:true})` 确实映射成原始 `get_window_state({disable_diff:true,...})`。
- 合成 Window2 绑定：同一调用**不会发送 `disable_diff` 字段**。因此 Window2 下不能把该选项当成有效 diff 控制，也不能宣称 AX diff 节 token。

`bind_windows_app.js:1` 以 `select_text` 是否存在选择 Window3 行为；这是实际适配分支。

### 3.4 Window3 `paste` 与剪贴板

- Window3 公开类型契约：**“Paste content into an app window, then restore the previous clipboard contents.”**（`types/window/Paste.d.ts:11`）。
- JS 层只把请求交给 native helper，剪贴板保存/恢复由 native 实现承担；本 Spike 遵守零输入约束，**没有执行真实 paste，因此未对 native 恢复行为做运行态断言**。
- 本机真实 Window2 远程实例没有 `paste`。合成 Window2 绑定证明 `cua` 层 `app.paste("synthetic-only")` 会退化为 `type_text({window,text})`，此路径不经过剪贴板。

所以 P9 文档必须写成：“Window3 契约承诺恢复剪贴板；当前本机 Window2 fallback 的 CUA paste 使用 type_text，不涉及剪贴板。”不得笼统承诺所有路径都会保存/恢复剪贴板。

## 4. `withSuspendedTimeout` 与取消语义：通过

静态调用点：

- `targets/windows/window_client.js:1`：Window3 请求函数以 `host.withSuspendedTimeout(...)` 包裹 transport request、事件 delivery 与截图 emit。
- `targets/windows/internal/computer_use_client_base.js:1`：Window2 fallback 也使用同一机制。
- 实测四次只读 `list_apps` 均进入该包装，`maxSuspendedDepth=1`，未触发授权。

与现有 IPC 的衔接应保持单一计时权威：

1. `nodeRepl.withSuspendedTimeout(fn)` 在适配器中执行并追踪 `fn`，不要再创建第二个相互竞争的业务超时。
2. native 审批通过 **`nodeRepl.config.createElicitation`** 桥到 worker 的 approval 消息；`src/shared/ipc.mjs:357-365` 在首个交互出现时保存剩余预算、清空业务 deadline，并启动独立 approval timeout。
3. 最后一个交互完成后，`src/shared/ipc.mjs:376-385` 以 `max(remaining,10_000)` 恢复业务预算。这正好覆盖 native 等用户审批的区间，无需额外暂停/恢复两套计时器。
4. `withSuspendedTimeout` 不是取消令牌。取消/超时仍须走 WorkerChannel 的 abort/fail 与 worker 回收；不能只 abort JS Promise 后让 native 请求继续运行。native transport 自身也有 request budget 和进程退出清理。

## 5. `end_turn` 暖连接、退出零残留与 reset：通过（close 限定见下）

### 暖连接

最终真实运行：

- 触发已注册 handler，`timeoutMs=4000`，成功返回。
- 更新为下一 turn metadata 后，第二次 `cua.getState()` 成功。
- helper PID `37224` 在 `end_turn` 后与第二次调用后仍是同一进程。
- reset 前后再次调用也复用同一 PID。

因此 Window2 fallback 链路的 `end_turn` 暖连接可复用；Window3 实机暖连接仍需在支持 `service_info/window3_v1` 的环境另验。

### 关闭与零残留

`remoteComputerCloseType=undefined`、`window3FactoryCloseType=undefined`、`serviceStandaloneCloseSupported=false`。内部 `WindowsHelperTransport.close()` 会发送 native `close`，但该 transport 没有被 service 暴露；不能伪称 `await cua.computer.close()` 可用。

子 worker 正常 `exit(0)` 后，父 runner 实测：

```text
freshRemainingImmediatelyAfterChildExit = []
forcedCleanup = []
freshResidualProcesses = []
zeroFreshResidualProcesses = true
temporaryRootRemoved = true
```

最终仅有基线已有的 `codex.exe` PID 17628/17960 与 `codex-computer-use-swift.exe` PID 28224；没有新增 `codex-computer-use*` / `codex.exe` / `git.exe`。另行 `Get-Process` 与 `%TEMP%/p9-s1-cua-computer-*` 枚举结果一致。

未对 overlay 做视觉观测；`end_turn` RPC 成功不等于已截图证明蓝色顶栏消失，留给 P9-04 经用户授权的实机验收。

### `reset_repl`

- 现有 evaluator 功能实测：reset 前变量结果为 42；reset 后 `typeof p9s1Marker === "undefined"`。
- reset 后 `getState()` 成功且 helper PID 不变。
- 合成加固 VM 另验证 native session id 不变、`closeCalls=0`、reset 后 native 调用计数继续增加。

结论：`reset_repl` 应只重建 VM 与临时 facade/观察绑定，**不得销毁底层 `cua` / helper**。

## 6. 受控 facade、安全边界与动态 import：通过（现有 evaluator 必须加固）

### 6.1 不能原样复用当前实现作为安全边界

只读合成实测证明：

- 向 VM 注入一个 Host 函数后，`cua.getState.constructor("return process")().pid` 返回真实 probe PID。
- 当前 `src/browser/repl-eval.mjs` 中 `await import("node:fs")` 成功，`typeof imported.readFile === "function"`。
- 当前 evaluator 暴露的 Host `Buffer` 可经 `Buffer.constructor("return process")().pid` 逃逸。

所以“隐藏原始 `cua.computer` + 拦截 import 字符串”远远不够；不能用正则代替 VM linker/代码生成约束。`ReplEvaluator` 的 reset 功能可复用，但其宿主对象暴露和 Node REPL 动态 import 行为必须先改造。

### 6.2 实测可行的加固模型

`facade-probe.mjs` 使用以下边界：

- VM 内创建所有暴露函数、Promise 和返回对象；Host 只接收/返回 **JSON 字符串**。
- Host bridge 函数初始化后即从全局删除；不把 Host 函数/Promise/Error/Buffer 直接返回给模型。
- `codeGeneration:{strings:false,wasm:false}`；动态 import 显式拒绝。当前无 `--experimental-vm-modules` 时，原始 `vm.Script` 还会以缺少 callback flag 的 TypeError fail-closed。
- 不向 VM 注入 `process`、`require`、原始 `nodeRepl`、原始 `sky` 或 `cua.computer`。

实测结果：

- `process/require/__bridge/sky/cua.computer` 均不可见，安全 `nodeRepl` 没有 `rpc`。
- `import("@oai/sky")`、`import("node:fs")`、`Function`、暴露函数的 constructor、间接 `eval` 全部被拒绝。
- 非 `allowedApps` 与 `LockApp.exe` 均在调用 native `get_window` 前被拒绝。
- 无观察时输入被拒绝；一次动作消耗观察，第二次动作被拒绝；TTL 过期被拒绝。
- 所有 native 均为合成对象，未执行桌面输入。

这证明受控 facade 可行，但安全强制必须位于 Host/worker 特权侧；VM 只是减少可达能力，不替代应用授权、敏感应用 guard 与 `confirm:true`。

## 给 P9-02 的精确接口约束

1. **discovery**：增加 `@oai/cua` main/`./tinyskyAlt` 与 `@oai/sky` main/`./service`/`./repl` 的实际文件校验；禁止硬编码 Store 版本路径。
2. **worker 隔离**：computer-only 独立进程；仅私有 `CODEX_HOME`，预先写 `plugins=false`；不设置 `SKY_CUA_NATIVE_PIPE`，不注入 browser trusted service 或 `BROWSER_USE_*`。
3. **NodeReplHost 最小面**：`env`、`config`、`requestMeta`、`rpc("sky",...)`、`config.createElicitation`、`write`、`emitImage`、`addTurnEndedHandler`、`withSuspendedTimeout`。`rpc` 对其他 service fail-closed；requestMeta 每轮更新为规范化 session/turn。
4. **能力协商**：以 `service_info` 和 `setup.methods` 为准。Window2 fallback 时隐藏 Window3-only 能力；不得将 `get_window` 单独当作 Window3 证据。
5. **paste/diff**：Window3 才透传原生 paste 与 `disable_diff`；Window2 CUA paste 标注为 `type_text` 兜底；Window2 不承诺 diff 或剪贴板行为。旧离散工具也必须先探测方法存在性。
6. **状态结构**：顶层只保证 `apps` / `browsers`；窗口从 `apps[].windows` 聚合，`errors` 可缺省。
7. **受控 facade**：采用 Host 侧方法白名单 + JSON 序列化边界 + VM 内函数/Promise 包装；禁止 Host `Buffer`/函数/对象直接暴露。动态 import 必须由 VM 层拒绝，禁止字符串过滤方案。
8. **策略前置**：`allowedApps`、敏感应用、`LockApp.exe`、观察 owner/TTL/失效均在调用 native 前执行；动作后使观察失效。授权经 `config.createElicitation` 与 IPC approval 暂停计时衔接，OTP/不支持交互 fail-closed。
9. **evaluator 改造**：不能原样复用 `src/browser/repl-eval.mjs`；保留 redeclarable 顶层绑定、top-level await、reset 功能，同时移除宿主构造器逃逸与 Node REPL 自由 import。
10. **reset**：仅重建 VM，清理 facade 临时绑定/观察；保留原生 `cua`、service 与 helper。

## 给 P9-04 的精确接口约束

1. `turn/end` 调用已注册 handler（原生 timeout 4000 ms），携带当前规范化 session/turn；按 turn 去重，完成后清理本 turn 的观察与瞬态审批状态。
2. 暖连接只允许同 owner 串行复用；跨会话、取消、超时、Esc/native stop、空闲 TTL、会话销毁、插件停用必须回收 worker。
3. **不要把 `cua.computer.close()` 或 `service.handleRpc({type:"close"})` 当作可用 API。** 方案 A 下最终清理由 worker 正常退出触发内部 transport 的 exit hook，必要时沿用 WorkerChannel 强制进程树回收。
4. 回收验收按 PID + 创建时间差分，覆盖 `codex-computer-use*` / `codex.exe` / `git.exe`、临时目录与管道；`plugins=false` 是防止 git 孤儿和 `EBUSY` 的必备配置。
5. P9-04 仍需补 overlay 消失的授权实机验收，以及在真正 Window3 helper 上重跑 paste/diff/warm 能力矩阵；本报告不把 Window2 结果外推为 Window3 实测。

## 最终验收状态

六项均已有对应证据；真实桌面动作保持为零。方案 A 可采用，但合入门槛是上述安全改造与 Window2 降级语义，而不是直接暴露原生对象。最终两份证据均 `success:true`，本次运行零新增残留、临时目录清零。
