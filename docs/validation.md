# P0 技术验证记录

## P0-01

**通过。** Windows 安装版 DSH `0.2.2-rc.5`。用 `pwsh` 的受管后台任务启动 `dsh --profile web`，通过启动日志授权 URL 在 Chrome DevTools 的隔离上下文打开。根路由兑换 cookie 后跳转到 `http://127.0.0.1:3080/`。独立测试会话的标准模式使用 DeepSeek-V4.1-Flash Max，实际回复 `CXU_WEB_OK`。最终受管任务 `pwsh-1342bf3e64fa416b`，入口 `http://127.0.0.1:3080/?token=***`。

```powershell
$cli = 'D:\Program Files\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
& $cli --profile web --no-open
& $cli plugin --profile web add "$PWD/spikes/p0-probe" --ignore-scripts
& $cli plugin --profile web remove dsh-cxu-p0-probe
```

- CLI `add` 输出 `+ dsh-cxu-p0-probe link:D:/Projects/GitHubClone/dsh-codex-computer-use-unified/spikes/p0-probe`，将本地链接同时加入 `dependencies` 和 `dsh.profile.bundles`。`remove` 输出 `- dsh-cxu-p0-probe link:D:/Projects/.../spikes/p0-probe`，两个条目都移除。探针最后已重新安装。
- 同一最终 Host 进程内，探针卸载后 `GET /cxu-p0/poll` 变为 `404`，页面自定义卡变为 0 张。重装后变为 `200`，两张历史卡自动重新挂载。手写 Client 文件改动后也通过页面刷新读到新代码。此 web profile 的 `patchReload: live` 能应用本次健康 bundle 的添加、卸载和重装，无需重启。排查早期 Host 激活异常时确实重启过，仅涉及本次启动的 Web 进程。一次任务取消后 Electron CLI 子进程仍占 3080，按监听 PID、可执行文件、命令行和启动时间定位后关闭了该 Web 子进程。后续启动使用 `--no-open`。
- 截图见 [Web 模型回复](validation-assets/p0-01-web.png) 及 [刷新后的同一对话卡](validation-assets/p0-s1-result.png)。
- PLAN 影响：D7 可用。区分当前 profile 的健康本地链接安装、Client 刷新和 Host 激活失败排查，避免将每次安装都写成强制重启。

## P0-S1

**通过。** [探针 Client](../spikes/p0-probe/client.js) 使用手写 `window.__ModuleLoader__.load`、模块表 React、`tool.call.toolview` 的 `key: 'cxu_probe'` 和 `priority: -1`。Web 对话中指示模型直接调用 `cxu_probe`，参数 `{"steps":20,"delay_ms":900}`。

- 运行期和结果期都由 `div[data-slot="tool.call.toolview"] > section.cxu-probe-card` 渲染。原调用 `call_00_Roq3W31VNLsnTYtCdhaw0887` 的结果落盘后刷新，展开「已完成，用时 22秒」及其「已调用工具」，同一 callId 仍显示自定义卡和 `CXU_CARD_ONLY_9A23`。实时计数回到 0。
- 截图见 [刷新后的历史卡](validation-assets/p0-s1-result.png) 和 [运行态卡](validation-assets/p0-s3-live.png)。`node --check spikes/p0-probe/index.mjs` 与 `node --check spikes/p0-probe/client.js` 均通过。
- PLAN 影响：保留现有 keyed toolview 方案。历史验收应展开宿主折叠的工具组。本次验证的是自有 wire key，官方已占用的同名 key 抢占、PTC 嵌套调用与 Desktop 仍待相应集成验证。

## P0-S2

**通过，覆盖 Web 标准模式的原生调用。** [探针 Host](../spikes/p0-probe/index.mjs) 返回 canonical 结果 `{ raw: 'CXU_RAW_VALUE_4B61', steps: 20 }`。`output.render` 生成 `CXU_RENDER_ONLY_7FD0: 20 synthetic steps completed.`，`output.presentationMeta` 另行生成 `meta.cxu.marker = 'CXU_CARD_ONLY_9A23'`。

| 阶段 | 观察到的 `props.block` 自有键 |
| --- | --- |
| `start` | `phase, callId, name, argsRaw, args, turn, step, time, subCalls` |
| `result` | `kind, seq, time, callId, name, args, call, callTime, content, isError, meta, subCalls` |

`preparing` 的已安装类型为 `PreparingToolCall`，使用同一 `callId` 与按需读取的 `args`，没有 `argsRaw`。Web 快照未捕获短暂的 `preparing`。结果卡既显示 `block.content` 的 render 标记，也显示 `block.meta.cxu` 的卡片标记。`block` 无 `value` 或 `raw`，本次走纯文本结果，未加可选图片附件。

仅解码本次探针会话 `session-e580a201-8d58-44df-9934-36358e036fae/session.v4.jsonl.zstd` 中的独立 Zstd 帧（Node `zstdDecompressSync` 逐帧运行），筛选探针记录。`seq 43` 为原生 `tool/call`。`seq 44` 的 `tool/result.data.message.content` 只有 render 文本，`tool/result.data.meta.cxu.marker` 单独落盘，canonical 标记在日志中未出现。`seq 48` 助手原样复述 render 文本。已安装源码验证模型请求的边界：

- `dsh-tools/src/pipeline.ts:555–574` 分别物化 `value`、`content`、`meta`。`dsh-tools/src/batch.ts:252–265` 只用 `content` 创建工具消息，把 `meta` 放在结果事件外层。
- `dsh-session/src/surface.ts:120–146` 对 `tool/result` 只投影 `event.data.message`，`dsh-session/src/index.ts:1079–1109` 对此投影派生历史。`dsh-agent-loop/src/agent.ts:485–496,732–748` 将派生的 `messages` 交给模型调用。`dsh-api-session-controller/README.md:34` 说明外层 `meta` 原样进入 Client 会话记录。
- `dsh-tool-executor-ptc/README.md:59,107–110` 说明 PTC 程序可以读取 canonical 值并将它打印回模型。禁止把只供卡片的数据放进 canonical 值。PTC 嵌套卡元数据的 Web 渲染未在本次验证。
- 截图见 [结果中的外层元数据](validation-assets/p0-s1-result.png)。PLAN 影响：成功结果采用 `output.presentationMeta` → `tool/result.data.meta.cxu` → `props.block.meta.cxu`；错误、旧记录和失配版本沿用通用卡的降级路径。详见 [卡片元数据契约草稿](contracts/card-meta.md)。

## P0-S3

**通过，使用鉴权 WebServer long-poll。** 调用 `cxu_probe(steps=20, delay_ms=900)` 时，DOM snapshot 同时显示 `phase=start`、`frames=9`，每帧延迟为 `2, 3, 3, 3, 3, 4, 2, 2, 3 ms`。这一调用连续接收 20 帧，1–4 ms，中位数 2 ms。延迟为 Client 收到 JSON 后的 `Date.now() - sentAt`，Host 与 Chrome 在同一 Windows 主机。另一次 `steps=38, delay_ms=1200` 在 [实时截图](validation-assets/p0-s3-live.png) 捕获到仍是 `start` 的 16 帧，2–5 ms。

- Host 以 `exec.agent.session.id` 和 `exec.callId` 发布。Client 以 toolview `inject(sessionId)` 和标准 `props.callId` 订阅 `GET /cxu-p0/poll?sessionId=…&callId=…&after=…`。两个会话调用标识均用原值匹配。Host `ctx.connection.requestRejection(req)` 先验请求，应答用 `Cache-Control: no-store`，浏览器带同源 cookie 得到 `200`，`credentials:'omit'` 得到 `401`。在没有运行的 key 上返回 `{"state":"absent","events":[]}`。
- 刷新行为已实测。38 帧调用在运行期间刷新，Host 调用未取消。重挂载卡按相同 ID 从游标 0 接到 21 条缓冲事件，随后继续收到 #22–#26，新增事件为 2–3 ms。缓冲 #1 的 24.6 秒包括页面不订阅的时间，独立于实时延迟。历史结果刷新后计数为 0，持久元数据仍显示。传输失败后保留当前页的游标并重试是代码路径，本次用页面刷新验证重订阅，未单独模拟网络分区。
- 先试独立 RPC。Host `inject` 起初为 `['tools', 'connection', 'approval']`，修订为 `['tools', 'connection', 'approval', 'webServer']`，调用 `ctx.connection.rpc.handle('/cxu-p0', handler)`。CLI 安装且刷新、显式重新激活、重启后仍在 Host 激活阶段出现 `Error: cannot get property "webServer" without inject`。在重启版本中调用由 `ctx.effect` 包裹，去掉外层后在同一进程重新启用也得到该错误。此时页面并未建立 RPC，客户端请求 `/cxu-p0/poll` 得 `405`。

  ```text
  cxu-p0-probe (dsh-cxu-p0-probe): Error: cannot get property "webServer" without inject
      at Fiber.<anonymous> (.../@deepseek-ai/dsh-client-connection/lib/index.js:871:35)
      at Proxy.register (.../@deepseek-ai/dsh-client-connection/lib/index.js:871:16)
      at Object.handle (.../@deepseek-ai/dsh-client-connection/lib/index.js:727:39)
  ```

  已安装 `dsh-client-connection/src/rpc-host.ts:104–110,253–276` 先取 Connection 的当前 owner，再从 `owner.effect` 内读 `owner.webServer` 来注册 HTTP 前缀路由。报错就在这个内部读取，已声明插件注入仍不足以让该启动路径工作。没有证据表明要先在 Client 注册 channel。`src/rpc.ts:295–327` 还明确浏览器没有通用 `rpc.open`。本次改由插件 `ctx.webServer.register` 注册精确路由。
- PLAN 影响：以同源鉴权 long-poll 实现首版；最终态仍只读会话结果。帧大小、吞吐、Host 重启和 Desktop 认证回归为后续工作，详见 [LiveFeed 契约草稿](contracts/livefeed.md)。

## P0-S6

**部分通过。** 同一 [探针 Host](../spikes/p0-probe/index.mjs) 的 `cxu_probe_approval` 在工具 turn 内调用 `ctx.approval.request`。 [探针 Client](../spikes/p0-probe/client.js) 的 chain 优先级 `0` 先于内置 Approval `1`，`select` 仅接受 `kind === 'approval' && toolName === 'cxu_probe_approval'`，否则返回 `null` 给下个候选。测试会话的「完全权限」对应有效策略 `never`，1 ms 内由 Host 拒绝且未挂载卡。切到该测试会话的「工作区内修改」后，默认 composer 在空闲时仍正常，探针请求出现自定义卡。

| 操作 | GUI / 日志证据 |
| --- | --- |
| `.click()` 合成「允许一次」 | `isTrusted=false`，150 ms 后卡仍在、按钮仍启用；请求最后只有 `cancelled` |
| `timeout_ms=45000` 无回答 | 卡撤下，模型回复 `CXU_APPROVAL cancelled (deadline)`；`approval/asked` 85 → `approval/decided` 86，45,009 ms |
| 点击「拒绝」 | `matched.answer('rejected')` 经官方 PendingApproval 回传；结果 `CXU_APPROVAL rejected (answer)`；审计 103 → 104，6,257 ms |
| 点击卡内「停止生成」 | `ctx.sessions.binding(...).session.cancel()` 走宿主取消。卡撤下、对话显示「已停止」；审计 168 → 169 为 `cancelled`（21,724 ms），`turn/end` 172 为 `aborted`、`reason.kind=user` |
| 用户点击「允许一次」 | 待用户验收。探针提供 `matched.answer('allowed-once')` 的用户操作入口，本次未结算任何 `allowed-once` |

- [自定义授权卡截图](validation-assets/p0-s6-approval.png)。探针没有注册回答工具、命令或接口。`isTrusted` 拒绝 DOM 合成事件，浏览器特权自动化能生成可信事件，因此此检查不是对已控制页面或拥有答复 Peer 的主体的人类身份认证。发布时需限制可答复的 Peer，并守住模型工具和 UI 权限边界。
- 已安装 `dsh-client-ui-approval/src/client/index.ts:93–109` 由官方 `PendingApproval` 挂到 composer。`ApprovalPanel.tsx:9–19` 通过 `renderFactorySlot('conversation.approval.card', …)` 使用带请求、展示和回调的工厂。可从自有 chain 调用它复用标准卡，拟定的自定义外观仍用专属 chain；工厂由审批插件持有，且内置默认请求路径没有给予按 toolName 替换工厂的 keyed 槽。`contract/slots.ts:128–185` 由原 `PendingApproval` 持有 Signal 和一次性结算。
- PLAN 影响：P4 可保留专属 chain，加入显式取消入口。标准 Host 审批在本机完全权限的 `never` 策略下拒绝请求，直接调用它无法满足「任何权限模式下 `confirm:true` 仍弹人工确认」。生产需单独核实合适的授权入口并保持 fail-closed，开放授权完成前不放行。当前用户本人允许路径待验收。

探针为一次性本地验证，包只提供中英标题与描述，省略库存图标和详情图。自验覆盖卡片登记、事件可见性、拒绝/停止反馈与浅色页面；未进行独立 UX 评审与深色截图。

## P0-S5

**通过（结论：继续路线 A 自有工具，不注册官方 `computerUse` 独占单槽 → 决策 D5）。** 完整只读源码核实与离线导出验证报告见 [S5-provider.md](spikes/S5-provider.md)。

- **关键依据**：
  1. `@deepseek-ai/dsh-computer-use` 只是品牌名独占单槽，真正契约在 `@deepseek-ai/dsh-cua` 的 `installCua(ctx, config, backend)`，且槽位名硬编码为 `'dsh-cua'`。
  2. `dsh-cua` 已内置 `platform:'win32'` 权限分支与 8 语 Windows 文案，`dsh-cua-bundle/README.md` 明确写「Windows support is in development」；第三方占槽必与未来官方 Windows provider 互斥，且 `packages/experimental/*` 契约仍在 rc 间频繁破坏性演进。
  3. 官方权限页与启用引导的 slot key 硬编码为 `'@deepseek-ai/dsh-cua-bundle'`，在 Windows 被平台门禁隐藏/拒绝，第三方拿不到官方权限页；`dsh-cua` 也无桌面 overlay。
  4. `@oai/sky` → `CuaBackend` 语义缺口大：`listApps` 缺 `pid`、`listWindows` 缺 `bounds`、`screenshot` 仅收单图 PNG、`listActions`/`invoke`/`sendKeyEvent` 无对应、`click`/`scroll`/`modifiers` 坐标与单位体系不同，还会把模型工具面改写成单工具 `cua`，偏离 Codex 体验。
- **低成本吸收项（并入 P4）**：① 授权与确认交互统一用 `userQuestions` 的 `intent.kind='approval'`（已与 S6b/D12 汇合）；② 应用/站点「始终允许」借鉴 profile-scoped `storageDomain` + `revoked/revision` 存储模型；③ 设置页权限状态借鉴 win32 语义（`sessionLocked`/`captureAvailable`/`elevated`）；④ `appearance === 'host'` 下可评估经 `renderFactorySlot('conversation.approval.card', ...)` 复用官方决策卡外观。
- **PLAN 影响**：D5 定为路线 A，更新 PLAN §1 F7、§5 P4、§8 与 IPC 契约草案 §6/§8。

## P0-U1（补齐 P0-S6 / P0-S6b 人工同意路径）

**通过（用户本人验收完成）。** 在 `web` profile 测试会话 `session-e580a201-8d58-44df-9934-36358e036fae` 中由用户亲手点击自定义卡片的允许/确认按钮，解码 `session.v4.jsonl.zstd` 确认完整审计链：

| 场景 | 权限模式 | 操作与结果 | 会话审计 seq |
|---|---|---|---|
| `cxu_probe_approval`（P0-S6） | 工作区内修改（`seq 243–246` 切换） | 用户亲手点击 `CXU 模拟授权` 卡「允许一次」→ `CXU_APPROVAL allowed-once (answer)` | `tool/call` 261 → `approval/asked` 262 → `approval/decided` 263（`allowed-once`）→ `tool/result` 264 → `turn/end` 270（`completed`） |
| `cxu_probe_confirm`（P0-S6b） | 完全权限（`seq 271–274` 切换） | 用户亲手点击 `CXU 操作确认` 卡「确认执行」→ `CXU_CONFIRM confirmed (answer)` | `tool/call` 287 → `tool/result` 288（`CXU_CONFIRM confirmed (answer)`）→ `turn/end` 295（`completed`） |

- 至此 P0-S6 与 P0-S6b 的拒绝、超时、取消、合成点击拦截及真实人工允许/确认路径全部闭环通过。

## P0-S6b

**通过（「确认执行」那一步留待用户本人验收，并入 U1）。** 结论：`ctx.get('userQuestions').ask`（A 现用）在会话权限为「完全权限」（有效策略 `approval=never`）时仍会弹出确认卡并阻塞到答复/超时/取消，可作为 `confirm:true` 的强制人工确认入口；`ctx.approval.request` 不能用于该目的（P0-S6 已证 never 下 1 ms 自动拒绝）。Client 侧可用 `conversation.composer` chain 只接管本插件的 `cxu-` 问题并渲染 Codex 风格确认卡，答案经 `PendingQuestion.answer()` 回传。

### 步骤与环境

- [探针 Host](../spikes/p0-probe/index.mjs) 新增 `cxu_probe_confirm`：`ctx.get('userQuestions').ask({ agent, signal, questions:[{ id:'cxu-confirm-<uuid>', header, question, detail, multiSelect:false, intent:{kind:'approval',approve:'确认执行',reject:'取消'}, options:[确认执行,取消] }] })`，`signal = AbortSignal.any([exec.signal, AbortSignal.timeout(timeout_ms)])`。返回后严格校验（同 A `approval.mjs`）：`answers.length===1 && answer.id===id && !answer.custom && selected.length===1`，仅 `selected[0]==='确认执行'` 记为 confirmed，其余一律 `declined`。
- [探针 Client](../spikes/p0-probe/client.js) 新增 `cxu-confirm-card` 与第二条 `conversation.composer` chain（`priority:-1`，先于官方问题卡 default 与 approval 卡 1）。`select` 仅在 `pendingInteraction.kind==='question'` 且 `questions.some(q=>typeof q.id==='string' && q.id.startsWith('cxu-'))` 时接管，否则返回 `null` 交给下一候选。答案按钮与「停止生成」都先判 `event.nativeEvent.isTrusted`，合成事件直接忽略；提交走 `matched.answer({ answers:[{ id, selected:[label] }] })`。
- 环境：web profile 受管后台任务 `pwsh-70cd50c02de54752`（原任务 `pwsh-1342bf3e64fa416b` 已退出，按要求重启），入口 `http://127.0.0.1:3080/?token=***`。探针以本地链接安装；修改 Host 后 `dsh plugin --profile web remove/add` 重载、Client 改动刷新页面即生效。测试会话为 web 独立测试会话 `session-e580a201-…`。`node --check spikes/p0-probe/index.mjs` 与 `node --check spikes/p0-probe/client.js` 均通过。

### 证据

| # | 模式 | 操作与观察 | 会话审计 seq |
| --- | --- | --- | --- |
| 1 | 工作区内修改 | 卡片挂载并阻塞约 39 s；JS `.click()` 合成点「确认执行」`isTrusted=false`，卡片仍在、按钮未禁用、状态 `open`（未确认）；CDP 真实点「取消」→ `CXU_CONFIRM declined (answer)` | `tool/call` 184 → `tool/result` 185（`declined (answer)`，isError=false），`turn/end` 192 completed |
| 2 | 完全权限 | 卡片仍弹出并阻塞；`timeout_ms=8000` 无回答 → `CXU_CONFIRM declined (deadline)` | `tool/call` 209 → `tool/result` 210（`declined (deadline)`），`turn/end` 216 completed |
| 3 | 完全权限 | 卡片挂载；CDP 真实点卡内「停止生成」→ 会话取消，卡撤下、对话显示「已停止」，工具未确认 | `tool/call` 224 → `tool/result` 225（`Error: tool call aborted`，isError=true），`turn/end` 227 `aborted/user` |
| 4 | 完全权限 | 再次弹出卡片用于外观截图，点「取消」→ `declined (answer)` | `tool/call` 235 → `tool/result` 236 |

截图：[工作区内修改下的确认卡](validation-assets/p0-s6b-workspace-write-card.png)、[完全权限下的确认卡](validation-assets/p0-s6b-full-access-card.png)、[完全权限下三种结果（answer/deadline/已停止）](validation-assets/p0-s6b-results.png)。

### userQuestions 的 pending 对象与回传路径

- 卡片内「待处理交互字段」实测（阻塞式 `ask`，未带 `wait`）：`{ kind:'question', key:'question:<随机前缀>:<n>', sessionId, channel:'waterfall', state:'open', questions:[{ id:'cxu-confirm-…', header, question, detail, multiSelect:false, intent:{kind:'approval',approve:'确认执行',reject:'取消'}, options }] }`。因阻塞式 `ask` 不携带 `wait.callId`，`PendingQuestion.callId` 为 `undefined`，`key` 用无名卡随机前缀（`dismissal:'hide'`）。
- 与 approval 的 `PendingApproval`（`kind:'approval'`、`toolName`、`callId`、`answer('allowed-once'|'rejected')` 字符串 API）形态不同：`PendingQuestion` 的 `answer()` 接受整批 `{answers:[{id,selected,custom?}]}`。因此 `select` 用 `kind==='question'` + `question.id` 前缀判定，无需 `instanceof`（官方 client 入口只 `export type` `PendingQuestion`，运行时类值不可导入）。
- 回传路径：composer chain 选中 → 组件调用 `matched.answer(...)` → `PendingQuestion` 内部 `waterfall.resolve(answer)`（`channel==='waterfall'`）→ Host `userQuestions` 的 `user-questions/request` Remote waterfall（`dsh-client-ui-user-questions` 的 `answerQuestion` 已 `attachWaterfall`）→ `ask()` 返回该 answer。若问题已进入 `continued` 态则改走 `ctx.remote.userQuestions.answer` Remote 路径（本次阻塞式未触发）。

### 结论与建议

- **结论：通过。** 除「确认执行」由用户本人点按（并入 U1）外，完全权限与工作区内修改下行为一致：卡片均弹出、阻塞到答复；合成点击不能确认；超时、取消（停止生成）都 fail-closed（工具结果为未确认）。本次未结算任何 `confirmed`。

- **对 [ipc.md §4.1](contracts/ipc.md) 的建议**：
  1. `confirm:true` 的 Host 派发前确认应改用 `ctx.userQuestions.ask`（blocking、不带 `wait`），**不**使用 `ctx.approval.request`；后者在 `approval=never` 下被 Host 自动拒绝，无法满足「任何权限模式下都必须人工确认」。`approval.request` 仅保留给沙箱提权与应用/站点授权等非 confirm 场景（在 never 下自然失败关闭）。
  2. 确认结果只有精确选中「确认执行」标签才算 `accepted:true`；用户跳过、超时、取消、abort、答复非法（`custom`/多选/错误 id）一律未确认，映射 `USER_DENIED`（无效/拒绝）或 `aborted_or_timeout`（超时/取消）。确认不持久化，且与浏览器访问授权、应用授权、站点授权分别判定。
  3. 沿用 S6 的安全边界：`isTrusted` 只挡 DOM 合成事件，不构成人类身份认证；发布时须限制可答复的 Peer，并守住模型工具与 UI 权限边界。
  4. 「Host 派发前的 confirm」与 approval 策略解耦：显式写明 `approval=never` 不得自动放行 `confirm:true`。

- **对 P4 的建议**：AppApprovalCard / SiteAccessCard 可继续走 `approval.request`（默认拒绝即 fail-closed），但敏感操作的「二次确认」应复用本次 `userQuestions` 入口，保证完全权限下也弹；若要与 Codex 固定确认卡 1:1，参照本探针的 composer chain 方案（`priority<0`、按 `question.id` 前缀选择、`PendingQuestion.answer` 回传、`cxu-` 类名），并保留官方问题卡作为兜底。

## P0-S4

**部分通过（运行时隔离与授权已通；原生蓝色状态条在只读路径未触发，待 S4b 补测）。** 完整实测报告见 [S4-overlay.md](spikes/S4-overlay.md)，复现脚本 [probe-s4.mjs](../spikes/p0-s4/probe-s4.mjs) 与 [native-evidence.ps1](../spikes/p0-s4/native-evidence.ps1)。

- **已通过**：
  1. 独立 Node 子进程设置私有 `CODEX_HOME`（`.tmp/s4-codex-home`）和 `CODEX_CLI_PATH` 动态发现 `@oai/sky 0.7.26` 与包内 `codex.exe` 成功。
  2. 只读调用 `list_windows`（9 项，1408 ms）、`list_apps`（40 项，21 ms）与对自建空白临时记事本的 `get_window_state`（3130 ms）均无鉴权或 CLI 错误。
  3. 完整捕获 `createElicitation` 请求（含 `persist: ["session","always"]`、`riskLevel: "low"`），**确认原生不要求 `approvals_reviewer`**，`{ action: "accept" }` 即可放行。
  4. 顺带回答 S5 未验证项 #6：window2 `get_window_state` 截图为 `image/jpeg`（1 区域，1141×735），非 PNG；公共 `sky` 未暴露 `service_info`（#8 仍未验证）。
  5. `sky.close()` 优雅关闭，所属 helper（PID 30392）与临时记事本全部退出，独立复查残留均为 0。
- **未通过 / 待补测（S4b）**：
  1. 仅调用只读 `get_window_state` 且 `requestMeta: {}` 时，6 秒保持窗口内（16:50:33–41）Win32/UIA 均未枚举到 `codex-computer-use-status-pill`（默认英文与中文均未出现），因此尚不能证明 helper 读取了私有 `computer-use/config.json`。源码核查显示 `helper_transport.js` 的 turn 作用域依赖 `requestMeta` 的 `session_id`/`turn_id`，且参考插件 B 的蓝条出现在 `activate_window`/`click`/`type_text` 路径；需在 S4b 中携带 `requestMeta` 并在自建空白记事本内执行一次受控操作（如 `activate_window`）以触发顶栏并核实中文化。
  2. `~/.codex` 两层快照零新增、零删除，但机器上测试前已运行的 `codex.exe app-server` 导致 `logs_2.sqlite-wal` mtime 变化，不能声明严格零修改。

## P0-S6c

**通过（验证 D13：第三方插件复用 DSH 原生提权卡片 `conversation.approval.card`）。** 完整实测记录见 [S6c-native-approval.md](spikes/S6c-native-approval.md)，截图 [原生审批卡](validation-assets/p0-s6c-native-card.png)、[风险浮层](validation-assets/p0-s6c-warning.png)。

- 在 `web` profile 完全权限会话 `session-2b4933a8-65a1-48a9-a6b1-c3bede51c433` 中，`cxu_probe_native_approval` 通过 `userQuestions.ask`（`intent.kind='approval'`）+ 第三方 `conversation.composer` chain（`priority:-2`）调用 `props.renderFactorySlot('conversation.approval.card', …)`，成功渲染 DSH 原生卡片：`subject` 40×40 SVG 图标与名称、标题、说明、`warning`「风险」浮层（点击展开 `role="dialog"` 且不误结算请求）及「拒绝 / 允许此对话 / 始终允许」三按钮全部正常。
- 拒绝回传（`tool/call` 21 → `tool/result` 22 `CXU_NATIVE_APPROVAL rejected`）与 6 秒超时取消（`tool/call` 36 → `tool/result` 37 `cancelled (deadline)`）全闭环通过，控制台零报错，3080 端口已清理。
- 记录设计边界：原生 `ApprovalCard` 的回调签名为 `() => Promise<void>`、不透传 DOM 事件，自身未检查 `isTrusted`；正式发布仍依赖 DSH 宿主 Peer 与会话权限边界约束（且 P4-01 可视需要评估外层捕获级守卫）。

## P0-S4b

**通过（补齐 P0-S4：原生 overlay 触发条件、私有 `CODEX_HOME` 中文文案、强调色改配及缺失/损坏配置退化全链路实测通过）。** 完整报告见 [S4b-overlay.md](spikes/S4b-overlay.md)，复现脚本 [probe-s4b.mjs](../spikes/p0-s4/probe-s4b.mjs) 与 [native-evidence.ps1](../spikes/p0-s4/native-evidence.ps1)。

- **触发条件**：在非空 `requestMeta`（`session_id` + `turn_id`）下，只读 `get_window_state` 仍不显示 overlay；对自建空白临时记事本执行 **`activate_window`** 后立即出现可见 overlay（阶梯即停，未执行 `type_text` 或点击）。
- **类名与中文实证**：`@oai/sky 0.7.26` 实际窗口类名为 **`CodexComputerUseCursorOverlay`**（非静态字符串猜测的 `codex-computer-use-status-pill`）；Win32 `GetWindowText` 与 UIA 根 `Name` 双重证实显示 `正在使用你的电脑. 按 Esc 取消`。
- **改配与退化**：
  - 改为 `#7c3aed` + `正在使用你的电脑（紫色测试）` 启动新 worker → Win32/UIA 显示新中文文案，光标光晕由蓝变紫。
  - 删除 `config.json` 或写入非法 JSON → helper 不崩溃，均稳定退回默认英文 `Codex is using your computer. Esc to cancel` 并优雅关闭。
- **优雅关闭与清理**：`sky.close()` 同时关闭主 helper、`--system-cursor-manager` 子进程及全部本次 overlay；4 轮后本轮新增 helper / overlay / Notepad / 临时 txt 均为 0（保留并零触碰测试前已存在的用户 ChatGPT Swift helper）。
- **接线结论**：保留私有 `CODEX_HOME`（插件数据目录内）+ 原子写入 `computer-use/config.json`；配置变更通过新 worker 生效（不假设热重读）；computer worker 每次调用须在 `globalThis.nodeRepl.requestMeta` 注入规范化的 `session_id`/`turn_id`；进程诊断按 owned PID 枚举，不硬编码旧类名。

## P0-S7

**通过（按 D14 完成基于 `.research/codex-asar/webview/` 的静态代码/CSS 规格推演）。** 完整开发规格与 37 条 WP-6 自动化断言清单见 [S7-static-spec.md](spikes/S7-static-spec.md)。

- **关闭 02 §7 未核实项**：
  1. **#1（Windows 电脑使用对话流形态）**：全部可达本地 thread-item 路径仅渲染 ActivityRow，截图仅进入展开详情，不存在条件式 `ComputerUseCard` 内嵌预览分支（PiP/侧栏属独立 surface）。
  2. **#3（`BrowserUseCard` 分支）**：主对话流实际经 `260766 → n.e(311901) → jl7S → wyxm` 挂载；`111385` 为 Aeon 视图副本；`222374` 无可达调用点，并非 Statsig 新旧切换。
  3. **#2（overlay 配置派生）**：Electron 默认 accent `#339cff`、ChatGPT 主题 `#3a83f7`，自定义 accent 仅接受小写 `#RRGGBB`；locale/direction/strings 派生与原子 rename 规则已明确。
- **4 项关键细节校正（已同步至 PLAN §5 P2/P3 与冻结契约）**：
  - ActivityRow 扫光为 **600ms 延迟 + 1s `steps(48,end)` / 4s 周期**（仅 BrowserUseCard 标题使用持续 `2s infinite`）。
  - computer 雪碧图（90×2、1.5s/3s）含精确 hold 关键帧序列，非 180 帧匀速。
  - BrowserUseCard 宽 360px、有效预览宽 334px、summary 54×36；光标源图 2×（46×48），**DOM 基准尺寸为 23×24 CSS px**，且当前实现**无独立点击涟漪 DOM**。
  - 提供 15 条 ActivityRow（A-01..A-15）+ 22 条 BrowserUseCard（B-01..B-22）可直接编码的盒模型/RGBA/状态机断言。

## P0-G（P0 评审与契约冻结）

**通过（2026-11-28，lead 审阅）。** P0 全部 12 项（P0-00、P0-01、S1、S2、S3、S4/S4b、S5、S6/S6b/S6c+U1、S7）均有实证通过，无阻断性未决项；已形成并同步全部决策 **D1–D14**；三份接口契约 [ipc.md](contracts/ipc.md)、[livefeed.md](contracts/livefeed.md)、[card-meta.md](contracts/card-meta.md) 正式冻结为 **v1**，准予进入 **P1 · 骨架与运行时迁移**。

---

## P1-11（Client 构建链路与 GUI 空壳加载）

**通过（2026-11-29）。** [build-client.mjs](../scripts/build-client.mjs) 使用 `esbuild 0.25.12` 将 [index.tsx](../client/src/index.tsx) 编译为 [lib/client.js](../lib/client.js)（1188 bytes），产出 DSH `window.__ModuleLoader__.load` 懒注册格式并外部化 `react` / `react/jsx-runtime`。

- 离线测试：[client-build.test.mjs](../test/client-build.test.mjs) **2/2 通过**，`node --check lib/client.js` 与 `npm run check` 均通过。
- Web GUI 实机加载：将插件本地链接安装至 `web` profile（移除旧 `dsh-cxu-p0-probe`）并启动 `dsh --profile web --no-open`，在 Chrome DevTools 隔离上下文打开 `http://127.0.0.1:3080/` 后：
  - 控制台出现 `msgid=1 [info] [cxu] client shell mounted`，零报错；
  - `/api/commands/list` 确认 `/codex-computer-use` 与 `/codex-browser-use` 两条斜杠命令已注册。
- 实机挂载排查：首次挂载捕获 Cordis 严格 Proxy 报错（`cannot get property "baseDir" without inject`），已修复 [src/index.mjs](../src/index.mjs) 改走 `ctx.get(...)` 与安全回退，并在 [host-tools.test.mjs](../test/host-tools.test.mjs) 补齐严格 Cordis Proxy 回归测试。

## P1-G（P1 骨架与运行时迁移验收）

**通过（2026-11-29，lead 审阅与实机验证）。**

- **静态与清单校验**：`npm run check` exit 0（覆盖 `src/`、`bin/`、`scripts/`、`test/` 全量 `.mjs`、`lib/client.js`、`package.json` 零 `dependencies` 与 `files` 边界、`cordis.patch.yml`、`locale/{en,zh}.json`、`icon.svg`）。
- **全量单元测试**：`npm test` **154/154 通过，0 失败，0 跳过**（耗时 9.26 s）：
  - Wave 1 核心/配置/发现/审批/IPC（`P1-01..05`）：40/40（覆盖 `ipc.md §9.1–§9.12` 全清单）
  - WP-2 电脑运行时（`P1-06`）：56/56（覆盖原插件 B 全部 controller / approval / runtime / worker 场景及真实 `fork` 离线集成）
  - WP-3 浏览器运行时（`P1-07`）：34/34（覆盖原插件 A 全部非 Host 入口用例 + `markDeliverable`/`markHandoff` + 2 项本机 `@oai/browser-desktop 0.1.1` 空 backend 真实 Ed25519 直嵌测试；`approvals_reviewer: 'user'` 经原生 `browser-service-core.mjs` `RJ(e)` 核实，按 `ipc.md §3.1` 仅限真实人工决定）
  - Client 构建空壳（`P1-11`）：2/2
  - Wave 3 Host 层（`P1-08..10`）：22/22（含 A/B/C 冲突检测、6 工具/2 命令、生命周期、严格 Cordis Proxy 激活回归）
- **CLI 双只读探针**：`node bin/cli.mjs doctor` exit 0 — Browser 空 backend 探针 `ok:true`（`brokerStats.approvedCount: 1`、`deniedCount: 0`）；Computer 临时私有 `CODEX_HOME` 只读 `status` + `list_windows` `ok:true`（`@oai/sky 0.7.26`、返回 4 窗口，无点击/输入/激活窗口，临时目录零残留）。
- **DSH `web` profile 真实双只读工具调用**：在隔离会话 `session-b150ef2e-b057-4551-976f-345336a76f24` 中调用 `codex_computer_read({"action":"status"})` 与 `codex_browser_status({})` 均成功返回（截图见 [P1-G 双只读工具实测](validation-assets/p1-g-readonly-tools.png)），未访问桌面或连接真实标签页。解码 `session.v4.jsonl.zstd` 审计链确认 `CardMetaV1` 已正确落盘：
  - `seq 23` `tool/call` `codex_computer_read` → `seq 24` `tool/result` `meta.cxu = {"version":1,"surface":"computer","action":"status","status":"completed"}`（`@oai/sky 0.7.26`，`runtime_found: true`）
  - `seq 25` `tool/call` `codex_browser_status` → `seq 26` `tool/result` `meta.cxu = {"version":1,"surface":"browser","action":"status","status":"completed"}`（`@oai/browser-desktop 0.1.1`，`runtimeFound: true`，`readyBrowsers: ["edge"]`）
- **清理**：验证完成后已关闭 Chrome DevTools 测试页、停止受管 web 后台任务并清理 3080 子进程（PID `27932`），零残留进程。

---

## P6-01（视觉回归脚手架与 A-01..A-15 浏览器断言）

**通过（2026-11-30）。** 搭建 [harness.html](../scripts/visual/harness.html)、[fixtures.tsx](../scripts/visual/fixtures.tsx)、[build-harness.mjs](../scripts/visual/build-harness.mjs) 与隔离无头 Chrome + Node 24 原生 `WebSocket` CDP 驱动 [run-activity-assertions.mjs](../scripts/visual/run-activity-assertions.mjs)（`react` / `react-dom` `18.3.1` 仅作 `devDependencies`，保持运行时零 `dependencies`）。

- 在独立临时 `--user-data-dir` 无头 Chrome（1× DPR、`--cxu-chat-size: 16px`、容器 480px）中执行 [S7-static-spec.md](spikes/S7-static-spec.md) §4.2 全部 **A-01..A-15** 断言，**15/15 全部通过**，全矩阵截图见 [P2 视觉矩阵](validation-assets/p2-harness-activity.png)：
  - **A-01**：27 个可见夹具均核验 authored CSS `display: inline-flex`、computed `display: flex`（CSS Flexbox §4 对 `flex-direction: column` 子项的规范 blockification，lead 裁定保持与 Codex 一致的 `flex-col > self-start` 层级）、`align-self: flex-start`、shrink-to-fit 宽 `94–291.78px`（< 480px）、自然高 `24px`、padding/border `0px`、背景透明。
  - **A-02–A-04**：图标—文字实测 `gap: 8px`；图标 `16×16px`（active 为 `alternate`，reduced-motion 与终态为 `static`）；字号 `16px`，亮/暗默认均为 `rgba(143,143,143,0.9)`，真实 hover 后为 `#282828` / `#dcdcdc`；Host 双主题 10 项 `--dsw-alias-*` 映射全匹配且与 Codex 几何一致（`191.67×24px`）。
  - **A-05–A-07**：chevron `14×14px`（收起 `opacity: 0; rotate(0°)`；真实 Tab 焦点 `opacity: 1`；展开 `opacity: 1; rotate(90°); 0.3s`）；hit 与 header 盒差 `0px`、圆角 `8px`、`:focus-visible` 2px inset ring；accessory 真实点击不误触展开；无详情夹具不渲染 hit/chevron。
  - **A-08–A-10**：收起 reveal 高 `0px`、`opacity: 0`、`overflow: hidden`、`inert=true`；真实点击展开 `0 → 27.625 → 268px`（等于详情实测 `268px`）、曲线 `0.3s cubic-bezier(0.19,1,0.22,1)`、终态 `overflow: visible`；详情区 `padding-top: 12px`、`padding-inline-start: 24px`、`gap: 12px`、无默认 steps 竖线。
  - **A-11–A-13**：CadencedShimmer 实测 `441.8ms` 无 mask、`602.0ms` 触发、`793.6ms` 两条 `1s steps(48,end)` 单次动画运行中、`1605.6ms` 结束、`4604.5ms` 二次触发（完整匹配 600ms/1s/4s），隐藏/reduced 属性/CDP reduced 媒体查询动画数均为 `0`；原创自绘 90×2 雪碧图（`2880×64` 2× PNG，9,552 B）16×16 viewport / 1440×32 strip / `1500ms` 换行 / `3000ms` `cxu-computer-hold` 8 关键帧与 `43/40/77` 分段步数全匹配；终态动画数为 `0`。
  - **A-14–A-15**：浏览器端 formatter 退化链、49→48+`…` 截断、非法方向退化全匹配；测试图片仅在 `.cxu-activity-details` 内呈现，不存在任何内嵌电脑预览卡或 18:11 preview。

## P2-G（设计系统、电脑使用活动行与 Overlay 跟随验收）

**通过（2026-11-30，lead 审阅与实机验证）。**

- **静态与全量单元测试**：`npm run build:client`（[lib/client.js](../lib/client.js) 44,924 B）、`npm run build:harness`、`npm run check` exit 0、`npm test` **198/198 通过，0 失败，0 跳过**（新增 44 项测试：文案格式化 24/24、Client 构建与 180 帧雪碧图校验 5/5、Overlay 方向/跟随/串行写入 4 项、零依赖只读 ASAR 解析含 Electron `process.noAsar` 同步恢复与 UI 路由鉴权 10 项、Host 集成 3 项，覆盖率零回退）。
- **本机 Codex 资源只读核实（D2）**：默认关闭时 `GET /cxu/local-asset/v1` 返回 `404` 且零读盘；在 Node `24.14.0` 与安装版 Electron `44.7.0` 只读自检中均成功定位 4 项本机资源（`computer.*.webp` 83,528 B、`OpenAISans-{Regular,Medium,Semibold}.woff2`），未触碰 `~/.codex` 或写入 Codex 目录，未打包任何专有资源。
- **DSH `web` profile 实机渲染与交互验收**（复跑脚本 [run-web-activity.mjs](../scripts/visual/run-web-activity.mjs)）：
  - 隔离会话 `session-5fd81976-8b3c-4a23-a580-006e568fea10`，审计 `seq 21` 调用只读 `codex_computer_read({"action":"status"})` → `seq 22` 返回 `meta.cxu = {"version":1,"surface":"computer","action":"status","status":"completed"}` → `seq 28` 轮次完成；用户桌面未被访问。
  - `tool.call.toolview` 成功渲染 `[data-cxu="activity-row"]`（中文「已检查电脑操控状态」/ 英文 `Checked computer use status`），真实点击展开/收起详情高度 `0 → 554 → 0px`；刷新页面后重新展开宿主两层工具组，活动行、参数与 717 字符状态 JSON 完整重放。实机截图见 [Web 亮色收起态](validation-assets/p2-web-activity-light.png)、[Web 暗色展开态](validation-assets/p2-web-activity-dark.png)。
  - 主题与接口：`body[data-ds-dark-theme]` 切换后 `.cxu-root` 前景/底色由 `#282828 / #ffffff` 切至 `#dcdcdc / #212121`；`GET /cxu/ui-config/v1`（200×2，`appearance: "codex"`, `useLocalCodexAssets: false`）与 `POST /cxu/ui-state/v1`（200×4，覆盖 `zh-CN/en × light/dark`）全部正常，控制台 0 报错。
  - 宿主折叠组诊断记录：宿主未展开外层工具组时，`DIV.BE0jCW_body` 为 `height: 0; overflow: auto`，会裁切内部仍保持 `190×24px` 布局尺寸的 `.cxu-activity-hit`；展开宿主「已完成」与「已调用工具」后该容器高 164px、点击命中栈顶 `BUTTON.cxu-activity-hit`（可复跑 `node scripts/visual/run-web-activity.mjs --group-geometry`）。
- **清理与边界**：临时静态服务、Web Host（端口 `3080` 监听数为 0）与隔离 Chrome 进程/临时 profile 均已清空，未干扰本机既有外部 Chrome 进程（PID `20952`）。本次完成开发期自动化几何/颜色/动效与 Web 实机验收；Desktop 3 档 DPI 与原生顶栏最终观感验收按 D8/D14 由用户后续执行。

## P3-G

### 独立 Chrome 视觉回归（2026-11-30）

- `npm run build:harness` 通过；`node scripts/visual/run-browser-assertions.mjs --summary`：**B-01..B-22 22/22、S7 §4.4 6/6**；`node scripts/visual/run-activity-assertions.mjs --summary`：**A-01..A-15 15/15**，P2 零回归。以独立无头 Chrome / CDP / 1× DPR 测量真实组件；主矩阵覆盖 `light/dark × zh-CN/en × full/reduced` 各自的 active 和 completed，另外运行动态探针及真实 CDP 点击。截图：[P3 BrowserUseCard 矩阵](validation-assets/p3-harness-browser.png)。
- 几何与颜色：默认 18:11 预览 `334×204.11`；解码 `320×180` 后为 `334×187.875`，外卡 `360×263.875`；窄 `320px` 父盒无溢出且预览仍为 18:11。短文本 summary 在 `480px` 和 `320px` 父盒均实测 `131.297px`，不是用 CSS `width:100%` 推测。半透颜色按 computed `rgb/rgba/color(srgb)` 解析后逐通道核对。B-22 经 lead 对 Codex 原实现复核：保留的是**外卡** 16px/elevated variant（默认 10px/50% alpha），两种缩略图均为 `54×36` / radius 10px。
- 时序与可访问性：对真实 CSS Animation 暂停并设置时间点，验证 `.3s/.15s` 淡入、解码等待、失败时旧帧保留和无旧帧错误提示；光标固定步长采样 `.499/.5/196/196.001px` 分支并监听实际冒泡的 `browser-use-cursor-arrived`（1 次）。loading/empty、handoff 无目标、帧保留与 `keepPreviewFrame` 正交、电脑/浏览器 shimmer 分离、电脑附件只在详情、summary 父盒收缩六个反例全部通过。

### 隔离 Web 实机验收（2026-11-30）

`node scripts/visual/run-web-browser.mjs` **退出码 0**。DSH `0.2.2-rc.5` 独立 `web` Host 使用 `--host 127.0.0.1 --port 0 --no-open`（本次端口 `52930`），通过已配置的本地链接加载当前仓库 Client 构建（87,234 B，SHA-256 `b0f7c1e1bc28b51455fef622b40b6cb659bf39de8b3d8b42624c0b42cf190068`）。临时 `--patch` 仅将浏览器 backend 设空、授权等待缩至 8 秒。Browser Access 由该 Web 测试会话已有的完全权限 / `never` 策略自动授予，调用参数 `confirm: false`，实测没有点击任何授权卡。无头 Chrome 使用独立用户数据目录，启动 token 仅用于内存中的本机浏览器认证。

| 步骤 | 实测证据 |
|---|---|
| LiveFeed 鉴权 | `/cxu/livefeed/v1` 匿名 `401`，鉴权请求合法未知 ID `200`、`Cache-Control: no-store`、`{"version":1,"state":"absent","events":[]}`，鉴权请求非法参数 `400`。 |
| 状态活动行 | 会话 `session-138135b0-67ac-4ad4-aa6d-0b41e6f9725c`，`codex_browser_status({})` seq `21 → 22`；`tool.call.toolview` 收起态「已检查浏览器状态」`174×24px`，浏览器 SVG `16×16px`，见 [状态行](validation-assets/p3-web-browser-status.png)。 |
| LiveFeed 实时更新 | 同一 `codex_browser_js` 调用在纯 REPL 中用 `nodeRepl.emitImage` 发射两张 `64×36` 合成 PNG。Host long-poll 的 active 帧 seq `2 → 3` 间隔 `2608ms`，卡片在 `turnEnded=false` 时分别实测像素蓝 `[40,100,200,255]`、绿 `[36,160,101,255]`。见 [第一帧](validation-assets/p3-web-browser-live.png)、[第二帧](validation-assets/p3-web-browser-live-next.png)。 |
| 运行中打开和关闭侧栏 | 点击 active header 打开 `cxu-browser-preview`，渲染在 `sidebar.right.pane.tab`；侧栏保留绿色实时预览。卡片 `panelOpen=true`，占位「已在侧栏中打开浏览器」可见，底层 `aria-hidden=true`，header 改为不可触发的 `div`。关闭按钮收到可信 CDP 点击，`panelOpen` 回到 `false`。见 [运行中侧栏](validation-assets/p3-web-browser-panel-live.png)。 |
| 终态及结果落盘 | `codex_browser_js` seq `36 → 37`，持久 `tool/result.data.meta.cxu` 为 `{version:1,surface:'browser',action:'js',status:'completed',frameRef:…}`，两张附件均已保存。`frameRef` 指向绿色 `codex-browser-shot-2.png`（518 B，`64×36`，SHA-256 `cfb6b7a0ba89828895e392fe5f23bb90eeb4223e7c00847ceb2dda2dcfc16aec`）。卡片自动收缩为 `54×36px`、`object-fit: cover`，显示最新绿帧。见 [中文亮色终态](validation-assets/p3-web-browser-summary.png)。 |
| 刷新与历史侧栏 | 页面刷新并切换为暗色英文，`Used the browser` 保持 `54×36px`，重放图片字节的 SHA-256 与持久 `frameRef.attachmentId` 完全一致。点击缩略图打开 `Browser preview`，侧栏显示同一绿帧和 `Completed`，卡片 `panelOpen=true` 且移除主动打开的按钮；关闭后复位。共观测 14 次 LiveFeed 请求，刷新后 0 次，控制台报错 0 条。见 [英文暗色重放](validation-assets/p3-web-browser-replay.png)、[历史侧栏](validation-assets/p3-web-browser-sidebar.png)。 |
| 进程清理 | `finally` 关闭 Chrome 和临时 Web 树，端口 `52930` 关闭，测试进程扫描 `dshRemainder=[]`、`chromeRemainder=[]`，Chrome 临时用户数据目录与临时补丁均已移除。 |

首次实机发现两帧结果会从实时绿帧跳回首张蓝帧。复现条件为同一 `codex_browser_js` 调用按序发射两张合法 PNG，等待工具完成。定位为 [Host 附件引用选择](../src/host/screenshots.mjs:34) 从首张选取，及 [Client 无元数据时的附件回退](../client/src/browser/BrowserToolView.tsx:51) 同样优先首张。lead 派对应写域修为选择最后一张合法附件，上述最终结果已覆盖绿帧落盘、重放与右侧栏。Desktop 观感、真实扩展多步操作与人工接管留至 U4。

## P4-G

### 构建与测试（2026-11-30）

依次运行 `npm run build:client`、`npm run check`、`npm test`，退出码均为 0。全量 **300/300 通过，0 失败，0 跳过**。[Client 产物](../lib/client.js) 大小 131,744 B，SHA-256 `a33c0d6c5b4c1ee2a532da1feca95e7145269734f5bd13578a40579ec8dd1bd5`。回归测试覆盖权限服务晚挂载、显式禁用、持久写入与撤销，以及 config 刷新遇到 404/网络抖动时的 3 次重试和本机资源双向切换。首轮实机发现已安装 DSH 的 `locale.subscribe` 依赖服务接收者，修正绑定后两个设置页均正常挂载。 [权限存储测试](../test/permission-store.test.mjs) · [Client 构建测试](../test/client-build.test.mjs)

### 隔离 Web 实机验收（2026-11-30）

Windows 安装版 DSH `0.2.2-rc.5` 通过 `dsh --profile web --patch <临时启动标记> --host 127.0.0.1 --port 0 --no-open` 启动。临时 `DSH_HOME` 使用本仓库的插件链接，独立无头 Chrome 使用全新资料目录和随机 CDP 端口。本地验收命令 `node .tmp/p4-web.mjs`（脚本位于忽略目录）使用本地 Messages 响应夹具，精确发出一次指定的电脑工具调用与两次浏览器 `setup` 调用。两种授权策略分别为默认完全权限 `danger-full-access` + `never`，以及隔离专用的 `P4 QA Ask`（`danger-full-access` + `ask`）。启动 token 仅在本次本机认证中使用。

| 验收项 | 实测证据 |
|---|---|
| 电脑设置 | 左侧 `cxu-computer` 与 `cxu-browser` 同时显示，各带独立 SVG 图标。`GET /cxu/settings/computer/v1` 匿名 `401`，认证 `200`，`grants.persistentAvailable=true`、`configWritable=true`。Win32 探针 `sessionLocked=false`、`captureAvailable=true`、`elevated=false`，`@oai/sky 0.7.26` 已找到，`codex.exe` 就绪。亮色中文与暗色英文均完整渲染 Esc、已授权应用、外观、overlay 和本机资源控件。点击外观 `Codex → Host → Codex`，两次显示「设置已保存」，`GET /cxu/ui-config/v1` 依次返回 `host`、`codex`。 [中文亮色](validation-assets/p4-settings-computer-light.png) · [英文暗色](validation-assets/p4-settings-computer-dark.png) |
| 浏览器设置 | backend 选择器、Edge/Chrome 扩展诊断、站点授权和外部浏览器访问区块完整显示。Edge 就绪并检测到一个已启用扩展，Chrome 已安装且当前未检测到扩展，双方原生消息宿主登记有效。三个常规设置画面横向溢出 0、裸露翻译键 0。取证时临时加高弹窗以容纳完整纵向内容。 [浏览器设置](validation-assets/p4-settings-browser-light.png) |
| 强确认 | `codex_computer_action({ action: "activate_window", confirm: true, reason: … })` 在 `never` 下挂载 `.cxu-approval-guard[data-cxu-approval-kind="confirm"]` 内的原生 `data-approval-key` 卡片，决策按钮为「拒绝」「确认执行」。风险浮层含两段文案。合成 `button.click()` 记录 `isTrusted=false`，同一张卡仍可用。可信 CDP 点击「拒绝」后卡片撤下，审计记录错误「用户未批准本次操作」。Host 工具直接执行单测断言返回错误码 `USER_DENIED`，DSH `0.2.2-rc.5` 的会话日志为普通 `Error` 保留错误文案。电脑 worker 未启动，未执行物理桌面操作。 [强确认与风险](validation-assets/p4-approval-confirm-risk.png) · [Host 错误码断言](../test/host-tools.test.mjs:394) |
| 浏览器持久授权 | 在设置中把 backend 改为空字符串并通过 GET 核实，随后在 `ask` 策略下调用 `codex_browser_setup`。原生卡显示 `External Browser`、已解码自绘 SVG（`complete=true`、`naturalWidth=150`）、风险浮层与「拒绝 / 允许本次会话 / 始终允许」。可信 CDP 点击「始终允许」后只完成空 backend 初始化。设置显示「已始终允许」且「撤销」可用，发现对应的 `storageDomain` 文件，全页刷新后同一授予时间和状态仍在。 [原生授权卡](validation-assets/p4-approval-native-always.png) · [已持久授权](validation-assets/p4-settings-browser-granted.png) |
| 即时撤销与恢复 | 可信 CDP 点击「撤销」，页面随即显示「未设为始终允许」，`activeSessions=0`、`workerActiveSessions=0`（授权后为 1），撤销代际 `0 → 1`。下一次 `codex_browser_setup` 重新挂载审批卡并由可信点击拒绝。两份设置 GET 核实 `appearance=codex`、`availableBackends=chrome`、无授权和活跃 worker。 |

最终一轮退出码 0，隔离会话 `session-6ba87a6d-3f82-48a2-a90f-bd71e5be94e3` 的审计：`never` seq 2，电脑工具 seq `19 → 22`；`ask` seq 31，首次浏览器 setup seq `44 → 45`（`initialized=true`、`available_backends=""`、`browsers=[]`、`live_browser_verified=false`）；撤销后 setup seq `59 → 60`（用户拒绝，未签发 Browser Access 令牌）。待确认时在宿主设置中实时切换 `中文 → English → 中文`，同一 `data-approval-key` 保留，风险标题同步切为 `One-time action confirmation` 再切回。电脑 worker 在拒绝前后均未运行，也未创建 `computer-home-*` 目录。授权落盘文件中的 `grantedAt` 与刷新前后 GET 一致。另见 [浏览器审批风险浮层](validation-assets/p4-approval-browser-risk.png)。

浏览器控制台报错 0，隔离页面实测的 Client CXU 请求均返回 `200`，匿名探针由独立客户端验证。临时 Web `60492`、模型夹具 `51603` 端口均关闭，进程扫描残留为 `[]`，临时 Profile 与 Chrome 用户数据目录均已清理。未接管真实 Edge/Chrome 标签页，也未触碰 Desktop profile 或物理桌面。

---

## P6-02（自回归像素对比与文字区域 Mask）

**通过（2026-11-30，D14 自回归快照方案）。** 采用零外部依赖的纯 Node 24 PNG 编解码（RGB/RGBA + 全部 5 种行滤波 + CRC32 校验）与标准 YIQ 感知色差算法（[pixelmatch.mjs](../scripts/visual/pixelmatch.mjs)），配合自动化 DOM `TreeWalker(SHOW_TEXT)` + `Range.getClientRects()` 文字区域掩码（2 px 抗锯齿容差）和独立无头 Chrome CDP 驱动（[run-visual-snapshots.mjs](../scripts/visual/run-visual-snapshots.mjs)），从仓库自绘视觉脚手架生成四张确定性自回归基线（存放于 [baselines/manifest.json](../test/visual/baselines/manifest.json)，不进入插件打包清单 `package.json#files`，绝不含任何 OpenAI 专有资源；同时支持 `--baseline-dir <dir>` 与本地 `golden/` 对比）。

| 基线 | 尺寸（DPR 1） | 文字屏蔽矩形 | 屏蔽像素 | 校验差异像素 |
|---|---:|---:|---:|---:|
| [activity-light.png](../test/visual/baselines/activity-light.png) | 512 × 1200 | 50 | 94,129 | 0 |
| [activity-dark.png](../test/visual/baselines/activity-dark.png) | 512 × 1200 | 45 | 86,771 | 0 |
| [browser-light.png](../test/visual/baselines/browser-light.png) | 1008 × 836 | 29 | 40,602 | 0 |
| [browser-dark.png](../test/visual/baselines/browser-dark.png) | 1008 × 836 | 29 | 40,527 | 0 |

- **文字屏蔽与变异敏感度实测**：替换 `browser-light` 面板内可见文本标签在未加 mask 时产生 **52** 个差异像素，启用基线+实时联合文字 mask 后降至 **0**（[文字屏蔽预览](validation-assets/p6-pixelmatch-mask-preview.png)）；修改非文字区域预览背景色在启用文字 mask 下准确检出 **67,692** 个差异像素（占参与比较像素 8.44%，[变异差异图](validation-assets/p6-pixelmatch-mutation-diff.png)）。
- **离线单测与外部目录容错**：[visual-pixelmatch.test.mjs](../test/visual-pixelmatch.test.mjs) **8/8 通过**；`--baseline-dir` 对缺失目录、无同名 PNG 与 4/4 同名匹配三种路径均验证通过；无头 Chrome 临时目录与残留进程为 `0`。

## P6-03（zh/en × 亮/暗 × 3 档 DPI 实机校验）

**通过（2026-11-30，开发期 Harness + 隔离 `dsh --profile web` 全矩阵自动化校验；Desktop Electron 原生顶栏与物理缩放观感按 D7/D8/D14 归属 U4）。**

- **三档原生 DPI Harness 矩阵（[run-dpi-matrix.mjs](../scripts/visual/run-dpi-matrix.mjs)）**：分别以 `--force-device-scale-factor=1 / 1.25 / 1.5` 启动隔离无头 Chrome，验证 `window.devicePixelRatio` 与 PNG 文件头物理尺寸严格匹配（`2120×960` / `2650×1200` / `3180×1440`）。实测暴露 [browser-assertions.ts](../scripts/visual/browser-assertions.ts) 中 `B-01`/`B-04`/`B-21` 将 computed `1px` 边框写死，而在原生 125%/150% 缩放下 Chromium 会将其物理量化为 `0.8px` / `0.666667px`（与 `B-09` 的 `0.5px` 同理）；同步修正为「CSSOM 校验 authored `1px` + computed 严格匹配 `max(1, floor(dpr)) / dpr`（±0.01 px）」。修正并重建 harness 后三档全绿：

| 缩放 | `devicePixelRatio` | Harness PNG | A-01..15 | B-01..22 | S7 §4.4 | Handoff CTA | 水平溢出 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 100% | 1 | 2120 × 960 | 15/15 | 22/22 | 6/6 | 4/4（1 px） | 0 |
| 125% | 1.25 | 2650 × 1200 | 15/15 | 22/22 | 6/6 | 4/4（0.8 px） | 0 |
| 150% | 1.5 | 3180 × 1440 | 15/15 | 22/22 | 6/6 | 4/4（0.666667 px） | 0 |

- **隔离 `dsh --profile web` 12 组合实机矩阵（[run-web-dpi.mjs](../scripts/visual/run-web-dpi.mjs)）**：在修复 P6-04 全部缺陷后的最终代码上完成复测（会话 `session-fdfb5009-7055-4058-acb9-0d69c11c6d9b`，隔离端口 `50933` + 本地夹具 `50515`，空 `availableBackends: ""`）。实测 `codex_computer_read(status)`（seq `19→22`，收起高 0 / 展开与刷新重放 554 px）、`codex_browser_status`（seq `36→37`）、`codex_browser_js`（seq `51→52`，`640×360` 合成帧实时转持久附件 `sha256:889add82…`，刷新与侧栏一致）及 `codex_computer_action(activate_window, confirm:true)`（seq `66→67`，可信 CDP 点击「拒绝」，`desktopWorkerRunning=false`、`desktopWorkerHomes=0`）并依次打开电脑/浏览器双设置页。全量 **12/12** 组合（`zh-CN/en × light/dark × 100%/125%/150%`）横向溢出 `0`、裸露翻译键 `0`、控制台/页面错误 `0`，PNG IHDR 物理尺寸精确对应 `1380×1040` / `1725×1300` / `2070×1560`。退出后端口关闭、`processTree=[]`、临时 `DSH_HOME` 与 Chrome profile 零残留。
- 代表性证据截图：[100% 亮色中文](validation-assets/p6-dpi-100-light-zh.png) · [125% 暗色英文](validation-assets/p6-dpi-125-dark-en.png) · [125% 亮色中文电脑设置](validation-assets/p6-dpi-125-settings-light-zh.png) · [150% 亮色英文](validation-assets/p6-dpi-150-light-en.png) · [150% 暗色中文](validation-assets/p6-dpi-150-dark-zh.png) · [150% 活动行展开](validation-assets/p6-dpi-150-activity-dark-zh.png) · [150% 原生审批](validation-assets/p6-dpi-150-approval-dark-en.png) · [150% 浏览器设置](validation-assets/p6-dpi-150-settings-browser-dark-en.png)。

## P6-04（生命周期清理回归与缺陷收口）

**通过（2026-11-30）。** 新增实进程生命周期回归套件 [p6-lifecycle-regression.test.mjs](../test/p6-lifecycle-regression.test.mjs)（16 项实进程用例 + 两个隔离 worker 夹具），覆盖 **取消（派发前 / 执行中 / 审批等待期）、超时（执行超时含卡死强杀 / 派发后审批超时）、`turn/end` 与 `agent/status idle`、会话切换与会话销毁（Computer 单主切换、overlay 指纹切换、Browser 多会话隔离销毁）、插件 `ctx.effect` 停用卸载** 以及 **本机 `@oai/sky 0.7.26` + `@oai/browser-desktop 0.1.1` 真实只读运行时清理烟雾验证**（仅 `status`/`list_windows` 与空 backend `setup`，零物理桌面输入，零触碰 `~/.codex`）。

- **本轮实进程回归定位并根治 5 项生产清理缺陷**：
  1. **`codex_browser_stop` 卸载守卫缺漏**（[tools.browser.mjs](../src/host/tools.browser.mjs#L196-L198)）：补齐与其他 5 个工具一致的 `AbortSignal.any([exec?.signal, lifecycle.disposal.signal]).throwIfAborted()`。
  2. **会话销毁缺少会话级 `AbortSignal`**（[lifecycle.mjs](../src/host/lifecycle.mjs#L97-L116)、[tools.browser.mjs](../src/host/tools.browser.mjs#L57-L69)、[tools.computer.mjs](../src/host/tools.computer.mjs#L126-L167)、[elicitation.mjs](../src/browser/elicitation.mjs#L134)、[app-consent.mjs](../src/computer/app-consent.mjs#L66)）：`disposeSession` 先中止并移除会话控制器，阻断挂起审批的晚到答复写回授权或复活新 worker，并保持在途会话销毁错误码为 `WORKER_STOPPED`、插件卸载为 `CALL_ABORTED`。
  3. **两池 `endedTurns` / `nativeLocks` 长驻残留**（[pools.mjs](../src/shared/pools.mjs#L241-L243)、[pools.mjs](../src/shared/pools.mjs#L374-L378)）：新增 `forgetSession(sessionId)` 并在 `disposeSession` 停池后回收。
  4. **Browser `turn-ended` 钩子挂起导致 `adapter.dispose()` 泄漏临时目录**（[node-repl-adapter.mjs](../src/browser/node-repl-adapter.mjs#L565-L586)）：在 `dispose()` 对进行中/新建钩子加有界等待（200 ms / 1500 ms，远低于 4500 ms worker 强退时限），确保 `finally` 必先关闭 socket 与删除 `tmpDir` 再退出，同时严格遵守冻结契约 `ipc.md §9.9`。
  5. **私有 `CODEX_HOME` 下原生 `codex.exe` 异步派生孤儿 `git.exe` / `git-remote-https.exe` 导致 Windows `EBUSY`**（[overlay-config.mjs](../src/computer/overlay-config.mjs#L68-L102)、[sky-loader.mjs](../src/computer/sky-loader.mjs#L23-L26)）：A/B 实证 `codex.exe 0.171.0-alpha.13.2` 在全新空私有 `CODEX_HOME` 下后台拉起 `git ls-remote https://github.com/openai/plugins.git` 且 `sky.close()` 后继续存活锁住目录；在加载 Sky 前经安全校验原子写入最小 `[features]\nplugins = false\n` 到插件私有 `config.toml`（不覆盖已有普通文件、拒绝链接、绝不触碰 `~/.codex`）。修复后 3 轮连续原生回归与 `doctor` 均 0 Git trace、0 孤儿后代、私有目录立即 `rm` 成功。
- **最终全量验收**：`npm run build:client && npm run build:harness && npm run check` exit 0；`npm test` **336/336 通过，0 失败，0 跳过**（耗时 28.70 s）；`node scripts/visual/run-visual-snapshots.mjs` **4/4 匹配**；`node scripts/visual/run-dpi-matrix.mjs` 三档全绿；`node scripts/visual/run-web-dpi.mjs` **12/12 全绿**；`node bin/cli.mjs doctor` 双只读探针通过且临时目录零残留；结束时系统存活 `git.exe`/`git-remote-https.exe` 与临时 Chrome profile 均为 `0`。

---

## P7（文档、迁移指南、打包清单与 `dsh plugin add` 重启验证）

**通过（2026-11-30）。** 完成 v1.0 发布文档、详情页单图、第三方声明、旧插件迁移指南与真实 `.tgz` 打包安装重启闭环验证：

- **文档与发布元数据（P7-01 / P7-02 / P7-03）**：
  - 交付 [README.md](../README.md)、[LICENSE](../LICENSE)、[docs/DETAIL.md](DETAIL.md) / [docs/DETAIL.zh.md](DETAIL.zh.md)（严格单行 `preview.svg` 引用）、自绘无文字 640×300 [docs/preview.svg](preview.svg)、自绘 36×36 [icon.svg](../icon.svg)、[docs/third-party-notices.md](third-party-notices.md) 与 A/B 旧插件迁移指南 [docs/MIGRATION.md](MIGRATION.md)（含全部 11 项旧顶层键 → 新命名空间对照与共存说明）。
  - 更新 [locale/zh.json](../locale/zh.json) 与 [locale/en.json](../locale/en.json) 的 `meta.description` 与 `meta.detail`，更新 [package.json](../package.json) `files` 显式白名单并扩展 [scripts/check.mjs](../scripts/check.mjs) 校验全部发布文档与 SVG 安全边界。
- **tgz 打包清单校验（P7-04）**：
  - 执行 `npm run build:client && npm run check && npm pack --pack-destination .tmp` 产出 `dsh-codex-computer-use-unified-0.1.0.tgz`（压缩 **168.3 kB** / 解包 **530.5 kB**，共 **53** 个文件，SHA-1 `4ebec0a1f75786f36fb55179eded74793e2b26cd`）。
  - `tar -tzf` 逐项核实：包含 `package/lib/client.js`（131.7 kB）、`package/src/**`、`package/bin/cli.mjs`、`package/assets/{browser-cursor,computer-sprite}.png`、`package/icon.svg`、`package/locale/{en,zh}.json`、`package/cordis.patch.yml`、`package/README.md`、`package/LICENSE` 及 `package/docs/{DETAIL.md,DETAIL.zh.md,preview.svg,third-party-notices.md,MIGRATION.md}`；**不含** `.research/`、`golden/`、`docs/research/`、`docs/validation-assets/`、`test/`、`scripts/` 或 `client/src/`。
- **隔离 `dsh plugin add <tgz>`、详情页渲染与重启后验证（P7-04）**：
  - 在全新隔离临时 `DSH_HOME` 中执行 `dsh plugin --profile web add <tgz> --ignore-scripts`，核实 `node_modules/dsh-codex-computer-use-unified` 为真实解包目录（`isSymbolicLink=false`，`lib/client.js = 131,744 bytes`）且 `dsh plugin --profile web list` 列出本包。
  - **首次启动（端口 `64899`）**：`/cxu/ui-config/v1`、`/cxu/settings/computer/v1`、`/cxu/settings/browser/v1` 均匿名 `401` / 认证 `200`，控制台报错 `0`。在隔离无头 Chrome 中分别以 **中文亮色** 与 **English 暗色** 打开「插件 → Codex 电脑与浏览器操控 / Codex computer & browser use」详情页，核实标题、社区免责声明、双 `icon.svg`（bundle 与组件行）及 `preview.svg`（`640×300`，中文走 `docs/DETAIL.zh.md`、英文走 `docs/DETAIL.md`）全部解码成功，无 Retry/元数据告警，常规视口与 `390 px` 窄视口均 `docOverflow=0`（[中文亮色详情页](validation-assets/p7-tgz-detail-zh-light.png) · [英文暗色详情页](validation-assets/p7-tgz-detail-en-dark.png)）。
  - **完整重启（停止 `64899` 并确认端口关闭 → 二次启动 `64172`）**：重启后插件持久化加载正常，三组 `/cxu/*` 端点 `401/200`，控制台报错 `0`；在隔离对话中真实执行只读 `codex_computer_read(status)` 与 `codex_browser_status({})`，两条 `ActivityRow` 均正确渲染为 `completed`。
  - **清理**：两轮 Web 端口与夹具端口均关闭，`processTree=[]`，临时 `DSH_HOME` 与 Chrome profile 均已清空。

### v1.0 里程碑验收总览（定稿）

| 阶段 | 状态 | 核心证据 |
|---|---|---|
| **P0 · 技术验证与契约冻结** | ✅ 通过 | S1–S7 全通，D1–D14 定案，[ipc.md](contracts/ipc.md) / [livefeed.md](contracts/livefeed.md) / [card-meta.md](contracts/card-meta.md) 冻结 |
| **P1 · 骨架与双运行时迁移** | ✅ 通过 | 6 工具 + 2 命令 + 冲突 fail-closed + `doctor` + Client 构建，154/154 单测 |
| **P2 · 设计系统与活动行** | ✅ 通过 | 双外观/亮暗 Token、四原语、自绘雪碧图、只读 ASAR 桥、ActivityRow，A-01..15 全绿 |
| **P3 · 浏览器卡片与 LiveFeed** | ✅ 通过 | 动作截帧、鉴权 long-poll、弹簧光标、Handoff/Summary、侧栏预览，B-01..22 + §4.4 全绿 |
| **P4 · 授权与设置** | ✅ 通过 | 复用原生 `conversation.approval.card`、profile 持久授权与即时撤销、Win32 探针、双设置页，300/300 单测 |
| **P6 · 视觉回归与 QA** | ✅ 通过 | 零依赖 pixelmatch + 文字 mask（4/4）、3 档 DPI（12/12 Web + 三档 Harness）、16 项实进程生命周期回归（根治 5 项缺陷），336/336 单测 |
| **P7 · 文档与发布** | ✅ 通过 | README / DETAIL / preview.svg / icon.svg / third-party-notices / MIGRATION、53 文件 168.4 kB tgz、`dsh plugin add` 详情页与重启实测全绿 |
| **U4 · Desktop 实机终验** | ⏳ 待用户验收 | 在 `desktop` profile 下由用户目视核对 3 档物理 DPI、原生蓝色顶栏与真实外部浏览器扩展多步任务/人工接管 |

## P7-hotfix（Desktop 启动期 `conflicts.mjs` 阻塞修复与重打包验证）

**通过（2026-11-30）。** 定位并根治了用户首次在 `desktop` profile 安装 `.tgz` 重启 DSH 后「仅见托盘图标、主窗口迟迟不出现」的问题：

- **根因**：[src/index.mjs](../src/index.mjs#L105-L119) 在 `tools/change` 事件中高频调用 [src/host/conflicts.mjs](../src/host/conflicts.mjs#L71-L91) 的 `detectConflicts(ctx)`（DSH 启动期空白 profile 即触发 100+ 次，真实多插件 + MCP profile 数百次），而原 `inspectBundles()` 对 `ctx.get('pluginManager')` 盲目调用异步方法 `listPlugins()`，每次都会同步读取并 YAML 解析全量 bundle 与 profile `cordis.patch.yml` 并触发 `readPluginInventory()`，却又丢弃返回值 Promise，导致 `dsh-desktop-host` 主线程阻塞，Electron 主窗口在等待 `ready` / `authenticateWebHost` / `readWelcomeState` 期间始终无法 `window.show()`。
- **修复**：彻底移除 `pluginManager` 访问与 `listPlugins`/`getPlugins`/`list` 调用；改为纯内存 O(n) 读取 `ctx.loader.entries()` 的原始 `entry.options`（不触碰带 `eval` 的 `entry.disabled` getter），并在 `tools/change` 中增加 `lifecycle.disposal.signal.aborted` 守卫与每侧告警去重。
- **回归与重打包**：
  - `npm run check` exit 0、`npm test` **339/339 通过**（新增 3 项防回归单测覆盖 `pluginManager` 零访问、`ctx.loader.entries()` 原始 `options` 检查与卸载后短路）。
  - `npm pack --pack-destination .tmp` 重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（53 文件，168.4 kB），`tar -tzf` 核实含 `package/lib/client.js` 且零禁入文件。
- **隔离 `dsh-desktop-host` A/B 启动实测（`DSH_CLIENT_VERSION=0.2.2-rc.5`）**：
  - 空白 `desktop` profile 3 轮交替实测：未安装基线均值 **2,080 ms**（`2005 / 2040 / 2195 ms`） vs 安装新 `.tgz` 均值 **2,101 ms**（`2137 / 2104 / 2062 ms`，修复前为 **10,569 ms**），每轮 `authenticateWebHost` `303`、`/cxu/ui-config/v1` `200`、`shutdown-complete` exit `0` 且 stderr 为空。
  - 克隆用户真实 `desktop` profile（654 行 `cordis.patch.yml` + 4 个 MCP 服务 + 第三方插件，隔离 `DSH_HOME`）：`ready` 耗时从修复前的 **21,344 ms** 降至 **8,475 ms**（与无本插件基线 **7,990 ms** 持平），`authenticateWebHost=303`、`/cxu/ui-config/v1=200`、关闭耗时 **316 ms**（`shutdown-complete` exit `0`），零残留。

---

## P9（Agent Loop 与原生 Codex CUA 深度对齐 + P8 实机缺陷合并收口）

**通过（2026-12-01）。** 完成 D17–D21 定案、Wave 1（`P9-S1` / `P9-01` / `P9-03` / `P8-03`）与 Wave 2（`P9-02` 合并 `P8-01/02/04` + `P9-04` + `WP-7`）全量自动化与只读原生回归验收：

- **P9-S1 Spike（[P9-S1-cua-computer.md](spikes/P9-S1-cua-computer.md)）**：实测 computer-only `@oai/cua/tinyskyAlt` + `@oai/sky/service`（私有 `CODEX_HOME` + `plugins=false`，0 浏览器逻辑，0 桌面动作，0 新增残留），定案 D21（方案 A + Host 受控 facade + 加固 VM/JSON 桥 + Window2/Window3 动态能力协商 + worker 正常退出清理）。
- **P9-01 渐进式 Skill**：[src/host/skills.mjs](../src/host/skills.mjs) 通过 `ctx.plugin({ name, inject: ['skills'], apply })` + `ctx.inject` 回退注册 7 份 100% 原创 `skills/**` 文档（附 POSIX `resourceBase`），配合 `createSkillActivationGate`（`when` 动态解锁 + 无 `skills`/`skill` 自动降级）；`host-skills.test.mjs` **12/12 通过**。
- **P9-03 审批边界与安全管线（D20）**：[src/shared/security-policy.mjs](../src/shared/security-policy.mjs)（17 条可审计敏感应用规则、进程/显示名与精确系统标题分离防误杀、严格同步 `createToolGuard`），移除 `app-consent.mjs` / `elicitation.mjs` 中 `danger-full-access + approval=never` 免审；5 组测试 **31/31 通过**。
- **P8-03 对话流 ActivityRow 修复与流式 `title`**：可读应用名解析、`failed` 独立中英文案与亮暗/双外观样式、电脑多图层主窗口 `frameRef`、`block.args.text('title')` 三阶段流式标题及 9 个 `priority:-1` toolview 注册；定向 **53/53**，3 档 DPI（`100%` / `125%` / `150%`）无头 Chrome 矩阵全绿（每档 **A 16/16 + B 22/22 + S7 §4.4 7/7 + 4/4 handoff**，0 溢出，`cleanup.processTree=[]`）。
- **P9-02 共享加固 REPL 与 Toolset 对齐（合并 P8-01/02/04）**：[src/shared/repl-eval.mjs](../src/shared/repl-eval.mjs)（`codeGeneration: { strings: false, wasm: false }`、拒绝动态 `import()`、JSON 桥防构造器逃逸）、[src/shared/node-repl-host.mjs](../src/shared/node-repl-host.mjs)、[src/computer/computer-cua.mjs](../src/computer/computer-cua.mjs)（受控 `cua.getState`/`getApp`/`launchApp`/`activateWindow` + Window2/Window3 能力协商 + 语义化 `pluginsDisabled` 校验兼容原生 `notify` 重写）、主工具 `codex_computer_js`/`_status`/`_stop` + `computer.legacyTools` 旧工具（含 `text_mode: 'focus'`、`query`、`set_value` 预检 `NOT_EXECUTED`、脱敏 `details.cause` 与去重 `formatErrorWithHint`）。全部 9 个工具的输入/输出 JSON Schema 通过已安装 DSH `0.2.2-rc.5` 真实 `assertSupportedJsonSchema` / `validateJsonSchemaValue` 与 PTC `renderToolsSdk` 校验。
- **P9-04 暖连接保活与零残留生命周期**：[src/shared/pools.mjs](../src/shared/pools.mjs) / [src/computer/worker.mjs](../src/computer/worker.mjs) / [src/host/lifecycle.mjs](../src/host/lifecycle.mjs) 支持 `computer.warmHelper`（默认 `false`：冷模式 `turn/end` 后经 worker 退出回收 helper；暖模式同 owner 跨轮复用并通过 `warmIdleMs`/跨会话/指纹变更/取消/超时/停止/卸载立即退出），同步补齐 [src/shared/ipc.mjs](../src/shared/ipc.mjs) `js`/`paste`/`warmHelper` 校验与 [docs/contracts/ipc.md](contracts/ipc.md)。实测冷/暖两路径原生只读 `codex_computer_js`（`await cua.getState()`）PID+创建时间基线差分 **0 新增残留**。
- **总回归与 `.tgz` 打包验收**：
  - `npm run build:client && npm run build:harness && npm run check` exit `0`。
  - `npm test`：**399/399 通过，0 失败，0 跳过**（耗时 57.6 s）。
  - `node scripts/visual/run-dpi-matrix.mjs`：3 档 DPI（100%/125%/150%）全绿，零残留。
  - `node bin/cli.mjs doctor`：exit `0`（`browser.ok=true`、`computer.ok=true`、`sky 0.7.26`、`cua 0.2.8`、`window_count=9`、零残留）。
  - `npm pack --pack-destination .tmp` 产出 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（**65 文件 / 207.0 kB**，解包 **663.0 kB**，SHA-1 `9ea3da502f58cf0e9fac55a8cef594e02a6eb11a`）；`tar -tzf` 核实包含 `package/lib/client.js`（136.1 kB）与全部 7 份 `package/skills/**` 文档，**零** `.research/`、`golden/`、`spikes/`、`test/`、`docs/research/`。
- **留待用户 Desktop 终验（`U4/U5`）**：在卸载 `desktop` profile 下旧包 `dsh-codex-browser-use` / `dsh-codex-computer-use` 后安装新 `.tgz`，由用户实机验收 Skill 按需加载、`codex_computer_js` 画图同剧本对话流、原生蓝色顶栏在 `warmHelper: true` 下的视觉消失、以及真实外部浏览器扩展多步任务与人工接管（若本机 Codex 未来升级为真 Window3 helper，再复核 Window3 `paste`/`disable_diff` 矩阵）。

## P9-hotfix（D22：恢复完全权限免审、默认蓝色保留与 Skill 文档修正）

**通过（2026-12-01）。** 基于用户 Desktop 实机画图验收反馈完成定向修复：
- **完全权限免审恢复**：[src/computer/app-consent.mjs](../src/computer/app-consent.mjs) 与 [src/browser/elicitation.mjs](../src/browser/elicitation.mjs) 恢复 `danger-full-access + approval=never` 下常规应用、浏览器访问与站点自动放行；敏感应用硬拦截表、OTP/表单 fail-closed 与 `confirm:true` 永远询问全部保持不变。
- **默认蓝色保留**：定位 `appearance: host` 读取 DSH 灰色变量 `--dsw-alias-border-selected: #adb2b8` 导致原生顶栏和光标光晕变灰的问题；[src/computer/overlay-config.mjs](../src/computer/overlay-config.mjs) 默认 `accentColor` 固定保留 `#339cff`（仅显式 `computer.overlay.accentColor` 覆盖），[client/src/tokens.css](../client/src/tokens.css) 在 `appearance: host` 下保持 `--cxu-accent: #0285ff`。
- **Skill 文档修正**：修正 [skills/codex-computer-use/docs/guidance.md](../skills/codex-computer-use/docs/guidance.md)（`state.apps[].windows`、`getAXState({ emit: false })`）与 [skills/codex-computer-use/docs/api.md](../skills/codex-computer-use/docs/api.md)（补齐 `cua.launchApp`），同步 `README.md`/`docs/MIGRATION.md`/`locale/{zh,en}.json`。
- **验证**：`npm run build:client && npm run build:harness && npm run check` exit `0`；`npm test` **399/399 通过**；`node scripts/visual/run-dpi-matrix.mjs` 3 档 DPI（100%/125%/150%，A 16/16 + B 22/22 + §4.4 7/7）全绿零残留；重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`。

## P10 · 原生 Codex Skill 运行时复用与双侧兼容层

**浏览器侧与文档侧已验收（2026-12-01）；电脑侧（`P10-03`）与全量汇总待 `P10-G` 总复验追加。** 按 D23 裁定，两套 Skill 不再随包分发，改由宿主进程在沙箱外只读镜像本机 Codex Desktop 原生插件（`plugins/computer-use` + `plugins/chrome`，明确排除 `plugins/browser` IAB）到 `<pluginDataDir>/native-skills/<codexVersion>/`，无降级回退；浏览器侧 `codex_browser_js` 直接复用原生 `control-chrome` 流程。

- **P10-01 原生 Skill 镜像器与 Provider 重构（Wave 1）**：`src/host/native-skills.mjs`（新建，`syncNativeSkillsMirror` 原子镜像 + 版本目录清理 + `buildHostAdapterPreamble` 薄适配头）与 `src/host/skills.mjs` Provider 重构（唯一读取镜像、无内置降级、`get()` 顶部拼接适配头且原生正文逐字节保留）；删除仓库 `skills/`（7 文件）并从 `package.json` `files` 移除。`node --test test/discovery.test.mjs test/host-skills.test.mjs test/host-tools.test.mjs` **51/51 通过**；本机真实 Codex `26.1120.6357.1` 只读镜像冒烟 `errors={computer:null,browser:null}`、`bodyChars` 1416 / 13104。
- **P10-02 受控动态 `import()` 词法拦截器（Wave 1）**：`src/shared/repl-eval.mjs` 新增 `rewriteDynamicImports`（词法状态机，不误改字符串/模板静态段/注释/正则/属性/方法名）与非 hardened 模式只读 `__cxuImport` + `importResolver` 契约；`node --test test/repl-eval-import.test.mjs test/browser-config-repl-images.test.mjs test/computer-cua-repl.test.mjs` **24/24 通过**（含原生两套 `SKILL.md` 初始化 cell）。
- **P10-04 浏览器侧原生 `control-chrome` 衔接、输出预算与文档验收（本 ticket）**：
  - **白名单 `importResolver`**：[src/browser/worker.mjs](../src/browser/worker.mjs) 新增 `normalizeModuleSpecifier` 与 `createNativeBrowserImportResolver`，并在 `ReplEvaluator` 构造时注入。`await import("<plugin root>/scripts/browser-client.mjs")`（Windows/POSIX 绝对路径与 `file:///` URL，大小写不敏感、`\`→`/` 归一）返回 `Object.freeze({ setupBrowserRuntime })`，其 `setupBrowserRuntime()` **始终返回当前 worker 已挂载 `decorateTab` 与受控 `NodeReplAdapter` 的同一个 `agent`**（实测原生初始化 cell 跨 cell 复用、`setupBrowserRuntime` 只被初始化 1 次，不重复初始化、不替换全局 `nodeRepl`、不绕过 `BrowserAccessBroker` 授权与 `LiveCaptureSession`）。`node:fs` / `node:child_process` / 相对路径 / 含 `..` 穿越段 / 其他任意 `.mjs` / 非路径 scheme（`https:`、`data:`）一律以 `UnifiedError`（`code: INVALID_ARGUMENT`，`stage: backend_command`，`outcome: not_executed`）安全拒绝，且为 **Promise 拒绝而非同步 throw**；`__cxuImport` 只读不可覆写。
  - **输出预算 120,000 → 160,000**：[src/browser/node-repl-adapter.mjs](../src/browser/node-repl-adapter.mjs) `MAX_OUTPUT_CHAR_BUDGET`（现导出）与 [src/browser/worker.mjs](../src/browser/worker.mjs) `clipDoc`（`MAX_DOCUMENTATION_CHARS`）同步；`recordOutput` 允许单次写入用满预算，溢出时正确置 `outputs_truncated: true`。实测 `nodeRepl.write(await browser.documentation())` 140,000 字符**完整返回**且无 `outputs_truncated`；170,000 字符裁到 160,015（`... [truncated]`）并置 `outputs_truncated: true`；`codex_browser_setup` 的 `include_docs` 走同一上限（140,000 完整 / 170,000 截断到 `160,000 + "\n... [truncated 10000 chars]"`）。
  - **原生路径钩子零破坏**：经 `agent.browsers.get(...)` → `browser.tabs.list()` 取得的 `tab` 仍完整触发 `decorateTab` 的 `markDeliverable()` / `markHandoff()` 与 `LiveCaptureSession` 预览帧（feed 事件序列 `status → handoff → action-start → frame → action-end`，`_cxu_preview.frame` 正常回传）。`availableBackends` 继续排除 `iab`（`edge, iab, IAB ,chrome` → `edge,chrome`）。
  - **工具描述与文档同步**：[src/host/tools.browser.mjs](../src/host/tools.browser.mjs) 的 `codex_browser_js` 描述明确支持原生 `control-chrome`（`codex-browser-use` Skill）与预注入 `agent`/`cua`、AX 编号优先、不依赖 `codex_browser_setup` 前置；`codex_browser_setup` 标注为便捷预检/快捷初始化入口。[README.md](../README.md)、[docs/MIGRATION.md](MIGRATION.md)（新增 §2 从 P9 升级到 P10）、[docs/third-party-notices.md](third-party-notices.md) 与 `locale/{zh,en}.json` 统一为「运行期只读镜像、不随包分发、无降级回退、排除 IAB、电脑侧统一 `import("@oai/sky")`」；中英 locale 键集逐键一致（11/11）。
  - **验证**：`node --check src/browser/worker.mjs src/browser/node-repl-adapter.mjs src/host/tools.browser.mjs` exit `0`；`node --test test/browser-worker.test.mjs test/browser-config-repl-images.test.mjs test/browser-cua.test.mjs test/browser-live-capture.test.mjs` → **53/53 通过**；`node scripts/check.mjs` 通过；排除并行 `P10-03` 在途文件的其余 **409/409 通过**（全量 `test/*.test.mjs` 为 434/436，2 条失败均落在 `P10-03` 在途的 `p6-lifecycle-regression`，与本节改动无关）。
- **P10-03 电脑侧受控 `sky` 兼容层（Wave 2）**：[src/computer/computer-cua.mjs](../src/computer/computer-cua.mjs) 彻底移除 `globalThis.cua`，在 hardened VM 领域内通过 `facadeSource` 安装只读 `__cxuImport`（仅放行 `'@oai/sky'` 返回冻结 `{ sky }`，其余模块返回挂 no-op 拒绝处理器的 VM `SafeError` Promise）；完整迁移 Window2/Window3（按 `setup.methods` 动态协商，不虚报 `paste`/`select_text`/`move`）受控方法集、17 条敏感应用规则 + `LockApp.exe` 拦截、`allowedApps`、已知窗口表与身份防漂移、观察 TTL、`screenshotId` 归属、`Win/Meta/Super/Cmd/Command/OS` 键拦截、`set_value` 不可设值预检（`NOT_EXECUTED`）、D22 权限与 `end_turn` 暖连接；`get_window_state` 默认 `include_screenshot: true, include_text: false`，截图二进制走 `host.recordImage` 进 DSH 图片附件、VM 仅收轻量化元数据；结果新增可选 `action?` 字段（同步至 [docs/contracts/ipc.md](contracts/ipc.md) §3.1.1），同步更新 [src/host/tools.computer.mjs](../src/host/tools.computer.mjs) 描述与 [src/host/status.mjs](../src/host/status.mjs) `buildCardMeta`、`test/p6-lifecycle-regression.test.mjs` 原生冷/暖只读剧本。定向验证 **89/89 通过**（含原生 `P9-04` 冷/暖零残留回归）。
- **P10-G 全量集成验收与打包（2026-12-01，Lead 终验通过）**：
  - `npm run build:client && npm run build:harness && npm run check`：全部 exit `0`（原生 Skill 镜像契约 D23 校验通过，确认仓库根与 `package.json` `files` 均不含 `skills/` 及 OpenAI 专有文件）。
  - `npm test`：**436 / 436 通过，0 失败，0 跳过**（104.1s，含全量 P10 镜像/词法重写/电脑受控 `sky`/浏览器 `control-chrome`/160K 预算/16 项 P6 实进程与原生冷暖零残留回归）。
  - `npm run doctor`：exit `0`，正确定位本机 `OpenAI.Codex 26.1120.6357.1`、`openaiBundledPluginsDir` 与全部 4 个 `@oai/*` 包（`sky 0.7.26`、`cua 0.2.8`、`cua-repl 0.1.6`、`browser-desktop`）。
  - `node scripts/visual/run-dpi-matrix.mjs`：exit `0`，3 档 DPI（`1.0` / `1.25` / `1.5`）全绿——Activity **16/16**、Browser **22/22**、§4.4 **7/7**、Handoff **4/4**、`cleanup: { portClosed: true, processTree: [], chromeProfiles: [] }` 零残留。
  - `npm pack --pack-destination .tmp`：产出 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（**59 文件 / 213.5 kB**，unpacked 697.2 kB，SHA-1 `935c3d7e356594361f89f5669d5aced57ec57f05`）；`tar -tzf` 审计确认含 `package/lib/client.js` 与 `package/src/host/native-skills.mjs`，**彻底零 `skills/` 文件、零 `.research/`、`golden/` 或 OpenAI 专有资产**。
  - 剩余人工项：`desktop` profile 实机终验 `U4/U5`（原生 Skill 运行时镜像按需加载、`codex_computer_js` 原生 `sky` 剧本、`codex_browser_js` 原生 `control-chrome` 外部扩展多步任务与人工接管）。

## P11 · DSH 宿主风格与设置精简

- `npm run build:client`、`npm run check` 与 `git diff --check` 通过。最终客户端产物为 120,682 B。图片画廊已核对 DSH `0.2.2-rc.5` 的 Factory 输入和 `fallback` 契约。定向回归覆盖原生画廊委派、宿主未挂载画廊时的缩略图，以及混合来源图片。
- 全量单测首轮 444/444 通过。加入图片降级后，并行与串行复跑均为 443/444，失败项是 [Windows 强制结束工作进程用例](../test/p6-lifecycle-regression.test.mjs#L401)，浏览器端返回 `IPC_STOP_FAILED`。单独运行及在改造前的 `14ccbc5` 独立工作树中均复现。客户端、浏览器和设置定向测试 41/41 通过。
- 独立 Chrome 测试中，工具行 16/16、浏览器卡片 22/22、浏览器行为回归 7/7 通过。100%、125%、150% 三档的布局和接管用例均通过。重新生成并复比四张亮暗基线，差异为 0 像素。 [工具行截图](validation-assets/p11-harness-activity.png) · [浏览器卡片截图](validation-assets/p11-harness-browser.png) · [基线清单](../test/visual/baselines/manifest.json)
- 隔离 DSH Web 宿主以合成模型与浏览器预览帧运行 [DPI 验证](../scripts/visual/run-web-dpi.mjs)。100%、125%、150% 下的中英文和亮暗主题共 12/12 组合通过。会话日志验证调用记录、浏览器预览刷新与回放、侧栏、设置和确认拒绝。检查记录中没有 DOM 溢出、未翻译键或控制台错误。临时 Web 端口 `64085` 和夹具端口 `64674` 均已关闭，工作进程树和临时配置均已清理。 [浅色 Web](validation-assets/p11-web-dpi-100-light-zh.png) · [深色工具行](validation-assets/p11-web-dpi-150-activity-dark-zh.png)
- 安装包共 56 个文件、194,349 B，SHA-1 为 `f13571b76ac00cd654b5e750e25dc487503baaba`。包内客户端与构建产物逐字节匹配。 [安装包](../.tmp/dsh-codex-computer-use-unified-0.1.0.tgz)
- 本轮宿主验证范围为隔离 Web profile，Desktop 实际桌面操作及真实外部浏览器接管属于 U4/U5 实机终验。
