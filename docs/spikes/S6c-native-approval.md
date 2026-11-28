# P0-S6c · 第三方插件复用 DSH 原生审批卡

**通过。** Windows 安装版 DSH `0.2.2-rc.5` 的独立 `web` profile 中，第三方探针在会话为「完全权限」时，通过 `conversation.composer` chain 成功渲染原生 `conversation.approval.card`。风险浮层可以打开并保留请求，点击「拒绝」和 6 秒无答复均按预期结束。原生卡没有 `isTrusted` 检查，授权回调不接收事件。

## 复现步骤

1. 在项目根目录以受管后台任务运行下列启动命令，将日志中的带 token URL 打开于 Chrome DevTools 隔离上下文。探针已通过本地链接安装，启动后检查 `/plugins/` 批次返回的 Client 文件包含本次登记，因此本轮直接使用，省略卸载、重装。首次安装或需要重装时可沿用 [P0-01 安装命令](../validation.md#p0-01)。

   ```powershell
   & 'D:\Program Files\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd' --profile web --no-open
   ```

2. 在新建的标准模式会话「验证原生审批卡片调用」中确认「访问模式，当前：完全权限」。让 DeepSeek-V4.1-Flash Max 直接调用 `cxu_probe_native_approval({"timeout_ms":120000})`。检查卡片 DOM，点击「风险」并查看浮层，再用 Chrome DevTools 的真实输入点击「拒绝」。
3. 在同一会话再次调用 `cxu_probe_native_approval({"timeout_ms":6000})`。等待超时，观察卡片撤下和工具结果，检查浏览器控制台及会话日志。

[Host 探针](../../spikes/p0-probe/index.mjs) 以 `ctx.get('userQuestions').ask()` 提出单题，`id` 为 `cxu-native-approval-<uuid>`，`intent.kind` 为 `approval`，附中英标题、说明、允许文案以及自绘的内联 SVG。超时和 turn 取消共用一个 `AbortSignal`。三个选项的答复只影响探针返回值，探针没有访问记事本或写入许可的逻辑。

[Client 探针](../../spikes/p0-probe/client.js) 的 chain 为 `priority: -2`，只选择 `kind === 'question'`、首题 ID 匹配本探针前缀且 `intent.kind === 'approval'` 的请求。所选组件直接调用官方工厂，原有探针确认卡跳过这个前缀。缺少 `renderFactorySlot` 时抛出 `[cxu native approval] renderFactorySlot is unavailable in conversation.composer`。本次已实际调用工厂，该诊断未出现，缺失场景未注入。

## DOM 与截图

| 检查 | 实测 |
| --- | --- |
| 宿主卡片 | 最近的 slot 为 `conversation.composer`，`data-approval-key="question:793911b1fe8faa732853be9c2c801da1:1"`，两种旧探针自绘卡的 DOM 匹配数为 0。 |
| Subject | 名称为「记事本 (探针)」。图标 `src` 使用 `data:image/svg+xml`，`complete=true`、`naturalWidth=150`，显示尺寸为 `40 × 40` CSS 像素。 |
| 标题与说明 | `允许本次对话使用「记事本 (探针)」吗？` 和 `仅用于验证 DSH 原生提权卡片复用，无外部副作用。` |
| 决策按钮 | 「拒绝」「允许此对话」「始终允许」的 `disabled` 均为 `false`，`aria-disabled` 均未设置。两项允许只核实 DOM 和启用状态。 |
| 风险浮层 | 当轮悬停检查时 `aria-expanded=false`，随后点击「风险」变为 `true`。`aria-controls` 指向 `role="dialog"`，标题「应用访问风险」，下方两段说明。浮层开启后卡片 key 不变、`aria-busy=false`，三个按钮继续启用，随后才点击拒绝。 |
| 控制台 | 该隔离页 `error` / `warn` 均为 0。另有 1 条 Chrome DevTools Issue，提示页面中有表单字段缺少 `id` 或 `name`。 |

- [亮色原生审批卡](../validation-assets/p0-s6c-native-card.png)
- [点击风险后出现的原生浮层](../validation-assets/p0-s6c-warning.png)

## 拒绝与超时审计

会话 ID 为 `session-2b4933a8-65a1-48a9-a6b1-c3bede51c433`。逐帧解码该会话的 Zstd 日志，只取本次工具调用、结果及所在轮结束事件。阻塞式 `ask()` 的结果保存在 `tool/result` 中，该会话没有 `approval/asked` 或 `approval/decided` 事件。

| 操作 | 审计 seq | 工具结果 |
| --- | --- | --- |
| 在同一张已打开风险浮层的卡上用 Chrome DevTools 点击「拒绝」 | `tool/call` 21 → `tool/result` 22 → `turn/end` 28 `completed` | `CXU_NATIVE_APPROVAL rejected`。`onReject` 用原始选项标签调用 `pending.answer({ answers: [{ id, selected: ['拒绝'] }] })`，Host 收到结果。 |
| `timeout_ms=6000` 后无答复 | `tool/call` 36 → `tool/result` 37 → `turn/end` 43 `completed` | `CXU_NATIVE_APPROVAL cancelled (deadline)`。调用至结果为 6,013 ms，浏览器测得卡片挂载约 5,969 ms 后撤下，剩余原生卡片 0。 |

## P4-01 注意事项

- `PendingQuestion` 与 `conversation.approval.card` 可以组合使用。`requestKey` 用 `pending.key`，提交时读 `pending.snapshot()` 的 `channel` 和 `closed`，显示使用本地化文案，回传使用 `intent` 里的原始标签。原生卡的 `canAnswer()` 在提交时判断，DOM `disabled` 反映提交状态而非通道状态。 [官方桥接示例:30–46](<D:/Program Files/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-cua/src/client/ApplicationApproval.tsx#L30-L46>) [原生卡提交逻辑:30–51](<D:/Program Files/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-approval/src/client/ApprovalCard.tsx#L30-L51>)
- 原生 `ApprovalCard` 的按钮和键盘处理没有检查 `isTrusted`。`onAllow`、`onReject` 和 `onAlways` 都是 `() => Promise<void>`，事件不会传给调用方，回调无法直接判定点击来源。本次由源码核对边界，两项授权按钮均未触发。若 P4-01 保留 S6/S6b 的 DOM 合成事件拦截，需在接纳原生卡前验证额外的事件入口保护，或由 DSH 在组件层提供相应契约。`isTrusted` 本身依然无法认证操作者身份，允许答复的 Peer 范围须由宿主授权边界约束。 [按钮处理:79–87](<D:/Program Files/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-approval/src/client/ApprovalCard.tsx#L79-L87>) [授权回调契约:220–229](<D:/Program Files/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-approval/src/client/contract/slots.ts#L220-L229>) [S6/S6b](../validation.md#p0-s6)
- 真实授权作用域、持久化与撤销归调用方处理。「始终允许」的出现仅说明传入了 `onAlways`。本轮实测范围为中文亮色 Web、风险浮层、拒绝和超时。自行检查了界面可见性、按钮反馈和宿主视觉一致性。沿用一次性探针既有元数据与库存默认图标。

## 收尾

核对监听 PID `18248` 的可执行文件和命令行包含 `--profile web --no-open` 后停止进程。复查该 PID 和 CLI 父进程 `11644` 均已退出，3080 无 TCP 监听。两项 `node --check` 及探针 `git diff --check` 均通过。启动 token 未写入仓库。验证在 Chrome DevTools 的独立 Web 上下文进行，未启动 desktop profile 或操作物理桌面。
