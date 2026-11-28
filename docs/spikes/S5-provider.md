# S5 · 以 Windows provider 身份接入官方 `computerUse` 单槽（技术验证）

> 结论类型：**只读源码核实 + 离线导出/解析验证**（未安装、未启用任何插件，未修改 DSH profile，未连接真实桌面）。
> 基线：DSH **0.2.2-rc.5** Desktop 安装版。路径缩写：
> `$DSH = D:\Program Files\DeepSeek Harness\resources\app.asar\dsh`
> `$PKG = $DSH\node_modules\@deepseek-ai`（以下凡写 `@deepseek-ai/...` 均指 `$PKG/...`）
> `$CODEX = C:\Program Files\WindowsApps\OpenAI.Codex_26.1120.6357.1_x64__2p2nqsd0c76g0\app\resources\cua_node\bin\node_modules\@oai`
> 标记：✅已核实（直接读到源码/类型）；🟡推断（由已核实事实推出，未运行）；❌未核实。

---

## 0. 结论速览（先看这 10 条）

1. **"provider 接口"不是接口，是两个字面量**：`@deepseek-ai/dsh-computer-use` 的 `ComputerUseRegistry.register(name)` 只记录一个品牌字符串并提供独占性，**没有任何 driver / 操作接口 / provider 选择器**（`@deepseek-ai/dsh-computer-use/src/index.ts:16-46`，README `:34-36`、`:46`）。真正的 provider 契约在 `@deepseek-ai/dsh-cua` 的 `installCua(ctx, config, backend: CuaBackend)`（`@deepseek-ai/dsh-cua/src/index.ts:128-153`）。
2. **所以"以 Windows provider 身份注册"= 写一个插件包调用 `installCua`**，而不是实现某个 `Provider` 抽象。`installCua` 内部会 `ctx.computerUse.register(ComputerUseProviderName('dsh-cua'))`（`:206-207`）——**槽位名被硬编码为 `'dsh-cua'`**，第三方无法用自己的名字，也无法在 `installCua` 之外再占一次槽（第二次 `register` 直接 throw，`dsh-computer-use/src/index.ts:36-38`）。
3. **`dsh-cua` 本身已经是 Windows-ready 的共享层**：`CuaSystemPermissionState` 已含 `platform:'win32'` 分支（`access-types.ts:22-28`）、`access.ts` 的 `systemPermissions` zod union 已含 win32（`access.ts:23-29`）、`PermissionPanel` 已实现 `WindowsStatus`/`windowsSetup*`/`elevated`/`standardPrivileges` 渲染（`client/PermissionPanel.tsx:144-168, 198, 210-212, 244-251`）、`client/locales.ts` 8 语全量 windows 文案（`:10-19, 61-69` 等）。`cua-bundle/README.md:12` 原文：**"Windows support is in development."** ⇒ 官方 Windows provider 已在路上，这是路线 B 最大的战略风险。
4. **darwin 限制共 5 层**（§2.1）：`dsh.bundle.platforms:["darwin"]`（硬门禁，profile 加载即跳过 + 插件管理器拒绝启用）、patch 行级 `disabled: !!js process.platform !== 'darwin'`、`@deepseek-ai/dsh-experimental-cua-macos`（optionalDependency）在 Windows 安装里**根本不存在**、`dsh-cua` 代码里**没有任何 `process.platform` 判断**（只有 zod 字面量与 UI 分支）、原生 helper 是 macOS 签名 .app。
5. **第三方在 Windows 启用 `dsh-cua` 是可行的**，且**不需要改 DSH 任何文件**：自己 bundle 的 `cordis.patch.yml` 插入 3 行即可（`@deepseek-ai/dsh-computer-use` + 自己的 provider 行 + `@deepseek-ai/dsh-cua`），等价于把官方 `dsh-cua-bundle/cordis.patch.yml:1-10` 的 macos provider 行换掉。已核实 `@deepseek-ai/dsh-cua`/`dsh-computer-use` 都在安装级解析表里（`createRuntimeResolution` → `scope=installation`，见 §2.2 离线验证）。
6. **但"复用官方 UI"只能复用到一半**（§1.7）：
   - ✅ 应用授权卡（`conversation.composer` chain，按 **question id** `cua-app-access`/`cua-mouse-control` 选举，`client/ApplicationApproval.tsx:12-17`）——与 bundle 名无关，可用；
   - ✅ 权限操作结果 toast（`shell.overlay` id `cua-permission-outcome`，`client/mount.ts:72-74`）；
   - ⚠️ **权限页/启用引导两个 slot 的 key 硬编码为 `'@deepseek-ai/dsh-cua-bundle'`**（`client/mount.ts:45, 67, 70`），只在该 bundle 的插件详情页派发（`PluginManagerPage.tsx:822` 的 `renderSlot('plugins.bundle.config', …, {entryKey: pkg.name})`；`:1817` 的 `configured={ledger.bundles.has(openPkg.name)}`）；而该 bundle 在 Windows 被平台门禁隐藏/拒绝（`plugin-manager/src/index.ts:576-579`）⇒ **官方权限页在 Windows 上不可达**，第三方要么自建页，要么自建 `plugins.bundle.config` 页；
   - ❌ **`dsh-cua` 没有桌面 overlay**：`shell.overlay` 只挂一个 toast；Codex 的蓝条/虚拟光标是 Codex helper 画的，与 dsh-cua 无关（§3.3）。
7. **模型面会彻底改变**：provider 模式注册的工具是单个 `cua`，schema 是 `SystemPointerRequest` 的 `{method, params}` 判别联合（`dsh-cua/src/index.ts:303-307`、`protocol.ts:33-99`），**不是** `codex_computer_read`/`codex_computer_action`；默认还只在 `agentPreset:'ptc'` 的会话注册（`config.ts:7`，默认值 `'ptc'`），而本机 desktop profile 的默认 preset 是 `standard`（`dsh-web-app/cordis.patch.yml:616-620`）⇒ 不改 `agentPreset:false` 就完全没有工具。
8. **`@oai/sky` → provider 契约有大量语义缺口**（§3）：`listApps` 需要 `pid`（sky 不提供）、`findApps` 需要安装态应用与 `path`（sky 无搜索 API）、`listWindows` 需要 `bounds/isOnScreen`（sky `Window` 只有 `{app,id,title}`）、`screenshot` 只接受 **PNG**（`NativeScreenshotResult.mimeType` 是 `z.literal('image/png')`，`protocol.ts:144-148`，而 sky 桌面路径是 JPEG）、`elementId` 要**不透明字符串**（sky 是数字 `element_index`）、`invoke`/`listActions`/`sendKeyEvent`/`show` 在 sky window2 无对应、`drag/click` 的 `durationMs/holdMs/modifiers` 与 sky 不一致、`selectText/paste` 仅 sky window3、`permissionStatus/applicationIcons` 需自造、`Esc` 语义无法表达、`observation_id` 被 `snapshotId` 取代且无 TTL。
9. **工作量与风险对比（§4）**：路线 B 需要一个完整的 native JSONL adapter（约 25 个方法 + PNG 转码 + 应用身份摘要 + AX id 映射 + window bounds 合成），估计 **1300–2200 行 + 大量窗口/DPI 实测**；路线 A（PLAN 当前默认）可复用参考插件 B 的 controller（125 行）与现有 36 个测试，主要缺口是授权卡/权限页 UI（PLAN P4 已排 4 天）。B 的收益主要是"官方 consent 存储 + 撤销 + 权限状态 + 授权卡"，代价是把模型面、工具名、卡片映射全部改掉，且与未来官方 Windows provider **互斥**。
10. **建议**：**继续路线 A**，不注册 `computerUse` 槽；采取"选择性复用"（§4.3）：① 用 `conversation.approval.card` 工厂复用 DSH 官方决策卡（合法且零耦合，`scoped-slots.tsx:603` 对任何 slot entry 都注入 `renderFactorySlot`）；② 采用 `dsh-cua` 的 win32 权限状态**语义**（`sessionLocked/captureAvailable/elevated`）与"会话/持久"授权模型；③ 保留自有 `codex_computer_*` 工具与 ActivityRow，才能维持 Codex 体验还原度与未来兼容。**仅当**官方 Windows provider 明确不发布或用户明确需要官方权限页时，才考虑 B。

---

## 1. Provider 接口的完整契约

### 1.1 两层结构：名字槽 + 执行库

| 层 | 包 | 提供什么 | 关键证据 |
|---|---|---|---|
| 独占名字槽 | `@deepseek-ai/dsh-computer-use` | `ctx.computerUse.register(name)` → disposer；`providerName` 只读；第二个注册 throw。**无 driver 对象、无操作接口、无选择器** | `src/index.ts:16-46`；README `:34-36, :46, :79-80` |
| 共享执行库 | `@deepseek-ai/dsh-cua` | `installCua(ctx, config, backend)`：注册 `cua` 工具、系统提示段、应用授权、坐标/截图管线、权限 Remote；`apply()` 只是 Client 半的占位 | `src/index.ts:153-412`（`apply` 在 `:415`） |
| 平台 provider | 官方 = `@deepseek-ai/dsh-experimental-cua-macos`（**Windows 安装中不存在**） | 只负责 native：`CuaBackend{helperPath, createChannel, guidance, capabilities, permissionParameters, sendKeyEvent?}` | `dsh-cua/src/index.ts:128-145`；`config-catalog.md:1182-1212` |

> 语义结论：`installCua` 既是"工具面"的分界线，也是"槽位占用"的唯一入口。**第三方 provider = 一个 `inject:['computerUse','tools','systemPrompt','subprocess','agents']` 的 Host 插件，在 `apply()` 里调用 `installCua`**（官方 macos provider 的 inject 列表即此，`config-catalog.md:1187`）。

### 1.2 `CuaBackend` 完整字段（`dsh-cua/src/index.ts:128-145`）

| 字段 | 类型/语义 | 对 Windows provider 的含义 |
|---|---|---|
| `helperPath: string` | 传给 `NativeClientConfig.helperPath`，**只由 provider 自己的 `createChannel` 消费**（`native-client.ts:39-51, 97-100`） | 可指向自己的 bridge 脚本/可执行；不必是真 native exe |
| `createChannel: NativeChannelFactory` = `(owner:{subprocess:{spawn}}, config: NativeClientConfig) => NativeChannel` | `NativeChannel{stdin:Writable, stdout:Readable, done:Promise, close(), waitForClose()}` | **provider 自己 spawn 子进程并接管生命周期**；可用 `ctx.subprocess.spawn` 起一个 Node bridge |
| `guidance: string` | 平台指令文本；`installCua` 会追加 `AX read defaults: maxElements=…, maxDepth=…` 与 `Maximum click holdMs` | 可写自己的 Windows 指令（可写成 Codex 风格） |
| `capabilities: CuaStartupCapabilities` | 安装期固定的 `{platform, methods[], appLevelAccessibility, keyboard:('app' \| 'window')[], browser:false, coordinateSpace:'screenshot-pixels'} & {systemPointer?}`（`types.ts:51-56`） | 决定 `getCapabilities()` 的 model 可见结果、`systemPointer` 是否暴露 `useSystemPointer`、以及 `app`/`window` 级键盘是否允许（`api.ts:186-192, 249-258`） |
| `sendKeyEvent?` | 可选：`(client, params, execution) => Promise<JsonValue>`；用于把 `sendKeyEvent` 路由到 provider 自己的输入所有权 | sky 无 key up/down ⇒ 不提供，`methods` 里也不广告 |
| `permissionParameters(method:'requestPermission' \| 'openPermissionSettings', permission:'accessibility' \| 'screenRecording', locale)` | 生成 `requestPermission`/`openPermissionSettings` 的 native 参数 | Windows 上 UI 不出现请求按钮（`PermissionPanel.tsx:198-208` 只走 `WindowsStatus`），可返回 `{}`，但**类型上必须提供** |

### 1.3 Native 协议（provider ↔ helper）：JSONL over stdin/stdout

传输与关联全部由 `NativeClient` 定义，provider 的 helper 必须逐字节对齐（`native-client.ts`）：

- **请求帧**（Host→helper）：`{"id":<string>,"method":<string>,"params":{...}}\n`（`:136`）；`id` 取 `callId ?? randomUUID()`（`:127`），**因此 helper 能看到 callId**（LiveFeed 关联点）。
- **响应帧**（helper→Host）：`{"id":...,"result":<JSON>}` 或 `{"id":...,"error":{"code":<非空>,"message":<string>}}`（`:10-13`）。
- **诊断帧**（可选）：`{"type":"diagnostic","requestId","stage","elapsedMs","errorCode?"}`；仅 screenshot 相关，上限 8 KiB（`:15-25, 215-240`）。
- **取消帧**（Host→helper）：`{"type":"cancel","id":...}\n`；helper 必须在 `graceMs` 内结算该请求（result 或 error），否则 Host 判 `NATIVE_CLEANUP` 并作废整条连接（`:146-161`）。
- **字节上限**：请求 `maxRequestBytes`（默认 1 MiB）、响应 `maxResponseBytes`（默认 32 MiB）（`config.ts:21, 25`）。
- **串行**：同一 `NativeClient` 只允许一个 in-flight（`NATIVE_BUSY`，`:126`）。
- **失败即作废旧句柄**：`NATIVE_EOF/NATIVE_EXITED/NATIVE_IO/NATIVE_RESPONSE_LIMIT/NATIVE_PROTOCOL` 都会 `fail()` 并关闭连接（`:262-270, 289-311`）。

**helper 必须实现的方法**（`protocol.ts` 的 `Request`/`SystemPointerRequest` 判别联合 + `NativeOnlyOperations`）：

| 方法 | 参数要点 | 响应 schema（`protocol.ts`） |
|---|---|---|
| `getCapabilities` | `{}` | `CapabilitiesResult`（Host 用 `backend.capabilities` 覆盖 platform/methods/keyboard/systemPointer 等，`index.ts:285-297`） |
| `listApps` | `{}` | `AppsResult` = `[{pid, name, bundleId?}]` |
| `findApps` | `{query}` + Host 注入 `maxAppMatches` | `FoundAppsResult` = `[{id, displayName, path, isRunning, pid?}]` |
| `getApp` | `{selector}` | `AppResult{appHandle,name,bundleId?,running}` **外加** `{authorization: ApplicationAuthorizationResult, applicationIcon?}`（`index.ts:270-276`）；`authorization.id` 必须 `/^[a-f0-9]{64}$/`（`application-access.ts:14-17`） |
| `launchApp`（host-only） | `{appHandle}` | `AppResult`（`:278-281`） |
| `activate` | `{appHandle}` | `ActionResult` |
| `show` | `{appHandle, windowId?}` | `ShowResult{dispatched, windowId, foregroundChanged}` |
| `listWindows` | `{appHandle}` | `WindowsResult` = `[{windowId, appName, title, bounds{x,y,width,height}, isOnScreen, onCurrentSpace:boolean\|null, cacheOnly?}]` |
| `getState` | `{appHandle, windowId?, includeMenus?, details?, maxElements, maxDepth}` | `StateResult{appHandle, windowId, focusedWindowId?, snapshotId, tree, windows, truncated}` |
| `listActions` | `{appHandle, windowId?, snapshotId, elementId}` | `string[]` |
| `performAction` | `{…snapshot, action, argument?}` | `ActionResult` |
| `invoke` | `{…snapshot}` | `ActionResult{dispatched}`（无默认动作时 `dispatched:false`） |
| `setValue` | `{…snapshot, value:JsonValue}` | `ActionResult` |
| `selectText` | `{…snapshot, text, prefix?, suffix?, selectionType?}` | `ActionResult` |
| `typeText` | `{appHandle, windowId?, text}` | `ActionResult` |
| `paste` | `{…, text, format:'text' \| 'html'}` + Host 注入 `maxClipboardBytes/pasteReadTimeoutMs` | `ActionResult` |
| `pressKey` | `{…, key, modifiers?: string[]}` | `ActionResult` |
| `sendKeyEvent` | `{…, key, direction:'down' \| 'up'}` | `ActionResult` |
| `mouseMove` | `{…snapshot \| x,y \| relative variants, useSystemPointer?}` | `HoverResult{dispatched, foregroundChanged?, hoverRoute:'accessibility' \| 'system-pointer', systemPointerMoved}` |
| `click` | `{…snapshot \| x,y \| relative, mouseButton?, modifiers?, clickCount?1\|2, holdMs?}` | `ActionResult` |
| `scroll` | `{x,y, deltaLinesX, deltaLinesY ∈[-10,10], relative?}` | `ActionResult` |
| `drag` | `{fromX,fromY,toX,toY, mouseButton?, modifiers?, relative?}` + Host 注入 `durationMs/steps` | `ActionResult` |
| `screenshot` | `{appHandle, windowId}` | `NativeScreenshotResult{mimeType:'image/png', data:canonical base64, pixelWidth, pixelHeight, windowId, bounds{width>0,height>0}, coordinateSpace:'window-points' \| 'window-pixels'}` |
| `permissionStatus`（host-only） | `{}` | 平台 tag 联合：darwin `{platform,accessibility,screenRecording,helper,parent,launchApplication?}` 或 **win32 `{platform:'win32',sessionLocked:boolean\|null,captureAvailable:boolean,elevated:boolean,helper:{pid,path?,name?}}`**（`access.ts:23-29`） |
| `applicationIcons`（host-only） | `{paths: string[]}` | `Record<path, 'data:image/png;base64,…'>`，每张 ≤65536 字符（`protocol.ts:178`） |
| `requestPermission` / `openPermissionSettings`（host-only） | `{permission}` | 同 `permissionStatus` 形状 / `{opened:true}`（`access.ts:110-125`） |

### 1.4 截图 / 坐标 / AX / 键鼠语义（Host 侧强制，provider 必须配合）

- **截图**（`index.ts:238-266`）：Host 只接受 `image/png`；会校验 `screenshot.windowId === 请求 windowId`、且 `decoded.originalDimensions == pixelWidth/Height`（`:241, 258-260`）；随后走 `admitEncodedImages` + 模型图像投影，返回 `attachment` 供 `render` 出图（`renderResult` `:106-110`）。**仅 `screenshot` 方法会产生图片内容块**。
- **坐标**（`coordinates.ts:55-76`）：模型给的是"最新截图像素"或 `relative:true` 的 0–999 千分比；Host 用 `frame.width/height`（来自 `listWindows/getState` 的 `bounds`）换算成 **window 原生单位**再发给 helper。`relative` 但无 AX/截图 → `STALE_SNAPSHOT`；绝对像素但无截图 → `SCREENSHOT_REQUIRED`；窗口尺寸变化清空映射。
- **AX**：`getState` 的 `tree` 是**已排版文本**，元素 id 为**不透明字符串**；Host 只在"最近一次成功读取"的有效期内接受 `snapshotId + elementId`（`api.ts:99-138`、`native-observation.ts:19-32`）。**一个 appHandle 只保留一个当前快照，任何一次新读都会作废旧 id**（README `:34, :142`）。
- **键鼠**：`pressKey(key, modifiers[])` 是"一次完整击键"，`modifiers` 是 provider 解释的字符串；`typeText/paste` 只在该 provider 声明的 `keyboard` scope 内可用；`click.holdMs` 受 `maxClickHoldMs`（默认 5000）限制；`drag` 的 `durationMs/steps` 由 Host 注入（`index.ts:228-236`）。
- **`systemPointer`**：只有 `capabilities.systemPointer===true` 才会把 `useSystemPointer` 放进模型 schema，并启用 `MouseControl` 会话级授权卡（`index.ts:155-158`、`mouse-control.ts:21-62`）。

### 1.5 错误 / 取消 / 生命周期

| 机制 | 事实 | 证据 |
|---|---|---|
| 错误载体 | `NativeError{code,message}`；`native-client` 有 `NATIVE_*` 传输码；业务码由 provider/共享层给出（`APP_ACCESS_*`、`STALE_SNAPSHOT`、`SCREENSHOT_REQUIRED`、`WINDOW_CHANGED`、`FOREGROUND_REQUIRED`、`HOVER_UNAVAILABLE`、`SESSION_LOCKED`、`PASTE_NOT_CONSUMED`、`INVALID_ARGUMENT`） | `native-client.ts:22-32`；`coordinates.ts:60-67`；`guidance.ts:42, 47` |
| 取消 | 工具 `AbortSignal` → 写 `{type:'cancel',id}` → helper 必须在 `graceMs`（默认 3000）内结算，否则连接作废 | `native-client.ts:146-165`；`config.ts:27` |
| 连接生命周期 | **每个 Agent 一条 `NativeClient`**（`clients: Map<Agent, NativeClient>`），Agent dispose 时关闭并加入 in-flight 清理；provider 卸载时 abort 全部并 AggregateError | `index.ts:171-218, 313-362` |
| 超时 | `timeoutMs` 30s；`screenshotTimeoutMs` 5s；`axTimeoutMs` 3s；`connectTimeoutMs` 5s（均可配） | `config.ts:14-17` |
| 句柄所有权 | appHandle 绑定在具体连接上；另一 Agent 的连接用它 → `APP_ACCESS_REQUIRED`（`index.ts:333-336`、`application-access.ts:237-262`） |  |
| 无 turn 级钩子 | `CuaBackend` 没有 `endTurn`/turn-end 回调；`dsh-cua` 只在 Agent dispose 时断开 | `index.ts:128-145, 181-205` |

### 1.6 权限模型（比参考插件 B 更完整）

- **应用授权（Host 内）**：`getApp` → native 返回 `authorization`（sha256 64-hex 身份 + name + executablePath? + persistable）→ `ApplicationAccess.select()` 用 `ctx.get('userQuestions').ask({questions:[{id:'cua-app-access', intent:{kind:'approval', approve:'Allow for this session', reject:'Deny', always:'Always allow'?, subject:{name,icon?}, display:{question,detail,approve}}}]})` 询问（`application-access.ts:135-226`，核心在 `:152-187`）。
- **持久化**：`CuaPermissionStore` 用 `storageDomain` 落 `$DSH_HOME/storages/cua_permissions_<sha256(profileDir)>.json`；会话级 decision 带 `revision`，撤销 → `revoked++` 并作废所有受影响连接；「Always allow」写 `always`（`permission-store.ts:47-129`）。
- **撤销/重试**：`cuaAccess.revoke(id)` / `retryApproval(id)`（`access.ts:126-141`），并 join 已准入操作（`application-access.ts:88-108`）。
- **系统权限**：`cuaAccess.systemStatus()` → native `permissionStatus` → 平台 tag 联合；`requestPermission(permission, locale)` / `openSettings(permission, locale)` 走 provider 的 `permissionParameters`（`access.ts:86-125`）。
- **鼠标控制**：`MouseControl` 会话级 `WeakMap<Agent, boolean|'asking'>`，子代理被显式拒绝（`mouse-control.ts:11-62`）。
- **风险文案**：授权卡带 Risks（`client/locales.ts:5-7`），`ApplicationApproval` 以 `warning:{label:'Risks',…}` 渲染（`client/ApplicationApproval.tsx:30-46`）。

### 1.7 工具 schema / 提示词 / Client UI 分别依赖 provider 的哪些能力

| 消费者 | 依赖 | 证据 |
|---|---|---|
| `cua` 工具 **schema** | 几乎不依赖 provider：schema 由 `Request`/`SystemPointerRequest` 固定生成（含全部方法，含 provider 不支持的）；provider 只通过 `capabilities.systemPointer` 选择是否暴露 `useSystemPointer`，通过 `capabilities.methods` **广告**可用方法（不裁剪 schema） | `index.ts:155-158, 303-307`；`protocol.ts:93-99` |
| **提示词** | `backend.guidance`（provider 全权）+ Host 追加 AX 上限与 click hold 上限 + 可选 systemPointer 段 | `index.ts:158-159, 364-377`；`guidance.ts:57-62` |
| **应用授权卡** | `getApp` 返回的 `authorization`（id 必须 64-hex）+ 可选 `applicationIcon`（PNG data URL）+ Host 的 `userQuestions.ask` intent；**不依赖 bundle 名** | `application-access.ts:135-226`；`client/ApplicationApproval.tsx:12-17` |
| **权限页** | `permissionStatus`（darwin/win32 tag）、`applicationIcons`、`applications()`、`ptcConfiguration()`、`enablePersistentPtc()`、`revoke`、`retryApproval`；**且 slot key 必须是 `@deepseek-ai/dsh-cua-bundle`** | `access.ts:54-141`；`client/controller.ts:63-77`；`client/PermissionPanel.tsx:161-231`；`client/mount.ts:45,53-71` |
| **overlay（toast）** | `shell.overlay` list slot，id `cua-permission-outcome`，读 `PermissionFace.toast` | `client/mount.ts:72-74`；`client/PermissionPanel.tsx:256-261` |

---

## 2. darwin 限制在哪几层、第三方可行性、需要哪些 patch、升级风险

### 2.1 五层限制（逐层核实）

| 层 | 内容 | 证据 | 在 Windows 的后果 |
|---|---|---|---|
| L1 bundle 元数据 | `dsh-cua-bundle/package.json` → `dsh.bundle.platforms:["darwin"]` | `package.json:39-46` | `assertBundlePlatform()` 在 4 处拒绝：profile 加载跳过并记 `skippedBundles`（`dsh-app-boot/src/profile.ts:689-712`，`bundle-platform.ts:27-35`）；插件管理器把 `listedByDefault:false` + `error.code='unsupported-platform'`（`plugin-manager/src/index.ts:576-580`）；启用被拒（`index.ts:1276-1281`）；安装/依赖同步被拒（`operations.ts:113-123`；`app-boot/src/profile-plugins.ts:119`）；UI 禁用开关（`PluginManagerPage.tsx:413-414`） |
| L2 patch 行级 | `dsh-cua-bundle/cordis.patch.yml:6` → `disabled: !!js process.platform !== 'darwin'` | 同文件 `:1-10` | 即使 bundle 被强行组合，provider 行（`@deepseek-ai/dsh-experimental-cua-macos`）也被 `disabled`；**registry 行与 `ui-cua` 行没有 disabled** |
| L3 包缺失 | `dsh-experimental-cua-macos` 是 `optionalDependencies`，**Windows 安装里不存在** | `dsh-cua-bundle/package.json:60-62`；实测 `$PKG/dsh-experimental-cua-macos` ENOENT；`createRuntimeResolution` 中 `MISSING` | 强行启用的 provider 行会解析失败（Loader 报错），不是静默跳过 |
| L4 代码 | `dsh-cua`/`dsh-computer-use` **没有任何 `process.platform` 判断**；只有 `platform: z.literal('darwin')` 的 zod 分支（并已附 `'win32'`）与 UI 分支 | 全包 grep `process.platform` = 0 命中；`access-types.ts:13-28`；`access.ts:23-29`；`PermissionPanel.tsx:161-168` | **共享层平台中立**，无需改代码 |
| L5 原生依赖 | macOS 侧是签名/公证的 `DSH Computer Use.app`（swift），`native-build.ts` 用 `X_OK`/`0o755` 发布 | `upgrade-guide/v0.2.1-rc.3/computer-use-helper-permissions/guide.md`；`native-build.ts:84-104` | Windows 没有等价原生件；第三方必须自备 helper（这是主要工作量） |

> 结论：**darwin 门禁只在"官方 bundle + 官方 macos provider"，共享库本身不挡 Windows**。官方代码里已铺好 win32 权限状态与 8 语 windows 文案（L4 证据），可视为官方 Windows provider 的"半成品"。

### 2.2 第三方在 Windows 启用 `dsh-cua` 并注册自己的 provider 的可行性

**结论：可行，且不需要修改 DSH 安装文件（no asar 补丁）。** 方式是在自己 bundle 的 `cordis.patch.yml` 里插入 3 行，等价于复制官方 bundle 的 patch，但把 macos provider 换成自己的：

```yaml
- insert:
    - id: cxu-cua-provider-registry            # 独占名字槽
      name: '@deepseek-ai/dsh-computer-use'
    - id: cxu-cua-provider                       # 自己的 provider（调 installCua）
      name: 'dsh-codex-computer-use-unified/cua-provider'
      config: { agentPreset: false, helperPath: '<自己的 bridge>' }
    - id: cxu-cua-ui                             # 共享工具 + Client 授权卡/toast
      name: '@deepseek-ai/dsh-cua'
```

已核实的前提（离线只读验证，`createRuntimeResolution`）：

| 依赖 | 结果 |
|---|---|
| `@deepseek-ai/dsh-cua` | ✅ `scope=installation`，dir=`$PKG/dsh-cua` |
| `@deepseek-ai/dsh-computer-use` | ✅ `scope=installation` |
| `@deepseek-ai/dsh-cua-bundle` | ✅ `scope=installation`（但 bundle 平台被跳过） |
| `@deepseek-ai/dsh-experimental-cua-macos` | ❌ MISSING（Windows 未安装） |
| `@deepseek-ai/dsh-client-ui-approval` / `dsh-user-questions` / `dsh-storage-domain` / `dsh-ptc-runtime-node` / `dsh-attachment` / `dsh-scope` / `dsh-subprocess-local` / `dsh-agent-preset-registry` | ✅ 均在安装级解析表 / 在 `dsh-base`、`dsh-web-app` patch 中挂载（`dsh-base/cordis.patch.yml:79,146,179-188,234,407`；`dsh-web-app:617`） |

`installCua` 从 `@deepseek-ai/dsh-cua` 根导出（`lib/index.js` 导出 `CuaAccess, CuaConfig, apply, installCua` — 离线 import 验证通过），因此第三方 Host 代码可直接 `import { installCua, CuaConfig } from '@deepseek-ai/dsh-cua'`。类型/导出也齐全：`./native-client`、`./protocol`、`./config`、`./native-schema`、`./native-build`、`./guidance`（`package.json:16-72`）。

**必须自备的 patch 之外的东西**：
1. 一个 `CuaBackend` 实现（`helperPath` + `createChannel` + `guidance` + `capabilities` + `permissionParameters`）；
2. 一个 native helper 进程，严格实现 §1.3 的 JSONL 协议（25 个方法）；
3. 若复用 `@deepseek-ai/dsh-cua` 的 Client 半，需在 patch 里挂 `- id: cxu-cua-ui, name: '@deepseek-ai/dsh-cua'`（其 `dsh.client.platform='web'`，`lib/client.js` 存在，`client-modules/src/index.ts:916-1000` 扫描 Loader entries 后即可服务）。

**复用的边界（重要）**：
- `plugins.bundle.config` / `plugins.bundle.activation` 的 key 被硬编码为 `'@deepseek-ai/dsh-cua-bundle'`（`client/mount.ts:45,67,70`），只在该 bundle 的详情页派发（`entryKey: pkg.name`，`PluginManagerPage.tsx:822, 1817`；`config-ledger.ts` 的 `bundles` 集合 = `plugins.bundle.config` 的 key 集合）。因此**官方权限页只有在 bundle 名为 `@deepseek-ai/dsh-cua-bundle` 且该页可达时才会渲染**；而该 bundle 在 Windows 被 L1 隐藏/拒绝 ⇒ 第三方拿不到官方权限页。
- `plugins.bundle.activation` 同理（启用后引导弹窗）。
- `conversation.composer` 授权卡与 `shell.overlay` toast **不受 bundle key 限制**，只要 `@deepseek-ai/dsh-cua` 的 Client 半被挂载即可（`client/mount.ts:35-43, 72-74`）。

### 2.3 被 DSH 升级覆盖的风险

| 风险 | 说明 | 证据 |
|---|---|---|
| **契约漂移（高）** | `installCua`/`CuaBackend`/`protocol.ts`/`access-types.ts` 是 `packages/experimental/*` 内部 API，rc 版本内已多次破坏性变更：`CuaBackend.description → capabilities`、新增 `guidance`/`permissionParameters`、相对坐标 0–1000 → 0–999、AX 读上限变化、hover 改为 AX-only、consent 迁到 storageDomain、bundle id 身份 | `upgrade-guide/v0.2.2-rc.1/cua-native-platform/guide.md`（迁移第 6 条明确"自定义 provider"）；`v0.2.1-rc.2/cua-consent-storage`、`cua-preset-scope`；`v0.2.1-rc.3/cua-bundle-id-consent`；`v0.2.2-rc.1/cua-ax-read-limits`、`cua-hover-ax-only`；`v0.2.1-rc.2/cua-relative-coordinates` |
| **官方 Windows provider 抢占单槽（高）** | 槽位独占且名字硬编码 `'dsh-cua'`；官方一旦发布 Windows provider（README 明示"in development"），我们的 provider 与官方第二次 `register` 必有一个 throw；`dsh-cua-bundle.platforms` 若加入 `win32`，两套 row id（`cua-provider-registry`/`cua`/`ui-cua`）也会冲突（Loader 同 id 后写覆盖） | `dsh-computer-use/src/index.ts:35-45`；`dsh-cua/src/index.ts:206-207`；`dsh-cua-bundle/README.md:12`；`profile.ts:689-703` |
| **我们的 patch 不会被升级覆盖** | 覆盖风险不在"文件被改写"，而在"引用的安装级包/内部 API 变了"；我们的 `cordis.patch.yml` 是自有文件，升级不会动它，但升级后可能解析失败或行为改变 | 同上 |
| **缓解** | ① `engines.dsh` 精确锁定 `0.2.2-rc.5`；② 启动时自检 `installCua`/`CuaAccess` 是否存在、`ctx.computerUse.providerName` 是否已被占（被占则 fail-closed 跳过并给诊断，而不是抛错）；③ 把 adapter 与契约隔离在一层，并用 fixture 测试覆盖协议；④ provider 默认关闭、由用户显式开启 | — |

---

## 3. 把 `@oai/sky` 的能力映射到 provider 契约

参照 [01-oai-runtime.md](../research/01-oai-runtime.md) §2.1（sky 的 window2/window3 客户端、helper 协议、Elicitation、Esc）与 §3.5（模型可见 API），以及 `$CODEX/sky/docs/sky-window2-api.md`、`$CODEX/sky/dist/project/cua/sky_js/src/targets/windows/window_client.js`。

### 3.1 sky 实际提供的窗口 API（window2/window3）

`list_apps`（含安装态、`isRunning`、`windows[]`）、`list_windows`、`get_window({id})`、`get_window_state({window,include_screenshot,include_text,disable_diff})` → `{accessibility:{tree, focused_element?, selected_elements?, selected_text?, document_text?}, screenshots:[{id,url,width?,height?,originX?,originY?,zIndex}], window}`、`launch_app({app})`、`activate_window({window})`、`click({window, element_index?|x,y, screenshotId?, mouse_button?, click_count?})`、`scroll({window,x,y,scrollX,scrollY,screenshotId?})`、`drag({window,from_x,from_y,to_x,to_y,screenshotId?})`、`press_key({window,key:chord})`、`type_text({window,text})`、`paste`、`select_text`、`set_value({window,element_index,value:string})`、`perform_secondary_action({window,action,element_index})`、`move({screenshotId,x,y})`（window3）。另：`service_info` 探 `capabilities`（`window3_v1`/`computer_audio_v1`）、`windowChanged` 事件（64 条环形缓冲）、`Escape` → 写 interrupt 文件 + 抛 `G` 文案 + 退出码 130。

### 3.2 逐项映射表

| # | provider 契约方法 | sky 对应 | 结论 | 说明 |
|---|---|---|---|---|
| 1 | `getCapabilities` | `service_info.capabilities` + 自造 | 🟡 部分覆盖 | 需自造 `permissions{accessibility,screenRecording}`、`sessionLocked`、`methods[]`；sky 不给这些 |
| 2 | `listApps` → `{pid,name,bundleId?}` | `list_apps()` → `{id,displayName,isRunning,windows}` | ❌ **不能覆盖（缺 pid）** | `AppsResult.pid` 是必需正整数（`protocol.ts:124`）；sky 无 pid。需另用 Win32/PowerShell 反查进程，慢且歧义 |
| 3 | `findApps(query)` → `{id,displayName,path,isRunning,pid?}` | 无搜索 API | ❌ 不能覆盖 | 只能对 `list_apps` 做子串过滤且无 `path`；`path` 必填（`protocol.ts:126`） |
| 4 | `getApp(selector)` + `authorization{id:64hex,name,executablePath?,persistable}` | 无 app 选择概念（window 中心） | 🟡 语义不匹配 | 必须自建 appHandle 表；身份摘要用 `sha256(规范化 exe 路径或 app id)`；`persistable` 由能否拿到稳定执行文件路径决定；sky 拒绝多义名称的方式不同 |
| 5 | `launchApp` | `launch_app({app})` | ✅ 覆盖 | |
| 6 | `activate` | `activate_window({window})` | 🟡 语义微差 | app 级 → 需选该 app 的一个窗口 |
| 7 | `show`（不激活地恢复） | 无 | ❌ 不能覆盖 | 只能 `dispatched:false` 或误用 activate（改变焦点） |
| 8 | `listWindows` → `bounds,isOnScreen,onCurrentSpace` | `list_windows()` → `{app,id,title}` | ❌ **缺 bounds** | `WindowsResult.bounds` 必填且被坐标换算使用（`coordinates.ts:23-33`）；只能从截图 `originX/originY/width/height` 合成（且要额外 `get_window_state`），`onCurrentSpace` 可 `null` |
| 9 | `getState` → `snapshotId,tree,windows,truncated` | `get_window_state(include_text)` | 🟡 部分覆盖 | `tree` 有；需自造 `snapshotId`（每次读唯一）、`windows`（合成 bounds）、`truncated`（无法得知 → `false` 有风险） |
| 10 | `listActions(elementId)` | 无枚举 API | ❌ 不能覆盖 | sky 只有 `perform_secondary_action(action 名)`，action 名需从 tree 文本里人读；无法机器枚举 |
| 11 | `performAction(elementId, action, argument?)` | `perform_secondary_action` | 🟡 部分 | action 名大小写不敏感匹配；`argument` 无通道 |
| 12 | `invoke(elementId)`（默认 AX 动作） | 无 | ❌ 不能覆盖 | 只能 `dispatched:false` 或退化为元素中心点击（违反"元素操作不得回退到指针输入"的契约，`guidance.ts:26`） |
| 13 | `setValue(elementId, JsonValue)` | `set_value(value:string)` | 🟡 部分 | 仅字符串；JSON 其它类型需序列化，语义变化 |
| 14 | `selectText(elementId, text, prefix/suffix/selectionType)` | `select_text`（window3） | 🟡 部分 | 仅 window3；`prefix/suffix/selectionType` 无对应；window2 完全不可用 |
| 15 | `typeText(text)` | `type_text({window,text})` | ✅（window 级） | 因此 `capabilities.keyboard` 只能写 `['window']`；app 级 typeText 会被 Host 拒绝（`api.ts:254-257`） |
| 16 | `paste(text, {format})` | `paste`（window3） | 🟡 部分 | 剪贴板"恢复原内容/未消费检测"无对应 → 无法实现 `PASTE_NOT_CONSUMED`；`format:'html'` 可能不支持 |
| 17 | `pressKey(key, modifiers[])` | `press_key({key:chord})` | 🟡 语义不匹配 | 需把 `modifiers[]` 拼成 xdotool 风格 chord（`Control_L+a`）；但 protocol 的 `modifiers` 枚举是 `command/control/option/shift/fn`（macOS 命名，`protocol.ts:16-17`），Windows 需映射 `option→Alt`、`command→?`（Win 键无对应）、`fn` 无意义 |
| 18 | `sendKeyEvent(key, direction)` | 无 | ❌ 不能覆盖 | 除非 `backend.sendKeyEvent` 另辟实现；否则应从 `methods` 省略，但 schema 仍暴露 → 模型可调用后收到 native 错误 |
| 19 | `mouseMove(...)`（hover） | `move`（仅 window3，且是系统指针移动） | ❌ 语义不匹配 | dsh-cua 期望 `hoverRoute:'accessibility' \| 'system-pointer'`；sky 无 AX hover；`move` 会动真实指针 → 必须声明 `systemPointer:true` 并走 MouseControl 授权，与 Codex 无 hover 的体验相悖 |
| 20 | `click`（elementId 或像素/相对） | `click`（element_index 或 x,y + screenshotId） | 🟡 语义不匹配 | (a) Host 已把坐标换算成 window 原生单位，sky 要的是**截图像素** → 需按 `img/window` 比例反算并注入 `screenshotId`；(b) `holdMs` 无对应（Windows 拒绝 `durationMs`）；(c) `clickCount` dsh-cua 只允许 1/2，sky 支持 3；(d) `modifiers` 无对应 |
| 21 | `scroll(deltaLinesX/Y ∈[-10,10])` | `scroll(scrollX, scrollY: pixels)` | 🟡 语义不匹配 | 行 → 像素需猜行高；sky Windows 要求 `pixels` |
| 22 | `drag(from,to,durationMs,steps)` | `drag(from_x…to_y)` | 🟡 部分 | `durationMs/steps` 需丢弃（Host 注入的 Host-only 字段） |
| 23 | `screenshot` → **PNG** + pixelWidth/Height + bounds + coordinateSpace | `get_window_state(include_screenshot)` → data URL（桌面路径 JPEG）+ 可能多区域 | ❌ **格式/结构不匹配** | 需转码为 PNG（安装里有 `sharp` 可解析，属 `dsh-attachment-local` 依赖，见其 `package.json` deps）；多区域（窗口+菜单/对话框）无法表达为"单窗口单图" → 必须选主区域，丢失 Codex 的多截图语义 |
| 24 | `permissionStatus`（win32 tag） | 无 | 🟡 需自造 | 需自行探测 `sessionLocked`（WTS/`LockApp.exe`）、`captureAvailable`、`elevated`（token）与 helper pid |
| 25 | `applicationIcons({paths})` → PNG data URL ≤64KB | 无 | ❌ 不能覆盖（可降级） | 返回 `{}` 时权限页显示占位图（`PermissionPanel.tsx:88-95`） |
| 26 | `requestPermission` / `openPermissionSettings` | 无（Windows 无 TCC） | 🟡 无害 | Windows UI 分支不渲染"请求"按钮（`PermissionPanel.tsx:198-208`），实现为返回 `permissionStatus` / `{opened:true}` 即可 |

### 3.3 专项语义对照

| 概念 | Codex / 参考插件 B | dsh-cua provider 契约 | 差异结论 |
|---|---|---|---|
| `observation_id` | B 自造：`{id, owner(sessionId), state, time}`，TTL 默认 120s，单槽，跨会话/过期/换窗口全拒（`B/src/controller.mjs:36-44, 64-69`）；sky 侧 observation 表另有 `screenshot_ids` 校验 | 无 `observation_id`；等价物是 `snapshotId`（每次 AX 读唯一、无 TTL、无 owner 字段）+ `appHandle/windowId` + 每 Agent 一条 NativeClient | **语义不匹配**：B 的 TTL/owner/单槽保护换成了"每 Agent 连接 + 快照即弃"；没有 TTL，也没有显式 owner 校验（跨会话靠**连接隔离**，不是 token） |
| 应用授权 | B：`createAppApprover` 会话内 Set 缓存（上限 256 会话），`danger-full-access+never` 自动放行；原生侧用 `sky` 的私有 `nodeRepl.createElicitation`，`connector_id==='computer-use'`，带 `persist:['session','always']` | dsh-cua：`userQuestions` 授权卡 + `storageDomain` 持久化 + 撤销/重试 + revision | **dsh-cua 更强**（可持久、可撤销、审计）；但**两套授权语义不能叠加**：用了 installCua 就应让 dsh-cua 独占授权，同时把 sky 的 `createElicitation` 改为"已授权则自动 accept"（否则双弹） |
| `Esc` 中断 | sky helper 物理 Esc → 写 interrupt 文件、抛 `G`（"stopped by user with the physical Escape key…do not call further Computer Use tools in this turn"）、退出码 130；B 用 `stoppedTurns` 在同轮内直接抛错 | 只有 `AbortSignal` 取消（`{type:'cancel'}` + `NATIVE_CANCELLED`），**无"本轮禁止再调用"机制** | **语义不匹配**：Esc 的"turn 级封锁"只能由我们自己实现（如 Host 侧维护 stoppedTurns 并在自己的工具层拦截）；dsh-cua 的 `cua` 工具不受我们控制 |
| 原生 overlay | 蓝条/虚拟光标/点击高亮由 `codex-computer-use.exe`（或 swift）绘制，与 JS 无关（01 §4.1–4.3） | dsh-cua **完全没有桌面 overlay**；`shell.overlay` 只是权限结果 toast | **路线 A/B 都保留 overlay**（都驱动同一个 helper），但**不是"复用 dsh-cua 的 overlay"**——overlay 与 dsh-cua 无关 |
| 截图多区域 | Codex 模型可见 `ScreenshotRegion[]` + `screenshot_id` 选择目标区域；B controller 每条坐标操作强制 `screenshot_id` | dsh-cua 每窗口**一张**截图，坐标系是"最新截图像素/千分比" | **不能覆盖**：Codex 的"窗口+菜单/对话框多图"在 provider 契约下不可表达，必须降级 |
| AX diff | Codex 默认返回 AX diff（token 高效，01 §3.5）；B 也按全量树（`get_window_state`） | `CuaAxOptions.disableDiffing` 是"保留兼容字段，观测从不做 diff"（`types.ts:38-40`） | **不能覆盖**：provider 模式必然是全量树，token 成本显著高于 Codex |
| 应用级 AX | sky 只有窗口级 AX（`get_window_state({window})`） | `appLevelAccessibility` 可声明 `false`，随后 app 级读树直接抛"observe a window instead"（`api.ts:249-253`） | 可覆盖（降级为窗口级），但 guidance 与模型习惯要随之改 |

---

## 4. 路线对比：A 自有工具（PLAN 默认） vs B 官方 provider 模式

### 4.1 对比矩阵

| 维度 | A：自有 `codex_computer_*`（当前 PLAN） | B：官方 `installCua` provider |
|---|---|---|
| **Codex 模型体验还原度** | 高：工具名/参数/文案/observation 语义可完全照 Codex 塑形；`ActivityRow` 文案可直接对齐 `codex.mcpTool.computerUse.*`（40+ 条） | **低**：工具变成单个 `cua`（`{method,params}`），无 Codex 的 `js` REPL 批处理、无逐动作截图、无 AX diff、无 Esc turn 锁定；`ActivityRow` 需另写 `toolview key='cua'` 并解析 method/params，且拿不到 app 名（只有 appHandle） |
| **授权/权限 UX 复用** | 少：需自建 AppApprovalCard + 权限页（PLAN P4，约 4 天） | 中：授权卡 + toast **免费**；权限页**拿不到**（key 绑死 cua-bundle，Windows 不可达）；consent 存储/撤销/重试**免费**（Host 侧完整） |
| **工作量（估算）** | 中：B 的 controller 125 行可直接迁移；工具/审批/卡片按 PLAN P1–P4 排期 | **大**：`CuaBackend` + native JSONL adapter（≈25 方法）+ PNG 转码 + 身份摘要 + AX id/快照映射 + bounds 合成 + 权限探测 + 模型 guidance 重写；估 1300–2200 行 + 大量窗口/DPI 实测 |
| **维护成本** | 低：只依赖公开的 `ctx.tools/attachments/userQuestions/approval` 与 Codex 私有运行时（已有版本指纹策略） | **高**：依赖 `packages/experimental` 的内部 API，rc 内已多次破坏性变更（§2.3）；每次 DSH 升级都要重跟协议 |
| **与未来官方 Windows provider 冲突** | 无（不用那个槽） | **硬冲突**：单槽独占、名字硬编码；官方一发布必有一方 throw；bundle row id 也会撞 |
| **可回退性** | 高（工具名/卡片都在自己手里） | 低（工具面由 dsh-cua 决定，回退等于整体推翻） |
| **可交付时间** | 与 PLAN 5–6 周一致 | 需额外 3–4 周做 adapter，且风险集中在不可控的 DPI/多窗口 |

### 4.2 能否混合？——可以，且比整包切换更低风险

三条已核实的混合路径：

1. **复用官方"决策卡"工厂（推荐，零契约耦合）**
   `conversation.approval.card` 是 factory slot（`dsh-client-ui-approval/src/client/contract/slots.ts:35-43`），渲染器给**任何 slot entry** 都注入 `renderFactorySlot`（`dsh-client-ui-renderer/src/client/scoped-slots.tsx:603`）。因此我们自己的 `conversation.composer` chain 条目可以像 `dsh-cua` 一样：
   ```js
   // 我们的 composer chain entry，select 命中自己的 pending question
   return props.renderFactorySlot('conversation.approval.card', {
     requestKey, title, description, warning: {label:'Risks', …},
     subject: {name: appName, icon}, allowLabel, canAnswer, onAllow, onReject, onAlways,
   })
   ```
   这样"应用授权卡"的**布局/风险折叠/始终允许按钮**全部来自 DSH 官方，**不注册 computerUse、不引用 dsh-cua**，也不怕 cua-bundle 平台门禁。代价是它长得像 DSH 官方卡，不像 Codex 专属卡；若要 Codex 像素级，仍需自绘（PLAN P4 的原计划）。
2. **复用官方"授权问题形状"**：我们的 Host 用自己的 `ctx.get('userQuestions').ask({questions:[{id:'cxu-app-access', intent:{kind:'approval', approve:'允许此对话', reject:'拒绝', always:'始终允许', subject:{name, icon}, display:{question, detail, approve}}}]})`。只要 `intent.kind='approval'`，任何"知道这个 tag"的 UI 都会渲染成固定决策卡（`dsh-user-questions/src/types.ts` 的 `AskUserQuestionIntent` 注释：tag 只改变呈现，不改变协议）。**这是 A/B 共享的官方协议面**。
3. **复用授权存储语义（不能复用代码）**：`CuaPermissionStore`/`ApplicationAccess` 没有被导出为公共 API（`@deepseek-ai/dsh-cua` 根只导出 `CuaAccess, CuaConfig, apply, installCua`；`ApplicationAccess` 不在导出面里），所以只能"照抄模式"：profile-scoped `storageDomain` + `revoked/revision` + 会话/持久两档 + 撤销时作废受影响句柄。实现约 150–250 行，可脱离 dsh-cua 独立存在。

> 混合的结论：**A + 路径 1/2/3** 能拿到约 60–70% 的官方授权 UX，且完全不碰单槽、不依赖实验 API；B 的额外收益主要是"官方权限页 + 官方 consent 存储"，但前者在 Windows 不可达、后者可自建。因此"混合"应理解为**"A 为主体 + 复用官方 UI 组件/协议"**，而不是"provider 半 + 自有工具半"（后者会同时占槽又绕开槽，得不偿失）。

### 4.3 建议

- **建议：继续路线 A（自有工具）**，`D5` 结论维持"不改为 provider 模式"。
- **但要做 3 件事吸收 B 的价值**（成本低、无契约风险）：
  1. P4 的授权卡优先用 `renderFactorySlot('conversation.approval.card', …)` 复用官方决策卡外观（含 Risks 折叠与"始终允许"），可显著减少自绘与视觉对齐工作量；Codex 像素级卡作为可选皮肤。
  2. 应用授权**协议**采用 `intent.kind='approval'`（而不是 `multiSelect` 选项列表），这样任何 DSH UI 都识别为决策卡；这是 A/B 共同的官方契约（`dsh-cua` 就是这么做的）。
  3. 权限状态模型照搬 win32 语义（`sessionLocked/captureAvailable/elevated`），并在设置页呈现（`PermissionPanel.tsx:144-168` 的文案结构可直接借鉴中文文案）。
- **若未来要转 B**（仅当官方 Windows provider 明确不发布 + 用户需要官方权限页）：**转 B 的前提是先做 adapter Spike**（把 §3.2 的 ❌/🟡 逐项跑通，至少 `listApps` 的 pid、`listWindows` 的 bounds、`screenshot` 的 PNG、`elementId` 映射四件事）；同时必须准备"官方 provider 出现即自动停用自己"的 fail-closed 逻辑。
- **不推荐**：现在就以 B 为默认（会同时损失 Codex 模型体验、增加 3–4 周 adapter、且踩官方 Windows provider 的互斥雷）。
- **明确不建议**：为启用官方 bundle 去改 `dsh-cua-bundle/package.json` 的 `platforms` 或 profile 里塞 `@deepseek-ai/dsh-cua-bundle`（前者改安装文件、升级即失效；后者被 `assertBundlePlatform` 静默跳过并写 `skippedBundles`，用户会看到"启用了却不生效"）。

---

## 5. 未验证清单（本次只读 spike 的边界）

1. **未运行**：未在真实 DSH 中注册 provider，未验证 `installCua` 在 Windows 的启动路径（尤其是 `ctx.get('llm').resolveModelInfo` 声明 image 输入的模型路由、`attachments.admitEncodedImages` 的实际表现）。
2. **未验证**：`renderFactorySlot('conversation.approval.card', …)` 在**第三方** composer chain entry 中的运行期行为（源码显示 `standardKit` 对所有 slot entry 注入 `renderFactorySlot`，`scoped-slots.tsx:603`，属🟡）。
3. **未验证**：把 `@deepseek-ai/dsh-cua` 作为**第三方 bundle 的 patch 行**挂载后，client-modules 是否正常服务其 `lib/client.js`（源码路径显示会扫描 Loader entries，🟡；`dsh-cua` 是 `dsh.client` 声明齐全的包，`package.json:166-180`）。
4. **未验证**：官方权限页在 Windows 是否真的完全不可达（L1 隐藏 + 平台拒绝 ⇒ 详情页很可能无法从 UI 打开，但 `pluginNavigation.openBundle(name)` 是否仍可进入未测试）。
5. **未验证**：`installCua` 的 `agentPreset:'ptc'` 默认值在本机 desktop profile（默认 `standard`）下的实际表现；`agentPreset:false` 全局注册的副作用（工具在 `minimal`/`cordis` 等所有 preset 可见）。
6. **未验证**：sky `screenshot` 在窗口路径上的真实格式（是 PNG 还是 JPEG）与多区域合成行为；本文按"桌面路径 JPEG、`NativeScreenshotResult` 只收 PNG"推断需要转码（🟡）。
7. **未验证**：`list_windows` 是否在 helper 侧含有 bounds（`sky-window2-api.md` 的 `Window` 明确只有 `{app,id,title}`，`window_client.js` 只是透传；🟡 需真机确认）。
8. **未验证**：`select_text`/`paste` 依赖 `window3_v1`；本机 Codex helper 是否广告 `window3_v1` 需真机 `service_info` 确认（01 §2.1.1 说 window3 存在，但版本门控未实测）。

---

## 6. 源码与文档索引（本次核对）

**DSH 安装源码（`$PKG/...`）**
- `@deepseek-ai/dsh-computer-use/src/index.ts` — 16-46（独占槽）、`src/brand.ts`、`README.md:34-36,46,79-80`
- `@deepseek-ai/dsh-cua/src/index.ts` — 128-145（`CuaBackend`）、153-412（`installCua`）、206-207（`computerUse.register('dsh-cua')`）、238-266（截图）、270-283（getApp/consent）、285-301（capabilities/observe）、303-307（`cua` 工具）、364-377（prompt）、378-410（preset scope）、415（`apply` 空）
- `@deepseek-ai/dsh-cua/src/protocol.ts` — 33-99（请求 schema）、102-116（Host-only 字段/方法）、119-178（结果 schema）
- `@deepseek-ai/dsh-cua/src/native-client.ts` — 10-19、22-32、53-71、120-202、262-311
- `@deepseek-ai/dsh-cua/src/coordinates.ts` — 23-33、55-76
- `@deepseek-ai/dsh-cua/src/native-observation.ts` — 19-32
- `@deepseek-ai/dsh-cua/src/access.ts` — 22-29（win32 权限联合）、39-142（`CuaAccess` Remote）、150-177（`installCuaAccess`）
- `@deepseek-ai/dsh-cua/src/access-types.ts` — 13-28
- `@deepseek-ai/dsh-cua/src/application-access.ts` — 14-17、88-108、135-262、302-333
- `@deepseek-ai/dsh-cua/src/permission-store.ts` — 47-129
- `@deepseek-ai/dsh-cua/src/mouse-control.ts` — 11-62
- `@deepseek-ai/dsh-cua/src/api.ts` — 59-91、99-275
- `@deepseek-ai/dsh-cua/src/types.ts` — 38-40、51-56、101-287
- `@deepseek-ai/dsh-cua/src/config.ts` — 5-30
- `@deepseek-ai/dsh-cua/src/guidance.ts` — 5-62
- `@deepseek-ai/dsh-cua/src/client/{mount.ts,controller.ts,ApplicationApproval.tsx,PermissionPanel.tsx,locales.ts}`
- `@deepseek-ai/dsh-cua/README.md` — 10, 32, 34, 71-73, 86-97, 99, 101, 142
- `@deepseek-ai/dsh-cua-bundle/{package.json:39-46,60-62; cordis.patch.yml:1-10; README.md:12,40,54}`
- `@deepseek-ai/dsh-cua-bundle/src/index.ts`（2 行空导出）
- `@deepseek-ai/dsh-official-bundles/src/bundles.ts`（OPTIONAL_BUNDLES 含 cua-bundle）、`src/plugin-manager.ts`（MORE/EXPERIMENTAL 含 cua-bundle）
- `@deepseek-ai/dsh-app-boot/src/bundle-platform.ts:27-35`、`src/profile.ts:689-712`、`src/profile-plugins.ts:119`
- `@deepseek-ai/dsh-plugin-manager/src/index.ts:533-541,576-580,1276-1281`、`src/operations.ts:96-128`
- `@deepseek-ai/dsh-client-modules/src/client/manifest.ts:173-193,209-220`、`src/index.ts:640-700,916-1000`
- `@deepseek-ai/dsh-client-ui-approval/src/client/{contract/slots.ts:35-43,index.ts:88-109,ApprovalPanel.tsx,ApprovalCard.tsx}`
- `@deepseek-ai/dsh-client-ui-renderer/src/client/scoped-slots.tsx:591-640,899-930`
- `@deepseek-ai/dsh-client-ui-plugin-manager/src/client/{PluginManagerPage.tsx:413-414,822,1817; config-ledger.ts; manager-store.ts:723-732}`
- `@deepseek-ai/dsh-client-ui-plugin-manager/src/client/index.ts:40-46,99`
- `@deepseek-ai/dsh-user-questions/src/types.ts`（`AskUserQuestionIntent`）
- `@deepseek-ai/dsh-tools/src/index.ts:4787-4800,5084-5100,2797-2803`
- `@deepseek-ai/dsh-web-app/{cordis.patch.yml:352,491,616-620; presets/ptc.patch.yml}`
- `@deepseek-ai/dsh-base/cordis.patch.yml:79-80,146-147,175-188,234-235,407-408`
- `@deepseek-ai/dsh-cordis-client-runner/src/client/slot-catalog.ts`（`plugins.bundle.config`, `plugins.bundle.activation`, `shell.overlay`, `conversation.composer`, `tool.call.toolview`）

**安装文档（`$DSH/node_modules/@deepseek-ai/dsh/docs/`）**
- `capability-seams.md:676-677`（`ctx.computerUse` / `ctx.cuaAccess` 的 seam 定义）
- `config-catalog.md:1158-1212`（cua-driver-mcp / cua-macos 配置）、`5151,5155,5162`
- `upgrade-guide/v0.2.2-rc.1/cua-native-platform/guide.md`（自定义 provider 迁移）
- `upgrade-guide/v0.2.1-rc.2/{cua-consent-storage,cua-preset-scope,cua-relative-coordinates}/guide.md`
- `upgrade-guide/v0.2.1-rc.3/{cua-bundle-id-consent,computer-use-helper-permissions}/guide.md`
- `upgrade-guide/v0.2.2-rc.1/{cua-ax-read-limits,cua-hover-ax-only}/guide.md`
- `upgrade-guide/v0.2.2-alpha.2/cua-source-dev-helper/guide.md`

**Codex 侧（只读）**
- `$CODEX/sky/docs/sky-window2-api.md`（window2 全量类型）
- `$CODEX/sky/dist/project/cua/sky_js/src/targets/windows/{window_client.js,desktop_client.js,internal/helper_transport.js,internal/computer_use_client_base.d.ts}`
- [docs/research/01-oai-runtime.md](../research/01-oai-runtime.md) §2.1、§3.5
- [docs/research/03-existing-plugins.md](../research/03-existing-plugins.md) 附录 A、[docs/research/04-dsh-platform.md](../research/04-dsh-platform.md) §2.7

**离线验证命令（本次实际执行，只读）**
1. `ELECTRON_RUN_AS_NODE=1 <DSH_NODE_EXECUTABLE> -e "import('<asar>/@deepseek-ai/dsh-cua/lib/index.js')"` → 导出 `CuaAccess, CuaConfig, apply, installCua`。
2. 用 `@deepseek-ai/dsh-app-boot` 的 `loadProfile('dsh','desktop',<installAnchor>,$HOME/.dsh)` + `createRuntimeResolution(...)` → 条目 617 个，`dsh-cua`/`dsh-computer-use`/`dsh-cua-bundle`/`dsh-client-ui-approval`/`dsh-user-questions`/`dsh-storage-domain`/`dsh-ptc-runtime-node`/`dsh-attachment`/`dsh-scope` 均 `scope=installation`；`dsh-experimental-cua-macos` MISSING；desktop profile `skippedBundles` 为空（因为 profile 从未选择 cua-bundle）。
3. `assertBundlePlatform(['darwin'],'win32')` / `createRuntimeResolution` 的 skipped 路径已读源码核实。
