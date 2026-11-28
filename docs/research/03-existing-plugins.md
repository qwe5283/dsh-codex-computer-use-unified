# 03 · 三个既有插件调研（browser-use / computer-use / sidebar-control）

> 调研对象：
> - A = `D:\Projects\GitHubClone\dsh-codex-browser-use`（v0.1.0，外部浏览器 + ChatGPT 扩展，工具 `codex_browser_*`）
> - B = `D:\Projects\GitHubClone\dsh-codex-computer-use`（v0.1.4，`@oai/sky` + `codex.exe`，工具 `codex_computer_*`）
> - C = `D:\Projects\GitHubClone\dsh-sidebar-control`（v0.2.3，DSH 右栏内置 Browser，工具 `builtin_browser`，唯一带 Client 半）
>
> 目标：为 `dsh-codex-computer-use-unified` 做「像素级 1:1 嫁接 Codex Desktop 的电脑使用 + 浏览器使用体验」提供事实基础。
> 所有引用为 `相对路径:行号`（行号对应当前工作副本，`node_modules/.git/.tmp/.test-output` 已排除）。

---

## 0. 结论速览（先看这 12 条）

1. **A、B 是同一套骨架的两个变体**：`Host(index.mjs) → 每会话子进程 Worker(fork+IPC) → 原生运行时`，审批走 `ctx.get('userQuestions')` + `ctx.get('approval')` + `ctx.sandboxPolicy`，图片走 `ctx.attachments.saveImages`，生命周期走 `ctx.on('session/event' … turn/start|turn/end)` + `ctx.on('agent/disposed'|'session/disposed')` + `ctx.effect(dispose)`。两者重复度约 60%，可以抽出 6 个公共模块（见 §3.1）。
2. **C 是另一种范式**：Host 半只做「命令队列 + 长轮询 HTTP 路由」，真正的浏览器操作在 **Harness 页面的 Client 半**（`client.js`，1822 行，手写 `window.__ModuleLoader__.load`）。它是本项目唯一可参考的 Client 侧 UI/通信模板。
3. **三者都没有任何工具调用卡片自定义渲染**：没有一处注册 `tool.call.toolview`（对三个项目 grep `slots|tool.call.toolview` 均无命中）。目前的 UI 上限是「DSH 通用 Tool 卡片 + 原生图片附件块」。这与 Codex 的 `browserUseCard.*` / `codex.mcpTool.computerUse.*` 卡片差距是本项目最大的工作量（见 §4）。
4. **A 与 B 的原生运行时都强依赖进程级全局 `globalThis.nodeRepl`**，且两者都**拒绝覆盖已存在的 `globalThis.nodeRepl`**（A `src/node-repl-adapter.mjs:331-335`，B `src/approval.mjs:36`）。⇒ **统一插件不能把两者塞进同一个 worker 进程**，必须保持两个独立 worker 进程（或每个 runtime 一个子进程）。
5. **A 必须保留 `BrowserAccessBroker`**（Ed25519 签名的命名管道授权，默认拒绝）：这是 `@oai/browser-desktop` 的硬前置，不是可选装饰（`src/access-broker.mjs:35-218`、`src/node-repl-adapter.mjs:154-158`）。
6. **B 的桌面是「全局单例」语义**：`ComputerClient` 只有一个 child + 一个 `owner`，切会话即 `stop()`（`src/client.mjs:70-74`）。而 A 是「每会话一个 worker」（上限 8，`src/client.mjs:9,385-390`）。统一插件必须接受这个不对称：浏览器多路复用、桌面独占。
7. **配置键冲突**：A 与 B 都声明了 `timeoutMs` 和 `approvalTimeoutMs`，但取值范围不同（A `1000–300000` / B `1000–120000`；审批上限都 `1–600000`）。统一插件必须改名空间化（`browser.*` / `computer.*`），否则旧 profile 配置会静默失效或抛错。
8. **`confirm` 语义两者不一致**（真 bug 候选）：A 在**任何**权限模式下都因 `confirm:true` 追加人工确认（`src/index.mjs:177`）；B 只在 `policy.mode === 'danger-full-access'` 时才确认（`src/index.mjs:20`）——即在 `workspace-write` 下 `confirm:true` 会被升级审批「顺带」覆盖，不再单独确认。
9. **输出 schema 不一致**：A 用 `{ schema: {}, render }`（注释明确说这是 DSH 的规范无约束 JSON，`src/index.mjs:202-203`），B 用 `{ schema: { type: 'json' }, render }`（`src/index.mjs:98`）。统一时取 `{}`。
10. **C 完全没有审批层**：不 inject `sandboxPolicy`，不调 `userQuestions`/`approval`，只靠 `ctx.connection.requestRejection(req)` 保护 HTTP 路由（`index.js:489-494`）。它驱动的是**用户已登录的右栏浏览器**，安全模型明显弱于 A/B。
11. **C 的 `builtin_browser` 名字是已知风险**：README 自己写明「若未来 Harness 注册同名工具，不要同时启用」（`README.md:125-127`）。统一插件若也接管内置 Browser，需要重新命名（如 `codex_browser_iab` / `sidebar_browser`）。
12. **DSH 0.2.2-rc.5 已经存在「电脑使用」的官方一等公民抽象**：`@deepseek-ai/dsh-computer-use` 提供**独占单槽**的 provider 注册（`src/index.ts:35-45`），`@deepseek-ai/dsh-cua` 提供 `cua` 工具 + 应用授权卡 + 权限页 + 持久 PTC 对象（`src/index.ts:303-411`、`src/client/mount.ts`），但 **`cua-bundle` 目前 `platforms: ["darwin"]`**（`package.json` 的 `dsh.bundle.platforms`）。⇒ Windows 上这套官方通道是空的，正是本项目的机会窗口；同时也要决定「跟随官方 `computerUse` 单槽协议」还是「完全自建」。

---

## 1. 每个项目的架构

### 1.1 包元数据对照

| 维度 | A `dsh-codex-browser-use` | B `dsh-codex-computer-use` | C `dsh-sidebar-control` |
|---|---|---|---|
| version | `0.1.0`（`package.json:3`） | `0.1.4`（`:3`） | `0.2.3`（`:3`） |
| main | `src/index.mjs`（`:6`） | `src/index.mjs`（`:6`） | `index.js`（`:6`） |
| type | module | module | module |
| icon | `./icon.svg`（`:7`） | `./icon.png`（`:7`，104 KB） | `./icon.svg`（`:7`） |
| `meta` 显示名 | 无（靠 locale） | 无 | `{title, description}`（`:8-11`） |
| exports | `.` / `./locale/*.json` / `./icon` / `./package.json`（`:8-13`） | `.` / `./icon` / `./package.json`（`:8-12`） | `.` / `./client` / `./package.json` / `./cordis.patch.yml` / `./locale/*.json` / `./icon`（`:12-19`） |
| bin | `dsh-codex-browser-use` → `bin/cli.mjs`（`:14-16`） | 同名 → `bin/cli.mjs`（`:13-15`） | 无 |
| engines.dsh | `0.2.2-rc.5`（**精确**，`:34`） | `0.2.2-rc.5`（精确，`:34`） | `>=0.2.2-rc.5 <0.3.0`（`:41`） |
| engines.node | `>=24.9.0` | `>=24.9.0` | `>=20` |
| os | `["win32"]` | `["win32"]` | 未限制 |
| `dsh.bundle.patch` | `./cordis.patch.yml`（`:46-50`） | 同（`:54-58`） | 同（`:30-38`） |
| `dsh.client` | **无** | **无** | `{platform:'web', immediately:true}`（`:34-37`） |
| dependencies | **零** | 零（devDeps 4 个 `@deepseek-ai/dsh-*`，`:59-64`） | **零**（`:72-76` 只有 check/test/prepack） |
| locale | `locale/en.json`、`locale/zh.json`（只有 `meta.title/description`） | **无 locale 目录**（有 `icon.png`、`docs/validation.md`） | `locale/en.json`、`locale/zh.json` |
| docs | `docs/third-party-notices.md` | `docs/third-party-notices.md` + `docs/validation.md`（117 行验证记录） | `README.md`(593 行) + `CHANGELOG.md`(169 行) + `docs/demo.gif` |
| tests | 6 个 `test/*.test.mjs`，27 个 test 用例 | 9 个 `test/*`，36 个用例 + `test/fixture.cs` + `compile-fixture.ps1` | 1 个 `test/session-isolation.test.js`（6 个回归）+ 4 份 campaign md + 6 个 html fixture + 录屏脚本 |
| scripts | `check`(语法+元数据自检) / `test` / `doctor` | `check` / `test` / `doctor` / `test:host` / `test:startup` | `check`(node --check 两半) / `test` / `prepack` |

**cordis.patch.yml 三个都一样简单**（都只 insert 自己一行）：
- A `cordis.patch.yml:1-4`：`- insert: [{id: dsh-codex-browser-use, name: dsh-codex-browser-use, config: {}}]`
- B `cordis.patch.yml:1-3`：`{id: dsh-codex-computer-use, name: dsh-codex-computer-use}`（无 config 默认值）
- C `cordis.patch.yml:1-3`：`{id: sidebar-control, name: 'dsh-sidebar-control'}`

> 注意 B 的 `config` 缺省 ⇒ 插件默认全部走内置默认值；A 显式给了空对象。统一插件的 patch 应显式写一份带注释的默认 config（DSH 的 `plugin_manager` 与 HMR 都按 patch 层比较，写死空对象会让「用户改过的配置」与「bundle 默认」难以区分）。

### 1.2 Host 侧入口与 DSH 服务用法

#### A：`src/index.mjs`（410 行）

```
export const name = 'dsh-codex-browser-use'          // :11
export const inject = ['tools','sandboxPolicy','attachments']  // :12
export function apply(ctx, config = {})              // :152
```

| 能力 | 用法 | 位置 |
|---|---|---|
| 工具注册 | `ctx.tools.register(buildTool({...}))` ×4 | `:205, :276, :299, :336` |
| 工具定义 | **自建 `buildTool`**（不用 `defineTool`），自己写 `validateArgs`（required/类型/min/max/additionalProperties） | `:23-80` |
| 输出渲染 | `output = { schema: {}, render: renderResult }`，`renderResult` 返回 `[{type:'text'},{type:'image',attachment}]` | `:104-150, :203` |
| 图片附件 | `ctx.attachments.saveImages([{data,mediaType,name}])`，回填 `attachment` 并把 `base64` 剥掉 | `:82-102` |
| 沙箱提权 | `ctx.sandboxPolicy.resolve({session})` → 自实现 `requestSandboxEscalation`（**不 import `dsh-sandbox`**，直接调 `ctx.get('approval').request`） | `:85-143`（approval.mjs） |
| 人工确认 | `ctx.get('userQuestions').ask({agent, signal, questions:[…]})`，答案严格校验 `answer.id === id && !answer.custom && selected.length===1` | `:17-68` |
| 命令 | `ctx.inject?.(['commands'], commandCtx => commandCtx.commands.register({name:'codex-browser-use', input:{hint, attachments:true}, handler}))` | `:362-409` |
| 会话生命周期 | `ctx.on('session/event')`：`turn/start` 记 `turn-N`；`turn/end` 清 turn 授权 + `manager.endTurn()` | `:167-178` |
| 释放 | `ctx.on('agent/disposed')`、`ctx.on('session/disposed')` → `stopSession` | `:180-194` |
| 卸载 | `ctx.effect(() => async () => { disposal.abort(); await manager.dispose(); }, '…')` | `:196-200` |
| 取消传播 | `AbortSignal.any([exec.signal, disposal.signal])` + `signal.throwIfAborted()` 贯穿 | `:216, :239, :272` |
| 命令→会话注入 | `agent.steer(createSteerUserMessage({content, source:{kind:'user'}}))`，消息体自建 `{id: randomUUID(), role:'user', content, source}` | `:14-21, :394-405` |

#### B：`src/index.mjs`（169 行）

```
export const name = 'dsh-codex-computer-use'         // :10
export const inject = ['tools','sandboxPolicy','attachments']  // :11
```

| 能力 | 用法 | 位置 |
|---|---|---|
| 工具注册 | `ctx.tools.register(defineTool({...}))` ×2（**用官方 `defineTool`**，参数用 `{type, required:true, enum}` 简写 DSL） | `:99-107, :108-129` |
| import 官方包 | `import { defineTool } from '@deepseek-ai/dsh-tools'`、`import { approveEscalation } from '@deepseek-ai/dsh-sandbox'`、`import { createUserMessage } from '@deepseek-ai/dsh-llm'` | `:1-3` |
| 输出渲染 | `output = { schema: { type:'json' }, render: renderResult }`；`renderResult` 额外注入 `coordinate_note` 字符串 | `:41-49, :98` |
| 沙箱提权 | `approveEscalation({requestedMode:'danger-full-access', effectiveMode: policy.mode, subject, justification}, {approver, agent, callId, toolName, signal})` | `:17-18` |
| confirm | **仅当 `args.confirm===true && policy.mode==='danger-full-access'`** 才 `requestConsent` | `:20-25` |
| 命令 | 同 A：`ctx.inject(['commands'], …)`，命令名 `codex-computer-use` | `:130-168` |
| 生命周期 | `session/event turn/start|turn/end` → `stoppedTurns.delete` + `release(session.id)`；`agent/status` 变 `idle` 也 `release`；`agent/disposed` 清 approver | `:63-68` |
| 卸载 | `ctx.effect(() => async () => { disposal.abort(); await client.dispose(); })` | `:69` |
| 原生停止态 | `stoppedTurns: Map<sessionId, message>`：一旦原生 `CODEX_COMPUTER_USE_STOPPED`，**同一轮内后续调用直接抛错**，不允许重建连接 | `:61, :81, :89` |
| 命令→会话注入 | `agent.steer(createUserMessage(...))`（官方构造器） | `:158-164` |

#### C：`index.js`（656 行）

```
export const name = 'sidebar-control'                 // :14
export const inject = ['tools','connection','webServer','systemPrompt']  // :15
export function apply(ctx)                            // :372
```

| 能力 | 用法 | 位置 |
|---|---|---|
| 工具注册 | `ctx.effect(() => ctx.tools.register({name:'builtin_browser', parameters: PARAMETERS, output:{schema: OUTPUT_SCHEMA, render}, execute}), '…')` | `:592-655` |
| HTTP 路由 | `ctx.effect(() => ctx.webServer.register({kind:'exact', path, handler}), '…')` ×2 | `:479-511, :513-516` |
| 路由鉴权 | `ctx.connection.requestRejection(req)` → 401/403 | `:489-494` |
| 长轮询桥 | 队列 `queue[]` + `waiters Map<instance, waiter>` + `pending Map<commandId, {resolve,reject}>`；`CLIENT_WAIT_LIMIT_MS=25000`、`CLIENT_FRESH_MS=45000`、`CONNECT_WAIT_MS=8000`、`DEFAULT_TIMEOUT_MS=90000` | `:18-23, :374-450, :518-558` |
| 系统提示 | `ctx.systemPrompt.section({name:'tool:sidebar-control', order:100, text: PROMPT_SECTION})`（224 行英文 prompt） | `:204-224, :586-590` |
| 图片附件 | `ctx.get('attachments').saveImage({data, mediaType:'image/png', name})`（**单数 API**），转成 `{attachmentId, mediaType, bytes, width, height, name}` 塞进 `output.image` | `:560-584, :183-202` |
| 会话身份 | `const sessionId = exec.agent?.session?.id ?? exec.agent?.id` | `:635-638` |
| 审批 | **完全没有** | — |
| 结果体量 | 路由 body limit：命令 256 KB，结果 **16 MB**（截图 base64） | `:452, :516` |

> C 的关键设计约束（值得统一插件继承）：`ensureClient` 区分「忙」与「断开」——`pending.size>0 || queue.length>0` 直接返回，不误报离线（`:518-535`）。

### 1.3 Worker / 子进程 / IPC

#### A：每 DSH 会话一个 worker + 一个 Host 侧授权 broker

- 进程创建：`fork(workerUrl, [], {stdio:['ignore','ignore','pipe','ipc'], windowsHide:true, execArgv:[], env:{...process.env, ELECTRON_RUN_AS_NODE:'1'}})`（`src/client.mjs:47-52`）。stderr 只保留尾部 2048 字符用于诊断（`:54-57`）。
- 会话表：`BrowserSessionManager.sessions: Map<sessionId, SessionWorker>`，`MAX_SESSIONS = 8`（`:9, :364-395`）。
- 串行化：`this.queue = this.queue.then(run)`，同会话调用严格串行（`:239-241`）。
- 协议（Host→Worker）：`{type:'call', id, action:'setup'|'js', args, sessionId, turnId, callId, config, accessEnv}`；`{type:'turn-ended', id, sessionId, turnId}`；`{type:'shutdown'}`；`{type:'elicitation-result', elicitationId, response}`（`src/client.mjs:209-229, :263-274, :324`）。
- 协议（Worker→Host）：`{type:'result', id, value}`、`{type:'error', id, error, stage, code, details}`、`{type:'elicitation', id, elicitationId, request}`、`{type:'turn-ended-result', id, result}`（`src/worker.mjs:58-63, :65-88, :349-361, :379-389`）。
- 超时：默认 60 s（`timeoutMs` 1000–300000，`:8, :21-24`）；elicitation 期间**暂停**计时（`pending.pause()` / `resume()`，`:74-98`）；超时或 abort 都直接 `stop()` 整个 worker（fail-closed，`:179-194`）。
- `turn/end` 时先跑 worker 内的 `addTurnEndedHandler` 钩子（5 s 超时），再 `broker.revokeAll()`（`:244-290`）。
- 优雅停止：`child.send({type:'shutdown'})` → 5 s 后 `kill()`；worker 内 `shutdown()` 给 4.5 s 后 `process.exit(1)`（`:292-346`、`src/worker.mjs:311-331`）。

#### B：全局单 worker + owner 锁

- `fork` 参数与 A 相同（`src/client.mjs:15`），但**只有一个 child**（`this.child`），`this.owner` 记录当前会话。
- 切会话即停：`if (this.child && this.owner !== owner) { this.stop(...); await this.stopping; }`（`:70-74`）。
- 协议：`{id, action, args, owner, config}` / `{id, value}` / `{id, error, code}` / `{type:'approval', id, approvalId, request}` / `{type:'approval-result', approvalId, accepted}` / `{type:'shutdown'}`（`:94, :19-37`、`src/worker.mjs:26-48`）。
- 超时默认 30 s（`timeoutMs` 1000–120000，`:10-11`）；超时同样直接 `stop()`（`:86-89`）。
- `release(owner)`：active 时立即中断，否则排队（`:102-114`）。
- Worker 内：`loadSky()` → `ComputerController` → `installAppApprovalHook()`（`src/worker.mjs:9-24`）。

#### C：没有子进程，Client 半在浏览器页面里

- Host ↔ Client 走 **HTTP 长轮询**：`POST /sidebar-control/v2/poll`、`POST /sidebar-control/v2/result`（`index.js:18-19`）。
- Client 半是独立 bundle（`dsh.client.platform=web`），用 `window.__ModuleLoader__.load({id, factory(require){… return {inject:[], apply}}})` 自注册（`client.js:11-13, 1817-1820`）。
- 命令带 `deadlineMs`；Client 侧用 `withDeadline` 提前 5 s 放弃，保证错误是「可读的 client 消息」而不是 host 超时（`client.js:1780-1790, 1734-1746`）。
- 插件重载防串台：`globalThis.__dshScGeneration` 代数号，老轮询循环发现代数变了就退出（`client.js:1750-1753, 1771`）。

### 1.4 Client 侧 UI（slot 注册、组件、样式）

| 项目 | 是否有 Client 半 | slot 注册 | 组件 | 样式 |
|---|---|---|---|---|
| A | ❌ 无 `dsh.client`、无 `client.js` | — | — | — |
| B | ❌ 无（**曾经有**，0.1.4 移除，见 `docs/validation.md:9, :23, :92`） | — | — | — |
| C | ✅ `client.js` 1822 行 | **只注册了 `inject: []` 的 apply**，**没有** `ctx.slots.register`；靠 `ctx.get('sidebarRight')` 拿导航控制器（`client.js:779-782`） | 无 React 组件，纯 DOM/`<webview>` 操作 | 无 CSS 注入（只有 canvas 截图用） |

C 的 Client 半实际做的事：
1. 长轮询取命令（`loop()`，`client.js:1768-1803`）。
2. 通过 `webview[data-sidebar-browser-frame]` 找帧，用 `frame.executeJavaScript` 在 guest 内跑「页面函数字符串化」脚本（`runPage`，`:880-894`）。
3. `pageSnapshot`（`:35-194`，含 open shadow root 遍历、refs 注册表、可见性判定）、`pageRead`（`:546`，BM25 over Latin words + CJK bigrams）、`pageDiff`（`:669`）。
4. 原生指针/键盘：`frame.sendInputEvent`（Electron），失败回落 DOM 事件（`sendKey` `:920-936`；hover 先移开再移入 `:1519-1543`）。
5. 截图：`captureImage`/`capture`/`captureFullPage`（canvas 拼接，`:1158-1275`），先 `revealForCapture` 保证面板可见（`:836-878`）。

**结论**：三个项目都**没有**任何 `tool.call.toolview` 注册，所以「工具调用卡片自定义渲染」是零基础；C 只提供了「Client 半如何拿到数据、如何跑在 Harness 页面里」的模板，不提供卡片 UI 模板。

### 1.5 locale / docs / 测试与脚本

- **locale**：A、C 都只有 `meta.title` + `meta.description`（各 6 行）；B 无 locale（靠中文硬编码 description）。⇒ 三者的 locale 都不能直接复用到工具卡片（卡片需要 `locale.register(NS, {en, zh, …})`，参考 `@deepseek-ai/dsh-client-ui-skill` 的 `zh/en/ja/es/fr/de/ru/pt` 八语做法）。
- **自检脚本**：
  - A `scripts/check.mjs:1-47`：遍历 `src/bin/scripts/test` 做 `node --check`，再校验 `dsh.bundle.patch`、`exports['./locale/*.json']`、`exports['./icon']`、两个 locale 的 `meta`、`icon.svg` 体积 ≤256 KB 且不含 `<script|style|foreignObject|image|text>`。**这套检查值得直接搬进统一插件**。
  - B `scripts/check.mjs:1-11`：只做 `node --check`（没有元数据校验，比 A 弱）。
  - C `package.json:73`：`node --check index.js && node --check client.js`。
- **doctor**：A `bin/cli.mjs:1-60`（环境发现 + 空 backend 直嵌探针 + Ed25519 签名校验，`--no-probe`/`--dir` 选项）；B `bin/cli.mjs:1-15`（`client.call('status')` + `list_windows`，验证原生调用）。
- **端到端冒烟**：B 有 `scripts/host-smoke.mjs`（159 行，起本地 HTTP 假模型 + 编译 WinForms fixture + 走真实 DSH SDK 宿主，需 `--approved-fixture`）与 `scripts/clean-env-smoke.mjs`（清 `CODEX_*`/`SKY_*`/PATH 后验证自动发现）。A 只有 `p1a-direct-embed.test.mjs` 的「空 backend 直嵌探针」。
- **文档质量**：C 最好（README 593 行含中英双语、token 实测表、兼容矩阵、注意事项；CHANGELOG 169 行逐条修复）；B 次之（`docs/validation.md` 117 行，**诚实标注了「本轮没有重新执行真实截图/点击/输入测试」**，`docs/validation.md:14, :24`）；A 最简（README 51 行）。

---

## 2. 工具清单、schema、返回格式、错误处理、安全模型

### 2.1 A `dsh-codex-browser-use`：4 个工具 + 1 个命令

| 工具 | schema（参数） | 返回 | 并发安全 |
|---|---|---|---|
| `codex_browser_status` | `{}`，`additionalProperties:false`（`src/index.mjs:208-212`） | `{...inspectEnvironment(), worker}`（文本 JSON） | `true`（`:214`） |
| `codex_browser_setup` | `browser_id?:string`、`doc_name?:string`、`include_docs?:boolean`、`reason?:string`（`:279-288`） | `{initialized, runtime_version, runtime_source, codex_app_version, available_backends, ax_enabled, browsers[+open_tabs], live_browser_verified, documentation*, quick_start, note}`（`src/worker.mjs:213-251`） | `false` |
| `codex_browser_js` | `code: string`(**required**)、`reset_repl?:bool`、`timeout_ms?:int 1000-300000`、`confirm?:bool`、`reason?:string`（`:302-313`） | `{ok, has_result, result?, result_truncated?, outputs[], outputs_truncated?, notifications[], response_meta?, screenshots[{id,mediaType,ext,bytes,attachment,displayed_width,displayed_height}], screenshots_dropped?, hook_warnings?}` + `renderResult` 追加 `quick_start`/`documentation`/每张截图的 `screenshot_id=…` 文本 + `{type:'image'}`（`src/worker.mjs:296-308`、`src/index.mjs:104-150`） | `false` |
| `codex_browser_stop` | `{}`（`:340-343`） | `{stopped:true, had_active_worker, note}`（`:354-358`） | `false` |

命令 `/codex-browser-use`：`input:{hint:'<任务描述 | status | stop>', attachments:true}`；`stop`/`status` 不支持附件；其余情况 `agent.steer(...)` 注入提示词（`src/index.mjs:362-409`）。

**错误处理**：`BrowserUseError extends Error` 带 `stage`（6 个枚举：`runtime_discovery`/`node_repl_adapter`/`browser_access_auth`/`backend_command`/`user_denied`/`aborted_or_timeout`）、`code`、`details`；`describeBrowserError` 把原生错误按消息正则归类（`src/errors.mjs:1-35`）。错误经 IPC 结构化透传（`src/worker.mjs:380-389`）。

**安全模型（四层）**：
1. **沙箱提权**：`authorizeToolCall` 先 `requestSandboxEscalation('danger-full-access')`；`allowed-once` 才继续；`rejected`/`cancelled` 抛 `user_denied`（`src/approval.mjs:149-192`）。
2. **Browser Access 授权**：`createBrowserAccessApprover` 三选一（允许本会话/仅本轮/拒绝），会话级 Set 上限 256（`:213-286`）；`danger-full-access + approval=never` 时自动放行（`:198-206, :227-229`）。
3. **Broker 默认拒绝**：`BrowserAccessBroker` 校验 `jsonrpc==='2.0'`、`method==='browser/access'`、`executorId` 匹配、`sessionId`/`turnId` 非空、`nonce` 匹配 `^[0-9a-fA-F]{16,128}$`、`prepareIab!==true`、**有未过期 turn grant**，才用 Ed25519 私钥签名（`src/access-broker.mjs:176-218`）。grant TTL = `max(timeoutMs*4, 30min)`（`src/client.mjs:155-161`）。
4. **elicitation fail-closed**：`browser_auth`/`browser_email_otp`/带表单字段的请求一律 `{action:'cancel', meta:{'openai/client_unsupported':true}}`；其余转 DSH 问答卡片；异常/中止一律 `cancel`（`src/approval.mjs:293-394`）。

### 2.2 B `dsh-codex-computer-use`：2 个工具 + 1 个命令

| 工具 | schema | 返回 |
|---|---|---|
| `codex_computer_read` | `action`(**required**, enum `status|stop|list_windows|list_apps|get_window_state`)、`window_id?:int`、`include_screenshot?:bool`、`include_text?:bool`、`reason?:string`（`src/index.mjs:102-106`） | `status` → `{runtime_loaded, native_call_verified:false, platform, runtime_version, runtime_path, codex_cli_path, connection, app_approval, next_action, note}`（`src/worker.mjs:39-40`）；`list_windows` → `{windows[]}`；`list_apps` → `{apps[]}`；`get_window_state` → `{...state, observation_id, expires_in_ms}`（`src/controller.mjs:36-44`） |
| `codex_computer_action` | `action`(enum 9 个：`launch_app|click|press_key|type_text|scroll|set_value|drag|perform_secondary_action|activate_window`)、`observation_id?`、`app?`、`element_index?`、`screenshot_id?`、`x/y`、`mouse_button`(enum)、`click_count`(enum 1/2/3)、`key`、`text`、`value`、`scroll_x/scroll_y`、`from_x/from_y/to_x/to_y`、`secondary_action`、`confirm?`、`include_*`、`reason`（`src/index.mjs:111-128`） | `{action, ...(重新 capture 的 state), observation_id, expires_in_ms}`（`src/controller.mjs:117-118`）；`launch_app` → `{action, windows[], next}`（`:61`） |

`renderResult`（`src/index.mjs:41-49`）：把 rest 序列化成一条 text，`screenshots` 剥掉 `attachment` 后补 `displayed_width/height`，并**始终**附加 `coordinate_note` 中文提示；然后每张图 `screenshot_id=…` + `{type:'image'}`。

**错误处理**：无自定义 Error 类；`isNativeStop`（正则 + `code==='CODEX_COMPUTER_USE_STOPPED'`）识别原生停止，`describeNativeError` 生成「请停止本轮、不要重试」的长中文说明并附上游 issue 链接（`src/errors.mjs:1-13`）。控制器层统一「操作结果未知/已执行但刷新失败 ⇒ 禁止重试，必须重新观察」（`src/controller.mjs:113-123`）。

**安全模型（三层）**：
1. 沙箱提权：官方 `approveEscalation`（`src/index.mjs:17-18`）。
2. 应用授权：`createAppApprover` —— 会话内按 `(sessionId, app)` 缓存，上限 256 会话；`danger-full-access + approval=never` 或 `autoApproveApps:true` 自动放行（`src/approval.mjs:53-80`）；原生侧经 `globalThis.nodeRepl.createElicitation` 桥接，**只接受 `connector_id==='computer-use'` 且 `tool_params.app` 非空非 `computer-audio`**，否则直接 throw（`:35-50`）。
3. `confirm:true` 当次确认（但有 §0-8 的 gate 缺陷）。
4. 观察所有权：`observation.owner` + `observation_id` + TTL（默认 120 s）+ 单 observation 槽，跨会话/过期/换窗口全部拒绝（`src/controller.mjs:64-69, :17-23`）；`allowedApps` 白名单同时限制枚举/读取/启动（`:24, :48-49, :57`）；`LockApp.exe` 明确拒绝（`:27, :58`）；`press_key` 拒绝 `meta/win/cmd/...` 组合键（`:99`）。

### 2.3 C `dsh-sidebar-control`：1 个工具，23 个 action

`builtin_browser`，`parameters` 27 个字段（`index.js:55-181`），`additionalProperties:false`，`required:['action']`。

`ACTIONS`（23 个，`:29-53`）：`status, open, navigate, back, forward, reload, snapshot, read, diff, batch, tabs, focus, close_tab, click, hover, type, press, select, scroll, wait, eval, screenshot, close`。
`BATCH_ACTIONS`（12 个，不可嵌套、不可开 tab，最多 12 步，`:27, :320-340`）。

**返回格式**：`output.schema` 是显式对象 `{text:string, image?:{attachmentId, mediaType, bytes, width, height, name}}`（`:183-202`）；`render` 把它变成 `[{type:'text',text}]` + 可选 `{type:'image',attachment}`（`:607-627`）。

**错误处理**：全部 `throw new Error(英文可读消息)`；参数在 host 侧先校验（`pickArgs`/`validate`，`:275-370`），batch 的每一步也先校验（`:320-340`）；超时/取消有专门消息（`:549-553`）；截图失败提示改用 `snapshot`/`read`（`:869-878`）。

**安全模型**：**只有** HTTP 路由的 `requestRejection`（`:489-494`）+ 会话隔离（每个命令带 `sessionId`，Client 侧按 `[data-sidebar-right-session]` 过滤帧，`client.js:719-722`）。**没有** confirm、没有审批卡、没有沙箱提权。页面内容被明确定义为不可信数据（`PROMPT_SECTION` 最后一句，`index.js:224`）。

---

## 3. 重复代码、可抽取公共模块、冲突点

### 3.1 三者之间的重复（A↔B 最严重）

| 能力 | A 实现 | B 实现 | 重复度 |
|---|---|---|---|
| Worker fork + stdio + `ELECTRON_RUN_AS_NODE` | `src/client.mjs:45-57` | `src/client.mjs:13-18` | **几乎逐行相同** |
| 请求/应答 pending map + 串行 queue + 超时 + abort→stop | `:137-242` | `:65-101` | 结构相同，字段不同（`pending.pause/resume` vs 相同） |
| 优雅停止（shutdown→5 s→kill） | `:292-346` | `:47-64` | 结构相同 |
| 审批：`userQuestions.ask` + 严格答案校验 + 超时 + abort | `approval.mjs:17-68` | `approval.mjs:4-29` | **逐行近似**（id 前缀不同） |
| 审批：`danger-full-access + approval=never` 判定 | `approval.mjs:198-206` | `approval.mjs:60-64` | 相同逻辑，B 内联 |
| 会话级授权缓存 + 256 上限 | `approval.mjs:213-286` | `approval.mjs:53-80` | 相同模式 |
| 图片：`data:` URL / Buffer → 校验 → `attachments.saveImages` | `images.mjs`(111 行) + `index.mjs:82-102` | `index.mjs:29-39`（内联正则 + 48 MB 上限） | A 更完备，B 是退化版 |
| 运行时发现（PowerShell `Get-AppxPackage OpenAI.Codex` → `cua_node` → 版本目录 mtime 排序） | `runtime.mjs:69-211` | `runtime.mjs:14-62` | **同款算法**（一个查 `@oai/browser-desktop`，一个查 `@oai/sky`） |
| `codex.exe` 发现（显式 → 包内 → `CODEX_CLI_PATH` → `%LOCALAPPDATA%\OpenAI\Codex\bin` → PATH） | —（A 不需要） | `runtime.mjs:65-95` | B 独有 |
| 命令处理骨架（status/stop/任务三态 + 附件拒绝 + steer） | `index.mjs:362-409` | `index.mjs:130-168` | **结构相同，文案不同** |
| 生命周期钩子 | `index.mjs:167-200` | `index.mjs:63-69` | 结构相同 |

### 3.2 建议抽取的 6 个公共模块

1. **`shared/ipc.mjs`（worker 通道）**：`forkWorker({workerUrl, env})` + `WorkerChannel`（`send/request/notify/on('elicitation'|'approval')/dispose`），内置串行队列、请求超时、stderr 尾部缓冲、`pause/resume`（审批期间停表）、abort→fail-closed stop。来源：A `src/client.mjs:45-346` 与 B `src/client.mjs:13-64` 的合并。
2. **`shared/worker-pool.mjs`（会话→worker 映射）**：两种策略在同一 API 下：`PerSessionPool`（A，上限 8）与 `SingleOwnerPool`（B，切会话即停）。统一插件必须同时提供，不能二选一（见 §0-6）。
3. **`shared/runtime-discovery.mjs`**：`findCodexPackage()`（PowerShell，A `runtime.mjs:69-88` 与 B `runtime.mjs:15-22` 合并）+ `findPackageUnderCuaNode(pkgName)`（A `:180-211` 与 B `:46-61` 合并）+ `findCodexExe()`（B `:65-95`）。
4. **`shared/approval-broker.mjs`**：`askUserChoice` / `requestConsent` / `requestSandboxEscalation` / `isFullAccessNoApproval` / `SessionGrantCache`。来源：A `approval.mjs:17-206` + B `approval.mjs:4-29, :53-80`。**必须修正 §0-8 的 confirm gate**。
5. **`shared/images.mjs`**：直接搬 A 的 `src/images.mjs`（111 行，`detectImageMediaType` 支持 JPEG/PNG/GIF/WebP，`normalizeImageInput` 支持 Buffer/ArrayBuffer/data URL/对象，24 MB 上限，8 张/次）。B 的内联正则应废弃。
6. **`shared/logging.mjs`**：三者都没有结构化日志（A/B 只靠 stderr 尾部；C 用 `console.warn/error`）。统一插件应引入 `ctx.logger.debug/info/warn`（DSH 侧已有 `ctx.logger`，参考 `dsh-cua/src/index.ts:337`）。

### 3.3 冲突点（必须显式设计）

| # | 冲突 | 证据 | 处理建议 |
|---|---|---|---|
| C1 | **`globalThis.nodeRepl` 单例互斥** | A `node-repl-adapter.mjs:331-335`（已存在则 throw）、B `approval.mjs:36`（同） | 两个 runtime **必须两个进程**；或每个 runtime 一个 worker，绝不合并 |
| C2 | **配置键 `timeoutMs` / `approvalTimeoutMs` 重名且范围不同** | A `client.mjs:21-24`(1e3–3e5)、`approval.mjs:6-11`(1–6e5)；B `client.mjs:10-11`(1e3–1.2e5) | 统一成 `browser:{timeoutMs, approvalTimeoutMs, …}` / `computer:{…}`；顶层保留 `approvalTimeoutMs` 兼容旧配置 |
| C3 | **配置键 `autoApproveBrowserAccess` vs `autoApproveApps`** | A `approval.mjs:224`、B `approval.mjs:64` | 合并为 `autoApprove:{browserAccess, apps}`，旧键作为别名读取 |
| C4 | **工具命名族**：`codex_browser_*` / `codex_computer_*` / `builtin_browser` | A `index.mjs:206,277,300,337`；B `:100,109`；C `index.js:593` | 统一插件保留 `codex_browser_*` + `codex_computer_*`（无冲突）；若接管内置 Browser 则改名为 `codex_browser_iab` 或 `sidebar_browser`，避免与 C 及未来官方同名 |
| C5 | **`@deepseek-ai/dsh-computer-use` 独占 provider 槽** | `dsh-computer-use/src/index.ts:35-45`：第二次注册直接 throw | 统一插件若要「跟随官方」，需 `ctx.computerUse.register(...)`；若自建则**不要**注册，避免与未来 Windows CUA provider 互斥 |
| C6 | **命令名 `/codex-computer-use`、`/codex-browser-use`** | A `index.mjs:364`、B `index.mjs:132` | 保留两个命令（不冲突）；不要新增 `/codex` 泛命令 |
| C7 | **`CODEX_CLI_PATH` 进程级环境变量污染** | B `runtime.mjs:101`：`process.env.CODEX_CLI_PATH = codexCliPath` | 只在 computer worker 内设置（B 已如此，因为它跑在独立 worker）；统一插件禁止在 Host 进程设置 |
| C8 | **`BROWSER_USE_*` 环境变量族** | A `node-repl-adapter.mjs:173-183`（8 个变量 + `accessEnv` 3 个） | 只能在 browser worker 内构造，且每个 worker 独立 broker/pipe，不可共享 |
| C9 | **图片上限/格式** | A 24 MB / 8 张（`images.mjs:1-2`）；B 48 MB 单张（`index.mjs:34`） | 统一取 `maxImageBytes: 24 MB`、`maxImagesPerCall: 8`，可配置 |
| C10 | **输出 schema 形态** | A `{schema:{}}`、B `{schema:{type:'json'}}`、C 显式对象 | 统一 `{schema:{}}`（DSH 规范无约束 JSON，A 的注释 `index.mjs:202` 是权威） |
| C11 | **同时安装的互斥问题** | 三个包都 insert 自己的 cordis entry；A/B 同时启用会**两个插件都注册工具**（无名字冲突，但同时 spawn 两套 worker，各自要求不同 runtime），C 与未来内置 Browser 同名风险 | 统一插件安装后应 `dsh plugin remove dsh-codex-browser-use dsh-codex-computer-use`；README 明确「与 C 同时启用时 `builtin_browser` 只能留一个」 |
| C12 | **`confirm` 语义不一致** | A `index.mjs:177`（任何模式）vs B `index.mjs:20`（仅 full-access） | 取 A 的语义（任何模式都确认），并补测试 |

---

## 4. 当前 UI 体验与 Codex 的差距

### 4.1 三个项目目前的 UI 实况

| 能力 | A | B | C | Codex Desktop |
|---|---|---|---|---|
| 工具调用卡片自定义渲染（`tool.call.toolview`） | ❌ | ❌ | ❌ | ✅ 专属卡片 |
| 截图/图片展示 | ✅ 原生 `{type:'image', attachment}` 块（走 DSH 通用 Tool 卡片的 imageBody） | ✅ 同上 + `coordinate_note` | ✅ 同上（`output.image` → `render`） | ✅ 内联预览 + 灯箱 |
| 活动状态文案（"正在点击"/"已点击"） | ❌ 只有工具名 + JSON | ❌ 同 | ❌ 同 | ✅ `codex.mcpTool.computerUse.click.active/completed` 等 40+ 条 |
| 应用/浏览器名进入标题 | ❌ | ❌ | ❌ | ✅ `activeWithApp` / `browserUseCard.browserName` |
| 浏览器预览卡（loading/noPreview/handoff/openInSidePanel） | ❌ | ❌ | ❌ | ✅ `browserUseCard.loadingPreview` / `noPreview` / `handoffHeadline` / `openInSidePanel` / `tabUnavailable` |
| 交接态（"需要你操作"） | ❌ | ❌ | ❌ | ✅ `browserUseCard.handoffHeadline`、`browserUse.handoff.openTab` |
| 顶部状态条 | ❌ | ❌（由 Codex 原生绘制蓝色条，插件不接管，`README.md:85`） | ❌ | ✅ 原生蓝色状态条 |
| 应用授权卡 | 用 DSH 通用问答卡（`userQuestions`） | 同 | 无 | ✅ 专用 `computerUseAppApproval` 卡（带 Risks 折叠） |
| 权限设置页 | ❌ | ❌ | ❌ | ✅ Settings → 计算机使用 |

**Codex 侧的文案证据**（本项目 `.research/locales/computer-i18n-zh.csv`，这是 1:1 还原的直接素材）：
- `browserUseCard.activityState`（第 3 行）：`{status, select, active {处理中} handoff {等待你操作} completed {已完成} other {未激活}}`
- `browserUseCard.*`（第 2-10 行）：`browserName`/`failedStatus`/`handoffHeadline`/`loadingPreview`/`noPreview`/`openInSidePanel`/`tabUnavailable`
- `codex.mcpTool.computerUse.*`（第 22-67 行）：按 `click/drag/getAppState/performAccessibilityAction/pressKey/scroll/setValue/typeText` × `active/completed` × `WithApp/WithDirection/WithText` 展开，共 40+ 条，还有 `unknownApp`、`listMacApps`
- `computerUse.label`（第 109 行）="电脑操控"；`composer.pluginMention.browserUse.label`="浏览器"、`composer.pluginMention.computerUse.label`="电脑"（第 94-95 行）

### 4.2 差距量化（统一插件需要补的 UI 工作）

1. **卡片组件**（最大项）：为 `codex_browser_*` / `codex_computer_*` 各写一个 `tool.call.toolview` 视图。DSH 侧契约已就绪：
   - slot 名 `tool.call.toolview`（keyed、session 作用域，key 必须精确等于 wire tool name，写错永远不渲染）：`dsh-client-ui-tool/lib/types/client/contract/slots.d.ts:9-20`。
   - props：`{phase:'preparing'|'start'|'result', block, callId, toolName, cwd, home, openFile, loadImage, inspect, useDisclosure}`：`slots.d.ts:51-87`。
   - 图片画廊子 slot `tool.call.images`（`kind:'single'`，一个 toolview 只能声明一次）：`slots.d.ts:21-40`；注册方式 `children:{'tool.call.images':{kind:'single',scope:'session'}}`，参考 `dsh-client-ui-tool/lib/client.js` 的 `readImageToolview`。
   - 注册范式（可直接抄 `@deepseek-ai/dsh-client-ui-skill`）：
     ```
     ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
       name: 'tool.call.toolview', key: 'codex_computer_action', locale: NS, inject, children: {...}
     }, ComputerActionRow))
     ```
2. **状态文案层**：把 Codex 的 `codex.mcpTool.computerUse.*` 与 `browserUseCard.*` 翻成 locale 字典（八语或至少 zh/en），并建立 `action → titleKey` 映射（`click.activeWithApp` 等）。
3. **handoff / 预览态**：Codex 有「等待你操作」与浏览器预览缩略图；我们至少需要 `handoff` 状态文案 + 最近一张截图的缩略图（复用 `tool.call.images`）。
4. **`presentCall`/`presentResult` 是死路**：DSH 官方 README 明确「内置 Web Client **不消费** `presentCall`/`presentResult`；它通过 `tool.call.toolview` 选渲染器」（`dsh-tools/README.md` 的 Host presentation descriptors 段、`dsh-tools/lib/types/presentation.d.ts:1-13`）。⇒ **不要**在工具定义里写 present*，直接写 Client 视图。
5. **Client 半的构建/加载约束**：`dsh.client` 要求 `platform:'web'`、导出 `./client`、且**必须存在已构建的 `lib/client.js`**（`dsh-client-modules/README.md`「The host serves built client bundles, so `pnpm run build` must have produced each `lib/client.js`」）。C 的 `client.js` 是**手写、无构建**的 `window.__ModuleLoader__.load` 形态 —— 对「零依赖、免构建」的统一插件是更合适的模板。
6. **HMR**：Client 半改动需要重建 bundle 并刷新页面；`dsh.client.immediately:true`（C 的 `package.json:37`）可让 Client 半尽早挂载。

### 4.3 已知 bug / TODO / CHANGELOG 中的问题

**三个项目源码里 `TODO/FIXME/XXX/HACK/未实现/暂不` 全部为零命中**（已对 A/B `src`、C 根目录 `*.js` grep 确认）。所有已知问题都写在文档里：

A（`README.md`、`docs/third-party-notices.md`）：
- 阶段一明确**不含 Codex IAB**，`availableBackends` 过滤掉 `iab`（`node-repl-adapter.mjs:160-166`、`access-broker.mjs:206-208` 拒绝 `prepareIab`）。
- 阶段二（接管 DSH 自有 sidebar browser）被显式推迟（`README.md:51`）。
- 需 Edge/Chrome **已安装并启用 ChatGPT 扩展**，且 `com.openai.codexextension` 原生宿主注册有效；不满足时只给诊断、不静默换浏览器（`runtime.mjs:414-436`）。
- `codex_browser_js` 的 `quick_start` 里教用户 `tab.markDeliverable()`（`worker.mjs:239`），但 `browser-cua.mjs` 的 `decorateTab` **并没有定义 `markDeliverable`/`markHandoff`**（grep 仅命中 description 与 quick_start 文本）——这是**文档与实现不一致**（真实 `Tab` 上可能有原生方法，但装饰层没保证；属 bug 候选）。

B（`docs/validation.md`）：
- 明确写「本轮没有重新执行真实应用授权、截图、点击或输入测试」（`:14, :24`）——即 v0.1.4 的交互能力**未回归验证**。
- Windows 浏览器 URL 策略限制会直接终止本轮（`README.md:84`，上游 openai/codex#25271）。
- 顶部蓝色状态条由 Codex 原生绘制、含 ChatGPT/Codex 文案，插件不遮盖（`README.md:85`）——1:1 还原时这是**不可控项**。
- 应用授权依赖 `@oai/sky` 的**私有** `globalThis.nodeRepl.createElicitation` 回调，Codex 升级需同步适配（`README.md:86`）。
- 历史上删过东西：独立 Windows 授权窗口、`approvalUi` 配置、`lib/client.js`/`src/browser.mjs`/esbuild 构建、浏览器菜单入口（`:8-9, :23, :31, :92`）。⇒ **B 曾经有过 Client 半，被移除**，这是「加 UI 会不会又要构建步骤」的前车之鉴。
- 已知缺陷：输入后立即返回的快照可能不含文字，需要再观察一次（`:57`）；`get_window_state` 曾越过授权层到达原生错误（`:32`）。

C（`CHANGELOG.md`）：
- 0.2.3 **紧急修复**：多会话共用一条标签栏导致跨会话误操作（数据丢失相邻），改为 `openTabIn(sessionId,…)` + 每会话帧解析 + 屏幕可见性守卫（`CHANGELOG.md:3-33`）。
- 0.2.1 修了 20 个缺陷，包括 `select` 未知值清空控件、`scroll` 忽略 selector、`wait` 匹配隐藏元素、`eval` 只接受单表达式、`type` 未校验写入值、`click` 不聚焦输入框、快照 ref 不清除导致误点、长动作被误判离线（`CHANGELOG.md:97-148`）。
- 0.2.2 加 hover/shadow DOM/full_page 截图/相对路径（`:57-90`）。
- 明确限制：Web 构建下右栏浏览器是跨域 iframe，**只有 tabs/focus 可用**，无页面 JS/refs/截图（`README.md:158`）；`file://` 被桌面版拒绝（`README.md:289-290`）；refs 每次快照失效；closed shadow DOM 与 iframe 不可达（`README.md:285-286`）。

---

## 5. 统一插件复用建议

### 5.1 可直接迁移（近乎零改动）

| 源文件 | 行数 | 目标位置 | 说明 |
|---|---|---|---|
| A `src/images.mjs` | 111 | `src/shared/images.mjs` | 图片格式检测/归一化/上限，最完备 |
| A `src/errors.mjs` | 35 | `src/shared/errors.mjs` | 扩展为同时容纳 B 的 `CODEX_COMPUTER_USE_STOPPED` 映射 |
| A `src/frame-codec.mjs` | 61 | `src/shared/frame-codec.mjs` | UInt32LE 分帧，broker 必需 |
| A `src/access-broker.mjs` | 245 | `src/browser/access-broker.mjs` | **原样**（Ed25519 + 默认拒绝），只改 import 路径 |
| A `src/node-repl-adapter.mjs` | 509 | `src/browser/node-repl-adapter.mjs` | 原样；`env` 常量与 `install()` 契约不要动 |
| A `src/repl-eval.mjs` | 636 | `src/browser/repl-eval.mjs` | 原样（顶层 const 重声明改写器是独门实现） |
| A `src/config-store.mjs` | 69 | `src/browser/config-store.mjs` | 原样（纯内存，不写 `~/.codex`） |
| A `src/browser-cua.mjs` | 479 | `src/browser/browser-cua.mjs` | 原样；顺手补 `markDeliverable`/`markHandoff` 装饰（见 §4.3） |
| B `src/controller.mjs` | 125 | `src/computer/controller.mjs` | 原样（观察所有权/禁止重放是精华） |
| A `scripts/check.mjs` | 47 | `scripts/check.mjs` | 原样（含元数据/图标/locale 校验） |
| A `bin/cli.mjs` + B `bin/cli.mjs` | 60+15 | `bin/cli.mjs` | 合并成一个 `doctor`：浏览器环境 + 电脑运行时 + 原生枚举 |
| A `test/frame-codec.test.mjs`、`access-broker.test.mjs` | 61+220 | `test/` | 原样 |
| B `test/controller.test.mjs`、`approval.test.mjs` | ~8.4k+5.6k 字节 | `test/` | 原样（改 import） |
| A `docs/third-party-notices.md` + B 同名 | 13+9 | `docs/third-party-notices.md` | 合并（`@oai/browser-desktop` + `@oai/sky` + `codex.exe` + 扩展） |

### 5.2 需要重写/重构

| 源 | 原因 | 目标 |
|---|---|---|
| A `src/client.mjs`（448 行）+ B `src/client.mjs`（116 行） | 两种 pool 语义（per-session / single-owner）+ 90% 重复 | `src/shared/ipc.mjs`（通道）+ `src/shared/pools.mjs`（`PerSessionPool`/`SingleOwnerPool`） |
| A `src/worker.mjs`（398）+ B `src/worker.mjs`（61） | 必须拆成两个独立 worker（`globalThis.nodeRepl` 互斥，C1） | `src/workers/browser.worker.mjs`、`src/workers/computer.worker.mjs` |
| A `src/approval.mjs`（395）+ B `src/approval.mjs`（81） | 统一 confirm 语义、统一 grant cache、统一 elicitation 策略 | `src/shared/approval.mjs` + `src/browser/elicitation.mjs` + `src/computer/app-consent.mjs` |
| A `src/runtime.mjs`（507）+ B `src/runtime.mjs`（108） | 发现算法重复，环境探测要合并成一份 status | `src/shared/discovery.mjs` + `src/shared/doctor.mjs` |
| A `src/index.mjs`（410）+ B `src/index.mjs`（169） | 工具定义/命令/生命周期三份逻辑合一 | `src/index.mjs`（薄）+ `src/host/tools.browser.mjs` + `src/host/tools.computer.mjs` + `src/host/commands.mjs` + `src/host/lifecycle.mjs` |
| 全部 locale（6 行 × 2） | 卡片需要动作级文案 | `locale/{en,zh}.json` 扩到 ~120 键（工具描述 + 卡片标题 + 状态 + 授权卡） |
| 无（C 的 `client.js` 不能整体搬） | C 驱动的是 DSH 内置 webview，与外部浏览器/桌面完全不同域 | 只借它的「`window.__ModuleLoader__.load` 手写 Client 半 + 长轮询/HTTP 桥」形态；**新增** `src/client/*` 卡片组件 |
| 无 | 三者都没有 | `src/client/index.js`（slot 注册）+ `*Card.js` + `activity.js`（action→文案）+ `client.css` |

### 5.3 目标目录结构草案

```
dsh-codex-computer-use-unified/
├── package.json                  # name/version/type:module/main:src/index.mjs
│                                 # icon, exports:{".","./client","./locale/*.json","./icon","./package.json"}
│                                 # dsh:{ bundle:{patch:"./cordis.patch.yml"}, client:{platform:"web", immediately:true} }
│                                 # engines:{node:">=24.9.0", dsh:">=0.2.2-rc.5 <0.3.0"}, os:["win32"]
├── cordis.patch.yml              # insert 一条 id: dsh-codex-computer-use-unified + 显式默认 config
├── icon.svg                      # 沿用 A（自包含 SVG，≤256 KB）
├── locale/
│   ├── en.json                   # meta + tools + cards（八语可后续补）
│   └── zh.json
├── src/
│   ├── index.mjs                 # export name/inject/apply(ctx, config)（薄，~120 行）
│   ├── config.mjs                # 配置 schema + 旧键别名 + 范围校验（解决 C2/C3）
│   ├── host/
│   │   ├── tools.browser.mjs     # codex_browser_status/setup/js/stop
│   │   ├── tools.computer.mjs    # codex_computer_read/action
│   │   ├── commands.mjs          # /codex-browser-use、/codex-computer-use（+ 可选 /codex-doctor）
│   │   ├── lifecycle.mjs         # session/event、agent/status、agent|session disposed、ctx.effect
│   │   ├── screenshots.mjs       # 统一 storeScreenshots（saveImages，剥 base64）
│   │   └── status.mjs            # 合并 A inspectEnvironment + B discoverSky/CodexCli
│   ├── shared/
│   │   ├── ipc.mjs               # fork + 通道 + 串行队列 + 超时 + stderr 尾 + pause/resume
│   │   ├── pools.mjs             # PerSessionPool(≤8) / SingleOwnerPool
│   │   ├── approval.mjs          # askUserChoice/requestConsent/approval 判定/会话 grant 缓存
│   │   ├── discovery.mjs         # Codex 包/cua_node/@oai 包/codex.exe 发现
│   │   ├── images.mjs            # 搬 A
│   │   ├── errors.mjs            # 合并 A stage 体系 + B 原生停止映射
│   │   ├── frame-codec.mjs       # 搬 A
│   │   ├── ids.mjs               # sanitizeCodexId（搬 A config-store 的上半）
│   │   └── logging.mjs           # ctx.logger 封装（新增）
│   ├── browser/                  # 只在 browser worker 内加载
│   │   ├── worker.mjs            # 搬 A worker.mjs（改 import）
│   │   ├── node-repl-adapter.mjs # 搬 A
│   │   ├── repl-eval.mjs         # 搬 A
│   │   ├── browser-cua.mjs       # 搬 A（补 markDeliverable/markHandoff）
│   │   ├── config-store.mjs      # 搬 A
│   │   ├── access-broker.mjs     # 搬 A
│   │   └── elicitation.mjs       # 搬 A approval.mjs 的 createElicitationHandler
│   ├── computer/                 # 只在 computer worker 内加载
│   │   ├── worker.mjs            # 搬 B worker.mjs（改 import）
│   │   ├── controller.mjs        # 搬 B
│   │   ├── app-consent.mjs       # 搬 B installAppApprovalHook + createAppApprover
│   │   └── sky-loader.mjs        # 搬 B loadSky/discoverSky/discoverCodexCli
│   └── client/                   # Client 半（手写，无构建，参考 C 的形态）
│       ├── index.js              # window.__ModuleLoader__.load + slot 注册
│       ├── activity.js           # action → titleKey（对齐 Codex mcpTool.computerUse.*）
│       ├── BrowserCard.js        # key: codex_browser_*（状态 + 预览 + handoff）
│       ├── ComputerCard.js       # key: codex_computer_*（app 名 + 动作动词）
│       ├── ApprovalCard.js       # 可选：自定义授权卡（替代通用问答卡）
│       └── client.css            # 作用域类名，禁止覆盖 DSH 变量
├── docs/
│   ├── research/                 # 本目录（01/02/03…）
│   ├── third-party-notices.md
│   └── validation.md             # 沿用 B 的诚实验证记录风格
├── scripts/
│   ├── check.mjs                 # 搬 A（+ node --check client/*.js）
│   └── doctor.mjs                # 合并 A/B 的 doctor
├── bin/cli.mjs                   # doctor 入口
└── test/
    ├── approval.test.mjs         # A+B 合并
    ├── ipc.test.mjs              # 新（原 A client.test / B client.test）
    ├── browser-*.test.mjs        # 搬 A
    ├── computer-*.test.mjs       # 搬 B
    ├── lifecycle.test.mjs        # B 的搬 + 浏览器侧补充
    └── fixture.cs / compile-fixture.ps1   # 搬 B
```

### 5.4 建议实施顺序（每步都可独立验收）

1. **骨架 + 双 worker**：`package.json` / `cordis.patch.yml` / `src/index.mjs` / `shared/ipc.mjs` / 两个 worker 壳；先让 `codex_browser_status` 与 `codex_computer_read{action:'status'}` 两个只读工具跑通（对应 A/B 的 doctor 能力）。**验收**：`npm run check` + `doctor` 输出合并报告。
2. **迁移原生层**：browser 侧 6 个文件 + computer 侧 3 个文件原样搬入，`tools.browser.js`/`tools.computer.action` 接上。**验收**：搬测试全绿（A 27 + B 36 中除已废弃项）。
3. **统一审批**：`shared/approval.mjs` 合并 + 修正 C12；把 elicitation 与应用授权分到各自子模块。**验收**：A/B 的 approval 测试全绿 + 新增「workspace-write 下 confirm:true 仍确认」用例。
4. **Client 卡片（像素级重点）**：先做 `ComputerCard`（文案素材最全：`.research/locales/computer-i18n-zh.csv:22-67`），再做 `BrowserCard`（`:2-10`）。**验收**：在 DSH Web GUI 里实际渲染两张卡片并截图比对 Codex。
5. **locale 与文档**：扩到 ~120 键；README 写清「与 C 同时安装时 `builtin_browser` 的取舍」「不可控项：Codex 原生蓝色状态条」。
6. **可选进阶**：`codex_browser_iab`（接管 DSH 内置 Browser，复用 C 的 `pageSnapshot`/`pageRead`/`settleFast` 思路但重写为 `tool.call.toolview` 卡片）；或跟随官方 `ctx.computerUse.register()` 单槽协议（需先确认 Windows provider 何时发布）。

---

## 附录 A · DSH 0.2.2-rc.5 侧可依赖的关键事实（本次核对）

| 事实 | 证据 |
|---|---|
| Tool 卡片渲染走 `tool.call.toolview`（keyed/session），**不**消费 `presentCall/presentResult` | `dsh-client-ui-tool/lib/types/client/contract/slots.d.ts:9-20`；`dsh-tools/README.md`「Host presentation descriptors」段；`dsh-tools/lib/types/presentation.d.ts:1-13` |
| 卡片 props 全量 | `slots.d.ts:51-87`（`phase/block/callId/toolName/cwd/home/openFile/loadImage/inspect/useDisclosure`） |
| 图片画廊子 slot 只能声明一次 | `slots.d.ts:21-40`（`tool.call.images`，`kind:'single'`） |
| 业务包注册卡片的真实范例 | `@deepseek-ai/dsh-client-ui-skill/lib/client.js`（`ctx.slots.inject('tool.call.toolview', … key:'skill')`，含 8 语 locale 与 CSS 注入） |
| 附件服务 API | `dsh-attachment/lib/types/index.d.ts:43`(`saveImages`)、`:76`(`saveImage`)、`:8`(`admitEncodedImages`)、`:132`(`readImageRequest`) |
| 官方 CUA 工具与 guidance | `dsh-cua/src/index.ts:303-363`（`cua` 工具，`output:{schema:{}, render}`）、`:364-377`（prompt section）、`dsh-cua/src/guidance.ts:1-50` |
| 官方 CUA 客户端 UI（授权卡/权限页/overlay） | `dsh-cua/src/client/mount.ts:39-43`(`conversation.composer`)、`:66-74`(`plugins.bundle.config`/`activation`/`shell.overlay`)；`ApplicationApproval.tsx:30-47` |
| 电脑使用 provider **独占单槽** | `dsh-computer-use/src/index.ts:35-45` |
| 官方 CUA bundle 目前**仅 macOS** | `dsh-cua-bundle/package.json` → `dsh.bundle.platforms: ["darwin"]`；`cordis.patch.yml` 里 `disabled: !!js process.platform !== 'darwin'` |
| Client 半需要已构建的 `lib/client.js`，声明 `dsh.client` | `dsh-client-modules/README.md`（Declaring a client plugin / built bundles 段） |
| 右栏导航控制器 `ctx.sidebarRight`（C 依赖它） | `dsh-client-ui-sidebar-right/README.md`（`ctx.sidebarRight`、`ctx.sidebarRightTabs`） |
| `defineTool` 的参数 DSL 与 output 契约 | `dsh-tools/lib/types/schema.d.ts:178-248`（`parameters` 逐属性 `required:true`；`output.schema` + `render`） |
| 工具执行上下文 `exec` 字段 | `dsh-tools/lib/types/contracts.d.ts:163-191`（`callId/rootCallId/name/arguments/agent/signal/parent`）、`:231-248`（`deferContext/concludeTurn`） |

## 附录 B · 本机环境核对（用于复现）

- Codex Desktop：`OpenAI.Codex 26.1120.6357.1`，`InstallLocation = C:\Program Files\WindowsApps\OpenAI.Codex_26.1120.6357.1_x64__2p2nqsd0c76g0`。
- `app\resources\cua_node\bin\node_modules\@oai\` 下同时存在 **`browser-desktop`、`cua`、`cua-repl`、`sky`** 四个包 ⇒ A 与 B 的运行时发现路径都成立，且**同一安装包内两套运行时共存**。
- `app\resources\` 下还有 `codex.exe`、`codex-code-mode-host.exe`、`codex-windows-sandbox-service.exe` 等（B 的 `discoverCodexCli` 依赖）。
- 本机 DSH 侧：`D:\Projects\GitHubClone\dsh-codex-computer-use\node_modules\@deepseek-ai\` 完整存在（约 300+ 包），可用于核对 API 与本地联调；统一插件建议同样以 `devDependencies` 引 `@deepseek-ai/dsh-{tools,sandbox,llm,sdk-client}` 做类型/测试，但**运行时零 dependencies**（保持 A/C 的「安装即可用」体验）。
