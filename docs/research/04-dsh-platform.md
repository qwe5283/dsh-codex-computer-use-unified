# 04 · DSH 平台扩展点调研（为像素级复刻 Codex 电脑使用 / 浏览器使用体验）

> 调研对象：**本机已安装的 DeepSeek Harness Desktop**，只读核实。
> 版本：`@deepseek-ai/dsh-desktop-runtime` **0.2.2-rc.5**（`dsh/package.json:4`），CLI 包 `@deepseek-ai/dsh` 同为 `0.2.2-rc.5`。
> Profile：`desktop`（`$env:DSH_PROFILE`），`DSH_INSTALL_DIR = …\app.asar\dsh\node_modules\@deepseek-ai\dsh`，Web GUI `http://127.0.0.1:50451`。
>
> 路径缩写（下文所有引用均相对此根，均为 asar 内文件，用 read 工具读取）：
> `$DSH = D:\Program Files\DeepSeek Harness\resources\app.asar\dsh`
> `$APP = D:\Program Files\DeepSeek Harness\resources\app.asar`
> 文档来源：`$DSH/node_modules/@deepseek-ai/dsh/docs/`（CLI 随包发布的官方文档）与 `~/.dsh/tool-management/official-skills/desktop/dsh-doc/references/`。
>
> 标记约定：**✅已核实**＝直接读到实现/文档原文；**🟡推断**＝由已核实事实推出、未实测；**❌未核实**＝受只读/无浏览器控制限制无法确认。

---

## 0. 结论速览（给实现者的 10 条）

| # | 结论 | 证据 |
|---|---|---|
| 1 | 插件＝npm 包 + `dsh.bundle.patch`（Host 行）+ `dsh.client`（浏览器 bundle）。Host 入口是 ESM `apply(ctx, config)` 或默认导出 service class。 | `$DSH/node_modules/@deepseek-ai/dsh-package-manifest/src/types.ts:31-100` |
| 2 | Client 半边必须是**预先构建好的 `lib/client.js`**，格式为 `window.__ModuleLoader__.load({id, factory})`；**没有运行时 TS 编译**。 | `dsh-client-modules/README.md:59`；`dsh-client-ui-cordis/lib/client.js:1` |
| 3 | 工具卡片可以**替换**（`tool.call.toolview` keyed by tool name，**必须写 `priority: -1`**，内置件是 0），但**不能包装**（keyed 槽无 hoc 能力）。 | `dsh-client-ui-tool/src/client/contract/slots.ts:23-27`；`docs/subsystems/slots.md:60-69`；优先级实证见 §3.2 |
| 4 | 右侧 Sidebar 面板**可注入**：注册一个 tab type + `sidebar.right.pane.tab` body，然后用 `ctx.sidebarRight.openTab()` 打开。 | `dsh-client-ui-sidebar-right/src/client/contract/slots.ts:59-64` |
| 5 | 内置 Sidebar Browser 可被插件驱动（Desktop 是 Electron `<webview>`，Web 是 sandboxed `<iframe>`），`dsh-sidebar-control` 已验证该路径。 | `dsh-client-ui-sidebar-browser/README.md:12,61-73`；`D:\Projects\GitHubClone\dsh-sidebar-control\client.js:705-833` |
| 6 | 顶部/底部状态栏：`shell.bottom`（single，占高度）、`shell.overlay`（list，frame 级浮层）、`shell.leading`（single）、`conversation.session.header.actions/utilities/corner`。 | `dsh-client-ui-layout/src/client/index.ts:54-122` |
| 7 | 设置页可注入：`settings.section` + `settings.section.icon`、`settings.general.item`、`settings.plugins.tab`。 | `dsh-client-ui-settings/src/client/contract/slots.ts:57-100` |
| 8 | Host↔Client 自建通道：`ctx.connection.rpc.handle('/ch', h)` + `ctx.connection.rpc.call('/ch','ep',p)`，或 `ctx.webServer.register({kind:'exact'})` + fetch long-poll（需 `ctx.connection.requestRejection(req)` 鉴权）。 | `dsh-client-connection/src/rpc.ts:178-203`；`dsh-sidebar-control/index.js:479-516` |
| 9 | 工具**没有**执行期流式进度通道；客户端只能看到「参数流式生成」阶段（`preparing`）和最终 `result`。 | `dsh-tools/src/events.ts`（无 progress 事件）；`dsh-llm/src/types.ts:500` |
| 10 | 安装版**没有 CSP**（Web 与 Electron 都搜不到 `content-security-policy`），但 Electron 主窗口 `sandbox:true / contextIsolation:true / nodeIntegration:false`，`webviewTag` 仅主窗口开启。 | `$APP/lib/main.js:20186-20196, 20268-20276`（无 CSP 头） |

---

## 1. 插件包结构

### 1.1 `package.json` 字段（✅已核实）

权威类型：`$DSH/node_modules/@deepseek-ai/dsh-package-manifest/src/types.ts`。

```jsonc
{
  "name": "@local/codex-ui",          // 必须是包名；Client bundle 的 id 与它相同
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "index.js",                  // Host 入口（也接受 exports["."]）
  "icon": "./icon.svg",                // 包根 icon 字段优先于 exports["./icon"]
  "exports": {
    ".": "./index.js",
    "./client": "./client.js",         // ★ Client 半边，必须存在
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg",
    "./package.json": "./package.json",
    "./cordis.patch.yml": "./cordis.patch.yml"
  },
  "files": ["index.js","client.js","cordis.patch.yml","locale/*.json","docs","icon.svg"],
  "engines": { "node": ">=20", "dsh": ">=0.2.2-rc.5 <0.3.0" },
  "dsh": {
    "manifestVersion": 1,
    "bundle": { "patch": "./cordis.patch.yml" },   // 或 string[]，按序应用
    "client": {
      "platform": "web",              // Web 消费者选 "web"
      "inject": ["@deepseek-ai/dsh-client-ui-conversation"], // 仅排序/激活屏障
      "immediately": true,            // 阶段一 prefetch
      "external": []                  // 额外模块表请求（默认只允许 baseline）
    }
  }
}
```

要点：
- `dsh.bundle.patch` 存在 ⇒ 这是一个 **bundle**（可安装、可在 Plugins 页出现一行）；`listedByDefault` 可控制默认列出。
- `dsh.client.platform` 必须是字符串；`inject`/`external` 是字符串数组，校验在 `dsh-client-modules/src/client/manifest.ts:173-193`（`parseDshClient`）。
- `icon`：SVG/PNG/JPEG/WebP，**≤256 KiB**，必须留在包内（realpath 解析后），绝对路径/URL/软链出包被拒（`dsh-package-manifest/src/types.ts:15`）。
- **不存在** `meta` 顶层字段（`dsh-sidebar-control/package.json:8-11` 里的 `meta` 是冗余的，真正生效的是 `locale/*.json`）。

### 1.2 `cordis.patch.yml`（✅已核实）

最小形态（Loader YAML 方言，支持 `!!js` 表达式）：

```yaml
- insert:
    - id: codex-ui                       # Loader 行 id（同树内唯一）
      name: '@local/codex-ui'            # 包名，或子路径插件
      config: {}                          # 传给 Config schema
```

- 也支持覆盖已存在行：`- id: ui-sidebar-browser` + `disabled: false`（见 `dsh-web-app/cordis.patch.yml:318-321`）。
- **匹配的 override 会整体替换 `config`**，不是深合并（`references/host-plugin.md:3`）。
- 一个 bundle 可以一次 `insert` 多行（Host 行 + 依赖行），参考 `dsh-web-app/cordis.patch.yml`。

### 1.3 Host 入口（✅已核实）

`$DSH/node_modules/@deepseek-ai/dsh-doc` 与 `references/host-plugin.md:58-65` 规定两种互斥形式：

```js
// 形式 A：函数式
export function apply(ctx, config) { /* 所有注册都包在 ctx.effect / ctx.on 里并返回 disposer */ }
export const inject = ['tools', 'systemPrompt', 'connection', 'webServer']
export const Config = z.object({ /* schemastery */ })

// 形式 B：默认导出 service class（extends Service）
```

- `inject` 里的服务缺失 ⇒ 插件保持 inactive 而不是抛错。
- 声明了 `Config` ⇒ 该行的 `config` 在激活时被校验。
- 每个注册必须挂在 `ctx.effect(...)`（或 `ctx.on`）里，卸载时自动回收（`docs/user/develop/basic/index.md:66-85`）。

### 1.4 Client 入口 manifest（✅已核实）

- 声明：`package.json` 的 `dsh.client` + `exports["./client"]`（`dsh-client-modules/src/index.ts:203-213` 解析 exports）。
- 产物格式（**必须手写或由 tsdown preset 生成**）：

```js
window.__ModuleLoader__.load({
  id: '@local/codex-ui',                 // === 包名，不能随意
  factory(require) {
    const React = require('react')       // React 从浏览器模块表取，不要自己装
    const h = React.createElement
    function Card() { return h('div', null, 'hi') }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
          name: 'tool.call.toolview', key: 'computer', locale: 'codexUi',
        }, Card))
      },
    }
  },
})
```

- 浏览器模块表 baseline（✅已核实，来自 shell bundle `dsh-web-frontend/dist/assets/index-Ciz7DZxv.js` 的 `qJ()`）：`react`、`react/jsx-runtime`、`react-dom`、`react-dom/client`、`@deepseek-ai/cordis`、`zod`、`@tanstack/react-virtual`、`@deepseek-ai/dsh-client-store`、`@deepseek-ai/dsh-client-ui-slots`、`@deepseek-ai/dsh-client-ui-primitives`、`@deepseek-ai/dsh-client-ui-dockkit`。
- ⚠️ `ui-primitives` / `ui-slots` / `dockkit` 虽在表里，但**官方明确禁止业务插件 import 它们**（会随版本变化，抛错会让整个 slot entry 崩成空白）：`references/practices.md:35`、`references/ui-plugin.md:9`。
- 懒执行模型：bundle 执行只**注册 factory**，所有副作用（含 CSS 注入）在 `factory(require)` 里、首次 materialize 时才跑（`dsh-client-modules/src/client/manifest.ts:9-27`）。

### 1.5 locale / DETAIL / icon（✅已核实）

- `locale/en.json`、`locale/zh.json` …：

```json
{ "meta": {
    "title": "Codex computer use",
    "description": "Shows Codex-style computer-use cards and screenshots.",
    "detail": "docs/DETAIL.md"        // 可选；缺省回落到包 README
} }
```

- `meta.detail`：路径相对包根、`/` 分隔、留在包内、`.md`/`.markdown`；**文档超 `pluginManager.detailMaxBytes`（默认 1 MiB）或文件缺失会报错并显示 Retry，不回落到 README**（`references/host-plugin.md:34`、`references/plugin-details.md:21`）。
- `docs/DETAIL.md` 内容规则：**恰好一行图片**（`![alt](preview.svg)`），功能/用法写进 `meta.description`；preview SVG 建议 `width=640 height=300`，禁 `<text>`/`<foreignObject>`/脚本/远程资源；Host 强制 `pluginManager.detailImageMaxBytes`（默认 5 MiB）（`references/plugin-details.md:13-27`）。
- `files` 必须包含 patch、locale、docs、icon 及全部运行时文件；**本地目录安装是 link，`files` 不过滤**，要直接检查目录（`references/host-plugin.md:36`）。

### 1.6 安装 / 启用 / 调试 / 热更新

| 环节 | 事实 | 证据 |
|---|---|---|
| 安装 | `plugin_manager` `install_bundle`（target＝包目录绝对路径）；不要手工改 profile 的 `package.json`/`cordis.patch.yml`、不要在 profile 里跑 pnpm | `references/plugin-development.md:5,73` |
| 启用 | `set_plugin` / `set_bundle`；结果分 `applied` / `failed` / `overridden` / `restart-required` | `references/host-plugin.md:75` |
| profile 层 | `C:\Users\Wu\.dsh\profiles\desktop\package.json` 的 `dsh.profile.bundles` 是有序 bundle 列表；`cordis.yml` 是空数组，靠 patch 组合 | 本机实测 |
| Host 代码 | 源码启动时 Host 半侧**无构建步骤**；已安装包直接读 `lib/`/`index.js` | `dsh-client-modules/README.md:145` |
| Client 代码 | 必须有已构建的 `lib/client.js`，缺失时**激活直接失败并列出包/路径** | `dsh-client-modules/README.md:59` |
| 图变更同步 | `dsh-client-hmr`：500ms stat-poll 每个 bundle，走 `/plugins/events` SSE 推 graph/rebuilt 帧；页面按 revision 换模块，**不刷新页面** | `dsh-client-hmr/README.md:31-50`；`dsh-client-hmr/src/index.ts:1-120` |
| 源码/配置热重载 | `dsh-hmr`：module watch + config watch + Include 刷新，共用一条队列；默认 `awaitWriteFinish:true`（2s 稳定窗） | `dsh-hmr/README.md:22-42` |
| `pnpm run dev:web` | 同时启动 host 与 rebuild watcher（`--no-serve` 只挂 watcher）；**只有它跑起来，Client bundle 重建才会被 tsdown 写出 `lib/client.js`，HMR 才能把新代码换进已打开页面** | `dsh-client-hmr/README.md:22`、`references/ui-plugin.md` 与 DSH 环境说明 |
| 替换已安装包 | 需要 **Host 重启**才加载新的 JS 模块代；`restart-required` 即此含义 | `references/host-plugin.md:75` |
| Web GUI 重建 | `apps/web` shell（即 `dsh-web-frontend/dist`）改动必须重建产物并**刷新页面**；只有 client-plugin（`dsh.client` 行）在 `dev:web` watcher 下才免刷新 | 环境说明 + `dsh-client-hmr/README.md:22` |

> **对本项目的直接含义**：我们的插件是 **client-plugin + Host 插件**。开发期若在本机 checkout 上跑 `pnpm run dev:web`，`lib/client.js` 改动可热替换；否则每次改 Client 必须重新构建 `lib/client.js` 并重启 Host（因为新 bundle 的 mtime/size 变化会被 `dsh-client-hmr` 捕获，但**新包首次安装**仍需激活）。**注意**：本机是**安装版 Desktop**（asar），没有源码 checkout，`dev:web` 不可用 ⇒ 开发流程必然是「改 → 构建 client.js → `install_bundle`（或重启）→ 刷新页面」。🟡

---

## 2. Host 侧 API

### 2.1 注册工具（✅已核实）

契约：`$DSH/node_modules/@deepseek-ai/dsh-tools/src/contracts.ts:16-103`，教程 `$DSH/.../dsh/docs/cookbook/adding-a-tool.md`、`docs/user/develop/basic/tool.md`。

```js
ctx.effect(() => ctx.tools.register(defineTool({
  name: 'computer',
  description: '…',
  parameters: {                       // 统一 schema DSL，或直接给 JSON Schema
    action: { type: 'string', required: true, enum: ['screenshot','click','type'] },
    x: { type: 'number' }, y: { type: 'number' },
  },
  output: {
    schema: {                         // 规范化 JSON Schema（可给 {} 表示任意）
      type: 'object',
      properties: {
        text: { type: 'string' },
        image: { type: 'object', properties: {
          attachmentId: { type: 'string' }, mediaType: { type: 'string' },
          bytes: { type: 'integer' }, width: { type: 'integer' },
          height: { type: 'integer' }, name: { type: 'string' },
        }, required: ['attachmentId','mediaType','bytes','width','height'] },
      },
    },
    // ★ 这里是唯一能把图片送进模型/UI 的地方
    render: (_args, value) => {
      const content = [{ type: 'text', text: value.text || '(no output)' }]
      if (value.image) content.push({ type: 'image', attachment: value.image })
      return content
    },
    presentationMeta: (args, value) => ({ /* 纯 JSON，落盘到 tool/result.meta，供 Client 卡片读 */ }),
  },
  async execute(args, exec) {         // exec: { callId, agent, signal, deferContext(), concludeTurn() }
    exec.signal.throwIfAborted()       // 必须协作取消
    return { text: '…', image: { … } } // 只返回 output.schema 声明的规范化值
  },
  timeoutMs: 120000,                   // 仅声明；真正生效需 dsh-tool-call-timeout-policy
  isConcurrencySafe: () => false,      // 只有返回 true 才允许并行
  presentCall: (args) => …,            // Host 本地呈现（Web Client 不消费）
  presentResult: (args, result) => …,  // 同上
})), 'codex: computer tool')
```

要点：
- **返回图片附件**（✅已核实，两处独立证据）：
  1. `dsh-tool-fs/src/read-image.ts:200-205` —— `[{type:'text'}, {type:'image', attachment: ImageAttachmentRef}]`；
  2. `dsh-sidebar-control/index.js:560-627` —— 先用 `ctx.attachments.saveImage({data, mediaType:'image/png', name})` 得到 ref，再在 `render` 里 `content.push({type:'image', attachment: ref})`。
  - `ImageAttachmentRef` 形状：`{ attachmentId, mediaType, bytes, width, height, name? }`。
  - 图片限制（`dsh-attachment-local/src/index.ts:34-58`）：源文件 ≤50 MiB；像素 ≤64,000,000；单边 ≤65,535；**归一化后 ≤2048×2048、单边 ≤8192、≤4 MiB**；每条消息 ≤20 张、合计 ≤200 MiB。PNG/JPEG/WebP/GIF。
  - 模型侧：`ImageBlock` 只带 durable 引用，字节走 attachment 服务（`dsh-llm/src/types.ts:86-96`）。
- **流式进度 / 部分结果**（✅已核实：**不存在**）：
  - `dsh-tools/src/events.ts` 只有 `tools/pre-execute` / `tools/execute` / `tools/post-execute` / `tools/result` / `tools/change`，**没有任何 progress 事件**；
  - 客户端能拿到的「进行中」只有**参数流式生成**阶段：`assistant-stream` 的 `tool-call-delta`（`dsh-llm/src/types.ts:500`），Conversation 把它投影成 `phase: 'preparing'` + 懒读取的 `PartialArguments`（`dsh-client-ui-conversation/src/client/contract/records.ts:289-298`）；
  - `execute` 一旦开始，直到 `tool/result` 落盘前**没有中间态**。
  - **变通（🟡推断，需实测）**：
    a. 自建通道：Host 把中间帧写进内存队列，Client 用 `connection.rpc` 或 SSE long-poll 拉，卡片自己渲染「动作时间线」（这正是 Codex 时间线的做法）；
    b. 把长动作拆成多次工具调用（每步一次 `tool/result`，卡片按 callId 归组）；
    c. 借用 `ctx.jobs` / `terminal` 的输出流（它们有独立的 streaming 面板），但拿不到 tool 卡片上下文；
    d. `appendPluginRecord`（`dsh-session/src/index.ts:498`）可写 `plugin:` 记录，但官方标注**仅限 DSH 实验包**，且 Session 格式迁移只 best-effort 保留（`references/practices.md:21`）——不建议依赖。
- 条件注册：`register(definition, { when: ({agent, modelSelection, signal}) => boolean })`（`dsh-tools/README.md:66-71`）。
- 策略钩子：`ctx.tools.restrict()`（只能减）、`ctx.tools.guard()`（只能拒，同步、单调）、`tools/pre-execute` 返回 `{kind:'ask', reason, displayReason}`。

### 2.2 命令（✅已核实）

`dsh-commands/README.md:33-52`：

```js
ctx.commands.register({
  name: 'codex',                       // 小写 [a-z0-9_-]
  description: 'Open the Codex panel',
  input: { hint: '<action>' },
  handler: ({ agent, rawInput, attachments }) => ({ kind: 'success', text: '…' }),
})
```

- Client 侧调用：`ctx.remote.commands.execute(sessionId, line, [])`（`dsh-api-session-controller/src/client/sessions/session.ts:414`）——这就是 `references/user-actions.md` 说的「UI 动作 + Agent 工具共用同一 Host 方法」的桥。
- 命令可声明 `input.attachments` 接收图片/文件。

### 2.3 审批 / 确认卡片（✅已核实）

- **Host 侧请求**：`ctx.approval.request({ agent, toolName, callId?, reason?, displayReason?, signal })` → `'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'`；**要求 turn 已开启**，否则抛错（`dsh-user-approval/src/index.ts:242-244`、`dsh-user-approval/README.md:50-56`）。
- **或走工具策略**：`tools/pre-execute` 返回 `{ kind: 'ask', reason?, displayReason? }`（`dsh-tools/src/contracts.ts:375-379`）。
- **Client 侧展示**：`@deepseek-ai/dsh-client-ui-approval` 已接管——`ctx.remote.$on('approval/request')` 把请求包成 `PendingApproval`，注册进 `ctx.uiSession.registerPendingInteraction`，然后通过 **`conversation.composer` chain 槽**（`select: p => p instanceof PendingApproval ? p : null`，`priority: 1`）接管整个 composer 渲染 `ApprovalPanel`（`dsh-client-ui-approval/src/client/index.ts:93-109`）。
- 可复用/可替换的卡片：
  - `conversation.approval.card` 是 **slot factory**，入参 `ApprovalCardInput`（`requestKey/title/description/warning/subject/callId/allowLabel/canAnswer/onAllow/onReject/onAlways`）——**可以直接调用工厂渲染 Codex 风格卡片**（`dsh-client-ui-approval/src/client/contract/slots.ts:35-43, 206-230`）；
  - `conversation.approval.detail` single 槽（被 `dsh-client-ui-chat` 的 `ApprovalCommand` 占用），用于展示关联的工具调用详情。
- **建议**：要「像素级 Codex 审批弹窗」，最稳的是自己注册一个 `conversation.composer` chain 条目（`priority` 比 1 更小以抢占），在 `select` 里识别**自己工具**的 `PendingApproval`（按 `toolName` 过滤），渲染自定义卡片，但**答案仍通过 `PendingApproval.answer()` 回传**——这样审批授权语义仍是 Host 的，不会绕过 fail-closed 策略（`references/user-actions.md:11`：授予/确认权限的动作必须 user-only）。

### 2.4 会话与 turn 生命周期事件（✅已核实）

**Session 事件**（`dsh-session/src/types.ts:287-436`，全量白名单 `dsh-session/src/known-event-types.ts:22-86`）：
`turn/start`、`turn/end`（带 `reason`）、`step/start`、`step/end`、`user/message`、`developer/message`、`system/message`、`assistant/message`（带 `stream`/`usage`/`interrupted`）、`assistant/attempt`、`tool/call`（`{turn, step, callId, name, arguments}`，arguments 是**原始 JSON 字符串**）、`tool/result`（`{turn, step, message, error?, meta?}`）、`tool/ptc-dispatch`、`request/header`、`request/context`、`compaction/*`、`approval/asked`、`approval/decided`、`approval/policy`、`todo/write`、`workspace/changes`、`session/title` …

**Agent 事件**（`dsh-agent/src/runtime-types.ts:291-430`）：
`agent/created`、`agent/disposed`、`agent/status`、`agent/pre-step`(waterfall)、`agent/request`(waterfall)、`agent/request-error`、`agent/assistant-stream`、`agent/turn-stopping`(waterfall)、`agent/error`。

**Session 服务事件**（`dsh-session/src/index.ts:56,79`）：`session/created`、`session/event`、`session/disposed`。

**工具管道事件**：见 2.1。

**可转发到 Client 的事件**（✅已核实，白名单仅 31 项）：`dsh-api-remotes/src/remote-events.ts:27-59`。与 Codex 相关的是 `approval/request`(waterfall)、`user-questions/request`(waterfall)、`api-session/*`、`cordis/*`。**插件不能自造事件名**——`ctx.remote.$on` 的 key 就是这张表；要新增必须改上游 `API_REMOTE_FORWARDED_EVENTS`（`dsh-api-remotes/README.md:43-47`）。⇒ 自建 Host→Client 推送必须走 **RPC/SSE long-poll**，不能走 `$on`。

**性能建议**（`references/practices.md:26-29`）：不要订阅 `session/event` 后全量重扫；用 `ctx.sessionProjections.register(...)`（纯同步 fold，返回同引用即零成本），`view()` 值不变则抑制发布；等 `turn/end` / `assistant/message` / `tool/result` 这类持久事件，实时 token 用 `agent/assistant-stream`；**不要轮询 `agent/status`**。

### 2.5 配置与凭据（✅已核实）

- **配置**：`export const Config = z.object({...})`（schemastery）。运行期改写必须走 config editor：

```js
const entry = ctx.fiber.entry
const editor = ctx.get('configEditor')
if (!entry || !editor) throw new Error('Configuration cannot be saved in this profile')
await editor.edit(entry, current => ({ ...current, field: value }))
```

  普通字段改动会**重启插件**（`apply` 重建状态）；`.volatile()` 字段原地更新、用 `config.field.get()` 读（`references/configuration.md:5-11`）。
- **凭据**：`ctx.credentials`（`dsh-credentials/README.md`）。秘密（token、授权 grant）用 `ctx.credentials.modifyRecord()` 存成 record，**不要写进 config**；本地实现落 `$DSH_HOME/.credentials.yaml`（`dsh-credentials-local`）。`inject` 里声明 `credentials` 或 `ctx.get('credentials')`。
- 只读查询：`ctx.credentials.resolve(ref)` → `{value, source} | undefined`。

### 2.6 日志（✅已核实）

Cordis 标准 logger：`ctx.logger.debug/info/warn/error(...)`。实证：`dsh-session/src/index.ts:415,1386`、`dsh-cua/src/index.ts:337`（`ctx.logger.debug(message)`）。无独立日志文件约定，输出到 Host 进程 stdout/Desktop 日志。

### 2.7 其它高价值 Host 面

| API | 用途 | 证据 |
|---|---|---|
| `ctx.systemPrompt.section({name, order, text})` | 给模型加系统提示段（名称唯一，order 升序拼接） | `dsh-system-prompt/src/index.ts:53-60,485` |
| `ctx.webServer.register({kind:'exact'|'prefix', path, handler})` | 注册 HTTP 路由（`req,res` 自己写响应）；`registerUpgrade` 注册 WS | `dsh-host-webserver/src/index.ts:48-56,445-483` |
| `ctx.connection.rpc.handle(channel, handler)` | 注册带鉴权的逻辑 RPC 通道；Client `ctx.connection.rpc.call(channel, endpoint, payload)` | `dsh-client-connection/src/rpc.ts:178-203, 294-309` |
| `ctx.connection.fetch.register({path, methods, requestBody, fetch})` | `/api` 下精确 Fetch 路由（可流式 body） | 同上 `:152-176` |
| `ctx.connection.requestRejection(req)` / `admit(req)` | 给自己注册的 webServer 路由补上 Host/Origin + 浏览器 Cookie 鉴权（**必须做**，否则裸奔） | `dsh-client-connection/src/rpc-host.ts:122-130` |
| `ctx.attachments.saveImage(...)` | 存图拿 `ImageAttachmentRef` | `dsh-attachment/src/index.ts:116-186` |
| `ctx.sessionProjections.register(...)` | 从 session log 派生每会话状态，给 Client 用 | `references/practices.md:26-27` |
| `ctx.effect(fn, label)` / `ctx.on(event, fn)` | 一切注册的生命周期归属 | `docs/user/develop/basic/index.md:66-85` |
| `ctx.inject([...], scope => ...)` | 可选依赖延迟激活 | `references/practices.md:20` |
| `ctx.computerUse.register(name)` / `ctx.browserUse`（如存在） | 独占式 provider 槽（第二个注册会抛） | `dsh-computer-use/src/index.ts:35-45` |
| `cordis_inspect_list` / `cordis_inspect_query` 工具 | 运行期只读查询 Service 方法/Event 模式/Config schema/theme token/Client slot 树 | `dsh-tool-cordis/src/index.ts:22-77` |

> 注意：`cordis_inspect_*` 在本会话**不可用**（工具表里没有），因此本报告中所有「Service 方法/Event 模式」均来自源码原文而非运行期 inspect。**Slot 树同样未做运行期 inspect**，而是直接读 `dsh-cordis-client-runner/src/client/slot-catalog.ts`（32 万字符的**生成式全量 slot 契约**，含 kind/scope/owner/occupants/replaceRisk/example），可信度等价于 inspect。

---

## 3. Client 侧 UI 扩展点完整清单

### 3.1 组件模型（✅已核实）

- **React 18**（不是原生 DOM，不是 Web Components）。组件签名是普通函数组件，props 由框架在渲染点组装（`docs/subsystems/slots.md:85-102`）。
- props 组成：
  | 来源 | 类型 |
  |---|---|
  | owner 值 + scope 标准值 | `PropsRuntime<K>` |
  | 已授权的子槽渲染器 | `PropsRenderSlots<S>` |
  | 共享视图 store | `PropsStore<H>`（`useStore` + actions） |
  | 注册时 `inject` 返回的私有数据/回调/hooks | `InjectFace<I>` |
  | locale 字典 | `PropsLocale<N>`（`t`） |
  | chain 选中值 | `matched` |
  | hoc 包裹内容 | `children` |
- **标准 props（跨槽可用）**（`docs/subsystems/slots.md:107-118`）：`useSessions`、`useSessionStatus`、`useSessionRetainInfo`、`useSessionAccess`、`useWorkspaces`、`useWorkspaceAccess`、`useRemoteAccess`、`usePanelInfo`、`useResource`、`useContextMenu`；`session` scope 额外有 `sessionId`、`useSession`、`useProjection`、`useAccess`、`useConversation`、`useInput`、`inputActions`、`useChat`、`useTrajectory`。
- **组件永远拿不到 `ctx`**：服务/模型对象只能留在 `apply` 闭包里，通过 `inject` 投影成回调或 observable（`docs/subsystems/slots.md:101`）。

### 3.2 Slot 机制（✅已核实）

四种 cardinality（`docs/subsystems/slots.md:56-69`）：

| kind | 语义 | 能否叠加 |
|---|---|---|
| `single` | 一个格子，priority 最小的赢 | ❌ 注册即替换（会连带摧毁它声明的子槽） |
| `list` | 按 `id` 分格，`order`→`priority`→注册序排序 | ✅ 纯追加 |
| `keyed` | owner 用 `entryKey` 派发，同 key 覆盖 | ❌ 同 key 替换，新 key 追加 |
| `chain` | 每个 entry 提供纯 `select(owner)`，首个非 null 的渲染 | ✅ 按 `priority` 选举 |
| `hoc` | 包裹 owner 内容，`order` 升序最外层 | ✅ 可包装（**唯一能包装的机制**） |

三种 scope：`root`（全页一个实例）、`session-maybe`（可无会话渲染）、`session`（必须有会话绑定，切会话会 remount）。

注册 API：

```js
ctx.slots.inject(slotName, () => ctx.slots.register({
  name: slotName,
  key: '<keyed 用>', id: '<list/hoc 用>', order: 10, priority: 100,
  locale: 'myNs',                      // 自动获得 t
  store: createMyStore,                // 自动获得 useStore
  children: { 'child.slot': { kind: 'single', scope: 'session' } }, // 声明并独占子槽
  inject: (sessionId, actions) => ({ hooks: { mySource }, onDo: ... }),
  select: owner => …,                  // chain 用
}, MyComponent))
```

- **`priority` 语义**：数值**越小越优先**（`dsh-web-frontend/dist/assets/index-Ciz7DZxv.js` 中 `c.sort(... (d,f)=>(d.options.priority??0)-(f.options.priority??0) ...)`，**缺省 0**）；官方内置件普遍**不写 priority（=0）**，覆盖者必须写 **负数**（如 `dsh-cua/src/client/mount.ts:40` 用 `-1`，`dsh-client-ui-subagent/src/client/index.ts:112` 用 `-10`）。
- **同 key 同 priority 的胜者是「先注册的」**：`entriesOfSlot()` 遍历已按 priority 稳定排序的 `t.entries`，用 `Set` 去重后**首次出现的那个 entry 就是 winner**（`const i=[],n=new Set; for(const o of t.entries){ … n.has(l)||(n.add(l),i.push(o)) }`）。⇒ **`tool.call.toolview` 的 key 全是 priority 0**（已核实：12 个内置 toolview 文件全部没有 `priority` 字段），所以：
  - 注册 **`priority: -1`（或任何负数）** 就能**稳定替换**官方同名工具卡片；
  - 注册 `priority: 0` 会因为「官方先注册」而**失效（永远不渲染）**；
  - 这一点极易踩坑，务必显式写负数。
- **动态包（cordis_define）会自动分配负数 priority**，即动态注册总是抢占（`dsh-cordis-client-runner/src/client/runtime.ts:183,424`：`allocatePriority: () => --this.nextPriority`）。**静态安装的插件没有这个待遇**，必须自己写负数。
- **子槽声明唯一**：同一子槽被第二个 entry 声明会**激活时抛错**（`slot "x" is already declared (by …)`，见 shell bundle `registerFactory` 校验与 `dsh-client-ui-tool/src/client/contract/slots.ts:36-40` 的注释）。
- **不要注册 `root`**：会整页只剩你的组件（`dsh-client-ui-renderer/src/client/registry.ts:29-46`）。

### 3.3 完整 Slot 清单（✅已核实，116 项，来自 `dsh-cordis-client-runner/src/client/slot-catalog.ts`）

下表按「本任务相关度」分组；`风险` 列＝`replaceRisk`（`none` 可安全追加 / `shadows-shipped-ui` 替换即顶掉官方 UI / `wraps-owner-content` 可包装）。

#### A. 框架 / 外壳

| Slot | kind | scope | 风险 | 位置 / 用途 |
|---|---|---|---|---|
| `root` | single | root | shadows | **不要碰**（AppFrame 占位，整页树） |
| `sidebar` | single | root | shadows | 左栏整体（SidebarRoot） |
| `main` | keyed | root | shadows | 中间主面板；`key='conversation'` 是对话，**其它 key 可加自己的整页** |
| `rightbar` | single | root | shadows | 右栏整体（RightbarRoot） |
| `shell.bottom` | single | root | shadows | **全宽底部条**，占高度（`AppFrame.tsx:325-327`） |
| `shell.overlay` | list | root | none | **frame 级浮层**，`position:absolute; inset:0; z-index:20; pointer-events:none`，子元素 `pointer-events:auto`（`AppFrame.module.css`） |
| `shell.leading` | single | root | shadows | 窗口左上 chrome（拖拽区旁） |
| `main.conversation` | single | session-maybe | shadows | 对话外壳 |
| `rightbar.session` | single | session | shadows | 右栏的会话内容子树 |

#### B. 会话头部 / 状态栏

| Slot | kind | scope | 风险 | 用途 |
|---|---|---|---|---|
| `conversation.header` | single | session-maybe | shadows | 常驻导航头（含 leading + session.header） |
| `conversation.header.leading` | single | root | none | 标题前的全局导航 |
| `conversation.session.header` | single | session | shadows | 会话标题+动作+View 导航 |
| `conversation.session.header.actions` | list | session | none | **标题旁动作**（agent-preset、jobs、terminal 都在这） |
| `conversation.session.header.utilities` | list | session | none | **右侧工具**（schedule 等） |
| `conversation.session.header.corner` | single | session | shadows | 最右角单个控件（右侧栏展开按钮占位） |
| `conversation.session.header.lineage` | single | session | shadows | 面包屑标题替换 |
| `conversation.session.header.views.actions` | list | root | none | View 标签行的 More 菜单 |

#### C. Composer（输入区）

| Slot | kind | scope | 风险 | 用途 |
|---|---|---|---|---|
| `conversation.composer` | **chain** | session | none | **接管整个 composer**（审批/提问/子代理只读都用它）；`select({sessionId, session, pendingInteraction})` |
| `conversation.composer.bar` | single | session-maybe | shadows | 常驻输入条本体（InputBar） |
| `conversation.input.dock` | list | session | none | 输入卡**上方**全宽条（队列、Todo） |
| `conversation.input.overlay` | list | session | none | 输入卡**内部**浮层（命令菜单） |
| `conversation.composer.dock` | list | session | none | 输入卡**下方**环境条（Activity/Usage 胶囊） |
| `conversation.input.left` / `.right` | list | session | none | 工具行左右紧凑控件 |
| `conversation.input.activity` | single | session | shadows | 模型选择器与发送之间的单个动作 |
| `conversation.input.permission` / `.plan` / `.model` | single | session | shadows | 权限/计划/模型选择器 |
| `conversation.input.attachments` | single | session-maybe | shadows | 草稿附件栏 |
| `conversation.approval.detail` | single | session | shadows | 审批关联的工具详情 |

#### D. Chat / 工具调用（★核心）

| Slot | kind | scope | 风险 | 用途 |
|---|---|---|---|---|
| `conversation.chat.node` | keyed | session | shadows | Chat 行派发（`key`: `user`/`assistant-step`/`tool-call`/`turn-tail`/`command`/…） |
| **`tool.call.toolview`** | **keyed** | **session** | —（可替换） | **★ 工具调用卡片**：`key = <wire tool name>`。**注册同名 key + `priority: -1` 即替换**（内置件 priority 全是 0，见 3.2）；未注册走 `GenericToolCard`。owner props 见下 |
| `tool.call.images` | single | session | shadows | 工具结果里的图片画廊（被 `dsh-client-ui-attachment` 的 `MessageImages` 占用） |
| `conversation.chat.turnTail` | list | session | none | 一轮结束后追加内容（deliverables、plan 在这） |
| `conversation.chat.assistant-actions` | list | session | none | 助手消息动作条 |
| `conversation.chat.message.images` / `.user.images` / `conversation.trajectory.images` | single | session | shadows | 各处的图片组 |
| `conversation.chat.flow` | single | session | shadows | 整条滚动流 |
| `conversation.chat.markdown.fence` | **hoc** | session | wraps | Markdown 代码块包裹层（按语言 keyed） |
| `conversation.view` | list | session | none | 顶部 View 标签（Chat / Trajectory / 自定义） |
| `conversation.user.text.node` | keyed | session | shadows | 用户文本内联渲染节点 |

**`tool.call.toolview` 的完整 owner props**（`dsh-client-ui-tool/src/client/contract/slots.ts:56-88`）：

```ts
{
  useDisclosure: () => { expanded, setExpanded, toggle },  // 每个调用独立展开态，Turn 折叠时重置
  callId: string,
  toolName: string,
  cwd?: string, home?: string,
  openFile: (path, { line? }) => void,       // → 右栏文本预览
  loadImage: (ref) => Promise<string>,        // Gateway 授权的图片 URL
  inspect?: () => void,                       // → Trajectory 视图
  phase: 'preparing' | 'start' | 'result',
  block: PreparingToolCall | StartedToolCall | ToolResultNode,
}
```

- `phase === 'preparing'`：参数还在流式生成，`block.args` 是懒读取器（`argsRaw` 是原始字符串，`args` 每帧增长）。
- `phase === 'start'`：`tool/call` 已落盘，`block.args` 可完整读。
- `phase === 'result'`：`block.content`（`ContentBlock[]`，可能含 `{type:'image'}`）、`block.isError`、`block.error`、`block.meta`（= 你 `presentationMeta` 投影的 JSON）。
- **能否「包装」某工具卡片？不能**。`keyed` 只有同 key 覆盖，没有 hoc。可行变通：
  1. 直接**替换**该 key，在你自己组件内部复用官方卡片的 DOM/CSS 结构（官方允许「抄 markup + CSS」，但**禁止 import 其包**，`references/practices.md:35`）；
  2. 用 `conversation.chat.markdown.fence`（hoc）—— 只对 Markdown fence 有效，对工具卡片无效；
  3. 用 `conversation.chat.node` 的 `key='tool-call'` **整体替换 ToolCallTree**：能拿到整棵调用树（含 PTC 递归 `subCalls`），但要自己重写全部工具视图 + `data-chat-anchor-key` / `data-chat-call-id` DOM 契约，风险最高（`dsh-client-ui-tool/README.md:78-80`）。

#### E. 右侧 Sidebar（★in-app browser 载体）

| Slot | kind | scope | 风险 | 用途 |
|---|---|---|---|---|
| `sidebar.right.pane.tab` | keyed | session | none | **tab body**，`key = tab type 的 id`；props 含 `useTabInfo()` → `{sidebar:{expanded,fullscreen}, panel:{id,isFloating}, tab:{id, visible, navigation, signal, actions:{openResource,openTab,close,bindCommands}}}` |
| `sidebar.right.pane.tab.title` | keyed | session | none | tab 标题（可选） |
| `sidebar.right.tab.guide` | chain | session | none | 替换 guide 页内容 |
| `sidebar.right.tab.guide.entry` | keyed | session | none | guide 卡片 |
| `sidebar.right.tab.guide.actions` | list | root | none | guide 的 More 菜单行 |
| `sidebar.right.tab.menu.item` | list | session | none | tab 右键菜单项 |
| `sidebar.right.tab.document*` | 多种 | session | — | 文档预览相关 |

Tab type 注册（`dsh-client-ui-sidebar-right/README.md:85-90`）：

```js
ctx.effect(() => ctx.sidebarRightTabs.register({
  id: 'codex.browser',          // 全局唯一（包名最佳）
  kind: 'codex-browser',        // kind 只允许 1 builtin + 1 extension
  patterns: ['*.html'],         // 可选：资源类型用 dsh-resource:// glob
  priority: 'extension',        // 'extension' | 'builtin' | 'fallback'
  canOpen: (address) => true,
  title: (address) => 'Codex',
  guide: [{ id: 'codex', label: 'Codex' }],
  keepMounted: true,            // 保留 DOM（Browser tab 就是这样）
}))
```

打开：`ctx.sidebarRight.openTab(kind, { params, paneId?, preferNewPane?, replaceTab?, revealIfOpened?, destination: 'sidebar'|'float' })`；会话内：`openTabIn(sessionId, kind, {params})`；还有 `active()`、`focus(tabId)`、`isExpanded()`、`toggleExpanded()`、`toggleFullscreen(target)`、`split(paneId?)`、`float(tabId, rect?)`、`dock(paneId)`、`close(tabId)`、`hide(tabId)`、`openTabs`（只读 inventory）、`mounted`（当前屏上会话 id 的 observable）、`focusedTarget(el?)`、`commandTarget(el?)`、`isTargetCurrent(target)`。

#### F. 左栏 / 设置 / 插件页

| Slot | kind | scope | 风险 | 用途 |
|---|---|---|---|---|
| `sidebar.panellist` | list | root | none | **左栏面板图标**，`id` 必须等于 `main` 的 key（这是加「整页」的正规路径） |
| `sidebar.panellist.actions` | list | root | none | 面板列表的 More 行 |
| `sidebar.panel.icon` | factory | root | none | 复用面板图标 |
| `sidebar.footer.action` | list | root | none | 设置旁的动作 |
| `sidebar.workspaces*` | 多种 | root | — | 会话树相关 |
| `sidebar.session.row.leading/.trailing/.hover` | list | root | none | 会话行装饰 |
| `sidebar.settings` | single | root | shadows | 设置入口 |
| `sidebar.brand.mark` / `.name` | single | root | shadows | 品牌区 |
| `sidebar.toggle.badge` | single | root | shadows | 折叠按钮上的角标 |
| `settings.section` | list | root | none | **设置页整页**（`id`+`order`+`label`） |
| `settings.section.icon` | list | root | none | 设置导航图标（`id` 对齐 section） |
| `settings.general.item` | list | root | none | 通用设置里的单行 |
| `settings.plugins.tab` | list | root | none | Plugins 页的 tab |
| `settings.header` / `settings.close` / `settings.trigger` / `settings.launcher` | single | root | shadows | 设置外壳 chrome |
| `settings.action` | list | root | none | 设置页头动作 |
| `settings.onboarding` | list | root | none | 引导步骤 |
| `plugins.item` / `plugins.tab` / `plugins.add.actions` | list | root | none | 插件页 |
| `plugins.bundle.config` / `plugins.bundle.activation` | keyed | root | shadows | **按包名给「你的插件详情页」加配置面板/启用引导** |
| `plugins.row.config` | keyed | root | none | 插件行的内联配置 |
| `plugins.detail.section` / `.actions` / `.badge` | list | root | none | 插件详情页扩展 |

#### G. 上下文菜单

`contextMenu.content` / `contextMenu.icon`（keyed, root, shadows）。

#### H. 其它

`conversation.hero.*`（空白首页）、`conversation.user.text.node`、`conversation.chat.text-interaction`、`deliverables.*`、`workspace.*`、`workspace.toast` / `workspace.toast.content`、`rightbar` 等。

### 3.4 主题 token（✅已核实）

- **命名空间**：`--dsw-*`（Design tokens），共 **237 个 `--dsw-alias-*` / `--dsw-static-*`**，定义在 `$DSH/.../dsh-client-ui-theme/src/styles/design-platform.css`（512 行）。
- **亮/暗切换**：`body[data-ds-dark-theme]` 选择器覆盖同名变量；`html[data-ds-theme-source]` 发布 `light|dark|system`（`dsh-client-ui-layout/src/client/theme-presenter.ts:17-28`）。⇒ **你的 CSS 只需要用 `var(--dsw-alias-*)`，不用写两套颜色**。
- **常用 token 分组**（节选，全量见上述文件）：
  - 背景：`--dsw-alias-bg-base`、`bg-layer-1/2/3`、`bg-overlay`、`bg-mask-1/2/3`、`card-fill`、`hovercard-bg`
  - 文本：`--dsw-alias-label-primary/secondary/tertiary/caption/dimmed/on-color`、`label-primary-inverted`
  - 边框：`--dsw-alias-border-l1/l2/l3/l4`、`border-selected`、`border-inverted`
  - 按钮：`--dsw-alias-button-primary-fill/hover`、`button-elevated-fill`、`button-floating-fill/hover`、`button-ghost-active-*`、`button-tool-bar-fill/hover`
  - 状态：`--dsw-alias-state-success-primary/secondary/tertiary`、`state-error-primary/secondary`、`state-warn-label`、`state-idle-primary`、`state-business-primary`、`state-done-primary`
  - 交互：`--dsw-alias-interactive-bg-hover`、`hover-accent`、`hover-danger`、`bg-active`
  - 代码/diff：`--dsw-alias-markdown-code-block`、`inline-code`、`code-diff-added/deleted`、`file-diff-*-bg/gutter/marker`
  - 滚动条：`--dsw-alias-scrollbar-bg-l1/l2`、`hover-l1/l2`
- **排版 token**：`--dsw-font-{xl-24,l-20,m-18,base-16,s-14,xs-13,xxs-12,xxxs-11}` + `-strong-` 变体，每个都有 `-font-family/-font-weight/-font-size/-line-height/-font-style`；`--dsw-font-markdown-*` 一整套。
- **几何/阴影**：`--dsw-radius-{xs4,sm8,md12,lg16,xl20,panel28}`、`--dsw-shadow-lv1/2/3`、`--dsw-elevation-{stroke,panel,prominent,soft}`、`--dsw-focus-ring-{width,color}`、`--dsh-hairline-width`（DPR 感知）、`--dsw-corner-shape`。
- **字体轴（body 上的运行时变量）**：`--dsh-content-font-size`、`--dsh-code-font-size`、`--dsh-terminal-font-size`、`--dsh-font-family-text`、`--dsh-font-family-code`、`--dsh-font-family-terminal`（`theme-presenter.ts:31-45`）。
- **内置字体**：Montserrat woff2（300/400/500，`brand-font.css`）、KaTeX 字体集（`dsh-web-frontend/dist/assets/fonts/`）、Shiki 主题（`shiki.css`）。
- **主题服务**：`ctx.theme.getTheme()` → `{preference, active:{id,colorScheme,tokens}}`；`ctx.theme.register({id,colorScheme,tokens})`；**`ctx.theme.overrideTokens(source, {token: {light, dark}})`** 可叠一层覆盖（对整页生效，慎用，`dsh-client-ui-theme/src/client/index.ts:354-397`）。
- 官方要求：**只能用 `--dsw-alias-*` token，字面颜色只用于插图**；token 改名只会「外观退化」而不会「渲染失败」（`references/practices.md:34`）。

### 3.5 Host ↔ Client 通信方式（✅已核实）

| 方式 | 适用 | 代码 |
|---|---|---|
| **Slot 标准 props / 投影** | 会话数据只读展示 | `useSession` / `useChat` / `useConversation` / `useProjection`；Host 侧 `wire.view` 声明投影（`references/practices.md:38`） |
| **`ctx.remote.$on`** | 只对**白名单 31 个事件**生效（`approval/request`、`api-session/*`、`cordis/*` …） | `dsh-api-remotes/src/remote-events.ts:27-59` |
| **命令（推荐用于 UI→Host 动作）** | UI 触发一个 Host 操作 | Client `ctx.remote.commands.execute(sessionId, '/cmd args', [])`；Host `ctx.commands.register(...)` |
| **通用 RPC 通道** | 自建双向请求/响应 | Host `ctx.connection.rpc.handle('/codex', (endpoint, payload, signal, peer) => …)`；Client `ctx.connection.rpc.call('/codex', 'ep', payload)`。通道名 `^/[A-Za-z0-9._~-]+$`，端点段 `^[A-Za-z0-9_$.-]+$`（`dsh-client-connection/src/rpc.ts:11-12, 395-399`） |
| **精确 Fetch 路由** | 大 body / 流式 / 非 JSON | Host `ctx.connection.fetch.register({path:'/api/codex/x', methods:['POST'], requestBody:'streaming', fetch})`；Client `fetch('api/codex/x')` |
| **裸 webServer 路由 + long-poll**（sidebar-control 的做法，最省事） | Host→Client 推送命令 | Host `ctx.webServer.register({kind:'exact', path:'/codex/poll', handler})`，handler 里用 `ctx.connection.requestRejection(req)` 鉴权，然后挂一个 pending waiter；Client `fetch('codex/poll', {method:'POST', body, credentials:'same-origin'})` 长轮询。参考 `dsh-sidebar-control/index.js:479-516` + `client.js:1748-1815` |

> **推荐组合**（对应 Codex 的「工具调用 + 实时动作时间线」）：Host 工具 `execute` 内把每一步 `{step, action, screenshotRef, ts}` 推进内存队列；Client 卡片挂载时用 `/codex/poll`（或 RPC stream）订阅 `callId` 的帧，渲染时间线；最终 `tool/result` 落盘后卡片切到「已完成」静态态。这样既不违反「session log 是唯一真相」，也不需要伪造事件类型。

### 3.6 客户端不可做 / 会崩的事（✅已核实）

- ❌ `require('@deepseek-ai/dsh-client-ui-primitives')` 等 Harness Client 包 —— 版本漂移；抛错会让 slot entry **崩成空白**并打 `slot entry crashed in '<slot>'`（`references/practices.md:35`）。
- ❌ 替换 `root`、或在 `document.body` 再挂一个应用。
- ❌ 在组件外写 DOM、往 `document.body` append（除非是 fixed overlay 的 portal，官方明确要求 composer 内的 fixed 层必须 portal 到 body）。
- ❌ 读别的插件的 DOM/CSS/组件源码来估算位置 —— 必须选已经分配好空间的槽（`references/ui-plugin.md:13`）。
- ❌ 用 iframe 承载自己的面板页（iframe 拿不到主题 token / 明暗切换 / `ctx.locale`，`references/practices.md:33`）。**唯一例外**：Electron webview/iframe 用来承载**外部网页**（Browser tab 就是），那是另一回事。

---

## 4. 内置 Sidebar Browser 的能力与 API

### 4.1 它是什么（✅已核实）

- 包：`@deepseek-ai/dsh-client-ui-sidebar-browser`，注册一个 right-sidebar tab type：
  - `BROWSER_KIND = 'browser'`（`kind`，`openTab` 用这个）
  - `BROWSER_ID = '@deepseek-ai/dsh-client-ui-sidebar-browser'`（`id`，也是 `sidebar.right.pane.tab` 的 keyed 派发键）
  - `multiple: true`、`priority: 'builtin'`、`guide: [{id:'new', commandId:'browser.new'}]`
  （`src/client/definition.tsx:11-31`、`index.ts:18,74,83,103`）
- **Desktop 用 Electron `<webview>`**（原生历史、保留页面）；**Web 用 sandboxed `<iframe>`**（应用自己管历史）。「The package never injects Electron or Node access into visited content.」（`README.md:12`）
- **默认启用条件**：Web profile 里 `disabled`，只有 desktop profile 启用（`dsh-web-app/cordis.patch.yml:318-321`：`disabled: !!js "ctx.get('profileContext')?.name !== 'desktop'"`）。本机是 desktop ⇒ **可用**。

### 4.2 Desktop `<webview>` 的宿主约束（✅已核实）

- 主窗口 `webPreferences.webviewTag = primary`（仅主窗口 true，`$APP/lib/main.js:20274`），其余窗口 `false`。
- 每个 guest 必须先由主进程发放 **lease + partition**（`dsh-desktop-host` 的 `browserGuests.acquire(owner, workspace)`，IPC `dsh-desktop:browser-acquire`）；`will-attach-webview` 里逐项校验 lease/owner/partition，不匹配直接 `preventDefault()`（`$APP/lib/main.js:18151-18178`）。
- attach 后强制：`nodeIntegration:false`、`contextIsolation:true`、`sandbox:true`、`webSecurity:true`、`webviewTag:false`、`plugins:false`、`disableDialogs:true`、`devTools: !app.isPackaged`。
- 权限全拒：`setPermissionRequestHandler(() => callback(false))`、`setPermissionCheckHandler(() => false)`、`setDevicePermissionHandler(() => false)`（`$APP/lib/main.js:18234-18238`）。
- 下载被拒（`session.defaultSession.on('will-download')` 统一处理）；popup 由 `setWindowOpenHandler` 转成「在 Sidebar 新开 tab」或 deny。
- 存储：按 workspace CWD 共享 process-local partition；**Cookie/Web Storage 不跨应用重启**（`README.md:110`）。
- 地址策略：只接受 http/https（含 loopback），拒绝 `file:`、`javascript:`、`data:`、`blob:`、带凭据 URL、DSH 自身 origin（`README.md:59`）。

### 4.3 Web `<iframe>` 的沙箱（✅已核实）

`src/client/view/IframePresentation.ts:7`：

```
sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox"
```

- 工具栏可临时去掉 sandbox（不持久），会有琥珀色警告。
- 跨域目标读不到 DSH DOM/storage/API；**跨域 iframe 的 DOM 也读不到** ⇒ Web 模式下无法做 DOM 级自动化（只能靠 `postMessage`，而目标站点不会配合）。
- `X-Frame-Options` / CSP `frame-ancestors` 拒绝嵌入的站点无法使用。

### 4.4 插件能怎么驱动它（✅已核实）

- **导航 API**（Client）：`ctx.sidebarRight.openTab('browser', { params: { url } })`、`openTabIn(sessionId, 'browser', {params})`、`active()`、`focus(tabId)`、`isExpanded()`、`toggleExpanded()`、`toggleFullscreen()`、`close(tabId)`、`openTabs`（inventory）——`dsh-client-ui-sidebar-browser/README.md:43`、`dsh-client-ui-sidebar-right/README.md:93-105`。
- **DOM 契约**（用于取到 guest 元素）：
  - `webview[data-sidebar-browser-frame]`（Desktop）/ `iframe[data-sidebar-browser-frame]`（Web），`data-sidebar-browser-frame` 值分别为 `webview` / `iframe`（`ElectronWebviewPresentation.ts:55`、`IframePresentation.ts:76`）；
  - `[data-sidebar-right-session="<sessionId>"]`、`[data-sidebar-right-tab="<tabId>"]`、`[data-sidebar-right-occurrence]`、`[data-sidebar-right-panel="push|fullscreen"]`（`SidebarRight.tsx:223-224,344-345`）。
- **Desktop guest 可用能力**（Electron `<webview>` 标准 API，sidebar-control 已实证）：
  `loadURL`、`getURL`、`getTitle`、`isLoading`、`canGoBack/Forward`、`goBack/Forward`、`reload`、`clearHistory`、`executeJavaScript(code, userGesture)`、`sendInputEvent({type:'keyDown'|'char'|'keyUp', keyCode, modifiers})`、`focus()`、`capturePage(rect?)`（返回 NativeImage，可整页拼接）。
- **限制**（`README.md:102-111` + sidebar-control 实践）：
  - **tab 隐藏时 `capturePage` 得到空白** —— 必须先 `focus(tabId)` + `toggleExpanded()` 让它可见（`client.js:835-878`）；
  - 后台会话的 Sidebar 可能未挂载 ⇒ 打开 tab/截图前必须把该会话切到屏上（`sessionIsOnScreen`，`client.js:724-732`）；
  - 不支持 `file:`；不支持下载；弹窗/模态/输入锁在 sandbox 下被拒；
  - 跨进程保留：Desktop tab 声明 `keepMounted: true`，切 tab/会话/折叠都保留 DOM，但**不保留页面内存/表单/历史栈**（重启后只能恢复 URL+标题）。

### 4.5 能否作为 Codex "in-app browser" 的承载体

**能，而且这是目前唯一正解**（✅已核实 + 🟡工程判断）：

- `dsh-sidebar-control` 已经证明完整链路可行：插件工具 → Host 队列 → Client long-poll → 驱动 webview → 回传截图（`D:\Projects\GitHubClone\dsh-sidebar-control`，v0.2.3，已安装在本机 profile 的 `dsh.profile.bundles` 里）。
- **但它不是「我们的」面板**：Codex 的 in-app browser 有自己的一整套 chrome（地址栏、前进后退、截图预览、动作高亮、DOM 树侧栏）。要做到像素级，需要：
  1. 要么**替换 Browser tab 的 body**（`sidebar.right.pane.tab` 的 `key = '@deepseek-ai/dsh-client-ui-sidebar-browser'`，同 key 替换）—— 但会失去官方 Browser 的 controller/store 接线，必须自己重建 webview lease 流程（`window.dshDesktop.browser.acquire(workspace)` + partition + `about:blank#<lease>` src），**风险高但可控**；
  2. 要么**新增自己的 tab type**（`kind: 'codex-browser'`），自己用 `<webview>`（Desktop）但**无法绕过主进程 lease 校验** ⇒ 必须复用官方 `BrowserPageFactory`/`ElectronWebViewImpl` 的 lease 获取路径（它们在官方包里，禁止 import）⇒ 实际上只能靠 `ctx.sidebarRight.openTab('browser', …)` **复用官方 tab**，然后把 Codex 风格 chrome 画在**自己的 `sidebar.right.tab.menu.item` / `sidebar.right.tab.guide` / 或者干脆用一个 `shell.overlay` 浮层**上。
  3. 或者：**自建一个 `main` keyed 面板**（整页），在里面放一个 `<iframe>`/`<webview>`。iframe 可行（Web/Desktop 都行）但没有原生历史；webview 需要 lease ⇒ 同样受限。
- **结论**：Codex 的「浏览器使用」体验，务实路径是 **(a) 复用官方 Browser tab 作为页面载体**（`openTab('browser', {params:{url}})` + DOM 契约驱动 + `capturePage` 截图）+ **(b) 用 `tool.call.toolview` 渲染 Codex 风格工具卡片与截图缩略图** + **(c) 用 `shell.overlay` / `conversation.session.header.actions` 放 Codex 风格的运行状态与动作时间线**。想 100% 自绘 Browser chrome，则必须整包替换 `sidebar.right.pane.tab` 的那个 key 并重建 lease 流程（🟡未实测，需先验证 `dshDesktop.browser.acquire` 能否被第三方插件直接调用 —— 从 preload 看它是暴露在 `window.dshDesktop.browser` 上的，理论上可以，但主进程会校验 `event.sender === 主窗口 webContents`，即**只能从主页面调用**，第三方 client 插件运行在主页面里 ⇒ **可以**）。

---

## 5. 「像素级还原 Codex UI」的平台限制与可行变通

### 5.1 无法覆盖 / 只能替换不能包装的区域

| 区域 | 限制 | 变通 |
|---|---|---|
| 整页树 `root` | single，替换即独占 | 不碰 |
| 左栏 `sidebar` / 右栏 `rightbar` / 中间 `main['conversation']` | single/keyed，替换会摧毁其子槽 | 用其内部 list 槽（`sidebar.panellist`、`sidebar.footer.action`、`sidebar.session.row.*`、`conversation.session.header.*`）；或用 `main` 的新 key 加整页 |
| 工具卡片「外层包裹」 | keyed 无 hoc | 替换同 key；或整体替换 `conversation.chat.node['tool-call']` |
| 会话头部 `conversation.session.header` | single | 用 `.actions` / `.utilities` / `.corner` / `.lineage` |
| Composer 本体 | `conversation.composer` 是 chain，可整体接管 | 用 chain + `select` 只在自己的 `pendingInteraction` 时接管，否则 `next` |
| 菜单/浮层层级 | `shell.overlay` 固定 `z-index:20`；`rightbar` 内容树用固定 stacking | 需要更高层就 portal 到 `document.body`（官方允许且要求） |
| Chat 行的折叠/分页/锚点 | Conversation 层拥有（`data-chat-anchor-key`、`data-chat-call-id`） | 若替换 `conversation.chat.node`，必须自己保留这两个 DOM 契约 |

### 5.2 样式隔离（✅已核实）

- **没有 Shadow DOM**，所有插件 CSS 全局生效。
- 官方要求：**容器和控件必须继承宿主主题**（只用 `--dsw-alias-*`）；字面色只用于「artwork」（`references/ui-plugin.md:13`、`references/practices.md:34`）。
- 注入方式：组件内渲染 `<style>`（卸载即移除），或 `ctx.effect(() => { const tag = document.createElement('style'); tag.dataset.plugin = '…'; document.head.append(tag); return () => tag.remove() })`（官方 theme 包的做法，`dsh-client-ui-theme/src/client/styles.ts:54-63`）。
- ⚠️ 因为没有隔离，**必须给自己的类名加前缀**（如 `.cxu-*`），否则会污染官方组件（`references/practices.md:35`）。
- ⚠️ 不能 `require` 官方 `ui-primitives`，但可以「抄 markup + CSS 类名并重命名」（同上）。

### 5.3 CSP / 安全策略（✅已核实）

- **安装版没有 CSP**：`dsh-host-webserver`、`dsh-host-frontend-static`、`dsh-web-app`、`dsh-client-connection`、`dsh-web-frontend` 里都搜不到 `content-security-policy`；Electron 主进程 `main.js` 也没有 `onHeadersReceived` / CSP 注入。⇒ **内联 `<style>`、`data:` 图片、`blob:` URL 都不会被 CSP 拦**。
- 但有 Electron 层的硬约束（主窗口）：`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webSecurity: true`、`devTools: true`。
  ⇒ 渲染进程**没有 Node/require/fs**；一切文件/进程能力必须通过 Host 插件（`ctx.fs`、`ctx.bash`、`ctx.subprocess`…）或 preload 暴露的 `window.dshDesktop`。
- `window.dshDesktop` 暴露的 API（✅已核实，`$APP/lib/preload-app.cjs`）：`protocolVersion`、`fileActions.{save, readClipboardImage}`、`browser.{acquire, release, onOpenRequested}`、`fileDrag.*`、`deviceInfo()`、`keyboard.*`、`updates.*`、`nativeTheme`、`window.*`、`locale`…；另有 `dshPlatform.open/setBounds/close`、`__DSH_DIRECTORY_PICKER__.pick`、`__DSH_HOST_PATHS__.pathFor`。
  **没有**通用的「截屏桌面 / 移动鼠标 / 读 AX 树」能力 ⇒ 电脑使用的原生操作**必须走 Host 侧**（Node/子进程/原生 addon），不能从渲染进程做。
- Desktop 的自定义协议 `dsh-app:` 已 `registerSchemesAsPrivileged({standard, secure, supportFetchAPI, corsEnabled, stream, codeCache})`，`/plugins/*` 请求被转发到 Host 并**强制 `cache-control: no-store`**（`dsh-client-modules/README.md:150`）。

### 5.4 字体加载（✅已核实，含一个硬限制）

- 内置可用：`Montserrat`（300/400/500，`brand-font.css` + woff2 在 theme 包里）、KaTeX 字体集、Shiki 主题。
- 用户自定义字体：通过 `--dsh-font-family-text/code/terminal`（用户设置写入 body inline 变量），插件**不该**去改。
- **插件自带字体文件的硬限制**：`/plugins/<pkg>/assets/*` 路由只服务 **`.svg/.png/.webp/.jpg/.jpeg`** 五种扩展名（`dsh-client-modules/src/assets.ts:17-23`），**woff2/ttf/otf 会被 404**。⇒ 想在插件里塞 Codex 的字体（如 Söhne / Inter）**不能走 assets 路由**。可行变通（🟡）：
  1. 用 `data:` URL 内联 base64 字体（体积大，且需要 CSP 允许——本机无 CSP，可行）；
  2. 用 `blob:` URL（Host 通过 RPC 发字节，Client `URL.createObjectURL`）；
  3. 退而用系统字体栈（Codex 实际渲染在 Windows 上也是 `Segoe UI` 系，与 DSH 默认栈 `-apple-system, BlinkMacSystemFont, 'Segoe UI', …` 高度接近）。
- 字体渲染差异是「像素级」最大的敌人：DSH 的 `font-weight: 510` 会被强制渲染成 500（`design-platform.css:1-3` 注释明确说明）。

### 5.5 图片尺寸 / 附件限制（✅已核实）

| 项 | 限制 | 证据 |
|---|---|---|
| 工具返回的源图 | ≤50 MiB | `dsh-attachment-local/src/index.ts:34` |
| 源图像素 | ≤64,000,000 | `:40` |
| 源图单边 | ≤65,535 px | `:46` |
| **归一化后**（落盘前重编码） | **≤2048×2048 px、单边 ≤8192、≤4 MiB** | `:54-58` |
| 每消息图片数 | ≤20 | `:36` |
| 每消息图片总字节 | ≤200 MiB | `:38` |
| 支持格式 | PNG/JPEG/WebP/GIF | `:188` |
| 插件 icon | ≤256 KiB，SVG/PNG/JPEG/WebP | `dsh-package-manifest/src/types.ts:15` |
| 插件详情预览图 | 每张 ≤5 MiB（`pluginManager.detailImageMaxBytes`） | `references/plugin-details.md:27` |
| 详情文档 | ≤1 MiB（`pluginManager.detailMaxBytes`） | `references/host-plugin.md:34` |
| RPC 请求体 | 默认 300 MiB（`maxRequestBodyBytes`），base64 后膨胀 | `dsh-client-connection/README.md:80` |

> 对截图的影响：Codex 的 Retina 截图（如 2560×1600）会被**归一化到 2048 以内**再给模型看；如果要做「像素级截图预览」，UI 端可以用 `attachmentId` 拿原图（`ctx.uiConversation.imageUrl(sessionId, ref)` → Gateway 授权 URL），但**模型看到的是归一化版本**。🟡

### 5.6 动画 / 交互细节

- CSS transition/animation 可用；`--ds-ease-in-out: cubic-bezier(0.4,0,0.2,1)`、`--ds-transition-duration: 0.2s` 等已在 `base.css` 里。
- `prefers-reduced-motion` / `prefers-contrast` / `colorScheme` 可被 `emulate` 影响，但插件应主动尊重。
- 焦点环：全局 `:focus-visible { outline-color: var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-width: 2px }`，且 `html[data-input-modality='pointer']` 下非可编辑控件不画环（`focus.css`）。抄 Codex 焦点样式时要遵守这个 gate，否则键盘导航体验会退化。

### 5.7 已核实 / 未核实清单

**✅ 已核实（直接读到源码或官方文档原文）**
- 包结构、manifest 字段、patch 方言、Host/Client 入口形式、locale/DETAIL/icon 规则
- 安装/启用流程、`restart-required` 语义、HMR 两个包的机制（stat-poll 500ms、`/plugins/events` SSE、`awaitWriteFinish` 2s）
- `defineTool` 全字段、图片附件返回方式、附件尺寸限制、无 progress 事件
- 命令注册、审批 `ctx.approval.request` 语义与 `PendingApproval` 客户端链路
- session/agent/tool 事件全名单、`ctx.remote.$on` 白名单 31 项
- 配置 editor、credentials、logger、systemPrompt.section、webServer 路由、connection rpc/fetch
- Slot 机制（5 种 kind / 3 种 scope / priority 方向 / 子槽唯一性 / 动态包负数 priority）
- **116 个 slot 的 kind/scope/occupants/replaceRisk**（来自生成的 `slot-catalog.ts`）
- `tool.call.toolview` 的 owner props 与替换语义
- 主题 token 全量名称与暗色切换机制
- Sidebar Browser 的 webview/iframe 双实现、lease 校验、权限全拒、DOM 契约、地址策略
- Electron 主窗口 webPreferences、无 CSP、`dsh-app:` 协议特权
- 插件 asset 路由只支持 5 种图片扩展名
- sidebar-control 的完整 long-poll + webview 驱动实现

**🟡 推断（需实测确认）**
- `pnpm run dev:web` 在本机安装版不可用（asar 无源码 checkout）⇒ 开发必然走「构建 + install + 重启/刷新」
- 自建 RPC/SSE 通道做「工具执行期动作时间线」可行且不违反 session log 唯一真相
- 第三方 client 插件可直接调 `window.dshDesktop.browser.acquire`（主进程校验的是主窗口 sender，插件运行在主页面）
- 整体替换 Browser tab body（同 key）可保留 lease 流程
- base64/blob 字体可绕过 asset 扩展名限制
- `priority: -1` 对 `keyed` 槽的抢占在实际渲染中生效（逻辑已从 `entriesOfSlot` + `sort` 源码完整读出，但未跑起来看）

**❌ 未核实（本会话限制）**
- **运行期 Slot 树 / theme token 列表未通过 `cordis_inspect_query` 核实**（本会话无 `cordis_inspect_*` 工具），仅读生成式 catalog 与源码
- **未做任何实际渲染验证**：本会话无可用 Harness 页面（`chrome-devtools` 只有 `about:blank`，直连 `http://127.0.0.1:50451` 返回 401，需要浏览器 Cookie）；因此所有「看起来会怎样」的判断均为静态分析
- 未验证「替换 `tool.call.toolview` 某个官方 key 后，PTC 嵌套子调用是否仍走同一 key」的运行时行为（源码注释说会走同一 keyed dispatch）
- 未验证 `shell.overlay` 上挂 fixed 定位元素的拖拽/焦点与 Codex 浮层的交互一致性
- 未验证 webview `capturePage` 在多显示器 / 缩放比例下的像素尺寸
- 未验证 `settings.section` 里渲染 Codex 风格控件的实际视觉（需要真机页面）
- 未验证 `body[data-ds-dark-theme]` 下自绘组件与官方组件的对比度是否达标

---

## 6. 对本项目的落地建议（架构映射）

| Codex UI 元素 | DSH 扩展点 | 风险 |
|---|---|---|
| 工具调用卡片（computer_use / browser） | `tool.call.toolview`，`key='computer'` / `key='browser'`，**`priority: -1`** | 低（替换自己的 key，无冲突） |
| 卡片内截图展示 | `render` 返回 `{type:'image', attachment}`；卡片里用 owner `loadImage(ref)` 拿 URL | 低 |
| 动作时间线 / 运行状态 | Host 内存队列 + 自建 `/codex/poll`（或 `connection.rpc`）+ 卡片内轮询；状态灯可再挂 `conversation.session.header.actions` | 中（需自己管生命周期） |
| 审批弹窗 | `conversation.composer` chain（`priority < 1`）识别自己的 `PendingApproval`，渲染 Codex 卡片，答案走 `pending.answer()`；或复用 `conversation.approval.card` factory | 中（必须保持 user-only 授权语义） |
| 右侧 in-app browser | 复用官方 `browser` tab（`ctx.sidebarRight.openTab('browser',{params:{url}})` + DOM 契约驱动 + `capturePage`）；Codex chrome 用 `sidebar.right.tab.menu.item` / `shell.overlay` 叠加 | 中 |
| 顶部运行状态条 | `shell.bottom`（占高度，适合 Codex 底部工具条）或 `conversation.session.header.actions`（紧凑状态） | 低 |
| 浮层（悬浮预览、动作气泡） | `shell.overlay`（list，click-through 除外自身）；或 portal 到 body | 低 |
| 设置页（Codex 风格偏好） | `settings.section` + `settings.section.icon` | 低 |
| 插件详情/引导页 | `plugins.bundle.config`（key = 你的包名）+ `plugins.bundle.activation` | 低 |
| 自定义字体 | base64 `data:` URL（无 CSP 阻碍）或退回系统字体栈 | 中 |
| 主题/暗色 | 全部用 `--dsw-alias-*`，自动跟随 `body[data-ds-dark-theme]` | 低 |

**不建议**：整体替换 `root` / `sidebar` / `rightbar` / `conversation.session` / `conversation.chat.node['tool-call']`（除非确实要重写整个 Chat 渲染，代价与回归风险极高）。

---

## 7. 关键引用索引

**官方文档（已安装，`$DSH/node_modules/@deepseek-ai/dsh/docs/`）**
- `subsystems/slots.md` — Slot 系统权威说明（cardinality/scope/props/扩展规则/完整 hierarchy 树）
- `subsystems/conversation.md`、`subsystems/sidebar-right.md`、`subsystems/tools.md`、`subsystems/approval.md`、`subsystems/web-client.md`、`subsystems/client-modules.md`、`subsystems/user-questions.md`
- `tool-catalog.md`（111 KB，全部内置工具的模型可见 schema）
- `cookbook/adding-a-tool.md`、`cookbook/extension-cookbook.md`、`cookbook/adding-a-settings-card.md`
- `user/develop/basic/{index,tool,config,publish}.md`
- `cordis-tutorial/01..07`、`cordis-api/*`、`config-catalog.md`（253 KB，全部 Config 字段）

**dsh-doc skill（`~/.dsh/tool-management/official-skills/desktop/dsh-doc/references/`）**
`locate-docs.md`、`plugin-development.md`、`host-plugin.md`、`plugin-details.md`、`configuration.md`、`ui-plugin.md`、`practices.md`、`user-actions.md`、`verification.md`、`packages.md`、`tool-design.md`、`artwork.md`、`compositions.md`、`upgrading.md`、`composition-reference.md`

**关键源码（`$DSH/node_modules/@deepseek-ai/`）**
- `dsh-package-manifest/src/types.ts` — manifest 类型
- `dsh-client-modules/src/{index.ts,client/manifest.ts,assets.ts}` — Client bundle 加载/asset 路由
- `dsh-client-hmr/src/index.ts`、`dsh-hmr/README.md` — 热更新
- `dsh-client-ui-renderer/src/client/{registry.ts,index.ts,scoped-slots.tsx}` — Slot 运行时
- `dsh-cordis-client-runner/src/client/slot-catalog.ts` — **116 slot 全量契约**（最佳单一参考）
- `dsh-client-ui-tool/src/client/{contract/slots.ts,apply.ts,tool/toolviews/*}` — 工具卡片
- `dsh-client-ui-sidebar-right/src/client/{contract/slots.ts,index.ts,service.ts}` — 右栏
- `dsh-client-ui-sidebar-browser/src/client/**` — Browser 实现
- `dsh-client-ui-layout/src/client/{index.ts,AppFrame.tsx,theme-presenter.ts}` — 外壳/主题 DOM
- `dsh-client-ui-theme/src/styles/design-platform.css` — 237 个 token
- `dsh-tools/src/{contracts.ts,events.ts}` — 工具契约
- `dsh-llm/src/{types.ts,assistant-stream.ts}` — content block / 流帧
- `dsh-session/src/{types.ts,known-event-types.ts}` — 会话事件
- `dsh-agent/src/runtime-types.ts` — Agent 事件
- `dsh-api-remotes/src/remote-events.ts` — Client 可订阅事件白名单
- `dsh-client-connection/src/{rpc.ts,rpc-host.ts,client/rpc.ts}` — RPC 通道
- `dsh-host-webserver/src/index.ts` — 路由注册
- `dsh-user-approval/src/{index.ts,types.ts}`、`dsh-client-ui-approval/src/client/{index.ts,contract/slots.ts}` — 审批
- `dsh-attachment-local/src/index.ts` — 图片限制
- `dsh-computer-use/src/index.ts` — computer-use provider 槽

**Electron 外壳（`$APP`）**
- `lib/main.js`（848 KB）：`20268-20276` 主窗口 webPreferences、`20186-20196` `dsh-app:` 协议特权、`20791-20800` 协议路由、`18151-18232` webview lease 校验、`18234-18238` 权限全拒
- `lib/preload-app.cjs`（140 KB）：`createProductApi()`、`exposeInMainWorld` 全部键
- `renderer/*`、`lib/welcome/*` — 欢迎/更新页

**参考实现**
- `D:\Projects\GitHubClone\dsh-sidebar-control\`（v0.2.3，已安装）：`index.js`（Host：工具 + 两条 webServer 路由 + long-poll 队列）、`client.js`（1823 行：webview 驱动、快照/refs、截图、批量动作、page 侧注入脚本）、`package.json`（client manifest 范例）、`cordis.patch.yml`
