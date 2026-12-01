# P0-C1 · Host ↔ worker IPC 契约

**状态 `frozen`（P0-G 冻结，2026-11-28）· 协议版本 `1`**

本契约供 `src/shared/ipc.mjs`、`src/shared/pools.mjs`、`src/browser/worker.mjs` 和 `src/computer/worker.mjs` 共同实现。工具参数、工具结果和旁路事件各自沿用其契约。架构与外部兼容边界见 [PLAN §0、§1、§2、§3、§4、§9](../PLAN.md) 和 [既有插件调研 §1.3、§2、§3、§5](../research/03-existing-plugins.md#L128)。下文用 A 表示原 browser-use，B 表示原 computer-use。

## 1. 进程与所有权

### 1.1 fork 和运行时环境

- Host 使用 Node `child_process.fork`，入口为本插件内对应 worker 的绝对路径，`args: []`，`stdio: ['ignore', 'ignore', 'pipe', 'ipc']`，`windowsHide: true`，`execArgv: []`，`serialization: 'json'`。`env` 取基于 Host 环境的副本，显式设置 `ELECTRON_RUN_AS_NODE: '1'`，沿用当前可执行文件和工作目录。工具入参无权修改 fork 选项。
- 创建副本时按 Windows 环境变量名大小写不敏感规则移除 `CODEX_CLI_PATH`、`CODEX_HOME`、`BROWSER_USE_*`、`NODE_REPL_TRUSTED_SERVICES` 和 `CUA_REPL_ENABLED_SURFACES`。如需兼容调用方环境里已有的 `CODEX_CLI_PATH`，Host 只读该值并作为 §6 的发现提示传给 computer worker。computer worker 定位并校验 `codex.exe` 后，在导入 `@oai/sky` 前设置自己的 `process.env.CODEX_CLI_PATH`。如启用私有 `CODEX_HOME`，只指向插件数据目录内的专用路径。涉及 `~/.codex` 的路径不能使用。
- browser worker 自行构造 `nodeRepl.env`，包括 `BROWSER_USE_*`、`NODE_REPL_TRUSTED_SERVICES`、`CUA_REPL_ENABLED_SURFACES`。Host 只通过 `call.accessEnv` 传递该 worker 专属 broker 的三个公开连接字段。Host 为每个 browser worker 分配独立的 `BrowserAccessBroker`、命名管道、签名密钥和 grant 表。保留 A 的 Ed25519 授权、默认拒绝、有效 turn grant 检查及 v1 的 IAB 禁用条件。Host 仅在调用已获浏览器访问授权且即将派发时为当前轮签发 grant，沿用 A 的 `max(4 × timeoutMs, 30 分钟)` 有效期。worker 启动、继承的环境、收到的页面内容和 IPC `sessionId` 本身都不授予 Browser Access。
- 两类运行时各自拥有 `globalThis.nodeRepl`。Host 和两个 worker 入口只在各自的进程边界内承担对应职责。任何取消、审批、消息处理或配置错误都不得把一个会话的执行、授权或观察转移给另一个会话。

来源：[A/client.mjs](<D:/Projects/GitHubClone/dsh-codex-browser-use/src/client.mjs#L37-L57>)、[A/access-broker.mjs](<D:/Projects/GitHubClone/dsh-codex-browser-use/src/access-broker.mjs#L176-L218>)、[A/node-repl-adapter.mjs](<D:/Projects/GitHubClone/dsh-codex-browser-use/src/node-repl-adapter.mjs#L154-L183>)、[B/client.mjs](<D:/Projects/GitHubClone/dsh-codex-computer-use/src/client.mjs#L13-L18>)、[B/runtime.mjs](<D:/Projects/GitHubClone/dsh-codex-computer-use/src/runtime.mjs#L97-L107>)。

### 1.2 通道与池状态机

通道状态为 `starting → idle → busy → idle`。`starting` 自保留池槽开始，子进程和所需 broker 准备好即可派发首条消息。运行时按需在首个 `call` 内初始化。`busy` 包含 `call` 执行、等待交互、`turn-ended` 清理。每条通道同时最多一个在途 `call` 或 `turn-ended`。同一 `call` 可有多个不同 ID 的在途交互。`shutdown` 及交互回复由消息循环立即处理，以免被等待回复的调用阻塞。

任何存活状态均可进入 `stopping → stopped`。`stopping` 禁止派发并保留旧进程身份和池槽，具体释放条件见 §4.3。停止、重复释放和并发退出共用一次清理。Host 按实际 child 实例绑定回调和 pending 表，旧 child 的消息、退出或发送回调不得变更新通道。池 `dispose()` 一进入便封住入口，终止在途调用、拒绝排队工作并清理全部通道。池关闭后不再 fork。

| 池 | 准入、调度和释放 |
|---|---|
| `PerSessionPool`（browser） | 按原始 DSH `sessionId` 查找通道。不存在时先原子保留池槽，再启动 child 和 broker。`starting`、`idle`、`busy`、`stopping` 都占槽，最多 8 槽。第 9 个不同会话收到 `IPC_POOL_LIMIT`，现有会话继续可用。每个会话先进先出，不同会话可并行。正常 `turn-ended` 后保留同一 worker 和 REPL。显式停止、会话/代理销毁及故障走统一停止，清理完成后移除池槽。 |
| `SingleOwnerPool`（computer） | 全局一条先进先出调用队列，当前 child 绑定一个 `sessionId`。队首仍有效且与当前 owner 不同时，先停止旧 child，再为新 owner fork。其他会话的排队请求不抢占在途调用。切换、释放和停止后废弃旧观察。显示状态查询不创建 child，IPC `status` 调用仍按此队列调度。正常 `turn-ended` 清理后停止当前 owner 的 child。显式停止、owner 所在会话/代理销毁及故障可中断在途调用。 |

Host 负责把 DSH 的轮次事件绑定到对应 `sessionId`、`turnId`。`turn/end` 到达时先封闭该轮并使其未派发调用失效。空闲且仍属于该轮的 worker 走 `turn-ended`，仍有该轮调用在途时直接停止。重复或过时的轮次事件不启动进程，也不释放后续轮次或新 owner。computer 的 agent idle 可作为释放兜底，须核对事件仍属于当前 owner 和轮次。browser 已结束的轮次在清理后不得再次签发 grant。

`shared/ipc.mjs` 管理单个 child 的消息校验、关联、计时、取消和退出。`shared/pools.mjs` 管理队列、准入、轮次、切换和释放，提供调用、轮结束、按会话停止、无副作用查询及池销毁能力。Host 通过通道传入当前调用的取消信号及交互、feed 回调。两个 worker 分别负责原生动作执行、回调适配和本地资源清理。一个 `call` 唯一一次派发，无跨进程自动重放。

## 2. 消息信封

单条 Node IPC 消息是一个 JSON 对象。字段用 `camelCase`，消息类型用连字符。所有消息必有 `v`（整数，v1 固定 `1`）和 `type`（字符串，见 §3）。下表定义重复出现的关联字段，§3 标明各消息的必填集合。

| 字段 | 类型 | 含义 |
|---|---|---|
| `id` | 非空字符串 | Host 为 `call` 或 `turn-ended` 分配的 IPC 请求 ID，建议 UUID，同一插件实例内不复用。关联消息原样回显。 |
| `sessionId` | 非空字符串 | DSH 原始会话 ID，Host 从可信执行上下文取得。B 的 `owner` 由接收方在 controller 边界映射为此值。 |
| `turnId` | 非空字符串 | Host 为当前 DSH 轮次确定的标识，同一会话内唯一并与 `turn/end` 使用同一值。 |
| `callId` | 非空字符串 | DSH 工具执行 ID，按原值带过 IPC；`sessionId + callId` 是 LiveFeed 的关联键。 |
| `approvalId` / `elicitationId` | 非空字符串 | worker 为一次交互分配的子请求 ID，建议 UUID，在该 child 内不复用。回复必须回显同种 ID。 |

browser 侧在 Codex 适配边界用 A 的 `sanitizeCodexId` 规则生成 runtime `sessionId` 和 `turnId`，Host broker 的 grant 和 worker 的原生 metadata 使用同一映射。IPC 和 LiveFeed 保留原值。无 DSH 轮次的内部只读诊断由 Host 分配独立的技术 ID，关闭 LiveFeed，不索取浏览器访问 grant 或交互授权。要求真实 DSH 上下文的调用缺失该上下文时由 Host 在派发前拒绝。

调用消息按实际 child 和 `id`、`sessionId`、`callId` 匹配，交互再匹配类型和子请求 ID。轮次应答按实际 child 和 `id`、`sessionId`、`turnId` 匹配。双方先校验，后交给业务。已结算请求的晚到消息、已处理的交互回复和旧 child 回调直接丢弃。当前在途请求的信封身份冲突、控制消息缺必填字段、方向错误或同一 `id` 重复派发视为协议故障，并停止通道。worker 记住该 child 内已受理的请求 ID，保证重复消息无法重放动作。feed 的丢失规则见 §3.2。

### 字段取舍

| A/B 差异 | v1 决定及原因 |
|---|---|
| A `sessionId` / B `owner` | wire 统一为 `sessionId`。电脑独占靠池状态控制，controller 仍以它验证观察所有权。原始身份也与 DSH、LiveFeed 一致。 |
| A 有 `id`、`callId` / B 只有 `id` | 两者保留，分别用于 IPC 结算和工具关联。轮结束使用独立的 `id`，与工具调用分表。 |
| A 显式 `type` / B 凭 `error` 是否存在分流 | 每条消息显式 `type`，结果允许 `null`，也允许业务结果本身含 `error` 键。 |
| B 应用 `approval` / A 浏览器 `elicitation` | 保留两种类型。应用审批结果是布尔值，浏览器回复需要 `accept`、`decline`、`cancel` 及原生兼容元数据。共享超时、关联和取消机制。 |
| A/B 交互回复只有子请求 ID | 回复同时回显外层关联字段，防止延迟回复写入其他调用、会话或 child。 |

## 3. 消息清单

除标 `?` 的字段外，字段均必填。所有 `object` 均为非数组 JSON 对象，`JSON` 为任意合法 JSON 值。每条消息隐含必填 `v` 和 `type`。表中「调用身份」指 `id`、`sessionId`、`callId`，「轮次身份」指 `id`、`sessionId`、`turnId`。

### 3.1 Host → Worker

| `type` | 字段及类型 | 用途 |
|---|---|---|
| `call` | 调用身份；`turnId: string`；`action: string`；`args: object`；`config: object`；`accessEnv?: object` | `accessEnv` 对 browser 必填，对 computer 禁止，字段见下。`config` 见 §6。 |
| `turn-ended` | 轮次身份 | 空闲且仍属结束轮次时执行。browser 运行该轮的 `addTurnEndedHandler` 钩子，computer 完成轮次收尾，随后由池停止。 |
| `shutdown` | 仅 `v`、`type` | 面向整条父子进程通道，可重复，退出是完成信号。 |
| `approval-result` | 调用身份；`approvalId: string`；`accepted: boolean` | computer 应用授权回复，只有字面值 `true` 表示允许。 |
| `elicitation-result` | 调用身份；`elicitationId: string`；`response: object` | browser 回复。`response.action` 必填，为 `accept`、`decline` 或 `cancel`。`response.meta?: object` 只允许 `approvals_reviewer?: 'user'`、`persist?: 'session'` 和 `'openai/client_unsupported'?: true`。`persist` 仅用于已明确获用户许可的 `accept`。`approvals_reviewer: 'user'` 只用于用户本人作出的决定，原生兼容要求见 §8。 |

browser `action` 为 `setup` 或 `js`。`codex_browser_status` 和两种 `stop` 由 Host 实现。computer `action` 为 `status`、`js`、`list_windows`、`list_apps`、`get_window_state`、`launch_app`、`click`、`press_key`、`type_text`、`paste`、`scroll`、`set_value`、`drag`、`perform_secondary_action` 或 `activate_window`。`args` 使用 PLAN §4 对应动作的工具字段。`confirm` 和 `reason` 在 Host 使用，browser `timeout_ms` 则归并进已校验的 `config.timeoutMs`。模型不可借这些字段伪造授权或运行时配置。

#### 3.1.1 电脑 `js` 持久 REPL（P9-02）

`call.action = 'js'` 的 `args` 为 `{ code: string, reset_repl?: boolean }`；Host 还会带 `title: string` 供卡片展示，worker 不参与语义。`code` 必须为非空字符串，worker 在加固 VM 内执行：`reset_repl: true` 只重建 VM 与受控 facade 的瞬态观察，不销毁原生 `cua`/helper，也不改变 helper PID。成功结果的 `value` 形状：

| 字段 | 类型 | 含义 |
|---|---|---|
| `ok` | `true` | 恒为 `true`；失败一律走 `error` 终态。 |
| `has_result` | boolean | 最后一个表达式是否产生了未被自动输出的返回值。 |
| `result?` | JSON | 仅 `has_result === true` 时出现。 |
| `outputs` | `string[]` | `nodeRepl.write`/`console` 文本输出，Host 按上限截断。 |
| `screenshots` | `object[]` | `{ id, base64, mediaType, width?, height?, zIndex?, label? }`；Host 保存为附件后从模型可见文本中替换为引用。 |
| `window?` | `object` | 最近绑定的 `{ id, app, displayName, title? }`。 |
| `action?` | `string` | 最近执行的受控 `sky.*` 动作名（如 `get_window_state`、`click`、`type_text`，供 ActivityRow 展示兜底；P10-03 加法字段）。 |
| `capabilities` | `object` | `{ protocol: 'window2' \| 'window3', paste: boolean, disable_diff: boolean }`，以 `service_info`/`setup.methods` 的实际协商结果为准。 |
| `reset_performed` | boolean | 本次调用是否执行了 `reset_repl`。 |

`js` 的执行结果 `outcome` 按 `unknown` 处理（单次 JS 可能包含多步原生动作），`details.cause` 只放脱敏根因。Window2 fallback 下不得虚报 Window3 的 `paste`/`disable_diff`。

`accessEnv` 固定包含三个非空字符串字段 `BROWSER_USE_ACCESS_EXECUTOR_ID`、`BROWSER_USE_ACCESS_PIPE_PATH`、`BROWSER_USE_ACCESS_VERIFYING_IDENTITY`，由 Host 侧 broker 的 `getEnv()` 提供。同一 child 用同一组值。其他环境变量、自动批准配置或私钥均不能通过此字段注入。

```json
{"v":1,"type":"call","id":"ipc-1","sessionId":"session-a","turnId":"turn-3","callId":"tool-7","action":"js","args":{"code":"console.log('ready')"},"config":{"timeoutMs":60000,"approvalTimeoutMs":120000,"availableBackends":"chrome"},"accessEnv":{"BROWSER_USE_ACCESS_EXECUTOR_ID":"dsh-exec-example","BROWSER_USE_ACCESS_PIPE_PATH":"\\\\.\\pipe\\dsh-access-example","BROWSER_USE_ACCESS_VERIFYING_IDENTITY":"example-public-key"}}
```

```json
{"v":1,"type":"call","id":"ipc-2","sessionId":"session-b","turnId":"turn-8","callId":"tool-2","action":"get_window_state","args":{"window_id":17},"config":{"timeoutMs":30000,"approvalTimeoutMs":120000,"allowedApps":[],"observationTtlMs":120000}}
```

```json
{"v":1,"type":"turn-ended","id":"ipc-3","sessionId":"session-a","turnId":"turn-3"}
```

```json
{"v":1,"type":"shutdown"}
```

```json
{"v":1,"type":"approval-result","id":"ipc-2","sessionId":"session-b","callId":"tool-2","approvalId":"app-1","accepted":true}
```

```json
{"v":1,"type":"elicitation-result","id":"ipc-1","sessionId":"session-a","callId":"tool-7","elicitationId":"elicit-1","response":{"action":"cancel","meta":{"openai/client_unsupported":true}}}
```

### 3.2 Worker → Host

| `type` | 字段及类型 | 用途 |
|---|---|---|
| `result` | 调用身份；`value: JSON` | 唯一成功终态。worker 按既有 A/B 工具动作的结果结构填充，最终截图及附件仍走 Host 工具结果。电脑 `js` 的 `value` 形状见 §3.1.1。 |
| `error` | 调用身份；`error: string`；`stage: enum`；`code: enum`；`outcome: enum`；`details?: object` | 唯一失败终态。字段取值、Host 本地合成错误和提示见 §5。 |
| `approval` | 调用身份；`approvalId: string`；`request: object`，含 `app: string`、`displayName: string` | computer 应用授权。`app` 为非空应用标识，原生 hook 只接受 `connector_id === 'computer-use'` 且 `app` 不是 `computer-audio`。 |
| `elicitation` | 调用身份；`elicitationId: string`；`request: object`，可含 `message?: string`、`meta?: object`、`requestedSchema?: object` | browser 原生交互请求。Host 校验可支持的形态。读取的 `meta` 字段 `codex_approval_kind`、`tool_name`、`origin`、`page_url`、`tool_title`、`connector_name`、`tool_description` 和 `persist` 均为可选字符串，用于分流和展示。`requestedSchema` 按原生 JSON Schema 读取，含表单字段时走 §4.1 的拒绝路径。 |
| `turn-ended-result` | 轮次身份；`result: object`，含 `ran: integer`（≥0）、`errors: string[]` | `ran` 是已运行钩子的数量。无待运行钩子时回 `{ "ran": 0, "errors": [] }`。已完成收尾的钩子异常和传输或收尾中断分别处理，见 §4.2。 |
| `feed` | 调用身份；`event: object` | worker 向 Host 推送的一条实时事件。事件体见 [livefeed.md](livefeed.md)。 |

```json
{"v":1,"type":"result","id":"ipc-1","sessionId":"session-a","callId":"tool-7","value":{"ok":true,"has_result":false,"outputs":["ready"],"notifications":[],"screenshots":[]}}
```

```json
{"v":1,"type":"error","id":"ipc-2","sessionId":"session-b","callId":"tool-2","error":"Codex 原生运行时已停止本轮 Computer Use。","stage":"backend_command","code":"CODEX_COMPUTER_USE_STOPPED","outcome":"not_executed"}
```

```json
{"v":1,"type":"approval","id":"ipc-2","sessionId":"session-b","callId":"tool-2","approvalId":"app-1","request":{"app":"notepad.exe","displayName":"记事本"}}
```

```json
{"v":1,"type":"elicitation","id":"ipc-1","sessionId":"session-a","callId":"tool-7","elicitationId":"elicit-1","request":{"message":"浏览器请求用户完成身份验证。","meta":{"codex_approval_kind":"browser_auth"}}}
```

```json
{"v":1,"type":"turn-ended-result","id":"ipc-3","sessionId":"session-a","turnId":"turn-3","result":{"ran":1,"errors":[]}}
```

`feed` 示例中的空 `event` 只占位展示信封。

```json
{"v":1,"type":"feed","id":"ipc-1","sessionId":"session-a","callId":"tool-7","event":{}}
```

Host 只把来自当前 child、与未结束调用完全匹配的 `feed` 提供给 LiveFeed。晚到、错配、无订阅或积压的 feed 可以丢弃。worker 遇到 IPC 背压时应丢弃后续 feed，Host 转发不阻塞控制消息或结算。feed 无 IPC 应答，无权限作用，卡片最终态取会话日志的工具结果。

## 4. 计时、取消与停止

### 4.1 调用和交互计时

- Host 以单调时钟计量调用执行预算。排队、broker 与进程准备、Host 派发前的沙箱审批及 `confirm:true` 不计入执行预算。计时在 Host 登记 pending、尝试发送 `call` 前开始，涵盖 worker 内的首次运行时初始化。超时时间优先级见 §6。DSH 的 `exec.signal` 的独立上游取消始终生效。
- 首个合法的 `approval` 或 `elicitation` 到达时，扣除已消耗时间并暂停。每条交互从 Host 收到并校验后启动独立的 `approvalTimeoutMs`。发送回复前再次检查当前 child、调用身份、信号和交互期限。同一调用有重叠交互时，全部回复提交给 IPC 后恢复剩余的执行预算，恢复预算保底 `10000 ms`（D11）。异步发送回调报告失败时仍须停止通道。重复请求不能重新打开交互或重置预算。相关预算已耗尽时优先走超时。
- Host 将工具调用和插件卸载的信号合并，并将调用结算、停止或交互超时传播给当次人工问答及其他回调。派发前取消只移除当前排队或准备的调用，清理它已新建且无人使用的资源，并撤销专为本次派发预留的 grant。派发后遇到调用超时、交互超时、外部 abort、交互回调异常、IPC 写入失败或连接中断，进入 §4.3 停止。任何一条并发完成路径只能结算一次。已提交到 IPC 的调用或允许回复可能已经生效，若无法证明副作用状态，按 `outcome: 'unknown'` 处理。
- 沙箱提权和 `confirm:true` 在 Host 派发前检查。交互入口按 **D12** 分流：
  - `confirm:true` 确认、应用授权、站点授权统一走 `ctx.get('userQuestions').ask`（阻塞式、不带 `wait`、`intent: { kind: 'approval', approve, reject }`），Client 由自有 `conversation.composer` chain（`priority: -1`，按 `question.id` 前缀 `cxu-`）接管，官方问题卡兜底。`ctx.approval.request` 仅用于沙箱提权（它在 `approval=never` 策略下自动拒绝，P0-S6 已证）。
  - `confirm:true` 与 DSH approval 策略解耦：`approval=never` 不得自动放行，在所有权限模式（含 `workspace-write`、`danger-full-access`）下均须由用户本人当次明确确认；仅精确选中批准选项标签、无 `custom` 且 `id` 匹配才算 `accepted: true`；不持久化。
  - 应用授权、浏览器访问授权、站点授权与当次 `confirm:true` 分别判定；用户跳过、答复无效或正常拒绝，分别回 `accepted: false` 或 `decline`/`cancel`。需要人工授权而无可用交互入口时使用 `APPROVAL_UNAVAILABLE`，已派发调用停止通道。`browser_auth`、`browser_email_otp`、带表单字段或其他不支持的请求回 `cancel` 和 `'openai/client_unsupported': true`，不得请求或转送凭据和验证码。来自网页或原生请求的文本用于展示，授权决定只来自 Host 验证过的用户答复或显式适用的常规访问策略。

A 与 B 的实现都在交互后重新启动全额计时，v1 改用剩余预算，连续交互仍共享同一执行上限。参考 [A/client.mjs](<D:/Projects/GitHubClone/dsh-codex-browser-use/src/client.mjs#L163-L205>)、[B/client.mjs](<D:/Projects/GitHubClone/dsh-codex-computer-use/src/client.mjs#L75-L92>)、[A/approval.mjs](<D:/Projects/GitHubClone/dsh-codex-browser-use/src/approval.mjs#L288-L395>)。DSH 的取消职责见 [已安装 dsh-tools 契约](<D:/Program Files/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-tools/src/contracts.ts#L26-L39>)。

### 4.2 正常轮结束

`turn-ended` 在 Host 设置调度屏障后派发，独立计时 5000 ms，轮结束钩子不得发起新交互。browser worker 在 A 的钩子执行期间仍可使用该轮已签发的 grant。Host 收到有效应答后清空 worker broker 的 turn grants，再开放下一轮的派发。`result.errors` 记录已收尾的钩子异常。worker 仅在已启动的轮结束钩子全部收尾后应答。本地钩子超时但钩子仍在运行时，等待 Host 超时停止通道。超过期限、IPC 出错或轮次身份不符，立即撤销 grant 并停止旧通道。没有 worker 时，Host 完成本地清理即可。

computer 在同一屏障下作答；作答后是否停止 worker 由 `config.warmHelper` 决定（P9-04）：

- **`warmHelper !== true`（默认，冷连接）**：worker 先运行已注册的 `end_turn` 钩子（`@oai/sky` 原生 4000 ms 超时，携带当前规范化 `session_id`/`turn_id`），按轮去重并清空本轮观察与瞬态审批状态，随后由 `SingleOwnerPool` 优雅停止通道。最终清理必须由 **worker 进程正常退出**触发内部 `WindowsHelperTransport` 的 exit hook（`@oai/sky/service` 没有公开 `close()`，D21），因此不得把 `cua.computer.close()` 或 `service.handleRpc({type:"close"})` 当作可用 API。
- **`warmHelper === true`（暖连接）**：同一 owner 的 worker 在 `turn/end` 后保活，`end_turn` 只清理本轮观察与瞬态状态，不关闭 helper，下一轮串行复用同一进程。空闲回收预算默认 5 分钟，可由 `SingleOwnerPool` 构造参数 `warmIdleMs` 覆盖（仅测试或显式配置使用）。以下任一情况必须**立即**停止并退出 worker 进程：跨会话 owner 切换、固定初始化配置或 overlay 指纹变化（含 `warmHelper` 自身开关）、`codex_computer_stop`、原生停止锁（`CODEX_COMPUTER_USE_STOPPED`）、调用取消、执行超时、未捕获异常、`session/disposed`、`agent/disposed`、插件卸载 `dispose`。暖连接只允许同 owner 串行复用，不得跨会话迁移观察、授权或 REPL 状态。
- 两条路径的零残留验收都按 PID + 进程创建时间基线差分，覆盖 `codex-computer-use*`/`codex.exe`/`git.exe`、私有 `CODEX_HOME` 临时目录与命名管道，不误伤用户已有进程。

### 4.3 Fail-closed 停止

1. Host 原子进入 `stopping`，阻断旧通道派发、feed 与交互答复，清理 pending 定时器和监听器，取消其交互。立即撤销 broker grants 并关闭管道。已排队的同代调用全部失效，由新的显式调用重新建立通道。若是 owner 切换，已排队且仍有效的新 owner 调用等待停止完成。
2. Host 通过仍连通的 IPC 发送一次 `shutdown`，从发出停止起 5000 ms 未退出则调用 `kill()`。IPC 已断开或 `shutdown` 无法发送时立即尝试强制终止。worker 收到 `shutdown` 或父通道 `disconnect` 时立即转入关闭态，撤销本地交互等待（应用 `false`、浏览器 `cancel`），阻止后续原生动作并清理资源。browser 关闭 evaluator 和 adapter，已处理的轮结束钩子不因 adapter 释放而重复运行。computer 调用 `sky.close()` 以卸下原生连接和 overlay。worker 自己的清理期限为 4500 ms，成功退出码为 `0`，超时或清理失败为非零。进程退出无法回滚取消前已发生的动作。
3. Host 等待实际退出或证实 fork 从未创建进程。browser 同时等待 broker 清理，computer 同时确认原生清理完成，然后才能释放槽位或 owner。`child.kill()` 返回或单独的 `error` 事件均不能证明进程已退出。强制终止后 1000 ms 仍无法确认退出时，报告 `IPC_STOP_FAILED`、保留占用并禁止重建，直到确认释放条件。computer 可能已启动原生 helper 且 worker 异常退出、强退或清理失败时，仍须确认原生 helper 和 overlay 已释放，否则整个桌面池进入隔离，详见 §8。调用失败须在停止完成或明确进入上述隔离状态后交回工具执行层。

Host 按 child 保存 stderr 最近 2048 个字符，使用流式 UTF-8 解码以保留跨 chunk 的字符。异常诊断合并退出码或信号及脱敏后的尾部，保留在 Host 诊断侧。禁止原样拼入模型提示或 feed。相关通道正常退出和 stop 显式等待完成后清理诊断缓冲。

## 5. 错误模型

`error` 是面向调用者的简短原因。`stage` 与 `code` 用于分流。`outcome` 表示本次调用的外部动作状态，取 `not_executed`（无外部动作发出，或能证明未执行）、`unknown`（可能发生或部分发生）、`executed`（目标动作已完成，收尾、采集或保存失败）。只读动作失败可用 `not_executed`。Host 用同一结构表达本地失败。`details` 仅承载脱敏诊断对象，可有 `nativeCode?: string | number`、`timeoutMs?: integer`、`exitCode?: integer`、`signal?: string`、`cause?: string` 等，不写入审批内容、浏览器页面内容、截图或堆栈。

**`details.cause`（P8-02）**：脱敏后的根因摘要，仅在根因消息存在且与 `error` 主消息不同时出现。写入前必须经 `sanitizeDiagnosticText` 清洗并截断到 **≤240 字符**，禁止携带堆栈、绝对用户路径、审批内容、页面内容或凭据；`fromWireError` 原样还原为 `details.cause`，Host 侧用 `formatErrorWithHint` 把它与主消息、模型提示合并成单段文本并**严格去重**，保证「操作结果未知，禁止自动重试」等提示句最多出现一次。

### `stage` 枚举

| `stage` | 边界 |
|---|---|
| `runtime_discovery` | 定位、检查、加载 Codex 运行时或 CLI 失败。 |
| `node_repl_adapter` | worker 内全局 `nodeRepl`、适配器或原生回调 hook 安装失败。 |
| `browser_access_auth` | browser broker 管道、原生认证或 turn grant 校验失败。 |
| `backend_command` | 业务参数、控制器、原生动作或结果采集失败。 |
| `user_denied` | 需要用户授权且未获得有效许可。 |
| `aborted_or_timeout` | 调用取消、停止、执行超时或交互超时。 |
| `worker_ipc` | 新增的传输类分组，含进程、池和协议故障。 |

前六项沿用 A 的 `FAILURE_STAGES`。错误分类看阶段和结构化状态，未知上游 code 只保存为 `details.nativeCode`。[A/errors.mjs](<D:/Projects/GitHubClone/dsh-codex-browser-use/src/errors.mjs#L1-L35>)

### `code` 枚举

| `code` | `stage` | 触发条件 / 处置 |
|---|---|---|
| `RUNTIME_DISCOVERY_FAILED` | `runtime_discovery` | 缺少或无法加载兼容的本机运行时。 |
| `NODE_REPL_ADAPTER_FAILED` | `node_repl_adapter` | 适配层或 `nodeRepl` 安装失败。初始化失败的通道停止。 |
| `BROWSER_ACCESS_DENIED` | `browser_access_auth` | 签名服务不可用、校验失败或缺少有效授权。 |
| `INVALID_ARGUMENT` | `backend_command` | 本地可判定的参数、动作名或配置值不合法。 |
| `BACKEND_COMMAND_FAILED` | `backend_command` | 原生或 REPL 错误的通用映射。存在可能已执行的副作用时按 `outcome` 加禁重试提示。 |
| `ACTION_OUTCOME_UNKNOWN` | `backend_command` | 操作已发起，无法确认成功或失败。`outcome=unknown`。 |
| `ACTION_REFRESH_FAILED` | `backend_command` | 操作已执行，刷新状态或生成、保存结果失败。`outcome=executed`。 |
| `CODEX_COMPUTER_USE_STOPPED` | `backend_command` | B 的原生停止（包括已识别的平台 URL 策略停止错误）。锁定该 `(sessionId, turnId)` 并停止 worker，拒绝该轮所有待派发请求，包括可能重建 worker 的 `status`。Host 本地状态查询和幂等停止仍可用。新轮只能用新观察。 |
| `USER_DENIED` | `user_denied` | 用户拒绝、跳过、答复无效，或本次交互模式不受支持。 |
| `APPROVAL_UNAVAILABLE` | `user_denied` | 缺少可信会话、审批入口不可用或交互处理失败。 |
| `SANDBOX_ESCALATION_INVALID_ARGUMENT`、`SANDBOX_ESCALATION_UNAVAILABLE`、`SANDBOX_ESCALATION_REJECTED` | `user_denied` | 兼容 A 的 Host 沙箱审批失败。 |
| `SANDBOX_ESCALATION_CANCELLED` | `aborted_or_timeout` | 兼容 A 的 Host 沙箱审批取消。 |
| `CALL_ABORTED`、`WORKER_STOPPED` | `aborted_or_timeout` | 取消、主动停止、换 owner 或轮结束使工作失效。 |
| `CALL_TIMEOUT`、`APPROVAL_TIMEOUT` | `aborted_or_timeout` | 执行预算或交互等待耗尽。派发后停止通道。 |
| `IPC_POOL_LIMIT`、`IPC_SEND_FAILED`、`IPC_WORKER_EXITED`、`IPC_PROTOCOL_ERROR`、`IPC_VERSION_MISMATCH`、`IPC_STOP_FAILED` | `worker_ipc` | 分别表示池满、fork/发送失败、异常退出/断开、当前消息协议错误、版本不兼容及停止未证实。停止失败可在诊断中附原始触发 code。 |

原生停止优先于普通动作错误分类。映射使用 B 的原生 code 和已知停止识别规则。只读、启动应用及其他输入均经过统一映射。computer 已消费或失效的 `observation_id` 不能复用。输入失败且无法证明未执行时，必须清掉观察。`launch_app` 即使没有观察 ID，未知结果也不能重放。browser JS 可能包含多步动作，失败不能默认视为未执行。参考 [B/errors.mjs](<D:/Projects/GitHubClone/dsh-codex-computer-use/src/errors.mjs#L1-L13>)、[B/controller.mjs](<D:/Projects/GitHubClone/dsh-codex-computer-use/src/controller.mjs#L54-L69>)、[B/controller.mjs 的派发与刷新](<D:/Projects/GitHubClone/dsh-codex-computer-use/src/controller.mjs#L113-L123>)。

### 给模型的提示

- 一般失败说明失败发生在哪个阶段及可信的下一步。诊断与用户授权内容保留在 Host 侧。对审批拒绝、缺失、取消或不受支持的凭据流程，仅说明授权或交接状态。
- `unknown` 明示「操作结果未知，禁止自动重试。先取得新的只读观察并核实状态，再决定下一步。」`executed` 明示「操作已执行，结果刷新失败。请重新观察，禁止重复输入。」computer 重新 `get_window_state`，必要时先 `list_windows`。browser worker 停止后需重新建立浏览器会话并先检查现状。
- `CODEX_COMPUTER_USE_STOPPED` 的提示优先，明示「请停止本轮桌面操作，勿在本轮重新观察、重启 worker 或重放输入。」URL 策略停止提示用一句话说明原生限制，任何 DSH 权限升级都不解锁本轮。该轮锁在下一轮开始时自然失效，晚到的旧轮错误不会锁住下一轮。

## 6. 配置解析与注入

Host 的 `src/config.mjs` 校验用户配置，优先级依次为工具允许的当次覆盖、显式新键、可用旧键、内置默认。默认值在别名解析后填充。显式新键不合法时返回配置错误，不能静默回退。当前草案采用整数毫秒。

| Host 配置 | 旧顶层别名 | 默认及范围 | 用途 |
|---|---|---|---|
| `browser.timeoutMs` | `timeoutMs` | 60000，1000–300000 | 工具 `codex_browser_js.timeout_ms` 可当次覆盖，范围相同。 |
| `computer.timeoutMs` | `timeoutMs` | 30000，1000–120000 | computer 无工具级覆盖。 |
| `browser.approvalTimeoutMs`、`computer.approvalTimeoutMs` | `approvalTimeoutMs` | 各 120000，1–600000 | 顶层旧值为各未显式配置的命名空间回填。 |
| `autoApprove.browserAccess`、`autoApprove.apps` | `autoApproveBrowserAccess`、`autoApproveApps` | 各 `false`，布尔值 | Host-only，应用于常规浏览器访问和应用授权。`confirm:true`、OTP/表单交互以及 broker 校验不受影响。 |
| `browser.browserDesktopDir`、`browser.availableBackends` | `browserDesktopDir`、`availableBackends` | 目录可缺省；backend 默认为 `chrome`，空字符串保留给探针 | 传给 browser worker。路径由 discovery 校验，backend 保留 A 的规范化与 IAB 排除。 |
| `computer.skyDir`、`computer.codexPath`、`computer.allowedApps`、`computer.observationTtlMs` | `skyDir`、`codexPath`、`allowedApps`、`observationTtlMs` | 路径可缺省；应用标识字符串数组默认 `[]`；观察 TTL 默认 120000，1000–600000 | 传给 computer worker，controller 维持已有应用过滤与观察隔离。 |
| `computer.warmHelper`（P9-04） | 无 | `false`，布尔值 | 暖连接开关。随 `call.config` 传给 computer worker 与 `SingleOwnerPool`，并纳入固定初始化指纹：开关变化必须关闭旧通道并重新 fork。默认关闭时轮结束即停止 worker（零残留）。 |

旧顶层 `timeoutMs` 按 **D11** 处理：不区分原插件来源，同时回填到未显式配置的 `computer.timeoutMs` 和 `browser.timeoutMs`，各自按本命名空间范围夹紧（computer `1000–120000`、browser `1000–300000`），发生夹紧时记一条 warn 日志；非整数用 `Math.round` 后接受；显式新键永远优先。图片最终结果的大小与数量由共享图片校验负责，沿用调研 C9 的默认 24 MB/张、8 张/次。工具名、命令和 `output.schema: {}` 按 PLAN §4 保留。Host 按 D3 检测同名工具冲突，发现冲突时拒绝启动相关运行时并给出迁移提示。按 **D5** 不注册官方 `computerUse` 独占 provider 槽，Host 继续暴露自有 `codex_computer_*` 工具。IPC 两端保持相同协议，见调研 C4/C5/C6/C10/C11。

`call.config` 是平铺的、已解析的目标命名空间快照。两类均要求 `timeoutMs`、`approvalTimeoutMs`。browser 另要求 `availableBackends: string`，可带 `browserDesktopDir?: string`。computer 另要求 `allowedApps: string[]`、`observationTtlMs: integer`，可带 `warmHelper?: boolean`（P9-04，缺省视为 `false`）、`skyDir?: string`、`codexPath?: string`、`codexCliPathHint?: string`、`codexHome?: string`。`codexCliPathHint` 承接只读的继承环境提示，经 worker 校验后才可作为 B 的次级发现来源，优先级在配置显式路径和包内路径之后。`codexHome` 按 S4/S4b 实测方案启用：由 Host 指向插件数据目录内的专用目录并在 fork 前原子写入 `computer-use/config.json`（`accentColor`/`direction`/`locale`/`strings`），computer worker 校验其位于插件数据目录内（绝不指向 `~/.codex`）再设置 `process.env.CODEX_HOME`；overlay 配置变更通过封闭旧通道并重新 fork 生效（不假设热重读），文件缺失或损坏时原生自动退回默认英文，Host 仍应先校验配置并在损坏时记 warn。此外，computer worker 在每次原生调用前须将可信 `sessionId`/`turnId` 经规范化映射写入 `globalThis.nodeRepl.requestMeta`（`session_id`/`turn_id`），供 `helper_transport` 维护 turn 作用域与 `end_turn` 语义。其他环境发现只接受对应 worker 允许的来源。审批策略、其他命名空间、全局插件配置、可写任意环境映射均留在各自的信任边界内。

Host 和 worker 共用同一次调用的配置快照。`timeoutMs` 和 `approvalTimeoutMs` 每次生效，由 Host 计时。影响运行时初始化、观察或应用过滤的配置在同一 child 内固定。更新这些配置时封闭旧通道，按需重新 fork 再使用新快照，旧观察不能迁移。审批策略由 Host 按该次有效上下文判定，并在回复前检查调用仍有效。

## 7. 版本与兼容

- `v` 是 Host↔worker IPC 主版本，与插件版本、Codex 安装版本和 LiveFeed 版本独立。Host 只启动同一安装版本中的 worker。v1 无握手，双方解析每条消息前校验版本。`v` 缺失或不支持时，停止该通道并拒绝原生执行。worker 先执行停止清理，再以退出码 `78` 表示版本故障，以退出码 `76` 表示其他由 worker 发现的信封协议故障。Host 分别映射为 `IPC_VERSION_MISMATCH` 与 `IPC_PROTOCOL_ERROR`，并在直接观察到对应故障时使用同一错误分类。
- 同一 `v` 只允许添加可忽略的可选字段。未知普通可选字段可忽略，审批决策和 `accessEnv` 等影响权限的字段依本契约明确校验。未知控制类型或无法解释的必填枚举触发协议错误。新增必填字段、改变现有字段含义或新增控制类型须提升主版本。feed 内容按自身契约演进，解析失败可以降级丢弃。
- A/B 旧 wire 消息不作双栈兼容。外部工具调用保持 PLAN §4 的形状，旧配置只在 Host 解析。插件替换、升级或重新加载先停掉旧进程和 broker，再启动新进程。冻结后按 PLAN §9 登记决策并通知受影响工作包。

## 8. 冻结裁定记录（P0-G 已全部定案）

> **lead 最终裁定（2026-11-28，已合入正文并随 P0-G 冻结）**：
> 1. 旧顶层 `timeoutMs`：不区分来源，回填到两个命名空间，各自按本命名空间范围夹紧（computer 上限 120000，browser 上限 300000），夹紧时记一条 warn 日志；非整数用 `Math.round` 后接受。显式新键永远优先。
> 2. 强退释放：强退一律用 `taskkill /T /F /PID <worker pid>` 杀整棵进程树（含 sky helper 与 overlay），以 child `exit` 事件 + taskkill 返回成功作为释放判据；任一不成立则保持隔离并返回已有的 `IPC_STOP_FAILED`（诊断中注明 `native_cleanup_unproven`），用户可用 `/codex-computer-use stop` 重试。4500/5000/1000 ms 时限保持。
> 3. S4/S4b（私有 `CODEX_HOME` + `computer-use/config.json` 中文化/改配/退化、`requestMeta` 注入规范化 `session_id`/`turn_id`、电脑侧 `createElicitation` 不要求 `approvals_reviewer`；浏览器侧保留 A 的 `approvals_reviewer: 'user'`）、S5（D5：路线 A 自有工具）与 S6/S6b/S6c（D12/D13：`userQuestions.ask` + 原生 `conversation.approval.card`）已全部实测闭环并写入 §4.1、§6；本契约正式冻结。
> 4. 执行预算：交互期间暂停，恢复时用剩余预算，但保底 10000 ms；重叠交互各自计审批时限；派发后审批等待超时一律停止 worker（fail-closed）。

1. **旧超时键**。建议将合法的旧顶层 `timeoutMs` 回填至适用的命名空间，`120001–300000` 仅作用于 browser。确认是否按旧插件配置来源区分，以及是否要兼容历史接受的非整数毫秒值。
2. **强退后的桌面释放**。确认 Windows 下用于证明强退后 `@oai/sky` helper 和 overlay 已退出的可用信号，以及无法证明时如何解除桌面池隔离。草案使用 4500/5000 ms 两级时限，强退后再等 1000 ms 后报告隔离。
3. **S4/S5/S6 依赖**。确认 S4 的私有 `CODEX_HOME` 接线与失败路径，S5 是否变动 Host 的 computer 工具入口，以及 S6 授权 UI 与原生 `approvals_reviewer` 元数据约定。若原生要求自动批准也传 `approvals_reviewer: 'user'`，须确认是兼容标记且仍能准确记录决定来源。
4. **执行预算**。确认两类 worker 使用剩余预算恢复、重叠交互各有审批时限，以及派发后审批等待超时统一停止 worker。A/B 都曾在交互后重置执行预算。

## 9. 测试用例清单

供后续 `test/ipc.test.mjs` 使用。使用 fixture worker、假 broker、可控时钟和模拟 UI，无需真实桌面输入或浏览器连接。

- [ ] fork 入口、stdio、`windowsHide`、`execArgv`、JSON 序列化与 Electron 环境符合约定。env 过滤覆盖 Windows 大小写变体，Host 环境未被修改，两个 worker 不互传运行时环境。
- [ ] 两个 browser 会话各有独立 child 和 broker，单会话 FIFO、跨会话可并行。第 9 槽被拒绝，`starting`、`stopping` 均占位。释放后可重新准入，正在初始化或停止的竞争路径不会超限。
- [ ] computer 同 owner FIFO，切换 owner 只有等旧进程确实退出并安全释放之后才 fork。旧观察不可复用。排队请求不抢占，`stopSession`、`dispose` 可中断，并发停止复用同一次关闭。
- [ ] 两类 `call`、成功 `null` 和带业务 `error` 键的 `value`、错误终态、两类交互及轮结束消息均按信封校验。错方向、缺字段、身份错配、版本缺失或不匹配均失败关闭。旧 child 的结果、feed、审批答复及发送回调不影响新 child。
- [ ] `id` 只用于 IPC，DSH 原始 `sessionId + callId` 关联 feed，特殊字符 ID 经两端相同规范化后用于 Codex broker。失配、晚到或阻塞的 feed 不影响工具结果，发生背压时可丢弃后续 feed。
- [ ] 排队耗时和派发前确认不计入 IPC 执行预算。一次和重叠多次交互均正确暂停并恢复剩余预算。重复和晚到交互不会重开计时，批准返回与超时/abort 竞争时只结算一次。
- [ ] `confirm:true` 在所有 DSH 权限模式均实际询问。B 的应用授权和 A 的浏览器交互分型正确。缺 UI、非法答复、`browser_auth`、OTP 和含表单字段请求均失败关闭，禁止向已结束调用传递允许。
- [ ] 派发前取消不会发送调用或打断无关调用。派发后超时、交互超时、abort、send 失败及 disconnect 均触发停止。开卡等待时取消关闭卡片，broker grant 即刻失效，旧代队列不会自动重放。
- [ ] browser 正常轮结束先运行钩子、后撤销 grant、再派发下一轮并保留 REPL。轮结束超时、钩子尚未收尾或发送失败停止通道。释放 adapter 时不会重跑已处理的轮结束钩子。computer 轮结束后释放 overlay 和连接。重复/过时事件、没有 worker、交互中结束和同会话下一轮竞态均正确处理。
- [ ] `shutdown`、父通道 disconnect、清理超时、Host 强退、退出未证实及原生清理未证实路径。没有虚假释放池槽。stderr 尾部跨 chunk 正确截断与脱敏，模型提示中无原始 stderr。
- [ ] 原生停止支持 B 的显式 code 和典型原生消息，锁本会话本轮并禁止重新观察与重建，后续轮次正常开放。普通动作结果未知、`launch_app` 结果未知、刷新/附件保存失败的 `outcome` 与提示准确，旧观察失效。
- [ ] 命名空间、显式新键、旧键、默认值及 `timeout_ms` 优先级正确，覆盖跨上限旧值、`false`、空 backend 以及固定初始化配置变更触发重启。wire 配置只含目标 worker 允许的字段。
- [ ] 电脑 `js` 持久 REPL（P9-02）：`call.action = 'js'` 经 IPC 放行并返回 §3.1.1 形状；`reset_repl` 只重建 VM 与瞬态观察、不换 helper PID；`capabilities` 严格来自 `setup.methods` 协商。旧离散动作表必须同时包含 `paste`（P8-04）与 `js`。
- [ ] 暖连接（P9-04）：`warmHelper !== true` 时 `turn/end` 先跑 `end_turn` 再让 worker 进程退出；`warmHelper === true` 时同 owner 跨轮复用同一 worker PID，跨会话切换、固定配置/overlay 指纹变化、`codex_computer_stop`、原生停止锁、取消、执行超时、`session/disposed`、`agent/disposed` 与插件卸载均立即退出。两条路径都按 PID + 创建时间基线差分验证零新增 `codex-computer-use*`/`codex.exe`/`git.exe` 残留。
