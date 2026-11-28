# dsh-codex-computer-use-unified 插件开发计划

> 目标：在 DeepSeek Harness（DSH 0.2.2-rc.5，Windows）里做一个统一插件，复用本机 Codex Desktop 运行时（`@oai/sky`、`@oai/browser-desktop`），把 Codex 的「电脑使用」和「浏览器使用」体验 1:1 嫁接过来，包括交互流程、工具卡片、授权、状态反馈和设置页。
>
> 依据：Agent Team 产出的四份调研报告（全部带源码路径与行号引用）
> - [01-oai-runtime.md](research/01-oai-runtime.md)：Codex `@oai` 四包的运行时链路、协议和原生 overlay
> - [02-codex-ui.md](research/02-codex-ui.md)：Codex 前端的组件、视觉 Token、i18n 文案和数据契约
> - [03-existing-plugins.md](research/03-existing-plugins.md)：三个既有 DSH 插件的架构、冲突和复用清单
> - [04-dsh-platform.md](research/04-dsh-platform.md)：DSH 的 Host/Client 扩展点、116 个 Slot 和平台限制

---

## 0. 交接须知（新接手的 Agent / 会话先读本节）

### 0.1 当前状态

本文件是**规格**（架构、阶段、验收标准、决策），只在决策变化时修改。**实时进度、负责人、证据和下一步不在本文件维护**，统一放在 [TRACKER.md](TRACKER.md)。

### 0.2 文档体系

| 文件 | 作用 | 何时修改 |
|---|---|---|
| [AGENTS.md](../AGENTS.md) | 协作规则与红线，DSH 会作为工作区说明加载 | 规则变化时 |
| `docs/PLAN.md`（本文件） | 规格：架构、工具面、阶段、验收、风险、决策 | 决策变化时，并注明决策号 |
| [TRACKER.md](TRACKER.md) | 阶段待办、负责人、证据、阻塞、决策日志、会话日志 | 每次会话 |
| [research/01–04](research/) | 调研事实快照（带源码路径和行号），基于 §0.3 所列版本 | 只读；版本变化后需复核 |
| `docs/contracts/*.md` | 三份接口契约（§9），P0 结束时创建并冻结 | 冻结后修改须记录决策 |
| `docs/validation.md` | 每项验证的证据（命令、输出、截图路径） | 只追加 |
| `.research/` | 本机解包的 Codex `app.asar`（约 400 MB）和抽取的 i18n 文案，含专有资源，已被 gitignore | 本地，可按 §0.7 重建 |

### 0.3 环境与参照物

| 项 | 值 |
|---|---|
| 工作目录 | `D:\Projects\GitHubClone\dsh-codex-computer-use-unified` |
| 平台 | 仅 Windows；Node `>=24.9.0` |
| DSH | 0.2.2-rc.5 Desktop 安装版，实现位于 `D:\Program Files\DeepSeek Harness\resources\app.asar\dsh\`；两个 profile：`dsh --profile desktop` 只能在桌面客户端里使用（最终交付目标）；`dsh --profile web` 会输出带 `token` 参数的 URL，Agent 可用 chrome-devtools 打开，用于开发期渲染验证（D7）。插件按 profile 安装（`dsh plugin --profile <web|desktop> add`），两边要分别安装。Web profile 不覆盖 Electron 专属能力（`<webview>`、`window.dshDesktop`），这部分只能在 desktop 上由用户验收。安装版没有源码 checkout，`pnpm run dev:web` 不可用，所以修改 Client 后要重新构建 `lib/client.js`、重装插件并刷新页面 |
| Codex Desktop | 26.1120.6357.1，资源目录 `C:\Program Files\WindowsApps\OpenAI.Codex_26.1120.6357.1_x64__2p2nqsd0c76g0\app\resources\`；运行时包位于 `cua_node\bin\node_modules\@oai\`：`sky` 0.7.26、`cua` 0.2.8、`cua-repl` 0.1.6、`browser-desktop` 0.1.1。Codex 升级后路径和版本会变化，以插件 discovery 的结果为准 |
| 浏览器前置条件 | Edge 或 Chrome 已安装并启用 ChatGPT 扩展，原生消息宿主 `com.openai.codexextension` 已注册 |
| 参考插件 A | `D:\Projects\GitHubClone\dsh-codex-browser-use`（v0.1.0，外部浏览器，工具 `codex_browser_*`） |
| 参考插件 B | `D:\Projects\GitHubClone\dsh-codex-computer-use`（v0.1.4，`@oai/sky` + `codex.exe`，工具 `codex_computer_*`） |
| 参考插件 C | `D:\Projects\GitHubClone\dsh-sidebar-control`（v0.2.3，驱动 DSH 右栏内置 Browser，唯一带 Client 半的参考） |
| DSH 官方文档 | 通过 `dsh-doc` skill 读取；开发插件前先读其 `references/plugin-development.md`、`ui-plugin.md` |

### 0.4 术语

| 术语 | 含义 |
|---|---|
| Host 半 / Client 半 | 插件在 DSH Host 进程中运行的 Node 代码（`src/`）/ 在 DSH 网页中运行的预构建 React 代码（`lib/client.js`） |
| toolview | DSH 的 `tool.call.toolview` 插槽，按工具名替换对话流中的工具调用卡片 |
| ActivityRow | 电脑使用的紧凑活动行（图标 + 「正在点击 记事本」+ 折叠箭头） |
| BrowserUseCard | 浏览器使用的带截图预览的卡片 |
| LiveFeed | 插件自建的 Host→Client 旁路推送通道，在工具执行期间传递动作事件和截图帧 |
| handoff | 需要用户亲自操作（登录、验证码等）时卡片的「等待你操作」状态 |
| overlay | Codex 原生 helper 绘制的桌面蓝色顶栏、虚拟光标和点击高亮 |
| golden | P0-S7 在真实 Codex 中采集的基准截图，用于视觉回归 |
| owner | 当前占用 computer worker 的会话；桌面同一时间只允许一个 owner |
| IAB | in-app browser，指把 DSH 内置侧栏浏览器作为浏览器 backend（v1.1） |

### 0.5 硬约束（任何阶段都不得违反）

1. 不读写 `~/.codex` 和 Codex 安装目录，只读引用运行时；如需私有 `CODEX_HOME`，只能放在插件数据目录。
2. 不打包、不提交任何 OpenAI 专有资源（字体、雪碧图、插画、图标 SVG、解包代码）；`.research/` 和 `docs/research/assets/` 不进仓库、不进 tgz。
3. 浏览器和电脑两套运行时必须分处独立进程（F5）；`BrowserAccessBroker` 的默认拒绝语义不得削弱。
4. `confirm:true` 在任何权限模式下都要人工确认；`browser_auth`/OTP 类 elicitation 一律 fail-closed；授权只能由用户本人给出。
5. Client 样式类名统一加 `cxu-` 前缀，不覆盖 `--dsw-*`，不替换 `root`、`sidebar`、`conversation.*` 等大插槽。
6. toolview 的 key 必须等于工具的 wire name，并设置 `priority:-1`。
7. 不在 Host 进程中设置 `CODEX_CLI_PATH`、`BROWSER_USE_*` 等进程级环境变量，只能在对应 worker 内设置。
8. 卡片最终态只依赖会话日志中的工具结果；LiveFeed 丢失时只能降级，不能影响正确性。

### 0.6 尚未核实的前提

四份调研**全部是静态代码分析**，以下前提没有实际运行验证，由 P0 逐项确认：

- 没有在 DSH 页面上实际渲染过自定义组件：调研时直接打开 desktop GUI 返回 401；今后改用 web profile 的带 token URL（D7）→ S1、S3、S6。
- 没有在 Codex 中实际跑过电脑使用或浏览器使用 → S4、S7。
- [02-codex-ui.md](research/02-codex-ui.md) §7 的 3 项和 [04-dsh-platform.md](research/04-dsh-platform.md) §5.7 的「推断 / 未核实」清单。

### 0.7 重建 `.research/`

```powershell
npx --yes @electron/asar extract "C:\Program Files\WindowsApps\OpenAI.Codex_<版本>_x64__2p2nqsd0c76g0\app\resources\app.asar" .research\codex-asar
```

i18n 文案（`.research/locales/*.keys.*.json`、`computer-i18n-zh.csv` 等）由调研员从解包后的 `webview/assets/locales/*.codex-gzip` 解压整理而来，具体命令未记录；需要时重新解压即可。

---

## 1. 关键事实（决定架构的 10 条）

| # | 事实 | 对计划的影响 | 来源 |
|---|---|---|---|
| F1 | Codex 的蓝色顶栏「Codex is using your computer / Esc to cancel」、虚拟光标、点击高亮都由原生 helper `codex-computer-use(-swift).exe` 用 Windows.UI.Composition 绘制，不在 DOM 里。文案、颜色和方向读取 `%CODEX_HOME%\computer-use\config.json` | 只要驱动同一个 helper，原生 overlay 就**天然 1:1**。不需要再画 DOM 顶栏，只需在插件私有的 `CODEX_HOME` 里控制它的文案和配色 | 01 §4 |
| F2 | 浏览器使用在对话流中是 `BrowserUseCard`（360px 宽、18/11 预览、handoff CTA、shimmer、clip-path 入场动画）；电脑使用是紧凑的「活动行」（16px 雪碧图标、`Clicking in {app}` 文案、折叠箭头） | 两套不同的 toolview 组件 | 02 §1–2 |
| F3 | DSH 工具卡片可以通过 `tool.call.toolview` 按工具名**替换**，必须设置 `priority:-1`，但不能包装 | 每个工具名一个视图，key 必须与 wire tool name 完全相同 | 04 §3.2 |
| F4 | DSH **没有工具执行期的流式进度通道**，只有 `preparing` 和最终 `result` 两个阶段 | Codex 的 `browser_preview` 帧流和运行中状态需要插件自建 Host→Client 旁路通道（RPC/long-poll） | 04 §2.1 |
| F5 | `@oai/browser-desktop` 与 `@oai/sky` 都会独占进程级全局 `globalThis.nodeRepl` | 必须保留**两个独立 worker 进程**：浏览器每个会话一个 worker（最多 8 个），桌面全局只有一个 owner | 03 §0-4/6 |
| F6 | 浏览器链路硬依赖 `BrowserAccessBroker`（Ed25519 命名管道授权，默认拒绝） | 原样迁移，不重写 | 03 §0-5 |
| F7 | DSH 已有官方 `computerUse` 独占单槽和 `dsh-cua`（授权卡、权限页），目前仅启用 darwin，Windows 支持在官方开发中 | **D5 已定：继续自有工具，不占单槽**（详见 [S5-provider.md](spikes/S5-provider.md)）；低成本吸收其 `intent.kind='approval'`、win32 权限语义与 `storageDomain` 授权存储模式 | 03 附录 A、S5 |
| F8 | 插件 asset 路由只服务 svg/png/webp/jpg，woff2 会 404；页面没有 CSP，也没有 Shadow DOM | 字体只能用 base64/blob 加载；所有类名统一加 `cxu-` 前缀 | 04 §5 |
| F9 | Codex 的字体（OpenAI Sans）、雪碧图、插画、图标 SVG 都是专有资源 | **不能随包分发**。Token、尺寸、动效和交互可以 1:1 还原，美术资源需要自绘 | 02 §5.2 |
| F10 | 运行时路径带 Store 版本号，WindowsApps 目录受 ACL 保护，插件文件有签名清单 | 运行时只能动态发现、只读引用；升级时自动重新发现 | 01 §6 |

> [!IMPORTANT]
> **「像素级 1:1」的边界**：布局、尺寸、圆角、间距、配色、动效节奏、文案结构和交互流程可以做到 1:1；原生 overlay 因为复用同一个 helper，本身就是 1:1。**字形像素和动画美术**受版权限制，默认用系统字体和自绘等价资源，所以文字区域无法逐像素一致；可通过默认关闭的本机资源开关改善（见 §8 D2）。

---

## 2. 总体架构

```mermaid
flowchart LR
  subgraph Client["DSH Web 页面（Client 半，lib/client.js）"]
    TV1["toolview: codex_computer_*（活动行）"]
    TV2["toolview: codex_browser_*（BrowserUseCard）"]
    AP["授权卡（composer chain 接管）"]
    ST["settings.section：电脑操控 / 浏览器"]
    SB["sidebar.right 预览面板 / IAB 工具栏"]
  end
  subgraph Host["DSH Host 进程（src/index.mjs）"]
    TOOLS["工具注册 + 命令 + 生命周期"]
    FEED["LiveFeed 旁路通道（rpc / long-poll）"]
    APPR["统一审批 + 授权缓存"]
  end
  subgraph W1["computer worker（单 owner）"]
    SKY["@oai/sky → codex-computer-use.exe（原生 overlay）"]
  end
  subgraph W2["browser worker（每会话一个，≤8）"]
    BD["@oai/browser-desktop + AccessBroker → Edge/Chrome 扩展"]
  end
  TV1 & TV2 & SB <-->|帧 / 状态| FEED
  AP <--> APPR
  TOOLS --> W1 & W2
  W1 & W2 -->|动作事件 / 截图帧| FEED
```

**数据原则**：卡片**最终态**只依赖会话日志中的工具结果（刷新或重放后仍能完整渲染）；**运行态**（shimmer、实时帧、光标动画）来自 LiveFeed，丢失时降级显示，不影响正确性。

---

## 3. 目标目录结构

```
dsh-codex-computer-use-unified/
├── package.json            # dsh.bundle + dsh.client(platform:web) + exports["./client"]，运行时零依赖
├── cordis.patch.yml
├── src/                    # Host 半（ESM，无构建）
│   ├── index.mjs           # apply(ctx, config)：薄入口
│   ├── config.mjs          # computer.* / browser.* 命名空间 + 旧键别名
│   ├── host/               # tools.computer / tools.browser / commands / lifecycle / screenshots / status / feed
│   ├── shared/             # ipc / pools / approval / discovery / images / errors / frame-codec / logging
│   ├── computer/           # worker / controller / app-consent / sky-loader / overlay-config
│   └── browser/            # worker / node-repl-adapter / repl-eval / browser-cua / access-broker / elicitation / frames
├── client/src/             # Client 半源码（TSX）→ esbuild → lib/client.js（__ModuleLoader__ 格式，React 外部化）
│   ├── tokens.css          # Codex Token 1:1（--cxu-*，亮/暗两套）
│   ├── primitives/         # Shimmer、Reveal、Disclosure、SpriteIcon（自绘）、AgentCursor
│   ├── computer/           # ActivityRow、activity-map.ts（action → 文案 key）
│   ├── browser/            # BrowserUseCard、Preview、HandoffCTA
│   ├── approval/           # AppApprovalCard、SiteAccessCard
│   ├── settings/           # ComputerUseSection、BrowserSection
│   └── feed.ts             # LiveFeed 订阅
├── lib/client.js           # 构建产物（gitignore，但必须进 tgz）
├── assets/                 # 自绘 SVG/WebP（雪碧图、图标、光标）
├── locale/{zh,en}.json     # ~150 键（命名沿用 A/C 已验证的格式）
├── scripts/                # check / build-client / doctor / visual/*
├── test/                   # 迁移 A/B 测试 + 新增 feed / approval / visual
├── AGENTS.md               # 协作规则与红线
└── docs/                   # PLAN、TRACKER、contracts/、research/、validation、third-party-notices、DETAIL
```

> [!WARNING]
> `.gitignore` 排除了 `lib/`。如果 `package.json` 没有 `files` 字段，`npm pack` 会沿用 `.gitignore`，导致 tgz 中缺少 `lib/client.js`，插件激活直接失败。`package.json` 必须用 `files` 显式列出 `src`、`lib`、`locale`、`assets`、`cordis.patch.yml`、`docs/DETAIL.md` 和图标，并排除 `.research`。

迁移和重写清单直接采用 [03-existing-plugins.md](research/03-existing-plugins.md) 的 §5.1/§5.2：A 的 images、errors、frame-codec、access-broker、node-repl-adapter、repl-eval、browser-cua 以及 B 的 controller 原样迁移；client、worker、approval、runtime、index 合并重写。

---

## 4. 工具面（与 A/B 保持兼容）

| 工具 | 来源 | Client 视图 | 备注 |
|---|---|---|---|
| `codex_computer_read`（status / list_windows / list_apps / get_window_state / stop） | B | ActivityRow（`getAppState` 文案） | |
| `codex_computer_action`（click / type_text / press_key / scroll / set_value / drag / perform_secondary_action / launch_app / activate_window） | B | ActivityRow（按 action 映射 `codex.mcpTool.computerUse.*`） | `launch_app` 和 `activate_window` 在 Codex 中没有对应文案，需要自写 |
| `codex_browser_setup` / `_status` / `_stop` | A | 紧凑活动行 | |
| `codex_browser_js` | A | **BrowserUseCard** | 一次调用对应一张卡片，卡片内按动作刷新帧 |
| （P5）IAB backend | C 的思路 | 同上 + 侧栏工具栏 | 作为 `cua.getTab` 的一个 backend 暴露，不新增工具名 |

- 输出 `output.schema` 统一为 `{}`；`render` 返回给模型的文本和图片保持原样。卡片需要的**结构化元数据**（surface、action、app、status、handoff、cursor、frameRef）放在卡片可读、模型看不到的位置，可行性由 P0-S2 验证。
- 统一 `confirm:true` 语义：任何权限模式下都必须人工确认，以修复 B 的缺陷。
- 配置键改为命名空间形式：`computer.timeoutMs`、`browser.timeoutMs`、`*.approvalTimeoutMs`，并兼容读取旧键。

---

## 5. 分阶段计划

### P0 · 技术验证 Spike（3–4 天，阻断后续阶段）

| ID | 验证项 | 通过标准 |
|---|---|---|
| S1 | `tool.call.toolview` + `priority:-1` 能否替换 `codex_computer_action` 的卡片 | DSH GUI 中显示自定义 DOM，刷新后仍生效 |
| S2 | 卡片 props.`block` 中能否读到不进入模型上下文的结构化结果 | 确定元数据的承载方式（结果对象字段或附件 meta）；不行就退回解析 render 文本 |
| S3 | 工具执行期间 Host→Client 推送（`connection.rpc` / webServer long-poll），以 callId 关联 | 卡片在 result 返回前收到 ≥5 帧，延迟 <300ms |
| S4 | computer worker 设置私有 `CODEX_HOME`（插件数据目录）并写入 `computer-use/config.json`，看 helper 能否使用自定义 locale/strings/accent，且不影响 `codex.exe` 定位与鉴权 | 原生顶栏显示中文「正在使用你的电脑 / 按 Esc 取消」；不读写 `~/.codex` |
| S5 | 能否以 Windows provider 身份注册官方 `computerUse` 单槽，并复用 `dsh-cua` 的授权卡和权限页 | 能：评估改为 provider 模式；不能：继续使用自有工具（默认） |
| S6 | composer chain 接管自有 PendingApproval，渲染自定义授权卡 | 只能由用户本人授权；超时和取消路径都正确 |
| S7 | **静态规格推演（D14）**：剖析 `.research/codex-asar/webview/` 的 JS bundle 与 CSS，关闭 02 §7 未核实项 #1/#3，抽出 ActivityRow 与 BrowserUseCard 全状态的逐元素 DOM/CSS 几何规格与状态机 | 产出 `docs/spikes/S7-static-spec.md`；最终实机视觉观感由用户在 P2/P3/P6 验收（D8） |

### P1 · 骨架与运行时迁移（4–5 天）
- 编写 `package.json`、`cordis.patch.yml` 和 `index.mjs`；实现双 worker 和 `shared/*`。
- 按 03 §5.4 迁移原生层，A 的 27 个、B 的 36 个测试全部通过。
- 合并 doctor：`/codex-computer-use status`、`/codex-browser-use status` 和 `bin/cli.mjs doctor`。
- 检测 A、B、C 是否同时安装：同名工具冲突时 fail-closed，并给出迁移提示。
- **验收**：`npm run check`、`npm test` 通过；在 DSH 中真实调用两个只读工具成功。

### P2 · 设计系统与电脑使用活动行（5 天）
- `tokens.css`：按 [S7-static-spec.md](spikes/S7-static-spec.md) §1 精确定义间距（4px 基数）、圆角（8/10/12/16）、DOM 强调色 `#0285ff`（原生 overlay 默认 `#339cff`、ChatGPT 主题 `#3a83f7`）、light/dark 双主题（`appearance: codex | host`，D1）和字号；用 `body[data-ds-dark-theme]` 切换。
- 基础组件：ActivityRow 节奏扫光（600ms 延迟 + 1s `steps(48,end)` / 4s 周期）、BrowserUseCard 标题持续扫光（2s `steps(48,end) infinite`）、Reveal（`0.3s cubic-bezier(.19,1,.22,1)`）、IconCrossfade（0.15s easeOut）、自绘 computer 雪碧图（90×2 帧、1.5s/3s 带 hold 关键帧序列，非匀速）。
- ActivityRow：active / completed / failed / cancelled 形态，`WithDetailAndApp` / `WithDetail` / `WithApp` 退化链，展开后显示参数、结果和截图（`tool.call.images`；按 S7 #1 绝不新增条件式 `ComputerUseCard`）。
- 原生 overlay 配置：使用 S4/S4b 实测方案（插件私有 `CODEX_HOME` + 原子写 `computer-use/config.json`，新 worker 生效，缺失/损坏自然退回英文；`requestMeta` 注入规范化 `session_id`/`turn_id`）。
- **验收**：对照 [S7-static-spec.md](spikes/S7-static-spec.md) §4.2 断言表（A-01..A-15，盒模型 ±1px、RGBA 通道容差 ±0.01）全绿 + 用户 Desktop 实机视觉验收（D8/D14）。

### P3 · 浏览器使用卡片与 LiveFeed（7 天）
- 在 browser worker 中对 `browser-cua` 的动作方法加 hook：每个动作完成后截取标签页 JPEG 帧（常规限流 ≤2fps、突发合并上限 4fps、长边 ≤960px、≤256 KiB），并记录点击坐标，推送到 LiveFeed（经 `ctx.webServer` 鉴权 long-poll，D10）。
- BrowserUseCard（以实际挂载路径 `311901` 规格为准，见 [S7-static-spec.md](spikes/S7-static-spec.md) §3）：360px 宽展开卡、头部图标/标题（2s infinite shimmer）/副标题、有效宽 334px 的 18/11 预览（首帧 0.3s / 后续 0.15s 淡入）、加载与无预览占位；代理光标浮层（2× 自绘源图 46×48、DOM 基准 23×24 CSS px、24×24 运动盒、scoot/Bezier 弹簧与双层 accent 光晕；按 S7 §3.7 不额外加点击涟漪 DOM）。
- handoff 态：识别登录（`authentication`）、验证码（`captcha`）和 OTP（fail-closed）场景，显示「Needs your input / 需要你操作」与 20% 黑遮罩 CTA；完成后收缩为 summary 形态（10px 圆角、50% alpha 底、54×36 缩略图）。
- 「打开 / 在侧栏打开」：注册 `sidebar.right.pane.tab`，点击卡片/header 聚焦侧栏实时帧，已在侧栏时预览显示 `Browser open in side panel` 占位态。
- **验收**：一次 `codex_browser_js` 多步任务中卡片实时刷新；刷新页面后最终态完整；对照 [S7-static-spec.md](spikes/S7-static-spec.md) §4.3 断言表（B-01..B-22）全绿 + 用户 Desktop 实机视觉验收（D8/D14）。

### P4 · 授权与设置（4 天）
- 授权与确认 UI（**D13**）：所有应用授权、站点授权、浏览器访问授权与 `confirm:true` 确认卡**统一直接复用 DSH 原生公共工厂槽 `conversation.approval.card`**（经 `props.renderFactorySlot('conversation.approval.card', …)`，含主体图标、Risks 悬停提示、「始终允许」第 3 按钮与 Enter/Esc 快捷键），不再自绘 Codex 风格授权卡；视觉 1:1 聚焦于 ActivityRow 与 BrowserUseCard。
- 授权持久化：「始终允许」借鉴 `dsh-cua` 的 profile-scoped `storageDomain` + `revoked/revision` 模式，支持撤销即时失效，会话级授权放在内存（D5）。
- 交互入口（D12）：确认卡和授权卡经 `userQuestions.ask`（`intent.kind='approval'`，`id` 用 `cxu-` 前缀）发起，底层复用并合并 A/B 的 `approval.mjs` 与 `BrowserAccessBroker`，由轻薄的 `conversation.composer` chain 桥接到 `conversation.approval.card`；`ctx.approval.request` 只用于沙箱提权（它在 `approval=never` 下会自动拒绝）。
- `settings.section`：电脑操控（win32 权限状态 `sessionLocked/captureAvailable/elevated`、已授权应用列表和撤销、overlay 强调色、`appearance` 切换、本机资源开关、Esc 中断说明）和浏览器（默认浏览器 backend、已授权站点、扩展诊断）。
- **验收**：workspace-write 和 danger-full-access 两种模式的审批矩阵测试全部通过；原生 `conversation.approval.card` 渲染与交互（含 Risks 提示、「始终允许」与撤销）在 web/desktop 实测通过。

### P5 · （v1.1，已决定延后）DSH 内置浏览器作为 IAB backend（7 天）
- 参考 C 的 webview 驱动（lease、`capturePage`、`executeJavaScript`、`sendInputEvent`），实现兼容 `cua.getTab` 子集的 IAB adapter，在同一个 REPL 中通过 backend 选择。
- 在 `sidebar.right` 叠加 Codex 风格工具栏（32px 高、地址栏、前进/后退、刷新）。
- 限制：Web 构建中是跨域 iframe，只支持 tabs/focus；仅 Desktop 版完整可用。

### P6 · 视觉回归与 QA（贯穿各阶段，收尾 3 天）
- `scripts/visual/harness.html`：在 DSH 主题变量环境中用 fixture props 挂载各组件；对照 `S7-static-spec.md` 做几何/配色/比例断言 + 自回归快照对比（D14）。
- 开发期校验（子代理）：在 web profile 页面中刷新后截图（D7）；覆盖 zh/en、亮/暗。
- 最终验收（用户）：在 desktop profile 中做视觉验收和 E2E，覆盖 3 档 DPI 和 Electron 专属路径（webview、原生 overlay）。
- 生命周期回归：取消、超时、turn/end、会话切换、插件停用时，worker、管道和 overlay 都能清理干净。

### P7 · 文档与发布（2 天）
- README、DETAIL（单图）、自绘 icon、third-party-notices（只引用本机 Codex 运行时，不打包）和 validation.md。
- 打 tgz，用 `dsh plugin add` 安装，重启后验证；给出 A/B 用户的迁移指南。

**工期**：单人约 5–6 周；按 §6 分工并行约 3–4 周，P5 不计入。

---

## 6. Agent Team 实施分工（不相交写域）

**角色（D8）**：

| 角色 | 职责 |
|---|---|
| 用户 | 产品决策、视觉验收、E2E 测试（desktop profile） |
| lead（主 Agent） | 架构与技术选型、接口契约、任务拆分与派发、代码审阅与质量把关（check/test/diff）、TRACKER 维护 |
| 子代理 | 全部编码实现、单元测试、开发期 web profile 截图自检；按工作包写域工作，完成后向 lead 汇报证据 |

| 工作包 | 负责范围（write scope） | 依赖 |
|---|---|---|
| WP-1 Host 核心 | `src/index.mjs`、`src/config.mjs`、`src/host/**`、`src/shared/**` | P0 |
| WP-2 电脑运行时 | `src/computer/**`、`test/computer-*` | WP-1 的 ipc/pools 接口 |
| WP-3 浏览器运行时 | `src/browser/**`、`test/browser-*` | WP-1 的 ipc/pools 接口 |
| WP-4 设计系统与卡片 | `client/src/{tokens.css,primitives,computer,browser,feed.ts}`、`assets/**` | S1–S3 |
| WP-5 授权与设置 UI | `client/src/{approval,settings}/**` | S6、WP-1 审批接口 |
| WP-6 QA 与视觉回归 | `scripts/visual/**`、`test/visual/**`、`docs/validation.md` | S7 |
| WP-7 文案与文档 | `locale/**`、`docs/**`（research 除外）、README | 持续 |

先由 Lead 定义并冻结 §9 的三份接口契约（P0 结束时完成），各工作包随后并行。集成方负责审阅总 diff，并运行 `check`、`test` 和视觉回归。

工作包的认领、进度和证据都记在 [TRACKER.md](TRACKER.md)。会话内的 team task 看板只在当前会话有效，开工时从 TRACKER 导入本阶段未完成项，收工时把结果写回 TRACKER。

---

## 7. 风险与对策

| 风险 | 对策 |
|---|---|
| Codex Store 升级导致路径、协议或特性门控变化（`codex-browser-use-tinysky`、Statsig） | 动态发现加版本指纹；doctor 报告版本；运行时 API 封装在 adapter 层；CI 中保留 fixture 测试 |
| S2/S3 不可行（卡片读不到结构化结果，或没有旁路通道） | 退回方案：解析 render 文本中的标记行，最终态只显示结果截图（失去实时帧） |
| 私有 `CODEX_HOME` 影响 helper 或鉴权（S4） | 不可行时保留 Codex 默认英文 overlay，只在文档中说明 |
| 无 Shadow DOM，样式会互相污染 | 全部类名加 `cxu-` 前缀，Token 限定在 `.cxu-root` 作用域内，不覆盖 `--dsw-*` |
| 与 A/B/C 同名工具冲突 | 启动时检测并 fail-closed；提供迁移文档；C 的 `builtin_browser` 不重名 |
| 版权和商标 | 不打包任何 OpenAI 资源；美术自绘；文案改写。产品名可以含「Codex」（D6：插件复用 Codex 的 CUA 运行时），但须在 README/DETAIL 标明「社区插件，非 OpenAI 或 DeepSeek 官方」，且不使用 OpenAI/ChatGPT 的 logo |
| DSH 版本升级导致 Slot 变化 | 依赖的 Slot 写入清单，并在启动时自检；`dsh.bundle` 锁定版本范围 |

---

## 8. 已定决策（2026-11-28 确认）

| # | 决策 | 结论 | 影响的阶段 |
|---|---|---|---|
| D1 | 卡片配色 | 提供配置项 `appearance: codex \| host`，**默认 `codex`**（Codex Token 1:1）；`host` 模式只保留 Codex 尺寸和动效，颜色继承 `--dsw-alias-*` | P2 tokens.css 需同时产出两套映射；P4 设置页加切换 |
| D2 | 字体和美术 | **默认只用系统字体和自绘资源**（可分发）；另设默认关闭的开关 `assets.useLocalCodexAssets`，开启后由 Host 从本机 Codex 安装目录读取字体和雪碧图，以 base64/blob 形式提供给页面，不随包分发 | P2 SpriteIcon/字体加载需支持两种来源；P7 文档写明风险 |
| D3 | 与 A/B 插件的关系 | 统一插件**取代** `dsh-codex-browser-use` 和 `dsh-codex-computer-use`；检测到同时安装时 fail-closed，并提供迁移指南（旧配置键自动别名） | P1 冲突检测；P7 迁移文档 |
| D4 | IAB（P5） | **延后到 v1.1**，v1 不包含 | v1 工期不计 P5 |
| D5 | 是否改用官方 `computerUse` provider 模式 | **继续路线 A（自有 `codex_computer_*` 工具），不注册官方单槽**；官方 Windows 支持开发中、槽名硬编码互斥、权限页在 Windows 不可达且 sky→CuaBackend 缺口大。低成本吸收 `intent.kind='approval'`、win32 权限语义与 `storageDomain` consent 存储模式（详见 [S5-provider.md](spikes/S5-provider.md)） | P0、P1、P4 |
| D6 | 产品名 | 允许含「Codex」（插件复用 Codex 的 CUA 运行时）；须标明社区插件，不用 OpenAI/ChatGPT logo | P7 |
| D7 | 验证环境 | 开发期用 `dsh --profile web` 的带 token URL 做渲染验证；最终面向 desktop profile，由用户验收 | P0、P6 |
| D8 | 角色分工 | 用户：产品决策、视觉验收、E2E；lead：架构选型、工程质量、进度追踪；子代理：全部编码实现（见 §6） | 全部 |
| D9 | 卡片元数据载体 | 走 `output.presentationMeta` → `block.meta.cxu`（模型不可见）；render 只放模型文本/图片，实时帧字节不进 meta | P1、P2、P3 |
| D10 | LiveFeed 通道 | v1 用 `ctx.webServer` 精确路由 + `requestRejection` 鉴权的 long-poll；不用 `ctx.connection.rpc`（安装版激活报错） | P1、P3 |
| D11 | IPC 细节裁定 | 旧 `timeoutMs` 两侧回填并按范围夹紧+warn；强退用 `taskkill /T /F` 并以 exit+返回码为判据；交互后用剩余预算且保底 10 s；派发后审批超时一律停 worker | P1 |
| D12 | 人工交互入口 | `confirm:true`、应用授权、站点授权统一走 `userQuestions.ask`（`intent.kind='approval'`）+ 自有 composer chain（`priority:-1`，按 `cxu-` 前缀接管）；`ctx.approval.request` 仅用于沙箱提权 | P1、P4 |
| D13 | 授权卡外观（用户拍板） | **所有授权卡与确认卡统一直接复用 DSH 原生提权卡片 `conversation.approval.card`**（`renderFactorySlot`，含主体图标、Risks 提示、「始终允许」与快捷键），不再自绘 Codex 风格授权卡；像素级 1:1 精力集中于对话流的 ActivityRow 与 BrowserUseCard | P0（S6c）、P4、S7 |
| D14 | S7 金标准方式（用户拍板） | **P0-S7 改为基于 `.research/codex-asar/webview/` 的静态代码/CSS 推演**（产出 `S7-static-spec.md`），不提前手工在 Codex 采集截图集；自动化回归改为对照静态规格断言 + 自回归快照，最终观感由用户在 P2/P3/P6 实机视觉验收（D8） | P0（S7）、P2、P3、P6 |

新决策先追加到 [TRACKER.md](TRACKER.md) 的决策日志（D15 起编号），影响规格时再同步修改本文件对应章节。

---

## 9. 接口契约（P0 结束时冻结）

以下三份契约是各工作包并行开发的边界，P0 结束时写入 `docs/contracts/` 并冻结。冻结后的修改必须在 TRACKER 决策日志中登记，并通知所有受影响的工作包。

| 文件 | 内容 | 生产方 → 消费方 |
|---|---|---|
| `contracts/ipc.md` | Host↔worker 消息（call / result / error / approval / elicitation / turn-ended / shutdown / feed）、字段、超时与暂停计时、错误 `stage`/`code` 枚举 | WP-1 ↔ WP-2、WP-3 |
| `contracts/livefeed.md` | 通道形式（S3 结论）、订阅键（sessionId + callId）、事件类型（action-start / action-end / frame / cursor / handoff / status）、帧格式与限流、断线重连与降级 | WP-2、WP-3 → WP-1 → WP-4 |
| `contracts/card-meta.md` | 卡片从工具结果中读取的结构化字段（surface、action、app、status、handoff、frameRef、cursor）、承载位置（S2 结论）、版本号 | WP-1 → WP-4、WP-5 |
