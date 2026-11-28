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
