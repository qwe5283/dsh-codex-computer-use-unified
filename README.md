# dsh-codex-computer-use-unified

在 Windows 上复用本机已安装的 Codex Desktop 运行时（`@oai/cua`、`@oai/sky`、`@oai/browser-desktop` 与配套原生组件），为 DeepSeek Harness（DSH）提供统一的**电脑操控**与**外部浏览器操控**体验，并按原生 Codex CUA 的 Agent Loop 形态对齐 Skill、工具集与授权边界。

> **免责声明**：本插件为社区插件，仅在运行期只读调用用户本机已安装的 Codex 运行时，**不是 OpenAI 或 DeepSeek 官方产品**，亦不包含、不打包、不再分发任何 OpenAI 专有代码、二进制程序、字体、品牌标识或原生 Skill/文档；`codex-computer-use` 与 `codex-browser-use` 两套 Skill 在运行期由宿主进程从本机 Codex Desktop 安装目录**只读镜像**到插件私有数据目录，不随包分发。运行期使用插件数据目录内的私有 `CODEX_HOME`，不读写用户的 `~/.codex`。详情见 [第三方组件说明](docs/third-party-notices.md)。

---

## 核心特性

- **原生 Skill 运行时镜像（D23）**：`codex-computer-use` 与 `codex-browser-use` 两套 Skill **不随插件分发**，由宿主进程在沙箱外**只读镜像**本机已安装 Codex Desktop 的原生 `plugins/computer-use` 与 `plugins/chrome`（明确排除 `plugins/browser` IAB）到 `<pluginDataDir>/native-skills/<codexVersion>/`，磁盘镜像保持原生内容不变，仅在返回给模型的正文顶部拼接精简的 DSH 宿主适配头（工具名映射、`title`/`reset_repl`/`confirm` 约定）。进入 `<available_skills>` 后按需 `skill()` 加载，替代冗长的工具描述；默认 `toolActivation: 'skill'` 下按 Skill 的 `when` 动态解锁对应工具集；宿主缺少 `skills` 服务或 `skill` 工具时自动降级为常驻可用。**无降级回退**：未安装 Codex Desktop 或原生文件缺失时记录错误日志并跳过注册，不回退任何内置文案。
- **电脑侧持久 JS REPL**：`codex_computer_js` 在独立 computer worker 内运行持久 JavaScript，统一为原生入口 `await import("@oai/sky")` → 受控 `sky`（`sky.list_apps()` / `list_windows()` / `get_window_state()` / `click()` 等 Window2/Window3 API），并用加固 VM（`codeGeneration: { strings: false, wasm: false }`、未白名单的动态 `import()` 一律拒绝）+ JSON 字符串桥隔离宿主；每次调用带前置 `title` 作为活动行流式摘要。能力按 `setup.methods` 动态协商 Window2/Window3：Window2 fallback 下 `paste` 退化为 `type_text`、`disable_diff` 不下发。配套 `codex_computer_status`（零 worker 只读诊断）与 `codex_computer_stop`（显式停止并失效旧观察）。
- **浏览器侧持久 JS REPL**：`codex_browser_js` 在同一会话内保持 REPL 变量与标签页绑定，支持前置 `title`，执行期间通过鉴权 long-poll 实时刷新 `BrowserUseCard` 预览帧、代理光标与人工接管态。REPL 直接复用原生 `control-chrome` 流程：`await import("<plugin root>/scripts/browser-client.mjs")` 由白名单解析器返回受控 `setupBrowserRuntime`（返回当前 worker 已挂载 `decorateTab` 与受控 `NodeReplAdapter` 的同一个 `agent`，不重复初始化、不绕过 `BrowserAccessBroker`/`LiveCaptureSession`），其他模块名一律安全拒绝；单次输出预算提升至 160,000 字符，首次连接即可完整输出 `browser.documentation()`。
- **结构化工具输出**：全部工具声明对象化的 `output.schema`（结果、输出流、截图、窗口、能力与状态字段），改善 DSH PTC（`run_code`）的 SDK 类型提示；卡片所需的结构化元数据仍经 `output.presentationMeta` → `block.meta.cxu` 传递（模型不可见）。
- **双运行时隔离**：电脑操控（单主 `SingleOwnerPool`）与外部浏览器操控（每会话独立 `PerSessionPool`，上限 8 会话）运行在独立 Node 子进程中，互不干扰；电脑侧 REPL 与浏览器侧 REPL 分处不同 worker 进程（安全、故障与生命周期隔离）。
- **对话流原生卡片体验**：
  - **电脑操控活动行（ActivityRow）**：紧凑单行展示操作摘要、动画图标与可展开参数/结果/截图详情，运行态标题按 `title` 流式更新，失败态单独标注，支持 `codex` / `host` 双外观与亮暗主题。
  - **浏览器操控卡片（BrowserUseCard）**：执行期间实时推送页面预览帧、代理光标平滑移动、登录/验证码/OTP 人工接管态（`handoff`）、完成后自适应摘要卡（54×36 缩略图）以及右侧栏实时预览面板。
  - **统一审批与设置**：全部应用授权、站点授权、外部浏览器访问授权与 `confirm: true` 敏感操作确认统一复用 DSH 原生审批卡片（带风险提示、防合成点击守卫及按 profile 持久化的「始终允许」/即时撤销），并提供 **设置 → 电脑操控 / 浏览器操控** 双面板。
- **原生桌面状态条中文化**：通过插件数据目录内的私有 `CODEX_HOME` 写入 `computer-use/config.json`，使原生蓝色状态条跟随 DSH 语言（强调色默认保持 Codex 蓝 `#339cff`，仅显式配置时覆盖），**运行时不读写用户的 `~/.codex`**。

---

## 环境要求

- **操作系统**：Windows（仅支持 `win32`）
- **Node.js**：`>= 24.9.0`
- **DeepSeek Harness**：`>= 0.2.2-rc.5 < 0.3.0`（桌面版 `desktop` profile 为最终目标；开发期可用 `web` profile 验证）
- **本机 Codex Desktop**：已安装并包含 `@oai/cua`、`@oai/sky`、`@oai/browser-desktop`、`codex.exe` 与原生插件目录 `resources/plugins/openai-bundled/plugins/{computer-use,chrome}`（已实测适配 Codex Desktop `26.1120.6357.1`：`@oai/sky 0.7.26`、`@oai/browser-desktop 0.1.1`）；两套 Skill 由运行期只读镜像该安装目录得到，未安装时插件只记录错误日志、不注册 Skill（无内置回退）
- **外部浏览器操控前置**：Microsoft Edge 或 Google Chrome 已安装并启用 ChatGPT 扩展，且已注册原生消息宿主 `com.openai.codexextension`

---

## 安装与卸载

> 如果此前安装过旧插件 `dsh-codex-browser-use` 或 `dsh-codex-computer-use`，请先参阅 [迁移指南](docs/MIGRATION.md) 卸载旧包，避免同名工具冲突（fail-closed）。

### 从 `.tgz` 发布包安装（推荐）

```powershell
dsh plugin --profile desktop add "C:\路径\dsh-codex-computer-use-unified-0.1.0.tgz" --ignore-scripts
```

### 从本地源码目录安装

源码安装前需先构建前端客户端产物 `lib/client.js`：

```powershell
pnpm install
npm run build:client
dsh plugin --profile desktop add "C:\路径\dsh-codex-computer-use-unified" --ignore-scripts
```

安装完成后**重启 DeepSeek Harness**。

### 卸载

```powershell
dsh plugin --profile desktop remove dsh-codex-computer-use-unified
```

停用或卸载插件会自动中止在途调用、关闭全部工作进程与 Browser Access 命名管道、清理实时预览通道并移除注册工具。

---

## 使用方式

### Skill 触发（纯 Skill 入口）

本插件采用**纯 Skill 入口**，不再注册同名的斜杠指令（避免 DSH `/` 菜单重复展示与行首指令抢占同名 Skill）：

- **用户输入触发**：在对话框输入 `/codex-computer-use` 或 `/codex-browser-use` 触发 DSH 原生 Skill 注入，同轮自动解锁对应工具集。
- **模型按需触发**：直接描述桌面或浏览器操作任务，由模型按需调用 `skill({ name: 'codex-computer-use' })` 或 `skill({ name: 'codex-browser-use' })`。
- **查看状态与停止**：打开 **设置 → 电脑操控 / 浏览器操控** 查看诊断信息，或通过 `codex_computer_status` / `codex_computer_stop`、`codex_browser_status` / `codex_browser_stop` 工具查询状态与停止当前会话的 worker。

### 注册工具（7 个；开启 `computer.legacyTools` 后 9 个）

| 表面 | 工具名 | 能力 |
|---|---|---|
| 电脑操控 | `codex_computer_js` | 在持久 JavaScript REPL 中通过原生 `import("@oai/sky")` 的受控 `sky` 观察并操作桌面应用，带前置 `title` 与结构化结果 |
| 电脑操控 | `codex_computer_status` | 只读检查 `@oai/cua`/`@oai/sky`、`codex.exe` 与当前 worker，不启动 worker、不访问桌面 |
| 电脑操控 | `codex_computer_stop` | 停止当前会话的电脑 worker，使旧窗口绑定、观察与截图引用失效 |
| 浏览器操控 | `codex_browser_status` | 只读检查 `@oai/browser-desktop`、Edge/Chrome 扩展与原生消息宿主状态 |
| 浏览器操控 | `codex_browser_setup` | 申请外部浏览器访问授权、初始化会话隔离 REPL 并列出可用浏览器与标签页 |
| 浏览器操控 | `codex_browser_js` | 在持久化 REPL 中直接运行原生 `control-chrome` 流程（受控 `import` 白名单 + 预注入 `agent`/`cua`）与 AX 无障碍树操作，并实时回传预览帧 |
| 浏览器操控 | `codex_browser_stop` | 停止当前会话的浏览器工作进程、关闭命名管道并清除会话授权缓存 |
| 旧工具（默认隐藏） | `codex_computer_read` / `codex_computer_action` | v1.0 离散工具，仅 `computer.legacyTools: true` 时注册；历史会话日志的 ActivityRow 永久保留 |

### Skill 与工具解锁

- 两套 Skill（`codex-computer-use` / `codex-browser-use`）来自本机 Codex Desktop 原生插件的**运行期只读镜像**（`<pluginDataDir>/native-skills/<codexVersion>/`，排除 IAB `plugins/browser`），不随插件分发、不做任何内置文案降级；Codex 升级后镜像目录按版本自动重建并清理旧版本，镜像中的 `scripts/browser-client.mjs` 仅为 2 行纯注释占位桩（真实入口由 `codex_browser_js` 的白名单加载器接管）。
- 默认 `toolActivation: 'skill'`：电脑侧与浏览器侧工具分别由 `codex-computer-use`、`codex-browser-use` 两个 Skill 解锁。在本会话调用 `skill({ name: 'codex-computer-use' })` 或在输入框输入 `/codex-computer-use` 触发原生 Skill 注入后，对应工具集即进入模型工具表。
- 需要工具始终常驻（例如自定义提示词或自动化脚本直接调用工具名）时，配置 `toolActivation: 'always'`。
- 宿主缺少 `skills` 服务或 `skill` 工具时，插件自动降级为常驻，不会因最小 profile 丢工具。

### 设置面板

打开 DSH **设置**：

- **电脑操控**：查看 Windows 交互桌面/画面捕获/权限级别及 `@oai/sky` / `codex.exe` 状态、查看物理 `Esc` 中断说明、管理并一键撤销已授权应用、切换卡片外观（`Codex` / `宿主主题`）、配置原生状态条强调色与语言、以及可选的本机资源只读开关。
- **浏览器操控**：查看并切换默认外部浏览器 backend、检查 Edge/Chrome 扩展与原生消息宿主诊断、管理并撤销外部浏览器访问与已授权站点。

---

## 安全模型与权限边界

1. **授权自动放行仅限完全权限（D22）**：会话处于 `danger-full-access` 且审批策略为 `never` 时，应用授权、外部浏览器访问授权与站点授权自动放行（回归 v1.0 体验）；其他权限模式下仍需人工授权，也可显式配置 `autoApprove.{ apps, browserAccess, sites }: true`，或在授权卡上点击「始终允许」。
2. **敏感应用硬拦截**：内置敏感应用规则表（Windows 锁屏/登录界面、UAC 与凭据对话框、Windows 安全中心、任务管理器、密码管理器、认证器）在 Host 侧同步 `ctx.tools.guard()` 与 worker 受控 facade 两层硬拒绝，`confirm: true` 与 `autoApprove` 均不能绕过。
3. **敏感操作强制人工确认**：凡设置 `confirm: true`（付款、删除、提交、账号/安全变更、对外发送等），在包括「完全权限」在内的**所有权限模式下**都强制弹出原生确认卡且不提供「始终允许」，并在捕获期拦截非可信（`isTrusted: false`）合成点击。
4. **凭据与验证码 fail-closed**：遇到登录认证、验证码、一次性口令（OTP）或含表单输入字段的原生 elicitation，一律拒绝自动代填并切换为人工接管（`handoff`）。
5. **默认拒绝的 Browser Access 管道**：每个浏览器会话由 Host 创建独立命名管道与 Ed25519 密钥对，仅在用户授权后按 `(sessionId, turnId)` 签发短期令牌，轮次结束自动撤销。
6. **物理中断与自动清理**：操控桌面期间随时按物理 `Esc` 键即可立即终止本轮操作并锁定本轮；取消、超时、轮次结束、会话切换/销毁或插件卸载均自动释放工作进程、命名管道与临时目录。
7. **不触碰 `~/.codex` 与可选本机资源（D2）**：运行期使用插件数据目录内的私有 `CODEX_HOME`；默认只使用系统字体与自绘资源，`assets.useLocalCodexAssets` 默认关闭，开启后仅只读读取用户本机 Codex 安装目录资源供本地界面渲染，风险与版权边界见 [第三方组件说明](docs/third-party-notices.md)。

---

## 配置参考

下表为内置默认值（`src/config.mjs`）；未写进 `cordis.patch.yml` 的新键同样按此默认值生效。旧顶层键仍可自动回填，对照见 [迁移指南](docs/MIGRATION.md)。

| 配置键 | 默认值 | 说明 |
|---|---|---|
| `toolActivation` | `'skill'` | `'skill'`：按 Skill `when` 动态解锁工具（缺 `skills`/`skill` 时自动降级常驻）；`'always'`：工具始终注册 |
| `computer.timeoutMs` | `30000` | 电脑工具单次执行超时（`1000–120000` ms） |
| `computer.approvalTimeoutMs` | `120000` | 电脑侧审批等待上限（`1–600000` ms） |
| `computer.skyDir` | `null` | 可选覆盖 `@oai/sky` 目录（自动发现） |
| `computer.codexPath` | `null` | 可选覆盖 `codex.exe` 路径（自动发现） |
| `computer.allowedApps` | `[]` | 静态应用白名单；非空时仅允许列表内应用 |
| `computer.observationTtlMs` | `120000` | 观察结果有效期（`1000–600000` ms） |
| `computer.legacyTools` | `false` | 是否额外注册旧离散工具 `codex_computer_read` / `codex_computer_action` |
| `computer.warmHelper` | `false` | 预留的 helper 暖连接保活开关（由 `P9-04` 生命周期回归决定启用策略） |
| `computer.overlay.enabled` | `true` | 是否写入插件私有 `CODEX_HOME` 的原生状态条配置 |
| `computer.overlay.accentColor` | `null` | 状态条强调色（`#rrggbb`）；`null` 时始终使用 Codex 蓝 `#339cff`（不跟随宿主主题色） |
| `computer.overlay.locale` | `null` | 状态条语言（如 `zh-CN` / `en-US`）；`null` 时跟随 DSH |
| `browser.timeoutMs` | `60000` | 浏览器工具单次执行超时（`1000–300000` ms） |
| `browser.approvalTimeoutMs` | `120000` | 浏览器侧审批等待上限（`1–600000` ms） |
| `browser.browserDesktopDir` | `null` | 可选覆盖 `@oai/browser-desktop` 目录（自动发现） |
| `browser.availableBackends` | `'chrome'` | 外部浏览器扩展 backend；v1 自动过滤 `iab` |
| `autoApprove.apps` | `false` | `true` 时跳过应用首次授权；敏感应用拦截与 `confirm: true` 仍然生效 |
| `autoApprove.browserAccess` | `false` | `true` 时跳过外部浏览器访问授权；`confirm: true` 仍然询问 |
| `autoApprove.sites` | `false` | `true` 时跳过站点授权询问；OTP/表单仍 fail-closed |
| `appearance` | `'codex'` | 对话流卡片配色：`'codex'` 或 `'host'` |
| `assets.useLocalCodexAssets` | `false` | 可选只读桥：从本机 Codex 安装目录读取字体/雪碧图，不随包分发 |

---

## 已知限制与路线图

- **Window2 fallback 能力边界**：本机实测 helper 协商为 Window2，受控 `sky` 的 `paste` 会退化为 `type_text`、`disable_diff` 不下发；Window3 专属能力（原生 `paste` 剪贴板恢复、diff 开关）待运行时升级后自动启用。
- **无 Codex 安装时的 Skill 缺失**：两套 Skill 只来自本机 Codex Desktop 原生插件的只读镜像；未安装 Codex 或原生文件缺失时插件不会注册 Skill（仅记录错误日志），此时可配置 `toolActivation: 'always'` 直接使用工具，但不会回退到任何内置 Skill 文案。
- **Windows 原生浏览器 URL 策略停止**：通过电脑操控直接操作部分桌面浏览器时，原生运行时可能因平台 URL 策略限制终止本轮；插件会识别并锁定本轮，请改用 `codex_browser_*` 浏览器操控工具。
- **内置浏览器（IAB backend）**：v1 聚焦外部浏览器扩展操控，DSH 内置浏览器作为 IAB backend 规划在 **v1.1**；当前版本可与 `dsh-sidebar-control` 安全共存。
- **Codex 升级兼容**：运行时与 CLI 均采用动态发现与版本指纹；如本机 Codex Store 升级导致异常，请先运行 `doctor` 诊断。

---

## 诊断与开发验证

```powershell
# 环境与只读双探针诊断（不操作桌面、不连接真实标签页）
npm run doctor
# 或安装后执行：npx dsh-codex-computer-use-unified doctor

# 构建客户端、静态检查与全量测试
npm run build:client
npm run check
npm test

# 视觉回归（需本机 Chrome）
npm run build:harness
node scripts/visual/run-visual-snapshots.mjs
node scripts/visual/run-dpi-matrix.mjs
```

详细验证记录与边界说明见 [docs/validation.md](docs/validation.md) 与 [docs/third-party-notices.md](docs/third-party-notices.md)。
