# P0-C3 · 卡片元数据契约

**状态 `frozen`（P0-G 冻结，2026-11-28）· 协议版本 `1`**

生产方为 WP-1 的 Host 工具适配层，消费方为 WP-4、WP-5 的 Client。基线为 DSH `0.2.2-rc.5` 的 [P0-S2](../validation.md#p0-s2)（D9）与 [S7-static-spec.md](../spikes/S7-static-spec.md)。冻结后的变更须在 TRACKER 决策日志登记。

## 载体与可见性

Host 工具用 `output.render(args, value)` 输出模型所需的 `ContentBlock[]`，通过 `output.presentationMeta(args, value)` 投影 JSON `{ cxu: CardMetaV1 }`。DSH 将两部分分别写入 `tool/result.data.message.content` 与 `tool/result.data.meta`。Client 仅在 `props.phase === 'result'` 时读取 `props.block.meta?.cxu`。每张卡的身份沿用 DSH `props.callId` 与该槽的会话作用域。

`meta.cxu` 会出现在授权会话记录、导出与 Client 中，普通模型请求只读取结果事件的 `data.message`。元数据应用于展示，勿携带凭据、授权判断、原始环境或实时帧字节。保持 canonical `output.schema` 中的 `value` 适合暴露给程序执行器，PTC 可将 canonical 值返回模型。若表述需要从执行中形成，先确认 Host 传递机制不会将展示专用字段混入 canonical 值。

## `CardMetaV1`

```ts
type CardMetaV1 = {
  version: 1
  surface: 'computer' | 'browser'
  action: string
  app?: string
  title?: string
  detail?: string
  status: 'completed' | 'failed' | 'cancelled' | 'handoff'
  handoff?: {
    kind: 'user-action-required'
    reason?: 'authentication' | 'captcha' | 'other'
    detail?: string
  }
  frameRef?: {
    attachmentId: string
    mediaType: 'image/png' | 'image/jpeg' | 'image/webp'
    bytes: number
    width: number
    height: number
    name?: string
  }
  cursor?: { x: number; y: number; width: number; height: number }
}
```

- `surface` 选卡片族：按 S7 结论 #1，`surface === 'computer'` 只渲染 `ActivityRow`（如有 `frameRef`，仅显示在展开后的详情区，绝不升级为内嵌预览卡）；`surface === 'browser'` 渲染 `BrowserUseCard`（完成态默认收缩为 54×36 缩略图 summary）。`action` 使用工具参数中约定的机器可读动作名，UI 自行本地化。`app` 是可选、已清理且 ≤120 字符的用户可读应用名（优先显式 `displayName`，其次窗口标题，最后解析 UWP AUMID / `.exe`，不得直接展示内部标识）；`detail` 是可选的简短动作详情（如 `scroll` 方向或截断文本，未提供时 UI 可从 `block.args` 按 `S7-static-spec.md §2.7` 推导）。
- `title` 是可选、精简且 ≤120 字符的用户语义摘要。Client 在 `preparing` / `start` / `result` 均优先读取 `block.args.text('title')`（兼容对象 `args.title`），终态可回退到本字段；无 `title` 时才使用规范化活动文案。`codex_computer_js` / `codex_computer_status` / `codex_computer_stop` 与既有 `codex_computer_read` / `codex_computer_action` 均使用 `ActivityRow`，`codex_browser_js` 在运行态和完成态使用同一标题规则。
- `status` 描述当前工具已落盘的状态。`handoff` 表示该工具的已记录结果仍需要用户处理。`handoff.reason` 按 `S7-static-spec.md §3.5` 映射到 CTA 文案（`authentication` → Complete sign-in、`captcha` → Complete verification、`other`/缺失 → Take over），`handoff.detail` 为可选短说明。实际授权能力由 Host 单独控制。
- `frameRef` 使用 DSH 持久 `ImageAttachmentRef` 的字段，引用必须在结果落盘前保存。Client 使用 `props.loadImage(ref)`。电脑侧优先选合法帧中的 `zIndex: 0` 主窗口（多个时取面积最大者，同面积取第一张）；若所有合法帧都没有 `zIndex` 字段，同样取最大面积帧。浏览器侧保持倒序选择最新合法动作帧。若模型也应看到这张图，Host 显式将 `image` 加到 render 内容。仅元数据引用能否在记录清理后维持附件留存，P0 未验证。完成该验证前，UI-only 帧引用可缺失。
- `cursor` 为帧像素坐标，左上为原点。`width`、`height` 是坐标系大小，均须为有限正数，`x`、`y` 须在其范围。卡片按预览尺寸映射，不推断桌面或页面绝对坐标。

## 兼容与降级

读端先验证对象和 `version`，再校验字段类型，忽略无法解释的可选字段和新字段。缺失、损坏、未知版本与无元数据错误均用 `block.content`、`block.isError`、`block.error`、`block.call` 及已有工具参数渲染通用结果。`output.presentationMeta` 在成功结果构建时运行，前置拒绝、取消与工具抛错可没有它。`preparing`、`start` 使用 DSH 参数和 [LiveFeed](livefeed.md) 渲染。刷新或历史重放直接使用已落盘的 `meta`，不等待 LiveFeed。
