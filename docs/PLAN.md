# dsh-codex-computer-use-unified 插件开发计划

> 目标：在 Windows 上复用本机 Codex Desktop 运行时（`@oai/sky`、`@oai/browser-desktop`），为 DeepSeek Harness（DSH 0.2.2-rc.5）提供桌面与外部浏览器操控。对话流使用 DSH 宿主风格，桌面状态栏和光标由原生 helper 绘制（D27）。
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
| `docs/PLAN.md`（本文件） | 稳定架构规格：架构、工具/技能面、阶段概要、风险、决策、契约索引 | 决策变化时，并注明决策号 |
| [TRACKER.md](TRACKER.md) | 活跃状态索引：当前状态、活跃待办链接、决策日志、待定问题、近期会话 | 每次会话 |
| `docs/tickets/*.md` | 渐进式单任务 Ticket（D16）：单任务的根因、写域、实施规格、验收与交付证据 | 新阶段开工前按需创建，完工填证据 |
| `docs/diagnostics/*.md` | 实机对照与架构诊断快照（如 [2026-12-01-codex-parity.md](diagnostics/2026-12-01-codex-parity.md)） | 只增不改 |
| `docs/archive/*.md` | 已收官版本的历史追踪归档（如 [v1.0-tracker.md](archive/v1.0-tracker.md)） | 版本收官时只读归档 |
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

1. 允许只读访问 `~/.codex` 与 Codex 安装目录（调研/对照原生插件与日志，以及宿主进程只读镜像原生 `computer-use`/`chrome` Skill 至插件私有运行数据目录，D17/D23），严禁写入或修改；插件运行时仍须使用插件数据目录内的独立私有 `CODEX_HOME`，不依赖也不污染 `~/.codex`。
2. 不打包、不提交任何 OpenAI 专有资源（字体、雪碧图、插画、图标 SVG、解包代码、原生 Skill/文档镜像）；`.research/` 和 `docs/research/assets/` 不进仓库、不进 tgz。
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
| F5 | 原生 `cua_repl` 实际通过 `nodeRepl.rpc("sky" \| "browser", ...)` 在单进程内分流两套服务（2026-12-01 复核，D19），并非原生不可共存；但本插件仍**主动保留两个独立 worker 进程**作为安全/故障与生命周期边界（桌面单 owner vs 浏览器每会话 ≤8、各自独立的 `CODEX_HOME` 与 `BrowserAccessBroker`），同时抽取共享的 `NodeReplHost` + `ReplEvaluator` 底座供两侧复用 | 保留双独立 worker 进程隔离，同时统一 `nodeRepl` 协议与 REPL 评估基础设施 | 03 §0-4/6；P9 调研 |
| F6 | 浏览器链路硬依赖 `BrowserAccessBroker`（Ed25519 命名管道授权，默认拒绝） | 原样迁移，不重写 | 03 §0-5 |
| F7 | DSH 已有官方 `computerUse` 独占单槽和 `dsh-cua`（授权卡、权限页），目前仅启用 darwin，Windows 支持在官方开发中 | **D5 已定：继续自有工具，不占单槽**（详见 [S5-provider.md](spikes/S5-provider.md)）；低成本吸收其 `intent.kind='approval'`、win32 权限语义与 `storageDomain` 授权存储模式 | 03 附录 A、S5 |
| F8 | 插件 asset 路由只服务 svg/png/webp/jpg，woff2 会 404；页面没有 CSP，也没有 Shadow DOM | 字体只能用 base64/blob 加载；所有类名统一加 `cxu-` 前缀 | 04 §5 |
| F9 | Codex 的字体（OpenAI Sans）、雪碧图、插画、图标 SVG 都是专有资源 | **不能随包分发**。Token、尺寸、动效和交互可以 1:1 还原，美术资源需要自绘 | 02 §5.2 |
| F10 | 运行时路径带 Store 版本号，WindowsApps 目录受 ACL 保护，插件文件有签名清单 | 运行时只能动态发现、只读引用；升级时自动重新发现 | 01 §6 |

> [!IMPORTANT]
> **D27 外观范围**：桌面状态栏、虚拟光标和点击高亮由本机 Codex helper 绘制。DSH 对话中的活动行、浏览器预览卡片与右侧预览栏跟随宿主的主题和字号。截图复用宿主图片画廊，缺少画廊时使用缩略图。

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
    TOOLS["工具注册 + Skill 镜像 + 生命周期"]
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
│   ├── host/               # tools.computer / tools.browser / skills / native-skills / lifecycle / screenshots / status / livefeed / settings-api / ui-assets / conflicts
│   ├── shared/             # ipc / pools / approval / discovery / images / errors / frame-codec / logging
│   ├── computer/           # worker / controller / app-consent / sky-loader / overlay-config
│   └── browser/            # worker / node-repl-adapter / repl-eval / browser-cua / access-broker / elicitation / frames
├── client/src/             # Client 半源码（TSX）→ esbuild → lib/client.js（__ModuleLoader__ 格式，React 外部化）
│   ├── tokens.css          # --cxu-* 映射到 DSH 宿主主题（D27）
│   ├── primitives/         # Shimmer、Reveal、Disclosure、AgentCursor
│   ├── computer/           # ActivityRow、activity-map.ts（action → 文案 key）
│   ├── browser/            # BrowserUseCard、Preview、HandoffCTA
│   ├── approval/           # AppApprovalCard、SiteAccessCard
│   ├── settings/           # ComputerUseSection、BrowserSection
│   └── feed.ts             # LiveFeed 订阅
├── lib/client.js           # 构建产物（gitignore，但必须进 tgz）
├── assets/                 # 自绘浏览器预览光标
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

## 4. 技能与工具面（对齐原生 Codex Skill 与双侧兼容层，D19/D23）

| 入口 | 来源 | Client 视图 | 备注 |
|---|---|---|---|
| 原生 Skill 运行时镜像：`codex-computer-use` / `codex-browser-use`（P9-01 起建，P10-01 按 D23 切换，D26 改为纯 Skill 入口） | 子插件 `ctx.plugin({inject:['skills']})` + `registerProvider`（唯一源自本机 Codex Desktop，无降级回退） | —（进入 `<available_skills>`、`skill()` 与 `/` 技能触发） | 宿主进程在沙箱外只读镜像本机 Codex 的 `plugins/computer-use` 与 `plugins/chrome`（排除 `plugins/browser` IAB）至 `<pluginDataDir>/native-skills/<codexVersion>/`；不修改镜像原文，在 `provider.get()` 正文顶部动态注入精炼 DSH 宿主适配头（映射工具名、`title`、`confirm:true` 与 `status/stop`）。注册名保持 `codex-computer-use` / `codex-browser-use` 且不注册同名斜杠指令（D26，避免 `/` 菜单重复与行首抢占）；`toolActivation: 'skill'`（默认）下按 `when`（`skill()` 结果或 `skill-invocation`）解锁对应工具集，缺 `skills`/`skill` 工具时自动降级常驻 |
| `codex_computer_js`（P9-02 起建，P10-03 按 D23 统一至受控 `sky`） | 新增（对称 `codex_browser_js`） | ActivityRow（流式读取 `title` 为主摘要） | 独立 computer worker 内的加固持久 JS REPL（前置必填 `title`；P10 彻底统一为受控 `import("@oai/sky")` → `sky.*`，对齐原生 `computer-use/docs/api.md` Window2/3 契约，不再保留 `globalThis.cua` 双接口；截图自动发射附件、返回轻量化元数据） |
| `codex_computer_status` / `codex_computer_stop`（P9-02，D19） | 新增（对称 `codex_browser_status`/`_stop`） | 紧凑 ActivityRow | 仅只读环境诊断与显式停止 worker（不诱导常规必走） |
| `codex_computer_read` / `codex_computer_action`（旧工具，D19） | B（默认隐藏：`computer.legacyTools: false`） | ActivityRow（历史日志永久保留 toolview） | 显式开启 `computer.legacyTools: true` 时注册；并入 P8 修复（`text_mode: 'focus'` 默认、控件树保留、`query`、`set_value` 预检、错误根因、`paste`/`get_window`/`disable_diff`） |
| `codex_browser_setup` / `_status` / `_stop` | A | 紧凑 ActivityRow | 保持兼容；精简描述并补齐结构化 `output.schema` |
| `codex_browser_js`（P10-04 按 D23 衔接原生 `control-chrome`） | A | **BrowserUseCard**（支持流式 `title`） | 一次调用对应一张卡片，卡片内按动作刷新帧；补齐前置 `title`、结构化 `output.schema` 与词法白名单 `import(".../scripts/browser-client.mjs")` 受控拦截（返回 `{ setupBrowserRuntime: async () => agent }`，保持 `BrowserAccessBroker` 与实时预览流；输出预算提升至 160K 容纳完整 `browser.documentation()`） |
| （P5）IAB backend | C 的思路 | 同上 + 侧栏工具栏 | 作为 `cua.getTab` / `agent.browsers.get("iab")` 的一个 backend 暴露，不新增工具名 |

- v1.0 输出 `output.schema` 为 `{}`；P9 统一补齐结构化对象 `output.schema` 以改善 DSH PTC（`run_code`）SDK 类型提示。卡片需要的**结构化元数据**（surface、action、app、title、status、handoff、cursor、frameRef）继续通过 `output.presentationMeta` → `block.meta.cxu` 传递（D9）；运行态 `title` 由 Client 通过 `block.args.text('title')` 流式读取。
- 审批与安全管线（D12/D20/D22）：敏感应用拦截表（17 条规则）与同步 `ctx.tools.guard()` 最先执行硬拒绝；OTP/表单类 elicitation 一律 fail-closed；`confirm:true` 在任何权限模式下都必须人工确认；在 `danger-full-access + approval=never` 下自动放行常规应用、浏览器访问与站点授权（D22），其他权限/审批模式下严格依赖会话/持久授权或显式配置 `autoApprove.{apps,browserAccess,sites}: true`。
- 配置键保持命名空间形式：`computer.timeoutMs`、`computer.legacyTools`、`browser.timeoutMs`、`*.approvalTimeoutMs`、`toolActivation`、`autoApprove.{apps,browserAccess,sites}`，并兼容读取旧键。

---

## 5. 分阶段计划

### v1.0 已收官基线（P0–P4、P6、P7，详见 [archive/v1.0-tracker.md](archive/v1.0-tracker.md) 与 [validation.md](validation.md)）

| 阶段 | 目标与交付摘要 | 状态 |
|---|---|---|
| P0 · 技术验证 Spike | S1–S7 验证 toolview、presentationMeta、LiveFeed long-poll、私有 `CODEX_HOME` overlay、官方 provider 评估（D5）、原生授权卡复用（D12/D13）与静态规格推演（D14）；冻结三份契约 v1 | ✅ 已完成 |
| P1 · 骨架与运行时迁移 | `package.json` / `cordis.patch.yml`、双独立 worker 池、6 工具 + 2 命令、A/B/C 冲突检测与 `doctor` | ✅ 已完成 |
| P2 · 设计系统与 ActivityRow | `tokens.css`（codex/host 双主题，D1）、自绘雪碧图、ActivityRow（`A-01..15`）与私有 overlay 配置 | ✅ 已完成 |
| P3 · BrowserUseCard 与 LiveFeed | 动作截帧、`/cxu/livefeed/v1`、`BrowserUseCard` / `AgentCursor` / Handoff / Summary、右侧预览栏（`B-01..22`） | ✅ 已完成 |
| P4 · 授权与设置 | 复用 DSH 原生 `conversation.approval.card`、`storageDomain` 持久授权与撤销、电脑/浏览器双 `settings.section` | ✅ 已完成 |
| P6 · 视觉回归与生命周期 QA | pixelmatch + 自动文字 mask、3 档 DPI（Harness + Web 12/12）与 16 项实进程零残留清理回归 | ✅ 已完成 |
| P7 · 文档、发布与启动热修 | `README`、`DETAIL`、自绘资源、`MIGRATION`、`.tgz` 打包安装验证及 `conflicts.mjs` 启动热修（339/339 单测） | ✅ 已完成 |

### P9 · Agent Loop 与原生 Codex CUA 深度对齐（已完成基线，D15/D18–D22）

> 调研与诊断依据：[2026-12-01-codex-parity.md](diagnostics/2026-12-01-codex-parity.md) §4、DSH `0.2.2-rc.5` 源码核实及原生 `@oai/cua/tinyskyAlt` 调研；单任务规格见 `docs/tickets/P9-*.md` 与 `docs/tickets/P8-*.md`（D16）。已收官并合入 `master`（含 D22 实机验收热修），自动化验证 `399/399` 全绿。

- **Wave 1（4 路不相交写域并行）**：
  - **P9-S1（WP-2 Spike）**：实测 computer-only `NodeReplHost` 加载 `@oai/cua/tinyskyAlt` + `@oai/sky/service`（`CUA_REPL_ENABLED_SURFACES=computer`、私有 `CODEX_HOME`、`withSuspendedTimeout`、`end_turn` 暖连接与零残留、受控 facade 隔离），产出 `docs/spikes/P9-S1-cua-computer.md` 定案方案 A/B。
  - **P9-01（WP-1/7）**：实现 `src/host/skills.mjs`（子插件 `ctx.plugin({ inject: ['skills'] })` + `registerProvider` + `createSkillActivationGate`）与 100% 原创内置 Skill 包 `skills/codex-computer-use/`、`skills/codex-browser-use/`（含附属 docs），接入 `package.json` `files` 与 `scripts/check.mjs`（P10-01 按 D23 替换为运行时只读镜像原生 Skill）。
  - **P9-03（WP-1/2/3/5，D20/D22）**：实现 `src/shared/security-policy.mjs`（敏感应用拦截表 + 同步 `ctx.tools.guard()`）、扩展 `config.mjs`（`computer.legacyTools`、`toolActivation`、`autoApprove.sites`），并在 D22 校准完全权限自动放行与默认蓝色保留。
  - **P8-03（WP-1/4，UI 优先合并）**：修复 ActivityRow 4 项渲染缺陷（可读应用名、`failed` 文案与样式、多图层主窗口 `frameRef`、运行态与 `title` 流式展示 `block.args.text('title')`），并提前注册 `codex_computer_js`/`_status`/`_stop` toolview 与 `codex_browser_js` `title` 展示。
- **Wave 2（依赖 `P9-S1` 与 Wave 1 审阅通过）**：
  - **P9-02（WP-1/2/3/4，并入 P8-01/02/04）**：抽取共享 `NodeReplHost` + `ReplEvaluator`，落地 `codex_computer_js` / `codex_computer_status` / `codex_computer_stop`（带前置 `title` 与结构化 `output.schema`）、接入 Skill `when` 动态解锁与 Slash Command 联动、瘦身全量工具 `description`；同步修复 `errors.mjs` 脱敏根因透传、`set_value` 预检及 `computer.legacyTools` 模式下的 `text_mode: 'focus'` / `query` / `paste` / `get_window` / `disable_diff`。
  - **P9-04（WP-2）**：按 `P9-S1` 结论落地 `turn/end` 发送 `end_turn` RPC 暖连接保活（含空闲超时与强制回收），通过全量 P6-04 生命周期零残留回归。
- **验收（P9-G）**：全量单测、视觉/DPI 回归与打包校验全绿。

### P10 · 原生 Codex Skill 运行时复用与双侧兼容层（当前待派发阶段，D23）

> 前置实测依据（2026-12-01，基于 `DSH 0.2.2-rc.5`、`OpenAI.Codex 26.1120.6357.1`、`Node v24.14.0`）：① `dsh-fs-sandbox` 所有三档模式下 `read` 均不受写沙箱拦截且单次上限 50 KB / 2,000 行（远大于原生 `computer-use` 单份 docs 最大 13.9 KB）；② Node v24 默认无 `--experimental-vm-modules`，`vm.Script({ importModuleDynamically })` 直接抛 `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG`，验证通过词法重写 `import(...)` → 白名单 `__cxuImport(...)`（零实验 flag + VM 纵深防御）；③ DSH 工具管线无全局文本截断，`chrome/docs/` 适用 `extension` 文档 + `api.json` 在 160K 预算内可一次性完整输出；④ 现有 `parseSkillMarkdown` 零修改解析两份原生 `SKILL.md`。单任务规格见 `docs/tickets/P10-*.md`（D16）。

- **Wave 1（2 路不相交写域并行）**：
  - **P10-01（WP-1/7）**：新增 `src/host/native-skills.mjs` 沙箱外只读镜像器与 `discovery.mjs` 原生插件目录发现；改造 `src/host/skills.mjs` 唯一读取本机 Codex 镜像（`computer-use` + `chrome`，排除 `browser` IAB，无降级回退），注册名保持 `codex-computer-use` / `codex-browser-use`，`provider.get()` 顶部动态注入精炼 DSH 宿主适配头；删除仓库 `skills/` 目录与 `package.json` `"skills"` 打包项并更新 `scripts/check.mjs`。
  - **P10-02（WP-1/2）**：在 `src/shared/repl-eval.mjs` 现有词法状态机中新增 `rewriteDynamicImports(source)` 与只读白名单 `__cxuImport` 机制，同时兼容电脑侧 hardened VM（`globalThis.*` 持久化 + `{ ... }` 块作用域）与浏览器侧 `node:repl`，保留 VM `importModuleDynamically` 硬拦截纵深防御。
- **Wave 2（2 路不相交写域并行，依赖 Wave 1 审阅通过）**：
  - **P10-03（WP-2/1）**：在 `src/computer/computer-cua.mjs` 构建完整受控 `sky` facade（通过 `import("@oai/sky")` 返回 `{ sky }`，对齐原生 `computer-use/docs/api.md` Window2/3 契约），彻底取代 `globalThis.cua` 双接口；截图自动发射附件且返回轻量化 `screenshots[]` 元数据；完整保留敏感应用硬拦截、窗口校验、D22 权限与 ActivityRow 映射；同步 `tools.computer.mjs` / `status.mjs`。
  - **P10-04（WP-3/1/7）**：在 `src/browser/worker.mjs` 挂载白名单 `__cxuImport`（拦截 `.../scripts/browser-client.mjs` 返回 `{ setupBrowserRuntime: async () => agent }`，保持 `BrowserAccessBroker`、授权与实时预览流）；[node-repl-adapter.mjs](../src/browser/node-repl-adapter.mjs) 输出预算升至 `160_000` 保证原生 `browser.documentation()` 完整无截断；同步更新工具描述、用户文档与 locale，完成全量回归与打包交付。
- **验收（P10-G）**：`build:client` + `build:harness` + `check` + `npm test` + 3 档 DPI 矩阵 + `doctor` + 打包不含任何 `skills/` 校验全绿，交付用户 Desktop 终验（`U4/U5`）。

### P11 · DSH 宿主风格与设置精简（D27）

- 紧凑工具行沿用调用摘要，接入轨迹跳转和宿主图片画廊。浏览器预览卡片及右侧栏随 DSH 主题和字号变化。
- 移除外观选择、本机 Codex 界面资源开关和资源加载通道。旧值在升级时忽略，桌面状态栏和强调色继续可配置。
- 实施与验收见 [TRACKER.md](TRACKER.md) 的 P11 节。

### P8 · 旧离散工具与实机缺陷治理（D18：已拆解并入 P9 Wave 1/2 协同交付）

- `P8-03`（ActivityRow 渲染与 `title` 流式展示）前置至 Wave 1 独立交付。
- `P8-01`（观测默认 `text_mode: 'focus'` 保留 worker 控件树 + `query` + 放宽 `type_text` 焦点门槛 + 清理废步诱导）、`P8-02`（脱敏根因透传 + `set_value` 预检 + 提示去重）、`P8-04`（`paste` 含剪贴板保护 / `get_window` / `disable_diff`）与 `P9-02` 同写域（`controller.mjs`/`tools.computer.mjs`/`errors.mjs`），合并至 Wave 2 由同批实现一次收口，避免两次重写冲突。

### P5 · （v1.1，D4 已延后）DSH 内置浏览器作为 IAB backend（7 天）

- 参考 C 的 webview 驱动（lease、`capturePage`、`executeJavaScript`、`sendInputEvent`），在同一个 REPL 中作为 `cua.getTab` 的 IAB backend 暴露，并在 `sidebar.right` 叠加 32px 工具栏；开工前按 D16 拆 Ticket。仅 Desktop 版完整可用。

**工期**：v1.0（P0–P4、P6、P7）已收官；P9（含 P8 合并项）按 Wave 1/2 并行约 5–7 天；P5（IAB，7 天）其后推进。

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
| AX 树体积膨胀与 WinUI3 重复节点（P8/P9） | 主路径 `codex_computer_js` 走 Window3 AX diff 与 JS 侧按需筛选；旧离散工具保留 worker 内部完整控件树以支持 `element_index` 与 `set_value` 预检，Host 默认 `text_mode: 'focus'` + `query` 过滤输出 |
| 电脑侧 REPL 进程/沙箱越权与最小 profile 缺 `skills`（P9/P10） | 保留双独立 worker 进程隔离（F5/D19）；电脑侧 hardened VM 通过词法重写 `import()` 仅白名单放行 `'@oai/sky'` 返回受控 `sky` 桥接（同时保留 VM `importModuleDynamically` 硬拦截、禁止 `codeGeneration`、不暴露 `BrowserAccessBroker`）；`skills` 通过子 `ctx.plugin({ inject: ['skills'] })` 注册，缺 `skills`/`skill` 工具时 `when` 自动降级为直接可用 |
| 原生 Codex Skill 升级漂移或目录缺失（P10，D23） | 镜像器按 Codex 版本号原子同步并在缺失/解析失败时明确日志报错、跳过注册（不设静默回退掩盖问题）；单测保留双原生目录结构的 fixture 校验；未来 Codex 切换 `unified-computer-use` 时通过显式报错第一时间定位 |
| 原生 `control-chrome` 首次文档输出体积大导致截断重试（P10-04） | DSH 工具管线无全局文本截断；`node-repl-adapter.mjs` 输出预算提升至 `160_000` 字符并在 P10-04 实测 `browser.documentation()` 展开字节数与开场 token |
| Helper 跨轮保活导致孤儿进程或状态串扰（P9-04） | 先经 `P9-S1` Spike 实测 `end_turn` 清理与空闲超时回收，必须通过 P6-04 全量 16 项生命周期/退出零残留回归才允许合入 |

---

## 8. 已定决策（2026-11-28 确认）

| # | 决策 | 结论 | 影响的阶段 |
|---|---|---|---|
| D1 | 卡片配色（D27 取代） | 原方案提供 `appearance: codex \| host`。D27 统一使用 DSH 宿主主题 | P2、P4、P11 |
| D2 | 字体和美术（D27 取代） | 原方案提供本机界面资源开关。D27 移除开关与资源加载通道，界面使用宿主字体和自绘资源 | P2、P7、P11 |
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
| D15 | 实机对照修复与 Agent Loop 对齐排期（2026-12-01） | 基于实机对照原生 Codex 日志诊断与 DSH Agent Loop 审查，新增两阶段排期：**P8（v1.0.1，零破坏兼容）** 优先修复上下文 5× 膨胀、错误根因吞没、ActivityRow 渲染缺陷（应用名/`failed`/主帧）与过死焦点门槛；**P9（v1.1）** 补齐 `ctx.skills` 渐进式 Skill、电脑侧持久 REPL（`codex_computer_js`）+ Toolsets/PTC 对齐、独立应用授权边界与 helper 暖连接评估（工具兼容与权限细则由 TRACKER `Q3–Q5` 待用户拍板） | P8、P9、§4、§9 |
| D16 | 文档冷热分离与渐进式 Ticket 治理（用户同意，2026-12-01） | v1.0 已收官条目与旧日志归档至 `docs/archive/v1.0-tracker.md`；实测诊断沉淀至 `docs/diagnostics/`；新阶段待办开工前按单任务拆为 `docs/tickets/<ID>-*.md`（子代理在各自 ticket 填写交付证据，避免并发改 `TRACKER.md`），主 `TRACKER.md` 与 `PLAN.md` 保持轻量索引 | §0.2、§5、TRACKER、AGENTS.md |
| D17 | `~/.codex` 访问边界修订（用户拍板，2026-12-01） | **允许只读访问 `~/.codex`**（用于调研、对照原生 Codex 插件与实测日志分析），仍严禁任何写入/修改；插件运行时仍使用插件数据目录的独立私有 `CODEX_HOME`，不依赖也不污染 `~/.codex`，且不打包任何 OpenAI 专有内容 | §0.5、AGENTS.md、P9 |
| D18 | P9 优先排期与 P8 合并治理（用户授权 lead 掌舵，2026-12-01，解决 `Q5`） | 先将 Agent Loop 所需的 Skill、Toolset 与插件架构向原生 Codex CUA 对齐（P9 提至当前活跃阶段）；`P8-03`（ActivityRow 渲染与 `title` 流式展示）作为独立写域在 Wave 1 并行先行，`P8-01`/`P8-02`/`P8-04` 与 `P9-02` 共享 `controller.mjs`/`tools.computer.mjs` 写域，合并至 Wave 2 一次收口；`U4` 与 `U5` 合并终验 | §5、TRACKER |
| D19 | Skill / Toolset 对齐与架构定案（2026-12-01，解决 `Q3`） | ① 原生 `cua_repl` 实为单进程多 service，本插件主动保留双独立 worker 进程隔离（修订 F5）并抽取共享 `NodeReplHost` + `ReplEvaluator`；② 通过子插件 `ctx.plugin({ inject: ['skills'] })` 注册原创内置 Skill `codex-computer-use` / `codex-browser-use`；③ 电脑主工具集升级为 `codex_computer_js`（前置 `title`、受控 `cua` facade）+ `codex_computer_status` + `codex_computer_stop`，旧 `codex_computer_read`/`_action` 经 `computer.legacyTools` 默认关闭（`false`）但永久保留历史 toolview 与冲突检测；④ 默认 `toolActivation: 'skill'`（复刻 `dsh-tool-office` `when` 动态解锁，缺 `skills`/`skill` 工具时自动降级为直接可用），全工具补齐结构化 `output.schema` | §1 F5、§4、P9-01/02 |
| D20 | 审批边界与安全管线对齐（修订 D12，2026-12-01，解决 `Q4`） | 对齐原生 Codex 与 DSH 官方 `dsh-cua`：移除 `app-consent.mjs` 与 `elicitation.mjs` 中 `danger-full-access + approval=never` 的自动免审放行；应用、浏览器访问与站点授权严格依赖会话/持久授权或显式配置 `autoApprove.{apps,browserAccess,sites}: true`；新增敏感应用拦截表（密码管理器、UAC/安全中心、锁屏等）并通过 `ctx.tools.guard()` + worker 受控 facade 双层硬拒绝 | §4、P9-03 |
| D21 | 电脑侧 REPL 方案定案与安全边界（基于 `P9-S1` 实证，2026-12-01） | 采纳**方案 A（原生 `@oai/cua/tinyskyAlt` + `@oai/sky/service` 于独立 computer worker 内）+ Host 受控 facade + 加固 VM/JSON 桥**（VM 内创建包装函数/Promise、JSON 字符串跨界、`codeGeneration: { strings: false, wasm: false }`、拒绝动态 `import()`，杜绝构造器逃逸）；按 `service_info`/`setup.methods` 动态协商 Window2 vs Window3 能力（实机当前为 Window2 fallback，不得硬假设 Window3 `paste`/`disable_diff`）；`@oai/sky/service` 无公开 `close()`，最终清理由 worker 正常退出触发（已实证零残留） | P9-02、P9-04、§4 |
| D22 | 完全权限免审恢复与默认蓝色保留（用户实机验收拍板，修订 D20，2026-12-01） | ① 在 `danger-full-access + approval=never` 下恢复应用授权、浏览器访问与站点授权自动放行（回归 `b5c054c` 体验）；仍保留敏感应用硬拦截表（先于放行）、OTP/表单 fail-closed 与 `confirm:true` 永远询问；② `computer.overlay.accentColor` 未显式配置时**始终默认保留 Codex 经典蓝 `#339cff`**，DOM `--cxu-accent` 在 `appearance: host` 下亦保留 `#0285ff`，不再跟随 DSH 灰色的 `--dsw-alias-border-selected`（`#adb2b8`） | P9-03、P2-06、§4、§8 |
| D23 | 复用本机 Codex 原生 Skill 与双侧兼容层（用户拍板，修订 D19/D21，2026-12-01） | ① 仅复用后两者：本机 Codex Desktop 原生 `plugins/computer-use`（桌面）与 `plugins/chrome`（外部浏览器），继续排除 `plugins/browser`（IAB）；② **无降级回退**：移除仓库内原创 `skills/` 副本与 `package.json` `"skills"` 打包项，由宿主进程在沙箱外只读镜像至 `<pluginDataDir>/native-skills/<codexVersion>/`（不修改原生文件，不入 git/`.tgz`），并在 `provider.get()` 正文顶部动态注入极薄 DSH 宿主适配头；③ **注册名采用方案一**：保持 DSH 注册名为 `codex-computer-use` / `codex-browser-use`（兼顾 Slash 命令与防撞名；电脑侧描述附简明中文触发提示）；④ **电脑侧接口采用方案一**：`codex_computer_js` 彻底统一为受控 `import("@oai/sky")` → `sky.*`（对齐 `computer-use/docs/api.md` Window2/3 契约，不再保留 `globalThis.cua` 双接口）；⑤ 采用词法重写 `import(...)` → 白名单 `__cxuImport(...)`（零 Node 实验 flag + VM 硬拦截纵深防御）同时支持 `@oai/sky` 与 `.../scripts/browser-client.mjs` | §0.5、§4、§5 P10、§7、P10-01..04 |
| D24 | `codex_computer_js` 工具描述与输出渲染对齐原生 `node_repl`（同配置对照实测后用户拍板，2026-12-02） | ① 移除 `codex_computer_js.description` 中「优先用 AX 控件编号」的策略偏向，改为对齐原生 `mcp__node_repl__js` 的 REPL 契约说明（`nodeRepl.write`、默认截屏、`globalThis`、操作策略交原生 Skill）；② `renderComputerJsResult` 对齐原生 `node_repl` 返回格式，仅向模型输出显式 `outputs` 文本与纯图片块（去除外层 JSON 信封、`coordinate_note`、`screenshot_id=` 行与末尾表达式回显；仅在重置/截断/丢帧/实际缩放时附加极简提示，全空兜底 `(no output)`），同时保留结构化 `value` 供 `output.schema` 与 `presentationMeta` 使用 | §4、P10-05、tools.computer.mjs |
| D25 | 电脑侧 Skill 目录描述改为定向替换 `from ChatGPT`（用户拍板，修订 D23，2026-12-02） | 移除 `NATIVE_SKILL_SPECS.computer.descriptionSuffix` 中文后缀与提前暴露的工具名，改为仅定向正则替换 `/\bfrom ChatGPT\b/gu` → `from DeepSeek Harness`（未命中时无损透传原生描述），与原版极简目录风格和浏览器侧保持一致，同时消除宿主身份冲突 | §4、native-skills.mjs、skills.mjs |
| D26 | 彻底移除同名斜杠指令，改为纯 Skill 入口（用户拍板，修订 D19/D23，2026-12-02） | 删除 `src/host/commands.mjs` 与 `registerCommands`，不再注册 `/codex-computer-use` 与 `/codex-browser-use` 指令，同步移除 `createSkillActivationGate` 专供指令的死方法 `activate`；消除 DSH `/` 菜单重复展示与行首指令抢占同名 Skill 的冲突，统一由原生 Skill 触发（用户 `/codex-*-use` 或模型 `skill()`）解锁工具集，状态与停止由设置页及 `*_status`/`*_stop` 工具承担 | §2–§4、index.mjs、skills.mjs、P10-07 |
| D27 | 前端 UI 全面切到 DSH 原生宿主风格并精简双外观/本机资源开关（用户拍板，修订 D1/D2，保留 D22，2026-12-02） | ① 精简移除 `appearance`（`codex\|host`）与 `assets.useLocalCodexAssets` 开关、设置页控件、`/cxu/local-asset/v1`、ASAR 资产读取器与电脑雪碧图动画（`resolveConfig` 对旧配置中残留的 `appearance`/`assets` 宽容忽略并记录 warning）；② 紧凑活动行对齐 DSH 原生 `ToolRow`（13px/24px、行首图标悬停/展开切 chevron、`标题 · 摘要` 双段、纯 CSS 连续 shimmer、DSH `ioCard` + `code` 直显、复用官方 `conversation.images.content` Factory 图片画廊与灯箱、补齐 `inspect` 轨迹跳转胶囊按钮）；③ `BrowserUseCard` 与 `BrowserPreviewPane` 同步切到 DSH 宿主主题配色/字体/圆角/字号；④ 保留桌面原生 overlay 开关、强调色配置与 D22 默认蓝色 | P11-01..03、client/src/**、src/config.mjs、src/host/{ui-assets,settings-api}.mjs |

新决策先追加到 [TRACKER.md](TRACKER.md) 的决策日志（D28 起编号），影响规格时再同步修改本文件对应章节。

---

## 9. 接口契约（P0 结束时冻结）

以下三份契约是各工作包并行开发的边界，P0 结束时写入 `docs/contracts/` 并冻结。冻结后的修改必须在 TRACKER 决策日志中登记，并通知所有受影响的工作包。

| 文件 | 内容 | 生产方 → 消费方 |
|---|---|---|
| `contracts/ipc.md` | Host↔worker 消息（call / result / error / approval / elicitation / turn-ended / shutdown / feed）、字段、超时与暂停计时、错误 `stage`/`code` 枚举（P8 增补脱敏 `cause` 摘要；P9 扩展电脑侧 REPL / `end_turn` 保活契约） | WP-1 ↔ WP-2、WP-3 |
| `contracts/livefeed.md` | 通道形式（S3 结论）、订阅键（sessionId + callId）、事件类型（action-start / action-end / frame / cursor / handoff / status）、帧格式与限流、断线重连与降级 | WP-2、WP-3 → WP-1 → WP-4 |
| `contracts/card-meta.md` | 卡片从工具结果中读取的结构化字段（surface、action、app、status、handoff、frameRef、cursor）、承载位置（S2 结论）、版本号（P8 增补可读应用名/可选 `title` 与主窗口 `frameRef` 约定；P9 适配 `codex_computer_js` 语义标题） | WP-1 → WP-4、WP-5 |
