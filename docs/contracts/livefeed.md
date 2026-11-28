# P0-C2 · LiveFeed 契约

**状态 `frozen`（P0-G 冻结，2026-11-28）· 协议版本 `1`**

生产链路为 WP-2、WP-3 的 worker，经 WP-1 的 Host 转给 WP-4 的 Client。基线为 DSH `0.2.2-rc.5` 的 [P0-S3](../validation.md#p0-s3)（D10）与 [S7-static-spec.md](../spikes/S7-static-spec.md)。冻结后的变更须在 TRACKER 决策日志登记。

## 传输和身份

首版用 `ctx.webServer.register({ kind: 'exact', … })` 提供同源 HTTP long-poll，入口在 Host 用 `ctx.connection.requestRejection(req)` 执行平台鉴权与 Host/Origin 检查。每次应答均用 `Cache-Control: no-store`。正式版只接受有会话读取权的 Peer，使用平台已有 Session 资源授权机制或限制至已认证的 owner Peer。`sessionId` 和 `callId` 仅用于查找，知道它们不会获得访问权。Desktop 自定义协议的路由与认证待集成复核。

`GET <mount>/cxu/livefeed/v1?sessionId=…&callId=…&after=…`。参数 `after` 是客户端最后处理的事件 `seq`，初次为 0。浏览器组件由 toolview `inject(sessionId)` 与 `props.callId` 得键，Host 以 `exec.agent.session.id` 与 `exec.callId` 对应。两个 ID 都是非空、有限长度的 opaque string，禁止从 ID 字符串推断父子关系；每个卡片 occurrence 同时保持一个未决请求。错误优先走 HTTP 状态，非法参数为 `400`，认证或访问拒绝为 `401/403`，过载为 `429`。

建议应答 `{ version: 1, state, events, firstAvailableSeq? }`。`state` 为 `absent | active | done`。`absent` 表示尚未开始或当前 Host 没有这一调用的缓冲，返回空数组。`active` 的应答按 `seq` 升序返回 `after` 之后的可用数据，游标已追上时等待下一条或至多 2 秒后心跳。挂起的请求可在 Host 完成时收到 `done`。`firstAvailableSeq` 告知缓冲前缀淘汰后的首项，读端发现缺口时保留可用数据并继续。

## 事件

每个事件带 `version: 1`、`sessionId`、`callId`、递增正整数 `seq`、`type`、`sentAt`（Host 的 Unix 毫秒），以及下列该类型的数据。`seq` 在这一 Host 调用中递增，卡片应去重并忽略未知类型，允许因合并帧、游标丢失或断线而出现缺口。

| `type` | payload |
| --- | --- |
| `action-start` | `{ actionId, action, app? }` |
| `action-end` | `{ actionId, status: 'completed' \| 'failed' \| 'cancelled' }` |
| `frame` | `{ frameId, mediaType, width, height, data }` |
| `cursor` | `{ frameId?, x, y, width, height }`，帧像素坐标，左上为原点（与 `BrowserUseCard` contain 映射对齐） |
| `handoff` | `{ stage: 'waiting' \| 'resumed' \| 'cancelled', reason?: 'authentication' \| 'captcha' \| 'other', detail? }` |
| `status` | `{ status: 'running' \| 'waiting' \| 'cancelled' \| 'unavailable' }` |

`frame` 首版建议 JPEG/WebP，必要时用 PNG。`data` 是 Base64 字节，`width/height` 为编码内容真实像素。建议预览长边 ≤960 px、压缩后 ≤256 KiB、每调用常规限流 ≤2 帧/秒（突发合并到最新帧，上限 4 帧/秒），响应总量 ≤512 KiB（含 Base64 和其他事件）。Host 以最新预览替换积压帧和游标，优先保留动作边界和 handoff。建议初始缓冲上限每调用 64 条事件或 2 MiB，分别记录丢帧、批量大小和重连。实测为合成 `status`，并未压测带图帧。短生命周期的帧保存在 Host 内存，正式持久预览另按[卡片元数据契约](card-meta.md)处理。

## 断线、刷新与最终态

运行中断线，Client 带原游标退避重试，建议 150 ms 到 2 秒并带抖动。页面刷新后新组件从 0 开始，仍活跃的 Host 调用可回放保留范围。只收到 `absent` 时继续展示 DSH 的运行态，直到 DSH 结果提交或调用中止。Client 收到 `result` 或卡片卸载时取消 HTTP 请求；Host 及时释放 waiter、活动项和缓冲。缓冲与 RPC 状态均在内存中，Host 进程更换会丢失。

`done` 结束订阅，但卡片的最终状态由 DSH 持久工具结果决定。会话播放、调用结束后刷新、LiveFeed 不可用时，卡继续从 DSH 记录显示动作、结果、可用截图或通用错误。首次稳定同机测量 20 个计时事件延迟 1–4 ms；刷新后的旧事件区分为回放，不计入实时延迟预算。
