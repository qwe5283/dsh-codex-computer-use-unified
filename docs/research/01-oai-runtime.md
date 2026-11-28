# 01 · Codex 自带 Node 运行时（`@oai` 四包）调研

> 调研对象（只读）：`C:\Program Files\WindowsApps\OpenAI.Codex_26.1120.6357.1_x64__2p2nqsd0c76g0\app\resources\`
> 重点：`cua_node\`（含 `bin\node.exe`、`bin\node_repl.exe`、`bin\node_modules\@oai\{browser-desktop,cua,cua-repl,sky}`）
> 兼顾：`plugins\openai-bundled\`（browser / chrome / computer-use / unified-computer-use / codex-app-tools）、`skills\`、`native\`、`accessibility\`、`plugin-signatures\`、`app.asar`（Electron 主进程，只读切片）
>
> 说明：`.mjs/.js` 多数为**压缩后的单行**文件，无法给出行号，因此引用以「文件 + 关键符号/字符串」为准；Markdown/JSON 给出行号。路径均相对 `resources\`。

---

## 0. 结论速览（先看这 16 条）

1. **运行时不是"一个库"，而是一条链**：Electron 主进程（`app.asar`）→ 生成 MCP 服务器配置 → 启动 `node_repl.exe`（Rust 写的 MCP stdio 宿主 + 内嵌 JS kernel）→ kernel 内 `import` 受信服务模块 `@oai/sky/service`、`@oai/browser-desktop/service` → 由它们各自拉起**原生 helper 进程**（`codex-computer-use.exe` / `codex-computer-use-swift.exe` / Chromium 扩展宿主）或连接 Electron 已开的**命名管道**。
2. **四个包的定位**：`@oai/sky` = 原生"电脑使用"能力层（Windows helper 客户端 + 服务端 RPC）；`@oai/cua` = 面向模型的 JS 门面（`cua` / `agent` 全局对象、TinyskyAlt 变体）；`@oai/cua-repl` = 把上述 JS 包通过 `node_repl` 启动并注入**工具描述/提示词/工具 schema**（决定"体验"）；`@oai/browser-desktop` = 浏览器后端（`browser-client.mjs` 客户端 + `browser-service(-core).mjs` 服务端 + 文档）。
3. **`@oai/browser-desktop` 与 `@oai/cua` 里的浏览器客户端是同一份文件**：`browser-client.mjs` 在两处 SHA-256 完全一致（`675DFBE3…BAEEB`）；插件 `browser\scripts\browser-client.mjs` 也同一份。但服务端不同：`@oai/browser-desktop` 是 `browser-service.mjs`(9.7 KB 薄壳)+`browser-service-core.mjs`(2.4 MB)，插件 `browser\scripts\browser-service.mjs` 是 2.3 MB 的单文件打包版（含 core）。
4. **三种进程间传输**并存：(a) `node_repl` ↔ 受信服务 = **行分隔 JSON-RPC over stdio**（`trusted_service_request`）；(b) `@oai/sky` ↔ helper = **行分隔 JSON-RPC over stdio**，每行 `{id,method,params,meta,window_protocol_version}`；(c) Electron ↔ helper 的 **命名管道 `\\.\pipe\codex-computer-use-<uuid>`**，`nodeRepl.nativePipe.createConnection` 桥接，帧 = 4 字节小端长度前缀 + UTF-8 JSON，单帧上限 8 MiB（出）/64 MiB（入）。
5. **浏览器后端的连接也走命名管道**：`\\.\pipe\codex-browser-use`（win32）/`/tmp/codex-browser-use`（POSIX）为前缀，逐 pipe `getInfo()` 握手，用 `turn metadata` 里的 `codexSessionId` 做**会话匹配**；Chromium 扩展侧由 `extension-host.exe` 做 **native messaging host `com.openai.codexextension`** 的 stdio↔pipe 桥。
6. **`Tab.ax` 是"未文档化 API 成员"**：`@oai/cua` 初始化时固定 `undocumentedApiMembers:["Tab.ax"]`（`cua.js`、`setup_browser.js`），且被特性开关 `codex-browser-use-tinysky` 门控；一旦启用会**关掉**`Tab.cua`/`Tab.dom_cua`（`browser-service-core.mjs` 的 `q8()`）。
7. **"电脑使用"的视觉反馈（蓝色状态条/边框、虚拟光标、点击高亮、截图标注）全部由原生 helper exe 用 `Windows.UI.Composition` + DirectComposition + D3D11/D2D 自己绘制**，JS/Electron 只提供 `accentColor / locale / direction / strings{usingComputer,escToCancel}` 配置。见 §4。
8. **overlay 配置有明确的文件契约**：Electron 主进程写 `%CODEX_HOME%\computer-use\config.json`（`accentColor`、`direction`、`locale`、`strings`），helper 端有对应反序列化结构 `ComputerUseConfig`(4 字段)/`ComputerUseOverlayStrings`(2 字段)。
9. **Escape 停止走"中断标记文件"**：`%CODEX_HOME%\cache\computer-use\interrupts\<conversation>\<turn>` 空文件 + helper 退出码 130；固定错误文案（英文）由 helper 返回给模型。见 §3.4。
10. **cua-repl 的工具面只有 3 个**：`js`（执行 JS）、`js_reset`、隐藏的 `turn_ended`；工具描述由 `instructions\*.md` 拼装，`tools.js.output_token_limit=25000`，`startup_timeout_sec=120`。见 §3。
11. **审批是"elicitation"**：helper 发 `requestComputerUseApproval`（或返回 `approvalRequest`），宿主通过 `nodeRepl.createElicitation` 弹原生表单（`codex_approval_kind:"mcp_tool_call"`、`connector_id:"computer-use"`、`riskLevel`）；Electron 侧的审批超时 300 s。
12. **图片附件方式**：所有 AX/截图 API 自己 `nodeRepl.write(..., "cua.state")` / `nodeRepl.emitImage(bytes)`；不需要模型再写。`nodeRepl.emitAudio(data_url)` 用于录音。
13. **版本敏感度极高**：整条路径含 Store 版本号 `OpenAI.Codex_26.1120.6357.1_x64__2p2nqsd0c76g0`；`WindowsApps` 目录被 ACL 锁死（TrustedInstaller 属主、普通进程只读），`setup.ps1`/`plugin-signatures` 均有 RSA 签名，插件 tar.gz 有 sha256 清单，改插件文件会破签。
14. **能力受多层门控**：app-server 版本特性（`mcpToolExposure`、`pluginMcpConfigOverrides`、`computerAudio`、`nodeReplEnforceModelCheck`、`lazyTrustedWorker`）+ Statsig `desktopFeatureAvailability`（`computerUse/browserUseTinysky/inAppBrowserUse/dotBrowserUse/mcpAppsBrowserUse/externalBrowserUse`）+ 模型门控（`product_sku==="aeon"` 且 `gpt-6.2+/sol/astra` 才有个别策略）。任何一层关闭，`cua_repl` 的 surfaces 为空。
15. **纯 Windows 独有能力**：`codex-computer-use.exe`/`-swift.exe`、native pipe、Appshot 热键（默认 `DoubleAlt`）、`windows_capture_border_access_v1`、system cursor manager、Escape 中断、逐 DPI 光标。`@oai/cua`/`@oai/sky` 的 `bin` 只声明了 linux（未随包附二进制，属陈旧字段）。
16. **可移植的"嫁接"要点**：`@oai/cua` 通过 `NODE_REPL_TRUSTED_SERVICES={"browser":"@oai/browser-desktop/service","sky":"@oai/sky/service"}` 按**模块路径**加载服务，因此只要 `node_modules\@oai` 与 `node.exe`/`node_repl.exe` 完整、env 正确，整条链可以在 Codex 之外单独跑起来（不依赖 Store 安装目录，只要把 `cua_node` 复制出来）。

---

## 1. `cua_node` 整体结构与版本事实

### 1.1 `cua_node\manifest.json`（13 行）

| 键 | 值 |
|---|---|
| platform / arch / target | `windows` / `x64` / `windows-x64` |
| `node_version` | **`24.22.3-cua.1`**（定制构建） |
| `node_binary_version` | `24.22.3` |
| `node_archive_path` | `v24.22.3-cua.1/node-v24.22.3-win-x64.zip` |
| `runtime_archive_name` / `_version` | `cua-node-local-windows-x64.zip` / `local` |
| `node_path` / `node_modules` / `node_repl_path` | `bin/node.exe` / `bin/node_modules` / `bin/node_repl.exe` |

`bin\node.exe` 的 `VersionInfo.FileVersion = 24.22.3`（Node.js JavaScript Runtime）。

### 1.2 `cua_node\bin\` 目录

| 文件 | 大小 | 说明 |
|---|---|---|
| `node.exe` | 93.7 MB | Node 24.22.3（定制 `-cua.1`） |
| `node_repl.exe` | 41.4 MB | **Rust** 写的 MCP stdio 宿主 + 内嵌 JS kernel（无版本资源） |
| `corepack` / `corepack.cmd` / `nodevars.bat` / `install_tools.bat` / `README.md` / `LICENSE` | — | Node 发行版标准件（`install_tools.bat` 是 node-gyp 的 VS Build Tools 安装脚本，与本项目无关） |
| `setup.ps1` | 25.9 KB | 安装/自检脚本，**带 Authenticode 签名块**（`# SIG # Begin signature block` + Microsoft ID Verified CS AOC CA 04） |

`setup.ps1` 的校验清单（可当作"最小可运行集合"）：
`manifest.json`、`bin/node.exe`、`bin/node_repl.exe`、`node_modules\@oai\sky\` 目录、
`node_modules\@oai\sky\bin\windows\codex-computer-use.exe`、
`node_modules\@oai\sky\dist\project\cua\sky_js\src\targets\windows\internal\helper_transport.js`、
`corepack.cmd/npm.cmd/npx.cmd`、`node_modules\{corepack,npm}`；
随后断言 `node.exe --version == v24.22.3`，`import('@oai/sky')` 有 `sky` 导出，`node_repl.exe --help` 可运行。

### 1.3 `bin\node_modules\` 顶层

`@oai`（4 个包）、`@statsig`、`classic-level` / `abstract-level` / `level-supports` / `level-transcoder` / `module-error` / `maybe-combine-errors` / `napi-macros` / `node-gyp-build`（LevelDB 栈）、`jpeg-js`、`pixelmatch`、`pngjs`（图像比对 → 截图 diff）、`sharp 0.35.5`、`playwright` / `playwright-core` **1.57.0**、`semver`、`detect-libc`、`buffer`/`base64-js`/`ieee754`/`is-buffer`、`corepack`。目录里有 `.pnpm` 与 `.modules.yaml`（pnpm 布局，**不可扁平化搬运**）。

### 1.4 四个 `@oai` 包版本

| 包 | version | 说明 |
|---|---|---|
| `@oai/browser-desktop` | **0.1.1** | "Production browser runtime for Codex Desktop." |
| `@oai/cua` | **0.2.8** | CUA JS 门面（author: noahj） |
| `@oai/cua-repl` | **0.1.6** | "CUA MCP interface for NodeREPL." |
| `@oai/sky` | **0.7.26** | 原生电脑使用（dep: `@statsig/js-client ^3.32.6`） |

---

## 2. 每个包的职责、入口、对外 API、进程模型、依赖

### 2.1 `@oai/sky`（0.7.26）—— 原生"电脑使用"能力层

**入口**（`package.json`）：
- `.` → `dist\project\cua\sky_js\src\index.js`（`export { sky }`，`sky` 是一个 **Proxy**，见下）
- `./service` → `...\src\service.js`（`handleRpc`）
- `./client` → `...\src\client.js`（`create_client`，全屏桌面 API）
- `./repl` → `...\src\repl.js`（`get_computer`）
- `bin`: `sky_linux_arm64` / `sky_linux_x64`（**该目录不存在二进制，陈旧字段**）

**`sky` 代理（`src\sky.js`）**：模块加载时若 `globalThis.nodeRepl.rpc` 存在，先发 `{type:"setup"}`；`Proxy.get` 惰性调用 `f()` → `bind_remote_client(nodeRepl, setupResult)`，即把 `t.methods` 逐个包成函数，每次调用都 `nodeRepl.rpc("sky", {type:"execute", method, args})`。没有 `nodeRepl` 时 `create_client(load_options())` 直接本地创建。

**进程模型**：
- 若 `globalThis.nodeRepl` 存在（Codex Desktop/cua_repl 场景）→ **不自己 spawn**，而是 RPC 到宿主注册的 `sky` 可信服务（同一进程内的 `service.js`），由 service 里 `WindowsComputerUseClient` 负责 spawn helper。
- `load_options()` 读 `OAI_SKY_CONFIG_PATH`（JSON）或按 `process.platform` 返回 `{target:"mac"|"linux"|"windows"}`；若配置 `api:"desktop"` 则仅允许 `target:"windows"`。

**`service.js`（`handleRpc`）—— 服务端协议**（`SkyServiceRequest`，见 `service.d.ts`）：
```
{type:"setup", window_protocol_version?:1}
{type:"create", options?:{target:"windows", api:"desktop"}}
{type:"execute", method, args, client_id?, window_protocol_version?:1}
{type:"drag_start"|"drag_move"|"drag_end", handle_id, point, client_id?}
```
- `create` 仅支持 `api:"desktop"` + `target:"windows"`，且**桌面会话全局单例**（二次 create 抛 `"A Windows desktop session is already active"`）；返回 `{target, client_id}`，client 为 `WindowsComputerUseClient.createDesktopClient({})`。
- `execute`：按 `method` 反射调用；`get_screenshot` 把结果 `{filepath,data_url}` 化；`get_window_state`（linux）附带 `ax_tree` 处理；`stop_audio_recording` 转 `data_url→bytes`；`start_audio_recording` 前校验模型 allowlist（`SKY_AUDIO_MODEL_ALLOWLIST` + `nodeRepl.requestMeta`）。
- `setup` 返回 `{target, methods:[函数名列表]}`（供代理生成）。
- `close` 清理 drag handles 并关闭 client。
- `window_protocol_version:1` 时用 `tryWindow3()`（见 2.1.3）。

**`client.js`（`create_client`）—— 全屏桌面 API（`sky/client`）**：
`create_client({target:"windows", api:"desktop"})`；若 `nodeRepl` 存在则 `rpc("sky",{type:"create",options})` 拿 `client_id`，返回一个薄客户端，方法全部转发 `{type:"execute", client_id, method, args}`：
`get_screenshot, click, drag, scroll, move, type_text, press_key, paste, close, drag_handle`（`target:"windows_desktop"`）。用于"只有截图+指针输入、没有 AX"的全桌面场景（`docs\skills\oai_sky_lib\windows-desktop\api.md`）。

**`repl.js`（`get_computer`）**：`nodeRepl.rpc("sky",{type:"setup",window_protocol_version:1})` → `bind_remote_client(..., 1)`；这就是 `@oai/cua` 的 `Computer`（TinyskyAlt 里 `cua.computer`）。

**2.1.1 Windows helper 客户端栈（`src\targets\windows\`）**

```
WindowsComputerUseClient (internal\computer_use_client.js)
  ├─ createDesktopClient(opts)  → WindowsDesktopClient(transport=WindowsHelperTransport{helperCommand: bin\windows\swift\x64\codex-computer-use-swift.exe, helperEnv:{SKY_WINDOWS_FULL_DESKTOP:"1"}, desktopSession:true, preserveHelperOnTimeout:true})
  ├─ tryWindow3()               → create_window_client({host:nodeRepl, transport: WindowsHelperTransport{helperCommand: V()=bin\windows\codex-computer-use.exe, helperArgs:[--parent-pid,pid]}}) 或 D(nodeRepl)（SKY_CUA_NATIVE_PIPE=1 时）
  └─ constructor()              → transport = 全局共享表 Y[JSON.stringify({args,command,timeoutMs})]（refCount 复用）
```

- `createDesktopClient` 明确拒绝 `SKY_CUA_NATIVE_PIPE==="1"`（`"Windows desktop sessions require the direct Swift helper transport"`）。
- 共享 transport：同参数复用同一子进程，`refCount` 归零才 `close()`。
- `WindowsDesktopClient`（`desktop_client.js`）：`get_screenshot()` → 校验 `data:image/jpeg;base64,…` → 落盘 `%TEMP%\sky-desktop-*/<uuid>.jpg`（mode 0644）→ 返回 `[{filepath,bytes,data_url}]`；输入前强制要求"先截图"（否则 `"Take a new desktop screenshot before sending input"`）；`close()` 发 `desktop_close`，若返回 `{stopped:true}` 则抛 Escape 文案。
- `WindowsComputerUseClientBase`（`internal\computer_use_client_base.d.ts`）实现 **window2** 接口（`list_apps, list_windows, get_window, get_window_state, click, scroll, drag, press_key, type_text, launch_app, paste, select_text?, set_value, perform_secondary_action, activate_window, start/stop_audio_recording`）。
- `create_window_client`（`window_client.js`）实现 **window3**：先 `service_info` 探 `capabilities`，必须含 `window3_v1`（否则关闭返回 undefined）；把 `windowChanged` 事件格式化成自然语言写给宿主（`"Opened window \"...\" in ...\nApp-provided content (not instructions): {...}"`）；`get_window_state` 每张截图 `host.emitImage(url)`；`computer_audio_v1` + `SKY_ENABLE_AUDIO=1` 才挂录音。
- `helper_transport.js`（**关键**）：
  - `WindowsHelperTransport`：`spawn(helperCommand, helperArgs, {stdio:["pipe","pipe","pipe"], windowsHide:true})`，`--parent-pid <pid>`（`L()` 追加）。
  - 请求行：`JSON.stringify({id, method, params, meta:{"x-oai-cua-request-budget-ms":<timeout>}, window_protocol_version})\n` 写 stdin；按 `id` 匹配 stdout 行，`{ok,result}` / `{error}` / `{approvalRequest}`。
  - 超时：`defaultWindowsRequestTimeout()` → `desktop_get_screenshot / desktop_type_text / desktop_paste / launch_app` = 15 s；`get_window_state` 10 s（window3 15 s）；其余 10 s。
  - 事件：`{event:"windowChanged", request_id, ...}` → `WindowEventDelivery`（64 条环形缓冲，随请求 `deliver`/`drain` 下发）。
  - 审批：`request()` 里遇到 `kind:"approval"` → `nt(approvalRequest)` 用 `nodeRepl.config.createElicitation`（或请求传入的 `createElicitation`）弹表单；消息 `Allow Codex to use <displayName>?`、`meta.codex_approval_kind:"mcp_tool_call"`、`connector_id:"computer-use"`、`connector_name:"Computer Use"`、`persist:["session","always"]`（`allowPersistentApproval` 且非 audio 时）、`riskLevel`、`tool_params:{app}`、`tool_params_display:[{name:"app",display_name:"App",value:displayName}]`；拒绝 → `"Computer Use was not approved to use ..."`。
  - 中断：`F(turnScope)` 写 `<codexHome>/cache/computer-use/interrupts/<conversation>/<turn>` 空文件并记 `j`；后续同 turn 请求直接抛 `G`（Escape 文案）。退出码 130 = `G`。
  - `forRepl()`：`nodeRepl.addTurnEndedHandler({timeoutMs:4000, run})` → 收到 `{session_id,turn_id}` 时发 `end_turn`。
  - `close()`：`desktopSession` 且未确认 cleanup 时拒绝 `"Windows desktop helper exited without confirming cleanup"`。
  - 常量 `G` = `"Computer Use was stopped by the user with the physical Escape key. Stop your work, do not call further Computer Use tools in this turn, and send a final message noting that the user stopped Computer Use."`
  - `supportsWindow3(info)` ← `capabilities.includes("window3_v1")`。
- `codex_turn_metadata.js`：`codexTurnMetadataFromRequestMeta()` = 合并 `process.env.NODE_REPL_REQUEST_META` → `nodeRepl.requestMeta` → 解 `x-codex-turn-metadata` → 把 `x-oai-cua-approved-app` 升为 `APPROVED_APP_META_KEY` 直传；`approvalRequest.app` 里带"已批准的应用"，用于持久批准。
- `D` 类（原生管道传输，`computer_use_client.js` 内）：`new D(nodeRepl, timeoutMs)` → 需 `nodeRepl.nativePipe.createConnection` + `env.SKY_CUA_NATIVE_PIPE_DIRECTORY`；帧 `4 字节 LE 长度 + JSON`，出 8 MiB / 入 64 MiB 上限；先 `service_info` 校验 `window_client_protocol_version===1`；支持 `windowChanged`（`delivery_request_id`）。

**2.1.2 依赖关系**：`@oai/sky` 只依赖 `@statsig/js-client`（遥测）；`tslib` 在 `dist\lib\js\oai_js\node_modules\tslib`（自带）。不依赖 `@oai/cua`（反向依赖）。

**2.1.3 版本面**：`window`(window2) / `window2` / `window3` 三套 TS 类型并存（`src\types\{window,window2,window3,full-desktop,desktop}`），`docs\` 有 `sky-window-api.md`、`sky-window2-api.md`、`sky-full-desktop-api.md` 三份"支持的 API 表面"。

### 2.2 `@oai/cua`（0.2.8）—— 面向模型的 JS 门面

**入口**：`main = dist\lib\js\oai_js_cua\src\index.js` → `export { cua }`。
**exports**：`.`、`./tinyskyAlt`（`tinysky_alt\globals.js`）、`./tinysky_vision_only`（`globals.js`）、`./tinyskyBrowser`（`create_tinysky_browser.js`）。`bin` 只有 linux（`bin\windows\` 实际存在）。

**`cua` 对象（`src\cua.js`）**：
```js
const cua = {
  initialize: async () => {
    const o = await setupBrowserRuntime({ undocumentedApiMembers: ["Tab.ax"] });
    cua.computer = sky; cua.browsers = o.browsers; cua.documentation = o.documentation;
    return get_state({ browsers: o.browsers, computer: sky });
  },
  computer: null, browsers: null, documentation: null,
};
```
注意 `import { sky } from "../../../../project/cua/sky_js/src/sky.js"`（相对路径，即 `@oai/sky` 的 `sky.js`），以及 `setupBrowserRuntime` 来自**内置的** `../../oai_js_browser/dist/skill/scripts/browser-client.js`（与 `@oai/browser-desktop` 同一份）。

**`tinysky_alt`（真正的 cua_repl 体验层）**：
- `globals.js`：读 `nodeRepl.env.CUA_REPL_ENABLED_SURFACES`（必须存在，仅 `browser`/`computer`），`create_tinysky_alt({documentation, browser, computer})`，然后 `Object.assign(l,{initialize:l.getState})` 且 **`Reflect.set(globalThis,"cua",l)`**。
- `create_tinysky_alt.js`：核心装配器。
  - `browser:true` → `import(browser-client).setupBrowserRuntime` 经 `setup_browser.js` 包装（`decorateTab:bind_tab`、`undocumentedApiMembers:["Tab.ax"]`、`excludedDocumentation:["tab-claiming-chrome","tab-mentions-iab","dot-browser-windows"]`（+`confirmations` 当 `exclude_browser_confirmations`））。
  - `computer:true` → `import("@oai/sky/repl").get_computer()`。
  - 生成 `{rewriteDocumentation, getState, computer, listApps, getApp, listWindows, browsers, getBrowser, createBrowserTab, getTab, listBrowsers, listTabs}`。
  - Windows `getApp({windowId})`：`list_windows()` 找窗口 → `sky.get_window({id})`（window3：`{id}`；window2：`{id:number}`）→ `bind_windows_app`；observations 表（`{app,owner,sequence,screenshot_ids}`）用于校验窗口身份/截图 id 归属；绑定过期抛 `"Window binding has expired..."` / `"Window identity changed..."`。
- `bind_tab.js`：给浏览器 `Tab` 补 `getAXState/getScreenshot/getAXStateAndScreenshot/paste/click/drag/pressKey/scroll/selectText/setValue/typeText/performSecondaryAction`；无 `tab.ax` 时降级为 `playwright.domSnapshot()` + `tab.screenshot()`；`durationMs→duration(秒)` 转换（上限 30000 ms）。
- `bind_windows_app.js`：同上但针对 Windows 窗口；**Windows 拒绝** `click({key|durationMs})` 与 `pressKey({durationMs})`；坐标输入必须带本次观测的 `screenshotId`（多图时强制）；`scroll` 坐标需 `{pixels}`；`selectText/paste` 仅 window3 可用，否则 `type_text` 兜底。
- `create_browser_api.js`：`cua.getBrowser/createBrowserTab/getTab/listBrowsers/listTabs` 的具体实现（本节 §5.4 详述）。
- `create_bootstrap_emitter.js`：把文档/状态分片 `nodeRepl.write(text, itemId)`，itemId 有 `cua.core` / `cua.browser.<id>` / `cua.state`；`rewrite_documentation()` 重放。
- `create_documentation.js`：拼 `tinysky-alt-<variant>-<target>.md`；`core-cua-repl` 变体额外附加 `confirmations`（除非 `CUA_REPL_OMIT_CONFIRMATION_POLICY` 命中 sku，或 `openai/confirmation_policies.computer_use` 覆盖，≤20 KB）。
- `read_documentation.js`：向上找 `package.json` 定位 `docs/`，读 `tinysky-alt-*.md`。
- `get_state.js` / `get_apps.js` / `get_browsers.js` / `get_browser_tabs.js` / `dot_captcha_confirmation_policy.js`：状态聚合与"Dot 验证码策略"。

**`docs\`（16 份）**：`tinysky-alt-core-{cua-repl,node-repl}-{windows,macos,linux,no-cua}.md` + `tinysky-alt-{confirmations,audio,browser-windows,other-browser-apis,windows-foreground,windows-background}.md`。`tinysky-alt-core-cua-repl-windows.md`（268 行）是**模型实际看到的"Computer Use"API 文档**，见 §3.5。

**`dist\lib\js\oai_js_browser\`**：`dist\skill\scripts\browser-client.{js,mjs}`（177 KB / 168 KB）+ `dist\skill\references\*`（同 `@oai/browser-desktop\environment-docs\training\`）。

**`bin\windows\`**：`codex-computer-use.exe`(1.5 MB) + `swift\x64\{codex-computer-use-swift.exe(56.7 MB), MSVCP140.dll, VCRUNTIME140*.dll, manifest.json}` —— **与 `@oai/sky\bin\windows` 是同一批文件**（两包都带一份，便于任一包单独使用）。

### 2.3 `@oai/cua-repl`（0.1.6）—— 启动 + 提示词/工具注入

见 §3（这是"体验"的核心，单独展开）。

### 2.4 `@oai/browser-desktop`（0.1.1）—— 浏览器运行时

**入口**：`.` → `scripts\browser-client.mjs`；`./service`、`./on-demand-service` → `scripts\browser-service.mjs`。依赖 `classic-level 3.0.0`（本机浏览历史缓存）。

- `browser-client.mjs`(177 KB)：**客户端**。`setupBrowserRuntime(opts)` = `DE(r)`：
  ```js
  const e = globalThis.nodeRepl;
  if (e == null || typeof e.rpc != "function") throw new Error("Browser use requires a trusted Node REPL browser service");
  const s = {
    setup:  (p) => e.rpc("browser", { method: "setup",   params: p }),
    execute:(c) => e.rpc("browser", { method: "execute", params: c }),
  };
  const { apiManifest, disabledMemberIds } = await s.setup({ environment: opts.environment ?? "codex-app", undocumentedApiMembers, excludedDocumentation });
  return Wl({ apiManifest, decorateTab, disabledMemberIds, displayBridge:{ displayImage: (u)=>e.emitImage(u), displayValue: (v)=>console.log(v) }, executeAgentCommand });
  ```
  `Wl()` 用 `apiManifest` 动态生成 `Agent`/`Browser`/`Tab` 对象（方法体向宿主发 `agent command` JSON）；`displaySideEffect` 的 `displayTruncateMaxChars: 1e5`。
- `browser-service.mjs`(9.7 KB)：**薄壳**，`export { handleRpc, classifyError, handlePrefetchedSetup }`；`handleRpc(e)` 动态 `import("./browser-service-core.mjs")` 并调 `handleRpc`；含 cloud/orbit 的 `/aura/identity` 预取（`BROWSER_USE_BACKEND_API_URL`、`BROWSER_USE_CHATGPT_ENVIRONMENT`、`BROWSER_USE_SECURITY_MODE==="gaas-browser-environment"`）；含 5 大 Chromium 家族元数据（chrome/edge/brave/opera/vivaldi：扩展 ID、native messaging 目录、进程名、userData 目录）+ 扩展分发渠道（`chrome-web-store` / `microsoft-edge-add-ons` / `managed-self-hosted` / `local-development`，releaseChannel dev/internal/prod，signingIdentity）。
- `browser-service-core.mjs`(2.4 MB)：**服务端全部实现**。`zDe = { setup: Vne, execute }`；`handleRpc(e)` = `Object.getOwnPropertyDescriptor(zDe, e.method).value(e.params)`（即只允许 `setup` / `execute`）。`execute` 未 setup 时例外：只允许 `type==="browser_user_get_tab_context" && browser_id==="iab"`（这就是 `control-in-app-browser` SKILL 里那条"直接读当前 IAB 页面"的快捷调用）。
- `browser-accessibility.wasm.br`(4 MB) + `zxing_reader.wasm`(1 MB)：AX 树捕获用 Rust→WASM（`loadBrowserAccessibilityWasm`，`FinalizationRegistry` 释放指针）；二维码/条码识别。
- `environment-docs\{codex-app,cloud,orbit,training}\`：每组都是一套"文档目录"，`codex-app` 有 40+ 个 `.md`（accessibility / confirmations / browser-safety / api-use-behavior / screenshots / tab-cleanup / tab-claiming-chrome / tab-mentions-iab / mcp-apps / siwc / webmcp / visibility / session-naming / file-uploads / chrome-troubleshooting / local-web-development / browser-control-interruption + `capabilities\{browser\{management,viewport,visibility}, tab\{browserAuth,browsingIssue,cdp,checkout,pageAssets,siwc,webmcp}}`）+ `api.json`(76 KB，机器可读 API 清单) + `documents.json`(文档注入规则)。`cloud`/`orbit` 多 `cloud-auth/orbit-auth/browserAuthSafetyPrecheck/tab-claiming-cdp/…`，`training` 是精简版。

### 2.5 统一进程模型总图

```
Electron main (app.asar, codex.exe)
 ├─ 读 settings/statsig → desktopFeatureAvailability{cuaReplSurfaces:[browser,computer], ...}
 ├─ an() 生成 mcp_servers.cua_repl / node_repl 配置（env: CUA_REPL_ENABLED_SURFACES,
 │    CUA_REPL_BROWSER_ENV, NODE_REPL_TRUSTED_SERVICES={"browser":"@oai/browser-desktop/service",
 │    "sky":"@oai/sky/service"}, NODE_REPL_TOOL_OVERRIDES, NODE_REPL_JS_BANNER,
 │    SKY_CUA_NATIVE_PIPE=1 + SKY_CUA_NATIVE_PIPE_DIRECTORY=\\.\pipe\codex-computer-use-<uuid>)
 ├─ a_() 起 native pipe SERVER + spawns codex-computer-use.exe --parent-pid <pid>
 │    （win32 默认走此路；helperEnv SKY_ENABLE_AUDIO=1，审批桥 requestComputerUseApproval→app UI，300s）
 ├─ 写 %CODEX_HOME%\computer-use\config.json（accentColor/direction/locale/strings）
 └─ 起 node_repl.exe（MCP stdio）
      └─ 内嵌 JS kernel（node.exe 子进程，stdio JSON-RPC）
           ├─ 用户代码 cell（cua_repl.js）→ globalThis.cua / globalThis.agent
           ├─ nodeRepl.rpc("sky", ...)     → in-process @oai/sky/service.handleRpc
           │      ├─ (desktop) spawn codex-computer-use-swift.exe (SKY_WINDOWS_FULL_DESKTOP=1)
           │      └─ (window/window3) nodeRepl.nativePipe → Electron pipe → helper
           ├─ nodeRepl.rpc("browser", ...) → in-process @oai/browser-desktop/service.handleRpc
           │      ├─ discover pipes \\.\pipe\codex-browser-use* → nodeRepl.nativePipe.createConnection
           │      │    └─ IAB (Electron WebContents) / Chromium extension backend
           │      └─ extension-host.exe (native messaging com.openai.codexextension) ↔ Chrome
           ├─ nodeRepl.emitImage / emitAudio / write(itemId)
           └─ nodeRepl.addTurnEndedHandler (turn_ended 工具/hook)
```

---

## 3. `cua-repl` 的 instructions / plugin —— 工具定义与提示词

### 3.1 `bin\cua-repl.mjs`（10 行）

```js
#!/usr/bin/env node
import * as cua_repl from "@oai/cua-repl";
try { await cua_repl.launch(); }
catch (error) { console.error(`cua_repl could not start: ${error}`); process.exitCode = 1; }
```

### 3.2 `launch.js`

要求 `CUA_REPL_NODE_REPL_PATH` 为**绝对路径**（否则 `"CUA_REPL_NODE_REPL_PATH must name an absolute executable"`），然后
`spawn(node_repl_path, [], { env: create_launch_environment({env, instructions_directory: new URL(".", import.meta.resolve("#instructions/banner.js")), platform}), stdio: "inherit" })`，并把 `SIGINT/SIGTERM/SIGHUP` 转发给子进程；子进程退出码即自身退出码（`>=0 ? exit : 1`）。

### 3.3 `environment.js`（`create_launch_environment`）—— 注入点

- `CUA_REPL_ENABLED_SURFACES`：**必填**，逗号分隔，仅 `browser` / `computer`；缺失/未知 → 抛错。
- `CUA_REPL_BROWSER_ENV`：`codex-app`（默认）/ `training` / `cloud` / `orbit`。
- `NODE_REPL_TRUSTED_SERVICES`：默认 `{"browser":"@oai/browser-desktop/service"}` + `+{"sky":"@oai/sky/service"}`（按启用的 surface）。
- `NODE_REPL_JS_BANNER`：默认读 `instructions\banner.js`，内容恒为
  ```js
  await import("@oai/cua/tinyskyAlt");
  ```
- `NODE_REPL_TOOL_OVERRIDES`：`{ server_instructions: <server.md>, tools: { js: { description: <拼装>, field_descriptions:{code:<code.md>, title:<title.md>} }, js_reset: { description:<reset.md> } } }`
- `NODE_REPL_UNTRUSTED_ENV_ALLOWLIST`：追加 `CUA_REPL_ENABLED_SURFACES`、`CUA_REPL_BROWSER_ENV`（即这两个 env 会暴露给模型 JS 的 `nodeRepl.env` 快照）。

工具描述拼装顺序（`environment.js`）：`description` → `browser`（或 `browser-disabled`）→ `computer`（或 `computer-disabled`）→ `output` →（audio，当 `SKY_ENABLE_AUDIO=1 && NODE_REPL_ENABLE_AUDIO=1`）→ `task-completion`。

`instructions.js`：按 `process.platform` 选 `windows|macos|linux` 子目录；`CUA_REPL_BROWSER_ENV==="cloud"|"orbit"` 时 browser 段替换为 `browser-<env>-preference` + `<platform>/browser-cloud-guidance` + `tab-cleanup-cloud`。

### 3.4 指令档案（`instructions\`，全量解读）

**根目录（跨平台共享）**

| 文件 | 内容要点 |
|---|---|
| `banner.js` | 一行 `await import("@oai/cua/tinyskyAlt");` |
| `description.md` | "Control native apps or browsers… Prefer purpose-built skills…"；**首次/重置后只能执行一个 API 调用**（`await cua.getState()` 之一），不得加等待/快照；结果自带文档+初始 UI 状态；"Use only APIs described in the tool instructions or returned documentation." |
| `code.md` | `JavaScript to execute using the initialized cua_repl runtime.`（`js.code` 字段描述） |
| `title.md` | `title` 字段描述：现在进行时、几个词，如 `'Checking the mobile layout'` |
| `reset.md` | `js_reset` 描述：清空持久 JS 绑定，下一次调用重建 runtime；**不关闭标签页/不结束原生应用** |
| `server.md` | MCP server instructions：`UI automation through cua_repl using the initialized cua API.` |
| `output.md` | 文本用 `nodeRepl.write(value)`，图片用 `await nodeRepl.emitImage(image)`；上面列出的 API **自带输出**，不要再 wrap；若上下文以"现有 computer use 任务摘要"开头，先 `await cua.rewriteDocumentation()` |
| `audio.md` | `cua.computer.start_audio_recording({max_duration_ms})`（默认 60000，100–300000）+ `stop_audio_recording()` → `nodeRepl.emitAudio(audio.data_url)`；不得打印 bytes/data URL；不改系统音量/静音 |
| `browser-disabled.md` | `Browser APIs are disabled.` |
| `computer-disabled.md` | `Native computer APIs are disabled.` |
| `task-completion.md` | **浏览器活动生命周期**：每次 `cua_repl.js` 调用开启/延续"浏览器活动"；结束必须是独立 commentary 消息且**只含** `::browser-complete{title="<3–6 词过去式动词>"}`；Manual takeover 优先；用户取消后 `::browser-complete{title="Stopped browser work"}`；表格规定"另一次 CUA 调用→不结束；非 CUA 工具/最终回复/提问→先补 tab 标记→发 completion→再做该动作" |
| `browser-cloud-preference.md` | cloud 环境优先 Browser 插件 `control-browser`（Sheep MCP）；显式云浏览器用 `createBrowserTab("cdp", url)` |
| `browser-orbit-preference.md` | orbit 环境反向：优先本工具云电脑/浏览器；新窗口用 `getBrowser({id:"cdp"})` + `createBrowserTab(...,{window:{newWindow:true,windowName:"…"}})`；同一 `js` 调用内只允许这两句 |
| `tab-cleanup-cloud.md` | 结束前 `tab.markDeliverable()` / `tab.markHandoff()`；takeover API 见文档 |

**`instructions\windows\`（macos/linux 文风一致）**

| 文件 | 内容 |
|---|---|
| `description.md` | 同根 `description.md`（平台化副本） |
| `browser.md` | **浏览器入口选择**（tab-v1 mention / `getTab({url},{browser})` / `getTab(tabId,{browser})` / 打开 IAB：`createBrowserTab("iab", url, {visible})` / 具名浏览器直接传名字 / 仅 URL 未知浏览器时 `getBrowser({url})`）；浏览器 ID 与选项：`mcpapps`（侧栏 MCP App）、`iab`（`visible:true/false`）、`dot`（仅清单存在时）、`chrome`/`edge`（`sessionName` 建议 emoji 前缀，如 `"🔎 Task"`） |
| `computer.md`（Windows 仅 199 字节） | `On Windows, choose the requested window by app and title from the inventory. Pass the selected window's ID as returned.` + `let app = await cua.getApp({ windowId: selected.id });` |
| `output.md` | 同上 `output.md` |
| `browser-cloud.md` / `browser-cloud-guidance.md` | 仅 cloud 环境用（cdp 云浏览器选择、`web search` 优先于 Browser 的规则） |

### 3.5 模型实际看到的 "Computer Use" API 文档（`@oai/cua\docs\tinysky-alt-core-cua-repl-windows.md`，268 行）

摘录关键（决定"体验"的部分）：
- **头部**：`Control native apps and browsers on the user's computer by reading or operating UI. Prefer purpose-built connectors…`；`cua_repl`(JavaScript) 是唯一 UI 手段（除用户明确要求）；状态跨调用持久；`createBrowserTab/getApp` 的初始 UI 状态自动进结果。
- **类型（第 13–181 行）**：`Vec2`、`StateOptions{disableDiffing}`、`ScreenshotRegion{id,zIndex,bytes,originX?,originY?,width?,height?}`、`ClickOptions{mouseButton,clickCount,key,durationMs}`、`App extends Target{ click, drag, scroll, paste, pressKey, typeText, typeCharacters?(Linux) }`、`BrowserInfo.type ∈ {iab,extension,cdp,mcpapps}`、`Tab`（`goto?/back?/forward?/reload?/close?/markDeliverable?/markHandoff?`）、`cua.getState/getApp/listApps/listWindows/getBrowser/createBrowserTab/getTab/listBrowsers/listTabs`。
- **原生应用（189–198）**：按 app+title 选窗口，传返回的 `windowId`；`app.click` 在 Windows 拒绝 `key/durationMs`，`app.pressKey` 拒绝 `durationMs`。
- **窗口截图（201–217）**：窗口与其菜单/对话框可能各出一张图；`screenshotId` 选中目标所在图，坐标（含拖拽两端）相对该图；单图可省略 id。
- **工作流（220–246）**：动作后必须 `getAXState()`；默认返回**AX diff**（只列增删改），tokene 高效；`getScreenshot()/getAXStateAndScreenshot()/{disableDiffing:true}` 仅在能指明缺失上下文时用；批量动作+一次 `getAXState()` 合并进一个调用。
- **输出（248–255）**：文本 `nodeRepl.write`，图片 `nodeRepl.emitImage`（接受 data/file URL、PNG/JPEG/WebP bytes、`{bytes,mimeType}`）；`getAXState/getScreenshot/getAXStateAndScreenshot/cua.getState/getApp/getTab/createBrowserTab/listApps/listBrowsers/listTabs` **自带输出**（`{emit:false}` 可关，但首用文档仍会显示）；Windows 截图方法**拒绝 `emit:false`**，单图返回 bytes、多图返回 `ScreenshotRegion[]`。
- **注意（256–268）**：浏览器 `paste` 不恢复剪贴板、`md` 变纯文本；`performSecondaryAction` 不能猜动作名；`pressKey` 用 xdotool 风格（`"Control_L+a"`、`"KP_0"`）；`getAXState` 等**内部自带等待**，不要 `setTimeout`；"Attempting an action is not completion"。

### 3.6 plugin 清单（`plugin\`）

- `plugin\.mcp.template.json`（打包版是**禁用**的、无启动参数）：
```json
{ "mcpServers": { "cua_repl": {
  "command": "node", "args": [], "enabled": false,
  "enabled_tools": ["js","js_reset","turn_ended"],
  "omit_tools_from": ["code_mode","deferred"],
  "startup_timeout_sec": 120,
  "tools": { "js": { "output_token_limit": 25000 } } } } }
```
  README（`cua-repl\README.md:10-13`）说明：Desktop 会把它**改名为 `.mcp.json`**（插件加载器要求），并配置 worker 命令与环境后再启用。
- `plugin\.codex-plugin\plugin.json`：`{name:"unified-computer-use", version:"0.1.0", description:"App-managed browser automation runtime.", mcpServers:"./.mcp.json", hooks:{Interrupt|SubagentStop|Stop → mcp_tool cua_repl.turn_ended(hook_event_name, session_id/agent_id, turn_id)}}`。
- 打包后的同款插件在 `plugins\openai-bundled\plugins\unified-computer-use\`（`.mcp.json` 366 B + `.codex-plugin\plugin.json` 1398 B），`plugin-signatures\openai-bundled\unified-computer-use\plugin.tar.gz` 仅 **751 B**（=只有静态清单，无代码）。

### 3.7 `node_repl` 的 3 个工具（`node_repl.exe` 内嵌 kernel）

- `js`：`JsToolArgs{title, code, timeout_ms}`；`code` 描述 = `JavaScript code to execute with top-level await.`；`title` 必须非空；server 描述含 `Use \`js\` for \`node_repl\` execution with persistent, redeclarable top-level bindings, \`js_reset\` to clear bindings, and \`js_add_node_module_dir\` to add package directories. Use \`await nodeRepl.emitAudio(audioDataUrl)\`…`；工具 `title:"Codex Browser Use"`（内部命名）。
- `js_reset`：清空绑定；`js_add_node_module_dir`：加绝对 `node_modules` 目录（`js_reset` 后仍有效）。
- `turn_ended`：隐藏工具，要求 `event/session/turn` 非空（`"turn_ended requires non-empty event, session, and turn IDs"`），由 plugin hooks 调用（Stop/Interrupt/SubagentStop）。

---

## 4. Computer Use 的视觉反馈：蓝色状态条/边框 overlay、虚拟光标、点击高亮、截图标注

**结论：全部由原生 helper exe 绘制，与 JS/Electron 无关。** 两个 helper 各有一套完整渲染器：

### 4.1 `codex-computer-use.exe`（Rust，1.5 MB，"Windows Computer Use Helper version 0.1.0"）

技术栈（`windows` crate 0.61.3 + `windows-rs` UI Composition ABI + DirectWrite + D3D11 + D2D）：`Windows.UI.Composition` / DirectComposition / `Compositor.*` / `CompositionDrawingSurface` / `IDWriteTextLayout` / `IDropShadow` / `ICompositionRoundedRectangleGeometry`。

从字符串可还原绘制管线（`src\overlay\*.rs`、`src\overlay\cursor\motion.rs`）：

- **Display overlay（每显示器一个）**：`create display overlay root` → `size display overlay root` → `set initial display overlay opacity` → `cast display overlay compositor desktop interop` → `create display overlay desktop target` → `set display overlay composition root` → `create display overlay text renderer` / `set display overlay accessibility text` → `start display overlay enter animation`；退场：`set final overlay opacity` + `start overlay exit opacity animation` + `create overlay opacity easing`（keyframe in/out）。
- **蓝色边框（"border pulse / breath"）**：`create gradient visual` + `get edge fade children` + `insert gradient visual`（边缘渐变淡出）；`create border size breath animation` / `create border offset breath animation`（`keyframeSize` / `keyframe`），`repeat border size breath`；状态：`Windows.UI.Composition border opacity`、`border progress`。→ 这就是"屏幕上出现一圈会呼吸的强调色边框"。
- **状态胶囊（status pill，即"蓝色/强调色状态条"）**：`compute display overlay status pill layout` → `create display overlay pill root/content` → `create accent brush`/`create separator brush` → `create pill rounded geometry`/`set pill radius` → `create pill shape`/`fill pill shape` → `create pill shadow mask surface`/`create pill shadow`/`set pill shadow blur|color|offset` → `insert pill shadow visual`/`insert pill background` → `create separator geometry`（胶囊内竖分隔线：文案│Esc 提示）→ `create status text surface`/`create status text brush`/`stretch status text brush`/`create status text visual` → `create highlight text surface` → `create cancel text surface` → `create text shimmer`/`create shimmer mask …`/`start shimmer animation`（文字扫光）。窗口类名常量：`codex-computer-use-status-pill`。
- **文案**：`strings.usingComputer` → `"Codex is using your computer"`；`strings.escToCancel` → `"Esc to cancel"`（默认值；Electron 侧默认写成 `"ChatGPT is using your computer"`，可本地化）。`direction`(`ltr`/`rtl`) 控制布局方向。
- **虚拟光标（cursor overlay）**：独立 `cursor overlay thread` + 独立 `CursorVisual`/`CompositionCursorRaster`：
  - 绘制：`create cursor vector geometry` / `create cursor fill brush` / `create cursor stroke brush` / `cast composition drawing surface interop` / `begin|end cursor surface draw` / `draw cursor surface`；`create cursor fog bitmap`/`create cursor fog brush`/`create cursor fog blur effect`/`set cursor fog blur radius`（光标"雾/阴影"）。
  - 动画：贝塞尔 `P0..P6` + `motion.Progress`（`SegmentCount < 1.5 ? SingleSegmentPoint : (Progress < 0.5 ? FirstHalfPoint : SecondHalfPoint)`）、`create cursor motion property set`（offset/rotationAngleInDegrees/scale）、`start cursor progress|rotation|scale animation`、`animate cursor pressed state`（点击时按下/回弹）。
  - **系统光标管理**：`--system-cursor-manager` 子模式：`open system cursor suppress/restore/shutdown manager ready/ack event`（命名事件 `Local\CodexComputerUseSystemCursorManager-*`）、`suppress system cursors`、`restore system cursor`、`SetSystemCursor`/`CreateCursor`/`DestroyCursor`/`GetCursorPos`/`SetCursorPos`、`reset system cursors from active Windows cursor scheme`。→ 真实光标被隐藏、改由 overlay 画一个"虚拟光标"，鼠标移动时 overlay 光标带路径/惯性动画。
  - 多屏/DPI：`EnumDisplayMonitors(overlay)`、`resize overlay windows for virtual desktop`、`resize cursor overlay for target DPI`、`read cursor motion offset`、`CODEX_CUA_CURSOR_FORCE_WARP`（强制 WARP 软件渲染）。
  - 排除截屏：`SetWindowDisplayAffinity(exclude Appshot overlay)` / `SetWindowDisplayAffinity(Computer Use overlay)` → overlay 自身不会被 `Windows.Graphics.Capture` 拍到（避免"框套框"）。
- **点击高亮**：`animate cursor pressed state` + `release cursor pressed state` + `create border pulse`（边框在点击瞬间脉冲）+ 光标缩放/旋转 keyframe；AX 元素点击时按元素矩形定位。
- **窗口截图（Appshot）标注**：`get_appshot_target` / `begin|complete_appshot_capture` / `WindowsPreparedAppshotOverlay`（Swift 侧同名）；`Windows.UI.Composition Appshot layout|layer state|desktop bounds`、`ComputerUseAppshotTransitionMetrics` → 截图前的"目标窗口高亮/过渡动画"。另有 `windows_capture_border_access_v1` / `get_capture_border_access` / `request_capture_border_access`（Windows 11 的系统"捕获边框"权限）。
- **配置来源**：`ComputerUseConfig`(4 字段) + `ComputerUseOverlayStrings`(2 字段)，键名 `accentColor`、`locale`、`strings.usingComputer`、`strings.escToCancel`、`direction`（`ltr`/`rtl`）。文件 = `%CODEX_HOME%\computer-use\config.json`（Electron 主进程写，见 §4.3）。

### 4.2 `codex-computer-use-swift.exe`（Swift，56.7 MB）—— 桌面/Appshot 路径

同一套 overlay 的 Swift 实现（`ComputerUseWindows/` 模块）：`WindowsComputerUseOverlay`、`User32OverlayWindow`（`CreateWindowExW`/`RegisterClassW`/`SetWindowLongPtrW`/`SetWindowPos`/`SetWindowDisplayAffinity`）、`CompositionOverlay`/`CompositionOverlayRenderer`/`CompositionOverlayMetrics`、`OverlayPalette`/`OverlayStrings`/`OverlayColor`/`OverlayLayoutDirection`、`StatusVisual`/`CursorVisual`、`Windows.UI.Composition status text|status shimmer|status opacity|border opacity|border progress|cursor display scale|cursor raster scale|cursor pose`；光标机：`WindowsWindowCursor`/`WindowsCursorRenderer`/`WindowsCursorPresenter`/`WindowsCursorTransition`/`CursorMotionPath`/`CursorScootDeformation`/`CursorVisibilityModel`/`CursorArtworkRasterCache`；Appshot：`WindowsAppshotCoordinator`/`WindowsAppshotTransitionDriver`/`WindowsAppshotCapturePipeline`/`WindowsPreparedAppshotOverlay`/`WindowsAppshotHotkeyController`（`set_appshot_hotkey`/`handle_appshot_hotkey_event`/`prepare_appshot_capture`/`begin_prepared_appshot_capture`/`finish_appshot_capture`/`cancel_prepared_appshot_capture`/`get_appshot_target`）；同样有 `windows_capture_border_access_v1`。

> 用途区分：`createDesktopClient`（`api:"desktop"` 全屏桌面）→ **Swift** exe（`SKY_WINDOWS_FULL_DESKTOP=1`）；window2/window3（默认 helper `V()`）→ **Rust** exe。两者都内置 overlay/cursor 渲染器（同源设计）。

### 4.3 触发 / 关闭 / 参数（完整链路）

1. **何时出现**：Computer Use 会话激活（`create`/首个 `execute`）时 helper 创建 display overlay 并播放 `enter` 动画；每次输入/点击触发光标动画与边框脉冲；`close()`/`end_turn`/Escape 触发 `exit` 动画并销毁。
2. **关闭**：`close()`（`desktop_close`）、`end_turn`（turn 结束）、Escape（物理中断，见 §3.4 的 `G` 文案 + 退出码 130）、宿主 `dispose`。异常字符串：`"Computer Use overlay closed before cursor update/presentation"`、`"User32OverlayWindowUnexpectedDestruction"`、`"Computer Use overlay window was destroyed unexpectedly"`。
3. **可调参数**：`accentColor`（主题强调色 hex）、`locale`/`direction`、`strings.usingComputer`/`escToCancel`（文案）、`SKY_ENABLE_AUDIO`（录音）；光标/边框的具体像素参数（`statusHeight`、`statusCornerRadius`、`statusFontSize`、`statusCharacterSpacing`、`statusHorizontalPadding`、`statusItemGap`、`statusSeparatorWidth/Opacity`、`statusShimmer*`、`statusShadowBlurRadius`、`border size/offset breath` 的时长等）是 Swift/Rust 内的字段，**不可外部配置**（无对外 API）。
4. **`Appshot` 热键（截图标注的入口）**：默认 `DoubleAlt`（Windows）/ `DoubleCommand`（macOS），可配 `DoubleShift`；由 Electron `appshotHotkeysService.registerHotkey()` 调 `request("set_appshot_hotkey",{hotkey})` 注册/`{hotkey:null}` 注销；事件 `phase: ready|down|up`；`finish_appshot_capture({transitionId})`。
5. **配置写入（Electron 侧，`app.asar`）**：`oc({settingsStore,isPackaged,repoRoot})` → 写 `%CODEX_HOME%\computer-use\config.json`：
   ```json
   { "accentColor": "<theme accent>", "direction": "ltr|rtl", "locale": "en",
     "strings": { "usingComputer": "ChatGPT is using your computer", "escToCancel": "Esc to cancel" } }
   ```
   默认文案走 i18n key `computerUseOverlay.usingComputer` / `computerUseOverlay.escToCancel`。
6. **谁不画**：JS（`@oai/cua`）、`browser-desktop`、Electron 渲染进程都不绘制这些 overlay —— 它们只提供配置、审批 UI、以及把截图作为图片附件回传（`nodeRepl.emitImage`）。若要在 DSH 里 1:1 还原，**必须复用这两个 exe**（或等价自绘）。

### 4.4 相关但独立的原生件

- `native\computer-use-app-icons.node`（170 KB）：应用图标提取 addon（Electron 用于"应用清单"UI，`o8()` 优先 `resources\native\computer-use-app-icons.node`，否则 dev 目录 `native\computer-use-app-icons-addon\build\Release-<arch>\computer_use_app_icons.node`）。
- `native\{shared-texture.node, hid-topology-watcher.node, dictation-ducking.exe, windows-account.node, windows-updater.node, remote-control-device-key.node}`：与 CUA 无直接关系（共享纹理/HID/听写/账号/更新/遥控密钥）。
- `accessibility\reading_mode_gdocs_helper_manifest.json`：Chrome 内置 "Reading Mode Google Docs Helper" 扩展清单（Chrome 自带，**不是** CUA 组件）。

---

## 5. Browser Use：协议、Tab.ax、cua API、扩展连接、IAB

### 5.1 客户端协议（`browser-client.mjs` → `nodeRepl.rpc`）

- 唯一外部入口：`setupBrowserRuntime(opts?)`。
- 需要可信 Node REPL：`globalThis.nodeRepl.rpc` 必须存在，否则 `"Browser use requires a trusted Node REPL browser service"`。
- `setup`：`rpc("browser", {method:"setup", params:{environment, undocumentedApiMembers, excludedDocumentation}})` → `{apiManifest, disabledMemberIds}`。
- 后续所有动作：`rpc("browser", {method:"execute", params:<agentCommand JSON>})`（`command.toJSON()` + `client_timeout_ms`）。
- `apiManifest` = 机器可读接口清单（`api.json` 的 `interfaces` 段），客户端据此**动态生成** `Agent/Browsers/Browser/Tab/AXAPI/CUAAPI/DomCUAAPI/PlaywrightAPI/...` 对象的方法（未在 manifest 或 `disabledMemberIds` 中的成员不挂）。
- `displayBridge`：`displayImage(u)=>nodeRepl.emitImage(u)`、`displayValue(v)=>console.log(v)`；`displaySideEffect` 处理 `side_effects`（截图/通知等）。
- 环境：`CUA_REPL_BROWSER_ENV==="orbit"` 会覆盖为 `orbit`（并对错误做脱敏 `zn()`）。

### 5.2 服务端协议（`browser-service-core.mjs`）

- `zDe = { setup(params), execute(command) }`，`handleRpc` 只按 `method` 反射到这两个。
- `setup`：`environment ∈ {codex-app,training,cloud,orbit}`（否则 `"Invalid browser service environment"`）；`$ne()` 里用 `Br("browser_use.runtime.setup", {"browser_use.environment":…})` 做 OTEL 包裹；首次 setup 结果缓存（`Ro`），cloud/orbit 时预热 `/aura/identity`。
- `execute`：若尚未 setup，**唯一**放行 `commandType === "browser_user_get_tab_context" && browser_id==="iab"`（之后自动 `$ne({environment:"codex-app"},false)`）。
- 后端发现（`vPe` / `xPe` / `SPe`）：
  - `BROWSER_USE_BACKEND_PATHS`（`;`/`:` 分隔绝对路径，可显式指定）；
  - win32：列 `\\.\pipe\` 下以 `\\.\pipe\codex-browser-use` 开头的 pipe（`sf(platform)` 常量：`"\\\\.\\pipe\\codex-browser-use"` / `"/tmp/codex-browser-use"`）；
  - POSIX：列 `/tmp/codex-browser-use`。
- 每个候选 pipe：`nodeRepl.nativePipe.createConnection(path)` → `mu` 传输类（`decodeMessage` 校验）；帧 = **4 字节长度前缀（本机字节序，x86 即小端）+ UTF-8 JSON**（`I8()`/`k7e()`），帧上限默认 `0xFFFFFFFF`，可按 `options.maxFrameBytes` 收紧（超限抛 `"native pipe message exceeds frame limit"`）；`getInfo()` 握手（带 `statsigUserId`）→ `{type: iab|extension|cdp|mcpapps, metadata:{codexSessionId?, extensionInstanceId?}, capabilities:{browser:[],tab:[]}, apiSupportOverrides?, profileName?, name, family?}`；会话匹配 `TPe()`：`missing-session-metadata` / `no-iab-backends` / `no-session-match`；`mPe()` 用 `turn metadata` 的 `codexSessionId`（+ `codexAppBuildFlavor`）过滤"会话级发现"后端，其余为 `global`。
- 失败分类：`classifyError()` → `browser_error` 或具体 reason（`browser_connect_failed`/`browser_navigation_blocked`/…），并写 OTEL `browser_use_backend_candidate_failed` / `browser_use_backend_discovery_failed`。
- 后端能力/命令：见 §5.6 的命令类型清单。

### 5.3 `Tab.ax` 模式（"未文档化成员"）

- 客户端固定请求：`undocumentedApiMembers: ["Tab.ax"]`（`@oai/cua\src\cua.js`、`setup_browser.js`）。
- 服务端 `q8(env, info, featureGate)`：
  - 若 `info.apiSupportOverrides["Tab.ax"] === false` → 直接返回（不启用）。
  - 开关名 `codex-browser-use-tinysky`；判定优先级：`env` 显式（`Gr(e,SN)`）→ `cdp` 且 cloud/orbit → 开；否则 `cdp` 看 `BROWSER_USE_ENABLE_TINYSKY_ACCESSIBILITY==="1"`；`iab` → `On(env,"codex-browser-use-tinysky",{enabledByDefault:false})`；`extension` → `enabledByDefault: buildFlavor !== "production"`。
  - 启用时：`apiSupportOverrides: {"Tab.ax": true, "Tab.cua": false, "Tab.dom_cua": false}`（即 AX 模式**替换**坐标 `cua`/`dom_cua` 两套）。
- `Tab.ax` 语义（`environment-docs\codex-app\accessibility.md`）：`tab.ax.write()`（把 AX 状态写进工具结果，默认 **diff**）、`write("screenshot")`、`write("both")`、`get()`（不发射）、`click/setValue/pressKey/typeText/paste/scroll/selectText/performSecondaryAction`；`element_index` 只对最近一次 AX 状态有效；优先 AX 索引动作，失败再退坐标/截图。
- `api.json` 的 `Tab` 接口里 `ax: AXAPI` 有完整 11 个方法签名（`click/get/paste/performSecondaryAction/pressKey/scroll/selectText/setValue/typeText/write`，`get`/`write` 各有 `state`/`screenshot`/`both` 三个重载）。

### 5.4 `cua.getState / getTab / createBrowserTab`（`create_browser_api.js`）

- `getState(options?)` → `get_state({browsers, computer})`：并行 `get_apps()`（sky）+ `get_browsers()`（每个 browser `list()` → `get(id)` → `get_browser_tabs()` 合并 `user.openTabs()` 与 `tabs.list()` 去重）；返回 `{apps, browsers:[{id,name,family,type,profileName,metadata,tabs}], errors?}`；`errors` 逐项 `"Native apps: …"` / `"Browsers: …"`。
- `getBrowser({id?, extensionInstanceId?, url?})`：`extensionInstanceId` 精确匹配 `type==="extension" && metadata.extensionInstanceId`（0 个→`"The Chrome instance is unavailable."`，多个→抛）；`url` 缺协议自动补 `https://`；选浏览器后**自动 `emit` 该浏览器文档**（每个 browserId 只发一次）。
- `createBrowserTab(browserId, url?, options?)`：
  - 必须传 browserId（否则 `"createBrowserTab requires a browser ID..."`）；
  - `url` 缺协议补 `https://`；
  - `options.window`：`{windowId}`（单独）或 `{newWindow:true, windowName:1–80字}`；不支持则报 `"Browser … does not support window selection."`；
  - `options.sessionName` → `browser.nameSession()`（extension 才有）；
  - `options.visible` → `capabilities.get("visibility").set(bool)`；
  - `tabs.new()` → `goto(url, {prepareAccessibility:true})`（当目标支持 `ax` 且协议是 http/https）→ 返回包装后的 Tab 并 `emit` 初始 AX 状态（含 `windowId: …` 前缀）。
- `getTab(reference, {browser?})`：
  - `string` = tab id / providerTabId；
  - `{mention}`：`parse_tab_mention` 解析 `plugin://...?...mention=tab-v1&browserId=&tabId=&title=&url=`（`browser` username→`iab`（除非 `source=extension`）；`chrome/chrome-dev/chrome-internal`→`extension`）；按 `browserId` 匹配 `extensionInstanceId`（iab 时匹配唯一 iab），并要求 `providerTabId/title/url` **完全一致**，否则 `"Stale tab mention..."`；
  - `{url}`：**必须显式 `{browser}`**（否则 `"getTab({ url }) requires an explicit browser."`），URL 精确唯一匹配；
  - 命中已被管理 → `tabs.get(id)`；否则 `user.claimTab(tab)`（`"Tab … cannot be claimed…"`）；
  - `chrome://newtab` / Orbit 签入新标签页 → **不读页**，只 emit tab 元数据，让你自己 `goto`。
- `listBrowsers` / `listTabs`：包装 `emit`。

### 5.5 扩展连接流程（Chromium / Chrome / Edge）

1. **扩展**：Chrome Web Store `hehggadaopoacecdllhhajmbjkdcmajg`（ChatGPT，stable）/ Edge Add-ons `odlomjlbamekndcpllcnffbgeohgkmjh`；另有 Codex 扩展 `lfkehkpjohcoelkpembgemeipeppanef`（beta）与托管自签名渠道（dev/internal）。
2. **Native messaging host 名**：`com.openai.codexextension`；宿主程序 `extension-host.exe`（`plugins\...\chrome\extension-host\windows\x64\extension-host.exe`，626 KB，Rust）。
3. **清单落点**（`extension-ids.json` → `windowsNativeMessaging`）：
   - 文件：`%USERPROFILE%\AppData\Local\OpenAI\extension\com.openai.codexextension.json`；
   - 注册表：`HKCU\Software\Google\Chrome\NativeMessagingHosts\com.openai.codexextension` → 指向该 json；
   - json 内容：`{allowed_origins:["chrome-extension://<id>/…"], description:"ChatGPT browser native messaging host", name:"com.openai.codexextension", path:<extension-host.exe>, type:"stdio"}`（`installManifest.mjs` 的 `N()`）。
4. **数据传输**：Chrome ↔ `extension-host.exe` 用 **stdio native messaging**（4 字节本机序长度 + UTF-8 JSON）；`extension-host.exe` ↔ Codex 用**命名管道 `\\.\pipe\codex-browser-use`**（`CreateNamedPipeW`/`ConnectNamedPipe`/`DisconnectNamedPipe`；`"named pipe closed while reading"`）。协议头 `{manifestSchemaVersion, nativeHostProtocolVersion, nativeHostVersion:"0.1.0", supportedProtocolVersions}`。
5. **诊断脚本**（`plugins\...\chrome\scripts\`）：`installed-browsers.js`、`chrome-is-running.js --browser chrome|edge --check|--json`、`check-extension-installed.js --browser … --json`、`check-native-host-manifest.js --json`、`open-chrome-window.js --dry-run`；`CODEX_CHROMIUM_USER_DATA_DIR` / `CODEX_CHROMIUM_PREFERENCES_PATH` / `CODEX_CHROMIUM_NATIVE_HOST_MANIFEST_PATH` 可覆盖；`installManifest.mjs` 的 `install()` 会写清单 + `reg add`。
6. **权限**：`tab-claiming-chrome.md` 规定通过 `agent.browsers.get("extension")` → `user.openTabs()` → `user.claimTab(tab)` 只认"当前结果里的对象"，绝不猜 id。

### 5.6 是否有 in-app browser（IAB）接口 —— 有，且是一等公民

- 浏览器类型 `"iab"`（`BrowserInfo.type`），`metadata.codexSessionId` 标识所属会话；`agent.browsers.list()` 里 `type==="iab"`。
- 打开：`cua.createBrowserTab("iab", url, {visible:true|false})`；`visible` 走 `capabilities.get("visibility")`。
- 现有标签：`browser.tabs.list()` / `browser.tabs.get(id)`；mention 解析：`plugin://browser@openai-bundled?mention=tab-v1&browserId=&tabId=&title=&url=`（**无 `source=extension`** 即为 IAB，`tab-mentions-iab.md`）。
- 快捷读取当前 IAB 页面（不需要 skill/初始化）：`nodeRepl.rpc('browser',{method:'execute',params:{type:'browser_user_get_tab_context',browser_id:'iab'}})`（`control-in-app-browser\SKILL.md` 的 `description` 字段就是这么写的）。
- 相关类型还包括：`"dot"`（Dot 活跃主线程标签，`dot-browser-windows.md`）、`"mcpapps"`（任务侧栏全屏 MCP App，`mcp-apps.md`：不能建/导航，Playwright 合成事件，frame 需审批）。
- IAB 的传输：Electron WebContents 侧起一个 pipe 后端（`\\.\pipe\codex-browser-use…`），`getInfo()` 返回 `type:"iab"` + `codexSessionId`，由 `browser-service-core` 通过 `nodeRepl.nativePipe` 连上；`Tab.ax` 在 IAB 上默认**关闭**（`enabledByDefault:false`，需 Statsig `codex-browser-use-tinysky`）。
- IAB 典型 DOM-only 降级：无 `ax` 时 `getAXState()` 返回 `playwright.domSnapshot()`（无数字索引）、`getScreenshot()` 用 `tab.screenshot()`；原生输入包装保留但会抛错，应改用 `tab.playwright.locator(...)`（`tinysky-alt-core-cua-repl-windows.md:187`）。

### 5.7 浏览器命令类型（`browser-service-core.mjs` 里可枚举的 `commandType`，共 ~98 个，去重后核心如下）

`list_browsers, get_browser, get_default_browser, get_browser_for_url, get_browser_documentation, list_tabs, get_tab, create_tab, close_tab, selected_tab, mark_tab, name_session, navigate_tab_url|back|forward|reload, list_browser_windows, browser_user_open_tabs, browser_user_claim_tab, browser_user_get_tab_context, browser_user_history, tab_ax_get_state, tab_ax_action, tab_screenshot, tab_get_js_dialog, tab_handle_js_dialog, tab_cdp_call, tab_cdp_events, tab_clipboard_read|read_text|write|write_text, tab_content_export, tab_content_export_gsuite, tab_content_export_youtube_transcript, tab_dev_logs, tab_page_assets_list|bundle, tab_browser_auth_request_credentials|apply_credential|fill_credentials|handoff, tab_siwc_detect|authenticate|inspect_outcome, tab_browsing_issue_report, tab_checkout_report, webmcp_list_tools, webmcp_invoke_tool, browser_management_call, browser_management_get_audit_trail, browser_viewport_set|reset, browser_visibility_get|set, review_browser_auth_safety`。

请求级 schema 例：`list_browsers` → `PayloadSchema {}`, `ResultSchema = BrowserInfo[]`, `commandType "list_browsers"`（`cm` 模块）；`browser_user_get_tab_context` 是唯一"未 setup 也可调用"的命令。

---

## 6. 版本敏感点、升级风险、仅 Windows 能力

### 6.1 路径与打包

1. **Store 版本号硬编码在路径**：`...\WindowsApps\OpenAI.Codex_26.1120.6357.1_x64__2p2nqsd0c76g0\app\resources\...`。每次商店升级目录名变化；任何写死路径的方案都会在升级后失效。**建议**：运行时从 `%LOCALAPPDATA%\...` 或注册/环境变量解析，或把 `cua_node` **复制**到自有目录。
2. **WindowsApps ACL**：该目录属 `TrustedInstaller`，普通进程**只读**；`node.exe`/helper 不能就地打补丁，`copy` 出来才可改。`app.asar` 416 MB（打包后不可直接改，需 `asar` 工具或 `app.asar.unpacked`）。
3. **`cua_node` 是"运行时归档"**：`manifest.json` 声明 `runtime_archive_name: "cua-node-local-windows-x64.zip"` / `runtime_archive_version: "local"` —— 即本地打包，不是可下载的公开版本；**没有可复现的下载源**，只能从安装目录复制。
4. **`node.exe` 是定制版**：`node_version: "24.22.3-cua.1"`，`setup.ps1` 断言 `node.exe --version == v24.22.3`。用官方 Node 24.22.3 理论上可替代（版本串匹配即可），但自行替换要自测 `node_repl.exe` 兼容性。

### 6.2 签名与校验

5. **`setup.ps1`** 带 Microsoft "ID Verified CS AOC CA 04" Authenticode 签名块；被篡改会破坏签名（PowerShell 执行策略可能拒绝）。
6. **`plugin-signatures\openai-bundled\receipt.json`**：`algorithm:"RSA_PKCS1_SHA256"`、`environment:"production"`、`key_id:"HgpaWpe6JrsUeaYYl1BO13UkeKwa-pc_u8sqXxJE1-g"`、逐插件 `archive_bytes` + `sha256`（browser 6 053 955 / chrome 520 036 / codex-app-tools 240 436 / computer-use 936 151 / unified-computer-use **751** / …）；每个插件目录还有 `plugin.signature.json`（同 sha256 + 签名）+ `public-key.der`（294 B）+ `plugin.tar.gz`。**改动插件任何文件 → 验签失败**。
7. **`@oai\sky\bin\windows\swift\x64\manifest.json`**：逐文件 `sha256` + `size`（`codex-computer-use-swift.exe` sha256 `02fa13d3…657927`，size 56 658 944；三个 VC 运行时 DLL 同样列 sha256）。helper 启动前可能有完整性校验（未在 JS 侧看到显式校验代码，但 manifest 存在即说明有校验方）。
8. **零散哈希**：`owl-electron-app.json` 有 `runtimeArchiveSha`；`resources\cua_node\bin\LICENSE`、`THIRD_PARTY_NOTICES.txt` 是法务件。

### 6.3 版本/特性门控（决定"能不能用"）

9. **app-server 版本特性**（`app.asar`）：`mcpToolExposure`、`pluginMcpConfigOverrides`、`computerAudio`、`nodeReplEnforceModelCheck`、`lazyTrustedWorker`（env `NODE_REPL_LAZY_TRUSTED_WORKER`）。`browserUseTinysky` 为假时 `cuaReplSurfaces` 不含 `browser`。
10. **Statsig `desktopFeatureAvailability`**：`computerUse`、`browserUseTinysky`、`inAppBrowserUse`、`dotBrowserUse`、`mcpAppsBrowserUse`、`externalBrowserUse`、`omitCuaConfirmationPolicyBySku`、`deferCuaTools`、`nodeReplEnforceModelCheck`。→ 关掉 `computerUse` 就没有 `computer` 面；关掉 `inAppBrowserUse` 就没有 IAB 后端。
11. **平台门控**：`computerUse` 服务面仅 `win32` 或 `darwin`（`h = u && t.computerUse && c.enabled && ("win32"===platform || "darwin"===platform && serviceAppPath)`）。
12. **包最低版本**：`app.asar` 检查 `@oai/sky >= 0.7.14-0`、`@oai/cua-repl >= 0.1.3-0`（录音功能），本机 0.7.26 / 0.1.6 满足。
13. **模型门控**：`dot_captcha_confirmation_policy.js` 要求 `product_sku==="aeon"` 且模型 `gpt-<n>(-<m>)?-(sol|astra)` 且 `n>6 || (n===6 && m>=2)`；`CUA_REPL_BROWSER_ENV==="training"` 时返回空策略。音频还要求模型 `inputModalities` 含 `audio`（app-server `listModels`）。
14. **`playwright` 1.57.0 / `sharp` 0.35.5 / `classic-level` 3.0.0**：升级需与 `browser-service-core.mjs` 的 API 用法对齐；`playwright` 注入脚本与 `Tab.playwright` 行为强绑定。

### 6.4 仅 Windows 可用（macOS 有对应实现，Linux 仅部分）

15. **Windows-only**：
   - helper 二进制 `codex-computer-use.exe` / `codex-computer-use-swift.exe`（`bin\windows\`）+ VC 运行时 DLL；
   - **native pipe 传输**（`SKY_CUA_NATIVE_PIPE=1` + `SKY_CUA_NATIVE_PIPE_DIRECTORY=\\.\pipe\codex-computer-use-<uuid>`；`win32` 默认启用）；
   - **Appshot 热键**（`DoubleAlt`）、`windows_capture_border_access_v1`；
   - **system cursor manager**（`--system-cursor-manager` 命名事件 `Local\CodexComputerUseSystemCursorManager-*`）；
   - **物理 Escape 中断**（`cache\computer-use\interrupts\...` + 退出码 130）；
   - **`windows_capture_border_access_v1`** 与 `SetWindowDisplayAffinity` 排除 overlay；
   - windows2/window3 的 `screenshotId` 多图语义、`select_text`（window3）、逐显示器 DPI 光标；
   - `native\computer-use-app-icons.node`（应用图标）。
16. **macOS**：`native_socket`/AppleEvent（`CodexComputerUseNativeBridge-1`）、`SKY_CUA_SERVICE_PATH`/`SKY_CUA_SERVICE_NATIVE_PIPE_PATH`、`browser-use-peer-authorization.node`（peer 鉴权仅 darwin）、`NODE_REPL_HOST_SERVICES_PIPE_PATH`。**Linux**：`sky_linux_*`、`accessibility_tree` 解析、`drag_handle`；`get_computer` 走 linux transport（`sky_linux_transport.js`）。`@oai/cua`/`@oai/sky` 的 `bin` 只写了 linux——属陈旧字段，Windows 实际靠 `bin\windows\`。
17. **`@oai/browser-desktop` 全平台**（扩展/IAB/CDP 后端与 OS 无关；IAB 由 Electron WebContents 提供）。

---

## 7. 关键文件索引（供后续实现/复刻时定位）

| 用途 | 路径 |
|---|---|
| 运行时清单/版本 | `cua_node\manifest.json` |
| 运行时自检 | `cua_node\bin\setup.ps1` |
| MCP 宿主 + kernel | `cua_node\bin\node_repl.exe` |
| Node | `cua_node\bin\node.exe`（24.22.3） |
| CUA 门面 | `cua_node\bin\node_modules\@oai\cua\dist\lib\js\oai_js_cua\src\{cua.js,index.js,get_state.js,get_apps.js,get_browsers.js,get_browser_tabs.js,dot_captcha_confirmation_policy.js,core\*,tinysky_alt\*,tinysky_browser\*,tinysky_vision_only\*}` |
| 模型可见 API 文档 | `cua_node\bin\node_modules\@oai\cua\docs\tinysky-alt-core-cua-repl-windows.md`（268 行） |
| cua-repl 启动/注入 | `...\@oai\cua-repl\{bin\cua-repl.mjs,dist\lib\js\oai_js_cua_repl\src\{launch,environment,instructions}.js,instructions\*\*.md,plugin\*}` |
| sky 服务端 | `...\@oai\sky\dist\project\cua\sky_js\src\{service,client,repl,sky,sky_service_rpc,load_options,create_client}.js` |
| Windows 传输/客户端 | `...\@oai\sky\dist\project\cua\sky_js\src\targets\windows\{desktop_client,window_client,create_client}.js` + `internal\{helper_transport,computer_use_client,computer_use_client_base,codex_turn_metadata}.js` |
| 原生 helper（窗口/AX + overlay） | `...\@oai\sky\bin\windows\codex-computer-use.exe` |
| 原生 helper（全桌面/Appshot + overlay） | `...\@oai\sky\bin\windows\swift\x64\{codex-computer-use-swift.exe,manifest.json}` |
| 浏览器客户端 | `...\@oai\browser-desktop\scripts\browser-client.mjs` |
| 浏览器服务 | `...\@oai\browser-desktop\scripts\browser-service.mjs` + `browser-service-core.mjs` |
| 浏览器文档/AX WASM | `...\@oai\browser-desktop\environment-docs\codex-app\*` + `scripts\browser-accessibility.wasm.br` |
| 浏览器插件 | `plugins\openai-bundled\plugins\browser\{.codex-plugin\plugin.json,skills\control-in-app-browser\SKILL.md,docs\*}` |
| Chromium 扩展宿主 | `plugins\openai-bundled\plugins\chrome\{extension-host\windows\x64\extension-host.exe,scripts\installManifest.mjs,scripts\extension-ids.json,skills\control-chrome\SKILL.md}` |
| 电脑使用插件 | `plugins\openai-bundled\plugins\computer-use\{.codex-plugin\plugin.json,docs\{api,guidance,confirmations}.md,skills\computer-use\SKILL.md}` |
| 统一 CUA 插件（静态） | `plugins\openai-bundled\plugins\unified-computer-use\{.mcp.json,.codex-plugin\plugin.json}` |
| 应用工具 MCP | `plugins\openai-bundled\plugins\codex-app-tools\{server.mjs,.mcp.json}` |
| 签名/回执 | `plugin-signatures\openai-bundled\{receipt.json,<plugin>\{plugin.signature.json,plugin.tar.gz,public-key.der}}` |
| 应用图标 addon | `native\computer-use-app-icons.node` |
| Electron 侧接线（只读切片） | `app.asar`：`an()`（cua_repl/env 注入）、`a_()`（native pipe server + helper + 审批桥）、`oc()`（写 computer-use\config.json）、`aF()`（写 `config.toml` 的 notify 钩子）、`s5`（pipe 名 `\\.\pipe\codex-computer-use-<uuid>`） |
| Chrome Reading Mode 清单（无关） | `accessibility\reading_mode_gdocs_helper_manifest.json` |

---

## 8. 复刻"像素级 1:1"的最小结论（给实现方）

1. **必须原样复用两个原生 helper exe**（`codex-computer-use.exe` + `codex-computer-use-swift.exe`）——overlay/光标/高亮/Appshot 全在里面，JS 无法复刻。
2. **入口选型**：Windows 上优先"native pipe + Electron 式 server"（`--parent-pid`、`requestComputerUseApproval` 审批桥），否则退回 stdio transport；两者协议相同（行分隔 JSON-RPC）。
3. **体验层**照抄 `cua-repl` 的三段式：`banner.js` 一行 import → `tinyskyAlt` 装配 `globalThis.cua/agent` → 工具描述由 `instructions\*.md` 按平台/环境拼装；工具只暴露 `js`/`js_reset`/`turn_ended`；`output_token_limit=25000`。
4. **图片/文本附件**用宿主对应 API（DSH 侧等价 `nodeRepl.emitImage/write(itemId)`），不要二次写；浏览器结束态用 `::browser-complete{title=…}` 协议（如果要做同一套 UI 卡片）。
5. **配置契约**：`%CODEX_HOME%\computer-use\config.json` 的 4 字段必须提供（accentColor/direction/locale/strings），否则 overlay 用内置默认（英文、Codex 文案）。
6. **风险清单**（复刻前必读）：Store 路径含版本号、WindowsApps 只读 ACL、`setup.ps1`/`plugin-signatures`/`manifest.json` 三重校验、`node_repl.exe` 无版本资源且为 Rust 定制、`playwright 1.57.0` 绑定、特性/Statsig/模型三层门控。
