# 02 · Codex Desktop「电脑使用 / 浏览器使用」前端 UI 调研

> 调研对象：本机安装的 **OpenAI Codex Desktop**（Windows Store 版）
> 包路径：`C:\Program Files\WindowsApps\OpenAI.Codex_26.1120.6357.1_x64__2p2nqsd0c76g0\app\resources\app.asar`
> 版本：`26.1120.50957`（`app.asar/package.json:5`），`codexBuildNumber: 30866`。
> 用途：为 DSH 插件「像素级 1:1 嫁接还原 Codex 电脑使用 / 浏览器使用体验」提供前端契约与视觉规格。
>
> **解包方式**：asar 416 MB，无法用 glob/rg 直接遍历，已用缓存中的 `@electron/asar` 解包到
> `.research/codex-asar/`（仅本地参考，**勿提交**）：
> ```powershell
> node "C:\Users\Wu\AppData\Local\npm-cache\_npx\4b0e2640fe917ac8\node_modules\@electron\asar\bin\asar.mjs" `
>   extract "<...>\app.asar" ".research\codex-asar"
> ```
> 下文渲染层文件均相对 `$WV = .research/codex-asar/webview/`（= asar 内 `webview/`）。
> i18n 原文：`$WV/assets/locales/*.codex-gzip`（gzip JSON 数组，键与译文按索引对齐，见 §3）。
>
> 标记：**✅已核实**＝直接读到实现原文；**🟡推断**＝由已核实事实推出；**❌未核实**＝受只读/无 CUA 会话限制无法确认。

---

## 0. 结论速览（给实现者的 12 条）

| # | 结论 | 证据 |
|---|---|---|
| 1 | 渲染层是一个**完整 ChatGPT/Codex Web 前端**（React + Tailwind v4 原子类 + CSS Modules 哈希类 + `@layer components`），不是轻量壳。要 1:1 复刻必须复用其设计 Token（颜色/圆角/字号/动效）。 | `$WV/index.html`；`$WV/assets/async/4ff0598cbb79.css`（1.5 MB Token+工具类） |
| 2 | **浏览器使用（Browser Use）在对话流里是一张内嵌卡片 `BrowserUseCard`**：顶部一行图标+标题+状态，下方预览截图（默认宽高比 `18/11`，截图加载后自适应），展开时整卡可点开预览；折叠时收成 54×36 缩略图。 | `$WV/assets/async/222374.cadd18b7fb.js`（`wyxm` 模块）、`311901.e504724e2b.js` |
| 3 | **电脑使用（Computer Use）在对话流里通常是「活动行（activity row）」而非卡片**：图标（computer 雪碧图动画 16px）+「Clicking / Clicking in {app}」文本，带折叠箭头。工具名 `computer-use`，走 `$z` 文案格式化器。 | `$WV/assets/async/49792.d8d33ace73.js`（`LFli`/`aCkJ`）、`164460.5848ca7303.js`（`tx`）、`788459.839ee0bb18.js`（`EtR0`） |
| 4 | 电脑使用的**「顶部状态条」其实是原生 Win32 覆盖窗**（`Codex is using your computer` + `Esc to cancel`），由 Swift 助手 `codex-computer-use-swift.exe` 绘制，**不在 DOM 里**。Web 渲染层只往主进程写一份 palette 配置。 | `$WV` 无对应组件；`.vite/build/early-bootstrap-916-*.js`、`resources/cua_node/.../codex-computer-use-swift.exe` 字符串 `WindowsComputerUseOverlay`/`User32OverlayWindow.swift`/`Codex is using your computer` |
| 5 | 权限/授权有三套不同弹窗：①应用级 `computerUseAppApproval`（允许此应用/此对话）②站点级 `browserWebsiteAccess`（允许 origin/任意网站）③浏览器 Web 权限 `browser.permission`（摄像头/定位…允许本次/访问期间/阻止）。 | `263004.c7f30412ec.js`；i18n `composer.*`/`browser.permission.*` |
| 6 | 侧边栏内嵌浏览器（IAB）是**完整浏览器面板**：地址栏、前进/后退/刷新、标注、设备工具栏、标签条、错误页、缩放横幅。工具栏高 32px（`h-8`），容器查询 `@container/browser-toolbar`。 | `$WV/assets/async/994130.9462135a5c.js`；i18n `browserSidebar.*`/`thread.browser.*`/`thread.sidePanel.*` |
| 7 | 运行中文本动画＝**shimmer 文字**：`loading-shimmer-pure-text loading-shimmer-working`，2s `steps(48,end)` 无限循环，渐变 `transparent→highlight→transparent`，`background-size:50% 200%`，位移 -100%→250%。 | `$WV/assets/async/4ff0598cbb79.css` |
| 8 | 卡片的入场动画＝**clip-path 揭示 + 描边扩散**：`@keyframes reveal-OK0imQ`（`inset(0 80% 80% 0 round R)` → `inset(0 round R)`），时长 `.3s ease-out`；伪元素 `outline-n7qGKT` 从 20% 边长扩到 100%+2px。 | `$WV/assets/async/ea279861b3f6.css`（`card-K5wLdN` 等） |
| 9 | 活动行/卡片图标使用**雪碧图逐帧动画**（webp）。computer 图标 90 列×2 行、每行 1.5s、整段 3s，2 组 hold 循环；文件 `$WV/assets/computer.a9bac71475.webp`。 | `$WV/assets/async/07c315b73861.css`（`computer-ughQ3P`） |
| 10 | 光标（浏览器使用「代理光标」）是**data-URI PNG 46×48** + 光晕 `var(--codex-theme-accent-color)`，弹簧动画（scoot/rotate/stretch），浮层 `absolute inset-0 z-20`。 | `$WV/assets/async/994130...`(VSgW data uri)、`111385.fd6068268a.js`(o5q2) |
| 11 | 字体是**专有 OpenAI Sans**（`OpenAISans-Regular/Medium/Semibold.woff2`）+ Carlito + KaTeX；`--font-sans-default` 回退 `-apple-system/ Segoe UI`。版权提示：字体不可直接分发。 | `$WV/assets/OpenAISans-*.woff2` |
| 12 | **可复刻性评估**：卡片/活动行/弹窗/设置页 95% 可用标准 React+CSS 复刻；**唯一硬骨头是电脑使用的原生顶栏覆盖窗与画面串流（WebRTC/noVNC/原生共享纹理）**，DSH 侧需用自绘 DOM 顶栏 + 自有截图流替代。 | 见 §5 |

---

## 1. 交互流程与 UI 组件清单

### 1.1 总览：两种能力在界面上的呈现差异

Codex 把「浏览器使用」和「电脑使用」做成**两种不同的对话流形态**：

| 维度 | 浏览器使用 Browser Use | 电脑使用 Computer Use |
|---|---|---|
| 对话流形态 | **内嵌卡片 `BrowserUseCard`**（带截图预览）| 主要用**活动行 activity row**（图标+文案，可折叠）；另有 PiP/预览面板 |
| 工具调用标识 | `tool.name` 前缀 `browser_*` / server=`browser`；`source.kind="browserUse"` | `tool.name`=`click/type_text/get_app_state/...`；server=`computer-use`；`source.kind="computerUse"` |
| 文案来源 | `browserUseCard.*` + `chatgptConversations.cloudBrowser.inline.*` | `codex.mcpTool.computerUse.*`（`click.active` 等）+ `$z` 格式化器 |
| 图标 | `web-browser-light-12`（12px）/ `pop-out-window-light-24`；后端 CDP 时用浏览器品牌图标 | `computer` 雪碧图（16px 逐帧动画）；备用资产 `assets/app-window-cursor-*.svg`、`application-window-*.svg` |
| 权限弹窗 | 站点授权 `browserWebsiteAccess.*` + Web 权限 `browser.permission.*` | 应用授权 `computerUseAppApproval.*` |
| 运行可视化 | 卡片内 16:9 截图预览 + 代理光标浮层 | 活动行 + 原生顶栏覆盖窗（macOS/Windows）/ 云端 PiP 视频 |

### 1.2 组件清单（渲染层）

| 组件 | 说明 | 关键文件 / 模块 |
|---|---|---|
| **`BrowserUseCard`** | 对话流内嵌浏览器卡片（图标槽/标题/副标题/状态/预览/展开覆盖/handoff 按钮）| `$WV/assets/async/222374.cadd18b7fb.js`（模块 `wyxm`，导出 `BrowserUseCard`）；旧版副本 `311901.e504724e2b.js`、`111385.fd6068268a.js` |
| **`BrowserUsePreview`** | 卡片内截图渲染（宽高比自适应、首帧淡入、加载/失败占位）| 同文件 `b2ot` 模块（`f`=展开浮层, `C`=图片渲染）|
| **`BrowserAgentCursorOverlay`** | 代理光标浮层（弹簧动画、光晕、点击涟漪）| `111385...`（`o5q2` 模块 `O`）、`994130...`（`VSgW` data-uri）|
| **活动行 `ActivityHeader` / `ActivityList`** | 「图标 + 文案 + 折叠箭头」紧凑行；computer/browser 工具复用| `102734.cdd4b920b9.js`（`HBzQ` 模块 `p` / `c`）、`K5Kt`（列表容器）|
| **活动图标交叉淡入 `IconCrossfade`** | 两个图标（original/alternate）横向淡入淡出、雪碧图帧动画| `788459.839ee0bb18.js`（`EtR0` 模块 `P`/`Q`，`R={duration:.15,ease:"easeOut"}`）|
| **MCP 工具调用行 `mcpToolCall`** | 侧边工具调用（含 icon、标题、`detail` 参数、状态）| `407859.bb57f12697.js`（`pmt2` 模块 `m`）|
| **应用授权弹窗 `ComputerUseAppApproval`** | 「允许 ChatGPT 使用 {app} 吗？」+ 允许此对话 / 始终允许此应用 + 风险披露| `263004.c7f30412ec.js`（`QDWt` 等）|
| **站点授权弹窗 `BrowserWebsiteAccess`** | 「允许 ChatGPT 访问 {origin}？」+ 允许此站点 / 允许所有站点 + 风险警告| i18n `composer.browserWebsiteAccess.*` |
| **Web 权限条 `browser.permission`** | 站点权限请求（摄像头/麦克风/定位/剪贴板…）| i18n `browser.permission.*` |
| **内嵌浏览器面板 IAB** | 地址栏 + 导航按钮 + 标注 + 设备工具栏 + 标签条 + 错误页 | `994130.9462135a5c.js`（`ChatGptCloudBrowserSidePanel` / 工具条）、`557371.75f7e88c1a.js` |
| **PiP / 云端电脑查看器** | macOS/云端电脑的画面预览（WebRTC/noVNC），带控制条、休眠/唤醒、接管提示| `728869.3fb9466725.js`、`423400.3be431ee2e.js`（`panel-BDUD_G`）|
| **设置页** | 「电脑操控」「浏览器」两大设置分区 | `721731.277e2d7b04.js`（computerUse）、browserUse 同行内 |
| **原生顶栏覆盖窗** | `Codex is using your computer` + `Esc to cancel` | 主进程写 palette 配置；Swift 助手绘制（非 DOM）|

### 1.3 典型交互流程

**浏览器使用（一轮）**
1. 模型调用 `browser_*` 工具 → 对话流插入 `BrowserUseCard`（status=`active`）。
2. 卡片头部：`web-browser-light-12` 图标 + 标题（`Navigating the browser` / `{browser}` 名 / `In-app browser`）+ 副标题（状态）。运行中标题套 shimmer。
3. 卡片主体：16:9 预览截图（`browser_preview` 事件持续推 `data:image/jpeg;base64`）；图片上方叠代理光标浮层。
4. 若需人工接管：status→`handoff`，头部变「Needs your input」，底部浮出 CTA 按钮（`Complete sign-in` / `Complete verification` / `Take over`）。
5. 完成：status→`completed`，卡片宽度从固定 360px 收成自适应，圆角改 `rounded-lg`，字号变小（summary 形态）。
6. 用户点击缩略图 → 走 `focusBrowserPreview` 聚焦侧边栏 IAB 面板查看。

**电脑使用（一轮）**
1. 模型调用 `computer-use` 工具（`click`/`type_text`/`get_app_state`…）。
2. 对话流插入**活动行**：computer 雪碧图图标 + 文案（如「Clicking」「Clicking in Notepad」「Typing text "…"」），三态（active/completed/failed）决定文案与 shimmer。
3. 首次控制某应用 → 弹出**应用授权弹窗**「允许 ChatGPT 使用 Notepad 吗？」（允许此对话 / 始终允许此应用）。
4. 运行中 Windows 端出现**原生顶栏覆盖窗**（`Codex is using your computer`，Esc 取消）；macOS/云端出现 PiP 预览窗（可 Hide/Move to sidebar/…）。
5. 工具结果里带截图（`get_app_state` 返回截图给模型；用户端通过 PiP/预览看到画面对齐）。
6. 完成：活动行变为完成态文案（「Clicked」），可点箭头展开原始参数/结果。

---

## 2. 视觉规格（尺寸 / 间距 / 圆角 / 颜色 / 字体 / 动效）

> 全部数值来自 `$WV/assets/async/4ff0598cbb79.css`（Token）与各 CSS Module。约定：
> `--spacing: .25rem`（=4px）。故 `w-90 = 90×4 = 360px`、`h-9 = 36px`、`w-13.5 = 54px`、`size-7 = 28px`、`mx-3 = 12px`、`mb-3 = 12px`、`px-3 = 12px`、`py-3 = 12px`、`gap-1.5 = 6px`、`gap-3 = 12px`。

### 2.1 设计 Token（亮/暗）

```css
/* 圆角 */
--radius-md: 8px;      /* .5rem  */
--radius-lg: 10px;     /* .625rem，卡片折叠态/浏览器 summary */
--radius-xl: 12px;     /* .75rem */
--radius-2xl: 16px;    /* 1rem，BrowserUseCard 展开态 rounded-2xl */
--radius-3xl: 20~24px; /* 1.25/1.5rem，设置弹窗 */
--radius-full: 9999px; /* 胶囊按钮/浮动条 */

/* 动效 */
--transition-duration-basic: .15s;   /* 悬停/宽度过渡 */
--transition-duration-relaxed: .3s;  /* 卡片入场/预览淡入 */
--ease-basic: ease;
--ease-enter: cubic-bezier(.19,1,.22,1);   /* cubic-enter：入场减速曲线 */
--cubic-enter: cubic-bezier(.19,1,.22,1);

/* 文本色（亮/暗，light-dark()）*/
--color-text: light-dark(#1a1c1f, #f2f2f2);         /* 主文本 */
--color-text-secondary: light-dark(var(--gray-500), var(--gray-700));
--color-text-tertiary: light-dark(var(--gray-400), var(--gray-600));
--color-codex-description: color-mix(in srgb, var(--color-text) 70%, transparent);

/* 表面/边框 */
--color-surface: light-dark(var(--gray-0), var(--gray-200));            /* 亮 #fff / 暗 #212121 */
--color-surface-elevated: light-dark(var(--gray-0), var(--gray-300));   /* 亮 #fff / 暗 #303030 */
--color-surface-elevated-secondary: light-dark(var(--gray-50), var(--gray-400));
--color-border: light-dark(var(--alpha-10), var(--alpha-12));           /* 亮/暗 10%~12% 黑/白透明 */
--color-media-background: var(--black);                                /* 预览遮罩底 */

/* 灰阶（light-dark 两端）*/
--gray-0:  light-dark(#fff, #0d0d0d);   --gray-25: light-dark(#fcfcfc, #101010);
--gray-50: light-dark(#f9f9f9, #131313);--gray-100:light-dark(#ededed, #181818);
--gray-200:light-dark(#cdcdcd, #212121);--gray-300:light-dark(#afafaf, #303030);
--gray-700:light-dark(#303030, #afafaf);--gray-850:light-dark(#1c1c1c, #dcdcdc);
--gray-950:light-dark(#131313, #f3f3f3);

/* 强调蓝（ChatGPT 蓝）*/
--blue-400: #0285ff;  --blue-500: #0169cc;
--color-blue: var(--blue-400);
--codex-theme-accent-color: var(--codex-base-accent, var(--app-color-accent-blue));
```

**字体**
```css
--font-sans-default: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
--font-ui-family: inherit;   /* 实际渲染用打包的 OpenAI Sans */
--font-mono-default: ui-monospace, "SFMono-Regular", "SF Mono", menlo, consolas, "Liberation Mono", monospace;
/* 内置字体文件（assets/） */
/* OpenAISans-Regular.b55d597a01.woff2  49 KB
   OpenAISans-Medium.bb7acdf308.woff2   51 KB
   OpenAISans-Semibold.ba1cdafb47.woff2 56 KB
   carlito-latin-400/700-normal.woff2（数学/回退）  KaTeX_*（公式） */
```

**字号**
```css
--text-heading-app: 28px;                 /* 设置页 h1 */
--text-control-label: 13px;               /* 行副标题：字重510 行高18px 字距-0.08px */
--text-size-chat: var(--codex-chat-font-size);   /* 对话正文字号，Win 默认 16px，可 13/14 */
--text-sm: 12~13px; --text-xs: 11~12px;
```

**开关（Switch/Toggle）**
```css
--switch-track-width: 32px; --switch-track-height: 19~20px;
--switch-thumb-size: 16px; --switch-thumb-offset: 2px;
--switch-thumb-shadow: 0 1px 2px #0003;
--switch-thumb-color: light-dark(#fff, var(--gray-1000));
/* 选中态轨道=强调色（截图里为 ChatGPT 蓝） */
```

### 2.2 `BrowserUseCard`（核心卡片）

文件：`$WV/assets/async/222374.cadd18b7fb.js`（`wyxm` 模块，React 函数 `j`），样式 `ea279861b3f6.css`。

**结构 / 尺寸**
- 外层 Card：`flex max-w-[min(100%,…)] flex-col overflow-hidden font-sans text-default`。
  - 展开态 `variant="browser-preview"`：`rounded-2xl`（16px）+ `border border-default` + `bg-surface-elevated`。
  - 折叠态 `variant="browser-summary"`：`rounded-lg`（10px）+ `bg-surface-elevated-secondary/50`。
  - 卡片总宽：展开 `w-90`＝**360px**；折叠 `w-full`（在活动行里自适应）。`max-w-90`。
- 头部行（`fLcv.Ni` 组件）：
  - `variant=browser-preview`：`gap-3 py-3 ps-3 pe-3`（12px 内边距，gap 12px）
  - `variant=browser-summary`：`pe-5`（右侧 20px）
  - 标题：`truncate text-default text-size-chat font-medium leading-tight`
  - 副标题：`truncate text-secondary text-control-label font-normal`（13px/18px/510/-0.08px）
- 图标槽（`iconSlot-sxU1Q8`）：
  - 有预览：`h-9 w-13.5`＝**36×54px**（`flex shrink-0 items-center justify-center`）
  - 无预览：`size-7`＝**28×28px**
  - 折叠缩略图本体：`width: calc(var(--spacing) * 13.5)`＝54px，`aspect-ratio: 3/2`，`border-radius: var(--radius-lg)`＝10px，`inset-block: auto 50%`，`transform: translateY(50%)`。
- 预览区：
  - 容器 `previewSpace-mZE60A`：`display:grid; grid-template-rows:1fr; overflow:clip`（折叠时 `grid-template-rows:0fr`）。
  - 内边距 `previewSizer-hUIkNM`：`mx-3 mb-3`（左右下各 12px）。
  - 预览框 `preview-qL3NW0`：`width: calc(100% - 24px)`、`inset-block-start:0`、`inset-block-end:12px`、`inset-inline-start:12px`；`overflow:hidden; border:1px solid var(--color-border); background:var(--color-surface); border-radius:inherit`；展开时 `rounded-2xl`（16px）。
  - 宽高比：默认 **`18 / 11`**（JS `useState` 初值 `"18 / 11"`），截图加载后按图片真实比例更新（`aspectRatio`）。
  - 图片：`object-fit: contain`（展开）/ `cover`（折叠缩略图），`bg-surface`，首帧 `fadeFirstFrame-jTueSy`（`opacity` `.3s ease-out`，`@starting-style` 从 0）。
- 状态文案（`<span class="sr-only">` 供无障碍）：
  `{status, select, active{In progress} handoff{Waiting for you} completed{Completed} other{Inactive}}`，`failed` 时显示 `Failed`。
- handoff（等待人工）CTA：
  - 覆盖层 `absolute inset-0 flex items-end bg-media-background/20 px-3`
  - 内层 `w-full pb-3`，过渡 `transition-transform duration-relaxed ease-out`，`starting:translate-y-full`
  - 按钮：`Button color="outlineSurfaceRaised" size="detailAction"`，`pointer-events-auto w-full`，文案 `whitespace-normal`
  - 图标：`ChatGptCloudBrowserSidePanel` 用的 36×36 ChatGPT 云图标 `/assets/...`（内联 SVG，见 `247450.3d944214e8.js`）
- 展开预览覆盖（点击缩略图）：`BrowserUsePreview`（`b2ot.f`）在 `absolute inset-0` 用 spring `{duration:.3, ease:"easeInOut"}` 淡入；占位用 `pop-out-window-light-24` + 「Browser open in side panel」。
- 悬停/焦点提示：Chrome 后端时头部末尾显示外链图标（`$XR`），透明度 0→100（hover/focus-within）。

**动画**
```css
.card-K5wLdN{ transition: width var(--transition-duration-basic) var(--ease-enter),
                         border-radius var(--transition-duration-basic) var(--ease-basic); position:relative;
             --browser-card-reveal-radius: var(--radius-2xl); --preview-resize-ease: ease-in; }
.summaryFrame-tU41Rl{ --browser-card-reveal-radius: var(--radius-lg); }
.collapsed-yzvSNg{ --preview-resize-ease: var(--ease-enter); }
.preview-qL3NW0{ transition-property: width, aspect-ratio, border-radius; }
.entrance-WPfB5D{ animation-name: reveal-OK0imQ; animation-duration: var(--transition-duration-relaxed); animation-timing-function: ease-out; }
@keyframes reveal-OK0imQ{ 0%{ clip-path: inset(0 80% 80% 0 round var(--browser-card-reveal-radius)); }
                          to{ clip-path: inset(0 round var(--browser-card-reveal-radius)); } }
/* 伪元素描边扩散 */
.entrance-WPfB5D:after{ content:""; position:absolute; inset:-1px auto auto -1px; border:inherit;
                        animation-name: outline-n7qGKT; }
@keyframes outline-n7qGKT{ 0%{ width:calc(20% + .4px); height:calc(20% + .4px); }
                           to{ width:calc(100% + 2px); height:calc(100% + 2px); } }
/* 折叠时预览 -->
   .collapsed-yzvSNg .preview-qL3NW0{ width: calc(var(--spacing)*13.5); aspect-ratio:3/2; border-radius:var(--radius-lg); pointer-events:none; }
   .turnEnded-yb5lie ... { transition-duration: 0s; }   /* 回合结束后取消过渡 */
@media (prefers-reduced-motion: reduce){ …animation:none; transition:none; }
```

**运行中 shimmer 文字**（标题在 active 态）
```css
.loading-shimmer-pure-text,.loading-shimmer{
  --loading-shimmer-default-duration: 2s;
  background: var(--shimmer-text-secondary)
    linear-gradient(to right, transparent 0%, var(--shimmer-contrast) 40%, var(--shimmer-contrast) 60%, transparent 100%);
  background-size: 50% 200%; background-position: -100% 0; background-repeat: no-repeat;
  animation: steps(48,end) infinite loading-shimmer;
  animation-duration: var(--loading-shimmer-duration, 2s);
  -webkit-text-fill-color: transparent; background-clip: text; display:inline-block;
}
@keyframes loading-shimmer{ 0%{background-position:-100% 0} to{background-position:250% 0} }
.loading-shimmer-working{ --loading-shimmer-base: var(--color-text-secondary); --loading-shimmer-highlight: var(--color-text); }
```

### 2.3 活动行（Activity Row，电脑使用主形态）

文件：`$WV/assets/async/102734.cdd4b920b9.js`（`HBzQ` 模块，`p` 行、`c` 行+body、`k` 折叠体）。

- 行容器：`group/activity-header relative inline-flex min-w-0 max-w-full self-start items-center gap-1 p-0 text-start`
- 文本：`shrink truncate text-size-chat`（配 `text-text-tertiary/90 group-hover/activity…` 变主色）
- 折叠箭头：`icon-2xs`＝**14×14px**，`text-tertiary`，展开时 `rotate-90`；仅 hover/focus 可见（`opacity-0 … group-hover/activity-header:opacity-100`）
- 图标：`icon-xs`＝**16×16px**
- 行内 gap：`gap-1`＝4px
- 折叠体容器：`AnimatePresence`，高度 `0 ↔ height`、`opacity 0↔1`，`transition = mf.X7`（spring，细节见模块 `V8uZ`）；`overflow:hidden`，展开后 `overflow:visible`
- 列表容器（`K5Kt`）：`spacing:"activity"`，`variant=steps` 时 `steps-SF26rj`；`default` 时 `pt-3`（顶部 12px）；缩进 `indented-NdDHUk`
- 文案富文本用 `<action>…</action> <detail>…</detail>` 结构（action 主色、detail 次要色），例如「Ran command」/「Running {command}」。
- 时长文案：`Working for {time}` / `Worked for {time}`。

### 2.4 活动图标雪碧图（computer 逐帧动画）

文件：`$WV/assets/async/07c315b73861.css`；
图标资产：`$WV/assets/computer.a9bac71475.webp`（83 KB，雪碧图）。

```css
.icon-LnM9nj{ width:16px; height:16px; display:inline-flex; position:relative; vertical-align:middle; }
.viewport-Cr_m53{ width:100%; height:100%; overflow:hidden; }
.rows-zGFWQj{ width:100%; height:calc(100% * var(--rows)); }
.frames-EwrXvD{ width:calc(100% * var(--columns)); height:100%;
  animation:across-cvFKib var(--row-duration) steps(var(--columns), end) infinite;
  background-color: currentColor; mask-size:100% 100%; mask-repeat:no-repeat; }

.computer-ughQ3P{ --columns:90; --rows:2; --row-duration:1.5s; --loop-duration:3s; }
.computer-ughQ3P .strip-TPL9eN{ animation-name:hold-computer-qDW1RO;
  animation-duration:var(--loop-duration); animation-timing-function:step-end; }
/* hold-computer 关键帧：0→23.9% 单行扫 43 帧；50% 切到第二行；再扫一遍；100% 回到 0 */
@keyframes hold-computer-qDW1RO{
  0%{ animation-timing-function:steps(43,end); transform:translate(0%); }
  23.8889%{ transform:translate(-47.7778%); }
  26.6667%{ animation-timing-function:steps(40,end); transform:translate(-53.3333%); }
  48.8889%{ transform:translate(-97.7778%); }
  50%{ transform:translateY(-50%); }
  52.7778%{ animation-timing-function:steps(77,end); transform:translate(-5.55556%,-50%); }
  95.5556%{ transform:translate(-91.1111%,-50%); }
  to{ transform:translate(0%); }
}
/* 其它（备用）：history 90×1/1.5s、code-thinking 100×1/1.667s、memory 90×1/1.5s、reading 90×1/0.6s、web-search、navigate、image-generation 100×4… */
```
图标交叉淡入（`EtR0.P`）：original/alternate 两图标叠放，`transition-opacity duration-basic ease-out`，交替时另一图标用 `motion` spring；未激活时仅显示 original。

### 2.5 代理光标浮层（Browser Use 光标）

文件：`111385.fd6068268a.js`（`o5q2` 模块 `O`/`d`），光标图 `VSgW`＝**data:image/png;base64…**（46×48 PNG，`994130...`/`612930...` 同源）。

- 浮层：`div.pointer-events-none absolute inset-0 z-20 overflow-hidden`（`data-testid="browser-agent-cursor-overlay"`）
- 渲染：`(0,i.nD)(el, { assetUrl, glowColor: "var(--codex-theme-accent-color)", onArrived })`
- 运动模型（`setState`）：弹簧（`response/dampingFraction`）驱动 `positionX/Y`、`rotation`、`scootAxisRotation`、`scootStretch`、`stretch`、`visibility`；移动 <196px 用「scoot」小步挪动，否则走贝塞尔路径；`thinkStartedAt` 驱动 12.5° 摆动；`transform: translate3d(x-12px,y-12px,0) rotate/scale…`，`filter: blur(0~5px)`，`opacity: 0~1`（淡入淡出）。
- 到达回调：`dispatchMessage("browser-use-cursor-arrived", { conversationId, moveSequence })`

### 2.6 云端电脑查看器 / 控制条（PiP、visor）

文件：`423400.3be431ee2e.js`（控制条组件）、`a1794cadfda4.css`。

- 面板 `panel-BDUD_G`：`gap:8px; width:max-content; padding:calc(10px+4px) 16px 10px; font-size:14px; font-weight:400; line-height:20px; letter-spacing:-.14px;`
- 浮动胶囊 `floating-S14ZxV`：`border-radius: var(--radius-full); color: var(--color-text)`；背景 `floatingBackground-N22f8V`：`inset:4px 0 0; border-radius:full; background:var(--color-surface); box-shadow:0 4px 16px #0000000d; border:1px solid #0d0d0d0d`
- visor（顶部贴合态）`visor-K8r2VW`：`min-width:min(241px,100%); border-radius:0 0 16px 16px`；左右「燕尾」用 `mask-image:url(/assets/554fbf102026.svg)`、`064b456caede.svg`（`17px` 宽，`transform-origin:top`，`transition .14s ease`）；`colorWash` 动画 `.42s cubic-bezier(.22,1,.36,1)`
- 按钮 `button-AExgvV`：`height:32px; font-weight:590; padding:8px; border-radius:round`
- 状态点 `dots-AkIZB1 > span`：`4×4px` 圆点，错峰动画（`dot-OTedtR` 1.4s）
- 画面 `videoSurface-LFC3S0`：`border-radius:11.628px`（容器≥48rem 时 23px）；阴影 `0 4px 16px #0000000d`（接管态切换更重投影）
- 控制条配色由 `controlColors` 传入：`--computer-control-background` / `--computer-control-foreground`（工作台用 `--codex-theme-accent-color` 混色 22%，见 `workSurface-I5wAyQ`）
- 接管提示浮层：`absolute inset-x-4 top-4 z-10 flex justify-center` + `level:"info"` 的 Banner（`Another viewer has taken over control` / `{name} has taken over control`）

### 2.7 内嵌浏览器工具栏（IAB）

文件：`994130.9462135a5c.js`。

- 工具条容器：`@container/browser-toolbar flex h-8 min-w-0 items-center gap-1.5 px-2 text-default select-none`（高 **32px**，gap 6px，左右 8px）
- 导航组：`flex w-max shrink-0 items-center gap-1.5`（≥`@3xl` 变 grid 自动列）；后退/前进 `Button color="ghostActive" radius="full"`，刷新/停止 `Button size="toolbar" radius="full"`
- 地址栏：`group/address-bar`；安全指示图标 hover 才显示（`opacity-0 group-hover/address-bar:opacity-100`）；不安全时显示「Not secure」+ 警告图标
- 地址栏展开宽度：`w-7`(28px)→`w-[104px]`（有内容时），`transition-[width] duration-basic`
- 错误页：`browserSidebar.loadError.*`（DNS/证书/超时/代理/防火墙…）
- 缩放横幅 `browserSidebar.zoomBanner.*`（放大/缩小/重置）

### 2.8 应用授权弹窗（Computer Use App Approval）

文件：`263004.c7f30412ec.js`。

- 标题：`Allow ChatGPT to use {appDisplayName}?`（`composer.computerUseAppApproval.title.chatgpt`）
- 风险披露（正文，`--color-codex-description`）：
  `computerUseAppApproval.disclosure`＝「Computer Use lets ChatGPT use apps on your computer. It may take screenshots of app contents while working…」
- 主按钮：`允许此对话`（`action.approve`）；次按钮：`始终允许`（`action.alwaysApprove`）
- 结构用通用 `ApprovalCard`：`title` / `reason` / `toolParams`（可折叠 `Show details`/`Hide details`/`Show N more items`）/ `riskLevel`（`high` 时显示 `Elevated Risk` 徽标）
- 与 MCP 工具参数折叠：`composer.mcpToolCallApproval.toolParam.expand/collapse`、`more/less`

### 2.9 站点授权弹窗（Browser Website Access）

- 标题：`Allow ChatGPT to access {origin}?`（`browserWebsiteAccess.title.chatgpt`）
- 按钮：`Cancel` / `Allow for this site` / `Allow for all sites`
- 升权二次确认（允许任意网站时）：`Allow ChatGPT to interact with any website without asking?` + 风险警告 `This setting has elevated risks for your data. <learnMoreLink>Learn more</learnMoreLink>` + 按钮 `Cancel` / `Allow any website`

### 2.10 设置页

**「电脑操控」**（`721731.277e2d7b04.js`，`settings.computerUse.*`）— 已截图（`assets/codex-settings-computer-use.jpg`）：
- 页面标题 `电脑操控`，副标题 `管理 ChatGPT 如何使用你电脑上的其他应用程序`
- 分区「始终允许的应用」（`Always-allowed apps`，空态「暂无」）
- 分区「控制」：Google Chrome（安装 / 未安装扩展程序）、Microsoft Edge（管理 / 已安装 + 显示/隐藏 @Edge 引用开关）、Microsoft Excel、Microsoft Word、任意应用（Computer Use 总开关）
- 设置项开关：蓝色（`--color-blue`≈#0285ff）轨道 32×20、白圆 16px
- 面包屑：`Computer use`；导航项：`电脑操控`

**「浏览器」**（`settings.browserUse.*`）— 已截图（`assets/codex-settings-browser.jpg`）：
- 页面标题 `浏览器`，副标题 `管理你的 Browser Use 偏好设置和网站访问权限。`（`policyAuthoring.subtitle`）
- 顶部总开关：`浏览器` / `让 ChatGPT 控制内置浏览器`
- 「常规」：网页 URL 和链接打开位置（下拉：ChatGPT / 默认浏览器）、本地 URL 打开位置、显示完整网址、浏览数据（清除浏览数据/管理/批注截图）
- 其他分组：自动填充和密码、书签、扩展、权限（站点权限矩阵）、下载、浏览历史、开发者模式、导入浏览器数据
- 权限列表项：`broswerSettings.breadcrumb.siteSettings.*`（摄像头/麦克风/定位/通知/JavaScript…）

**设置弹窗外壳**：`width:min(92vw,1200px); height:min(85dvh,784px); border-radius:var(--radius-3xl); outline:.5px solid var(--color-border); backdrop-filter: blur(3px)`（`settings-dialog*`）。

---

## 3. i18n 文案（中英原文）

> 英文取自 bundle 内的 `defaultMessage`；中文取自 `$WV/assets/locales/zh-CN.keys.*.codex-gzip`（解包后 gzip JSON，键/值按索引对齐）。
> 完整导出见 `.research/i18n-computeruse-en.txt`、`.research/i18n-ui-zh.csv`（本地参考）。

### 3.1 电脑使用工具文案（`codex.mcpTool.computerUse.*`）

| key | en | zh-CN |
|---|---|---|
| `click.active` | Clicking | 正在点击 |
| `click.activeWithApp` | Clicking in {appName} | 正在 {appName} 中点击 |
| `click.completed` | Clicked | 已点击 |
| `click.completedWithApp` | Clicked in {appName} | 已在 {appName} 中点击 |
| `drag.active` / `.activeWithApp` | Dragging / Dragging in {appName} | 正在拖动 / 正在 {appName} 中拖动 |
| `drag.completed` / `.completedWithApp` | Dragged / Dragged in {appName} | 已拖动 / 已在 {appName} 中拖动 |
| `getAppState.active` / `.activeWithApp` | Looking / Looking at {appName} | 正在查看 / 正在查看 {appName} |
| `getAppState.completed` / `.completedWithApp` | Looked / Looked at {appName} | 已查看 / 已查看 {appName} |
| `pressKey.active` / `.activeWithApp` | Pressing key / Pressing key in {appName} | 正在按键 / 正在 {appName} 中按键 |
| `pressKey.completed` / `.completedWithApp` | Pressed key / Pressed key in {appName} | 已按下按键 / 已在 {appName} 中按下按键 |
| `scroll.active` / `.activeWithApp` | Scrolling / Scrolling in {appName} | 正在滚动 / 正在 {appName} 中滚动 |
| `scroll.activeWithDirection` | Scrolling {detail} | 正在向{detail}滚动 |
| `scroll.activeWithDirectionAndApp` | Scrolling {detail} in {appName} | 正在 {appName} 中向{detail}滚动 |
| `scroll.completed*` | Scrolled … | 已滚动 / 已向{detail}滚动… |
| `setValue.active` / `.activeWithApp` | Setting value / Setting value in {appName} | 正在设置值 / 正在 {appName} 中设置值 |
| `setValue.activeWithText` | Setting to “{detail}” | 正在设为“{detail}” |
| `setValue.activeWithTextAndApp` | Setting to “{detail}” in {appName} | 正在 {appName} 中设为“{detail}” |
| `setValue.completed*` | Set value / Set to “{detail}”… | 已设置值 / 已设为“{detail}”… |
| `typeText.active` / `.activeWithApp` | Typing text / Typing text in {appName} | 正在输入文本 / 正在 {appName} 中输入文本 |
| `typeText.activeWithText` | Typing text “{detail}” | 正在输入文本“{detail}” |
| `typeText.activeWithTextAndApp` | Typing text “{detail}” in {appName} | 正在 {appName} 中输入文本“{detail}” |
| `typeText.completed*` | Typed text … | 已输入文本 … |
| `performAccessibilityAction.*` | Performing accessibility action (in {appName}) | 正在（在 {appName} 中）执行辅助功能操作 |
| `listMacApps` | List Mac apps | 列出 Mac 应用 |
| `unknownApp` | App | 应用 |

> 工具名→文案 key 的映射（`s` 表，`49792...`）：`list_apps/list_mac_apps→listMacApps`，`click→click*`，`drag→drag*`，`get_app_state/get_state→getAppState*`，`perform_accessibility_action/perform_secondary_action→performAccessibilityAction*`，`press_key→pressKey*`，`scroll→scroll*`，`set_value→setValue*`，`type_text→typeText*`。
> `{appName}` 解析：从 `toolArguments.app/appName/app_name/bundleId/displayName/title…` 里取，Windows 上还认 `process:`、`*.exe`、`Publisher!App`、`Microsoft.AutoGenerated.{GUID}` 形式；取不到则显示 `App`/`应用`。`{detail}`：`targetValue/target_value/text/value` 截断到 48 字符（超出加省略号）；滚动方向 `up/down/left/right`。

### 3.2 浏览器使用卡片 / 云浏览器（`browserUseCard.*` / `chatgptConversations.cloudBrowser.inline.*`）

| key | en | zh-CN |
|---|---|---|
| `browserUseCard.activityState` | {status, select, active {In progress} handoff {Waiting for you} completed {Completed} other {Inactive}} | 处理中 / 等待你操作 / 已完成 / 未激活 |
| `browserUseCard.handoffHeadline` | Needs your input | 需要你操作 |
| `browserUseCard.failedStatus` | Failed | 未成功 |
| `browserUseCard.browserName` | {browser} | {browser} |
| `browserUseCard.loadingPreview` | Waiting for a browser preview | 正在等待浏览器预览 |
| `browserUseCard.noPreview` | No browser preview available | 暂无可用的浏览器预览 |
| `browserUseCard.openInSidePanel` | Browser open in side panel | 浏览器已在侧边面板中打开 |
| `browserUseCard.tabUnavailable` | This tab is no longer available | 此标签页已不可用 |
| `browserUse.handoff.openTab` | Open browser tab | 打开浏览器标签页 |
| `chatgptConversations.browser.preview.iab` | In-app browser | 应用内浏览器 |
| `chatgptConversations.cloudBrowser.inline.activity` | Navigating the browser | （导航浏览器）|
| `chatgptConversations.cloudBrowser.inline.using` | Using ChatGPT's browser | 正在使用 ChatGPT 的浏览器 |
| `chatgptConversations.cloudBrowser.inline.provider` | ChatGPT's browser | ChatGPT 浏览器 |
| `chatgptConversations.cloudBrowser.inline.takeOver` | Take over | 接管 |
| `chatgptConversations.cloudBrowser.inline.completeSignIn` | Complete sign-in | 完成登录 |
| `chatgptConversations.cloudBrowser.inline.completeVerification` | Complete verification | 完成验证 |
| `chatgptConversations.cloudBrowser.inline.open` | Open browser | 打开浏览器 |
| `chatgptConversations.cloudBrowser.inline.finishedBrowsing` | Finished browsing | 已完成浏览 |
| `chatgptConversations.cloudBrowser.inline.imageAlt` | Browser screenshot | 浏览器截图 |
| `chatgptConversations.cloudBrowser.preview.loadFailed` | Couldn't load browser screenshot | 无法加载浏览器截图 |
| `chatgptConversations.cloudBrowser.chatgptControl` | ChatGPT has control | ChatGPT 当前拥有控制权 |
| `chatgptConversations.cloudBrowser.handoff.open` | Open cloud browser | 打开云浏览器 |

### 3.3 应用授权（`computerUseAppApproval`）

| key | en | zh-CN |
|---|---|---|
| `chatgptConversations.computerUseAppApproval.title` | Allow ChatGPT to use {appDisplayName}? | 允许 ChatGPT 使用 {appDisplayName} 吗？ |
| `chatgptConversations.computerUseAppApproval.allowConversation` | Allow this conversation | 允许本次对话使用 |
| `chatgptConversations.computerUseAppApproval.alwaysAllowApp` | Always allow this app | 始终允许此应用 |
| `composer.computerUseAppApproval.title.chatgpt` | Allow ChatGPT to use {appDisplayName}? | 允许 ChatGPT 使用 {appDisplayName}？ |
| `composer.computerUseAppApproval.action.approve` | Allow this conversation | 允许此对话 |
| `composer.computerUseAppApproval.action.alwaysApprove` | Always allow | 始终允许 |
| `composer.computerUseAppApproval.disclosure` | Computer Use lets ChatGPT use apps on your computer. It may take screenshots of app contents while working. You can choose which apps ChatGPT can access, stop actions at any time, and control whether screenshots are used for training. | “电脑操作”可让 ChatGPT 使用您电脑上的应用。运行时，它可能会截取应用内容的屏幕截图。您可以选择 ChatGPT 可访问哪些应用、随时停止操作，并控制屏幕截图是否用于训练。 |

### 3.4 站点授权 / Web 权限（`browserWebsiteAccess.*` / `browser.permission.*`）

| key | en | zh-CN |
|---|---|---|
| `composer.browserWebsiteAccess.title.chatgpt` | Allow ChatGPT to access {origin}? | （允许 ChatGPT 访问 {origin}？）|
| `composer.browserWebsiteAccess.action.allowForSite` | Allow for this site | （允许此站点）|
| `composer.browserWebsiteAccess.action.allowForAnySite` | Allow for all sites | （允许所有站点）|
| `composer.browserWebsiteAccess.confirm.title.chatgpt` | Allow ChatGPT to interact with any website without asking? | （允许 ChatGPT 与任意网站交互而不再询问？）|
| `composer.browserWebsiteAccess.confirm.riskWarning` | This setting has elevated risks for your data. <learnMoreLink>Learn more</learnMoreLink> | （此设置会显著提高数据风险。了解更多）|
| `composer.browserWebsiteAccess.confirm.allowAnyWebsite` | Allow any website | （允许任意网站）|
| `browser.permission.askSite` | {site} wants to | {site} 想要 |
| `browser.permission.allow` | Allow | 允许 |
| `browser.permission.allowThisTime` | Allow this time | 本次允许 |
| `browser.permission.allowWhileVisiting` | Allow while visiting the site | 访问此网站期间允许 |
| `browser.permission.block` | Block | 阻止 |
| `browser.permission.capability.camera` | Use your cameras | 使用你的摄像头 |
| `browser.permission.capability.microphone` | Use your microphones | （使用你的麦克风）|
| `browser.permission.capability.geolocation` | Know your location | （了解你的位置）|
| `browser.permission.capability.clipboard-read` | See text and images copied to the clipboard | （查看复制到剪贴板的内容）|

### 3.5 设置 / 组件杂项

| key | en | zh-CN |
|---|---|---|
| `settings.nav.computer-use` | Computer use | 电脑操控 |
| `settings.nav.browser-use` | Browser | 浏览器 |
| `settings.nav.appshots` | Appshots | 应用快照 |
| `settings.computerUse.subtitle` | Manage how ChatGPT uses other applications on your computer | 管理 ChatGPT 如何使用你电脑上的其他应用程序 |
| `settings.computerUse.install.title` | Control | 控制 |
| `settings.computerUse.allowedApps.title` | Always-allowed apps | 始终允许的应用 |
| `settings.computerUse.allowedApps.emptyTitle` / `loading` | None yet / Loading allowed apps… | 暂无 / 正在加载允许的应用… |
| `settings.computerUse.anyApp.title` / `.description` | Any App / Let ChatGPT control apps on your computer | 任意应用 / 允许 ChatGPT 控制你电脑上的应用 |
| `settings.computerUse.chrome.pluginTitle` / `edge.pluginTitle` | Google Chrome / Microsoft Edge | Google Chrome / Microsoft Edge |
| `settings.computerUse.sounds.foregroundClicks` | Play sounds for foreground clicks | 为前台点击播放音效 |
| `settings.computerUse.sounds.foregroundAndBackgroundClicks` | Play sounds for foreground and background clicks | （前后台点击都播放音效）|
| `settings.computerUse.sounds.off` | Don't play sounds | （不播放音效）|
| `settings.browserUse.policyAuthoring.subtitle` | Manage your Browser Use preferences and site access. | 管理你的 Browser Use 偏好设置和网站访问权限。 |
| `settings.browserUse.general.title` | General | 常规 |
| `settings.browserUse.localUrlOpenTarget.label` | Local URL open destination | 本地 URL 打开位置 |
| `settings.browserUse.browser.clearBrowsingData.label` | Browsing data | 浏览数据 |
| `settings.browserUse.browser.annotationScreenshots.label` | Annotation screenshots | 批注截图 |
| `settings.browserUse.browser.annotationScreenshots.always.label` | Always include | 始终包含 |
| `settings.browserUse.browser.annotationScreenshots.necessary.label` | Only on drag selection | 仅限拖拽选中区域 |
| `settings.browserUse.approval.alwaysAsk.label` | Always ask | 始终询问 |
| `settings.browserUse.approval.neverAsk.label` | Always allow | 始终允许 |
| `composerTips.browserUse.content` | Let ChatGPT navigate websites and take action in your browser. | 让 ChatGPT 浏览网站并在你的浏览器中执行操作。 |
| `composerTips.browserUse.action` | Install extension | 安装扩展程序 |
| `composerTips.computerUse.content` | Control apps on your computer using Computer Use. | 通过“计算机使用”控制电脑上的应用。 |
| `composerTips.computerUse.action` | Set up | 设置 |
| `composer.pluginMention.browserUse.label` | Browser | 浏览器 |
| `composer.pluginMention.computerUse.label` | Computer | 电脑 |
| `computerUse.label` | Computer use | 电脑操控 |
| `codex.localConversation.remoteHostedPip.computerUse` | Computer Use | 计算机操作 |
| `codex.remoteHostedPip.computerUsePreview` | Computer Use preview | 计算机操作预览 |
| `codex.remoteHostedPip.browserUsePreview` | Browser Use preview | 浏览器操作预览 |
| `codex.localConversation.remoteHostedPip.pictureInPicture` | Picture in Picture | （画中画）|
| `codex.localConversation.remoteHostedPip.hideForTask` | Hide for this chat | （为此聊天隐藏）|
| `codex.localConversation.remoteHostedPip.moveToSidebar` | Move to sidebar | （移至侧边栏）|
| `codex.localConversation.remoteHostedPip.moveToFloatingWindow` | Move to floating window | （移至浮动窗口）|
| `restricted.aeonMessaging.usingComputer` | Using computer | （正在使用电脑）|
| `restricted.aeonMessaging.usingBrowser` | Using browser | （正在使用浏览器）|
| `restricted.aeon.computer.humanControl` | You have control | （由你控制）|
| `restricted.aeon.computer.takeOver` / `returnControl` | Take over / Return control | 接管 / 归还控制权 |
| `restricted.aeon.computer.orbitControl` | {orbitName} has control | {orbitName} 拥有控制权 |
| `thread.browser.addressPlaceholder` | Search or enter a URL | 搜索或输入网址 |
| `thread.browser.notSecure` | Not secure | 连接不安全 |
| `thread.browser.captureScreenshot` | Take a screenshot | 截取屏幕截图 |
| `thread.browser.commentModeLabel` | Annotate | 批注 |
| `thread.browser.commentModeTooltip` | Point at items to ask about or change | 指向网页元素以提问或请求修改 |
| `thread.sidePanel.openBrowserTab` | Browser | 浏览器 |
| `thread.sidePanel.openNewTab` | New tab | 新标签页 |
| `thread.sidePanel.toggle` | Toggle side panel | （切换侧边面板）|
| `browserSidebar.zoomBanner.zoomIn/zoomOut/reset` | Zoom in / Zoom out / Reset | （放大/缩小/重置）|
| `browserSidebar.loadError.heading` | This site can't be reached | （无法访问此网站）|
| `appshotAttachment.viewAccessibilityText` | View text | 查看文本 |
| `appshotAttachment.showVisualPreview` | Show screenshot | （显示截图）|
| `composer.appshotCapture.firstUse.title` | Enable Appshots | 启用应用快照 |
| `composer.appshotCapture.firstUse.description` | Appshots let you attach your current window to a message. They include all window text, even what's scrolled out of view. | 应用快照可让你将当前窗口附加到消息中。它们会包含窗口中的所有文本，包括滚动到可见区域外的内容。 |
| `localConversation.working` / `workingFor` | Working / Working for {time} | 处理中 / 用时 {time} |
| `localConversation.workedFor` | Worked for {time} | 用时 {time} |
| `localConversation.userStopped` | You stopped | 你已停止 |
| `browserUseCard.*`（status 见 §3.2） | — | — |

> **原生顶栏覆盖窗文案**（不在 locale gzip 里，写在主进程 + `native-menu-locales/*.json` 缺省回退）：
> `computerUseOverlay.usingComputer` = **"ChatGPT is using your computer"**（代码内硬编码默认值；另有 `Codex is using your computer` 出现在 Swift 助手二进制），
> `computerUseOverlay.escToCancel` = **"Esc to cancel"**。

---

## 4. 数据契约（渲染时依赖的事件 / item 字段）

### 4.1 `codex/toolSurface`（`resultMeta` 里的能力声明）✅已核实

`$WV/assets/async/49792.d8d33ace73.js`（`bwpB` 模块，Zod schema）：

```ts
"codex/toolSurface": oneOf([
  { kind: "browserUse", backend: enum(jL0), browserFamily?: string },   // backend: "iab" | "chrome" | "cdp"
  { kind: "computerUse", app?: null | { kind:"appId", appId:string }
                                         | { kind:"displayName", displayName:string } }
])
```
- `server === "browser-use"` 时判定为 browser 卡片；`server === "computer-use"` 判定为 computer 使用。
- 工具项字段：`item.source.kind`（`"browserUse"` / `"computerUse"`）、`item.source.app`、`item.invocation.server`、`item.invocation.tool`、`item.invocation.arguments`、`item.resultMeta`。

### 4.2 Browser 预览事件（`browser_preview`）✅已核实

`$WV/assets/async/49792...`（`QN5I` 模块）：

```ts
const BROWSER_PREVIEW_KIND = "browser_preview";
// source
{ kind:"browserUse", backend:"iab"|"chrome", browserId:string, browserFamily?,
  history?: { provider:"iab"|"chrome"|"edge", browser_id:string,
              screenshot?: boolean,
              handoff?: { threadId?, tabId:string, providerTabId:string,
                          reason?:"authentication"|"captcha"|"user_requested"|"other" } },
  screenshot?: boolean }
// 帧负载
{ canPersist:true, tabId:string, providerTabId?, url: `data:image/jpeg;base64,…` } // url ≤ 786455 字符
// 流式帧
{ turnId, itemId, server, provider:"iab"|"chrome", browserId, browserFamily?,
  tabId?, providerTabId?,
  screenshotUrl?: `data:image/jpeg;base64,/9j/…` }   // ≤ 65536 字符
```
卡片渲染用它：`preview.imageDataURL`（`<img src>`）、`preview.aspectRatio`（图片自然宽高比，默认 `18/11`）。

### 4.3 电脑使用 / 云电脑画面事件 ✅已核实（部分）

- `computer-use-capture-updated`（IPC 事件名，主进程→渲染层）：截图/画面更新。
- `avatar-overlay-computer-use-cursor-changed`：`{ point: {x,y} }` —— 光标位置。
- `remote-hosted-pip-*`：`{ type:"remote-hosted-pip-video-frame"|"remote-hosted-pip-video-error", threadID, frame: VideoFrame }`（**Web VideoFrame 传输**，经 `MediaStreamTrackGenerator` 送 `<video>`；`728869...`）。
- `browser-use-cursor-arrived`：`{ conversationId, moveSequence }`。
- PiP / viewer：`remoteHostedPIP.setPlacement(conv, "home"|"pinned"|"pet")`、`interactWithPresentation`、`setNativeVideoReady`、`focusBrowserPreview`。

### 4.4 工具活动（activity row）渲染依赖 ✅已核实

- item.type ∈ `exec | patch | web-search | mcp-tool-call | external-event | generated-image | image-view | mcp-server-elicitation | automatic-approval-review | dynamic-tool-call | auto-review-interruption-warning …`（`407859...` 的 `R()` 分支）。
- `mcp-tool-call` 若 `source.kind==="browserUse"` → 用浏览器图标（`useBrowser`/`useCloudBrowser`），`server===computer-use` → 用 `useComputer` 图标（computer 雪碧图）。
- 状态枚举：`active | completed | failed`（可能还有 `following/interrupted`，见 codexTool 系列）。
- 折叠体 `body`（原始参数/结果）与 `disclosure`（展开态与快捷键）由 `HBzQ.c` 组装。

### 4.5 权限请求契约（elicitation）✅已核实

`263004.c7f30412ec.js` 的 `X(e)` 分派 `f.kind`：
`generic | mcpToolCall | userVerification | connectorAuth | browserAuth | formElicitation | openaiForm | legacyOpenAIForm | unsupportedOpenAIForm | toolSuggestion | urlAction`。
- `mcpToolCall` 且 `approval.tool_name === "access_browser_origin"` → 站点授权卡（`origin` / `reason` / `persist`）。
- 其它 MCP 工具 → 通用 `ApprovalCard`（`title/reason/toolParams/persist/riskLevel/approveLabel`）。
- `persist` 决定是否出现「始终允许」（`persist: "always"`）。

---

## 5. 还原难点与注意事项（版权 / 技术可行性）

### 5.1 技术硬骨头（DSH 侧需替代实现）

| 难点 | Codex 的做法 | DSH 复刻建议 | 可复刻度 |
|---|---|---|---|
| **电脑使用「顶部状态条」** | **原生 Win32 覆盖窗**（`codex-computer-use-swift.exe`，`WindowsComputerUseOverlay.swift`/`User32OverlayWindow.swift`），主进程写 palette（accent/ink/surface/方向/文案），Swift 画 `Codex is using your computer` + `Esc to cancel`，`SetWindowDisplayAffinity` 防截屏，`SetWindowPos` 置顶。**不在 DOM**。 | 用 `shell.overlay`（frame 级浮层）自绘一条顶部 DOM 状态条：文案 + Esc 提示 + 停止按钮；配色跟随主题 accent。属常规 DOM，可像素接近。 | 🟢 可等价重绘（非 1:1 原生窗）|
| **电脑使用画面串流** | Windows 走原生共享纹理（`shared-texture.node`）/ 云端走 WebRTC 或 noVNC（`CodexComputerUseViewerTransport`），`MediaStreamTrackGenerator`+`<video>` 渲染 VideoFrame。 | DSH 侧没有原生 CUA 串流；用「工具结果截图」按 1~2 fps 推给 DOM `<img>`（参考 BrowserUseCard 的 `browser_preview` jpeg 帧机制）做「准实时」预览。 | 🟡 可用截图流近似（非流畅视频）|
| **浏览器使用截图帧** | `data:image/jpeg;base64` 帧流（`browser_preview`），卡片用 `<img>` 叠代理光标。 | 完全可复刻：同样用 base64 jpeg 帧 + `<img>` + 自绘光标。 | 🟢 高 |
| **内嵌浏览器（IAB）本身** | Electron `<webview>`/CDP；工具栏是自有 UI。 | DSH 已有 `dsh-client-ui-sidebar-browser`（Desktop `<webview>`、Web `<iframe>`）；把自绘工具栏叠上去即可。 | 🟢 高（工具栏 DOM 复刻）|
| **专有字体 OpenAI Sans** | 打包 3 个 woff2。 | **不可直接分发**（专有）。改用系统字体栈（`-apple-system, Segoe UI, Inter…`）或开源近似（如 `Inter`），字号/字重/字距按 Token 对齐。 | 🟡 需替换字体 |
| **雪碧图动画资产** | `computer.a9bac71475.webp`（90×2 帧）、`browser-preview.webp`、`navigate/web-search/memory…` 多张 webp + CSS 帧动画。 | **不可直接复制**（专有美术）。需自绘等价逐帧/矢量动画（可用 CSS/SVG/Lottie），或做简化版「呼吸/脉冲」动效，保留相同节奏（1.5s/3s、steps）。 | 🟡 需重绘 |
| **设计 Token** | Tailwind v4 + 自建语义 Token（颜色/圆角/动效）。数值可量取。 | Token 是「事实标准」，数值可 1:1 复刻（颜色用 light-dark 双主题）。 | 🟢 可复刻 |
| **React/组件库** | React + Radix（Dialog/Popover/Menu）+ Framer Motion（spring）+ 自研 icon 系统（`ESTr.a` 矢量图标）。 | DSH 前端若也是 React，可直接照搬形态；否则用 DOM + CSS 实现等价。弹簧动画可用 CSS `linear()`/WAAPI spring。 | 🟢/🟡 |
| **云端查看器控制条（visor 燕尾）** | 复杂 CSS mask（`/assets/554fbf102026.svg` 等）+ container query + `@property`。 | 自绘等价「上圆角贴合条」；燕尾可简化为纯圆角胶囊。 | 🟡 可近似 |

### 5.2 版权注意事项（务必遵守）

1. **不要复制专有资源**：`OpenAISans-*.woff2`、`computer*.webp` 雪碧图、`browser-preview.webp`、`dialog-artwork-waiting-computer.png`、`page-artwork-allow-host.png`、`computer-preview.png`、插件 logo（`computer-use-plugin-icon.png`）等均属 OpenAI 专有美术/字体，**不得直接打包进 DSH 插件**。应自绘等价资源（icon 用开源图标集或自绘 SVG；截图/插画用示意占位）。
2. **可以复刻的**：布局尺寸、间距、圆角、配色数值、动效时长/曲线、文案结构（中英文可参考但**建议改写**以免直接抄袭；功能相同的通用词如「允许/取消」不构成侵权）。
3. **品牌词**：`Computer Use` / `Browser Use` / `ChatGPT` 是 OpenAI 商标，DSH 插件应改用自有名称（如「电脑操作」「浏览器操作」）。
4. **字体**：优先系统字体或 OFL 授权字体；切勿随包分发 OpenAI Sans。
5. **图标 SVG**：bundle 内图标多为内联 SVG（`body:'<path …>'`），属专有设计，**不要逐路径抄**；用相似语义的开源图标重画。

### 5.3 建议的 DSH 落地映射（结合 `04-dsh-platform.md`）

| Codex UI | DSH 扩展点 |
|---|---|
| 对话流工具卡片（BrowserUseCard / activity row）| `tool.call.toolview`（按工具名替换，`priority:-1`）|
| 应用/站点/权限弹窗 | 组件内自绘 Dialog（无专用槽，放在 toolview 内或 composer 附近）|
| 内嵌浏览器面板 | `sidebar.right.pane.tab` + `dsh-client-ui-sidebar-browser` |
| 顶部「正在使用电脑」状态条 | `shell.overlay`（list，frame 级浮层）或 `conversation.session.header.actions` |
| 运行中 shimmer / 折叠行 | 组件内自绘（Token 复刻）|
| 设置页「电脑操控」「浏览器」 | `settings.section` + `settings.general.item` |
| 截图帧 / 光标 | Host↔Client 自建 RPC（`ctx.connection.rpc`）推 jpeg 帧；光标浮层 DOM 复刻 |

> 注意（来自 `04-dsh-platform.md`）：DSH 工具**无执行期流式进度通道**，只能看到参数流式（preparing）与最终 result。因此「运行中 shimmer + 逐帧预览」在 DSH 需由插件 Host 侧主动发事件（自建 RPC）驱动，不能依赖内置 tool 事件。

---

## 6. 关键文件索引（便于二次核对）

| 用途 | 路径（相对 `.research/codex-asar/`） |
|---|---|
| 主渲染 bundle（含 computerUse i18n、toolSurface、card shell）| `webview/assets/async/49792.d8d33ace73.js`（8.8 MB）|
| BrowserUseCard | `webview/assets/async/222374.cadd18b7fb.js`；副本 `311901.e504724e2b.js`、`111385.fd6068268a.js` |
| 活动行/折叠 | `webview/assets/async/102734.cdd4b920b9.js` |
| 图标交叉淡入 + 雪碧图映射 | `webview/assets/async/788459.839ee0bb18.js` |
| MCP 工具行 | `webview/assets/async/407859.bb57f12697.js` |
| 工具文案组装 | `webview/assets/async/164460.5848ca7303.js` |
| 应用授权弹窗 | `webview/assets/async/263004.c7f30412ec.js` |
| 内嵌浏览器面板 | `webview/assets/async/994130.9462135a5c.js`、`557371.75f7e88c1a.js` |
| PiP / 云端查看器 | `webview/assets/async/728869.3fb9466725.js`、`423400.3be431ee2e.js` |
| 设置页（电脑操控）| `webview/assets/async/721731.277e2d7b04.js` |
| 设计 Token + shimmer + 工具类 | `webview/assets/async/4ff0598cbb79.css`（1.5 MB）|
| 卡片 CSS Module（card-K5wLdN 等）| `webview/assets/async/ea279861b3f6.css`、`3e637eca35ad.css` |
| 雪碧图动画 CSS | `webview/assets/async/07c315b73861.css` |
| 控制条/visor CSS | `webview/assets/async/a1794cadfda4.css` |
| 图标资产 | `webview/assets/computer.a9bac71475.webp`、`browser-preview.15adb50108.webp`、`computer-preview.371e364f6c.png` |
| 字体 | `webview/assets/OpenAISans-{Regular,Medium,Semibold}.*.woff2` |
| 原生顶栏配置写入 | `.vite/build/early-bootstrap-916-47f4a741fd176386.js`（`computer-use-config` / `usingComputer`）|
| 原生覆盖窗实现（字符串）| `resources/cua_node/bin/node_modules/@oai/cua/bin/windows/swift/x64/codex-computer-use-swift.exe` |
| 插件清单（computer-use / browser / unified-computer-use）| `resources/plugins/openai-bundled/plugins/{computer-use,browser,unified-computer-use}/.codex-plugin/plugin.json` |
| 确认策略文档 | `resources/plugins/openai-bundled/plugins/computer-use/docs/confirmations.md` |
| 内置 locale（i18n 原文）| `webview/assets/locales/{keys.*.json.codex-gzip, zh-CN.keys.*.json.codex-gzip}` |
| 原生菜单 locale | `native-menu-locales/zh-CN.json` |

### 附：截图佐证
- **设置 › 电脑操控**：`assets/codex-settings-computer-use.jpg`
- **设置 › 浏览器**：`assets/codex-settings-browser.jpg`

（截图为本机 Codex 运行态只读截取，仅作研究佐证，勿分发。）

---

## 7. 未核实 / 待补（❌）

1. 电脑使用画面在 Windows 上「卡片内是否也有内嵌预览」：主 bundle 中 `computer-preview.png` 仅用于「电脑使用空态/欢迎插画」（`612930...` 的 SVG 时钟场景），对话流里未见独立 `ComputerUseCard` 截图卡；Windows 端似乎用「活动行 + 原生顶栏」而不给卡片内预览，仅 PiP/侧栏给画面。**需在触发一次真实电脑使用后确认**（本次未发起 CUA 会话以免干扰环境）。
2. 原生顶栏覆盖窗的**精确颜色/尺寸/圆角**：palette 从主题 accent 派生（`shouldUseDarkColors`、`ink`、`surface`、`accent`），具体像素值由 Swift 绘制，二进制中仅见结构体名（`OverlayPalette`/`OverlayColor`/`OverlayLayoutDirection`），未提取到默认十六进制值。
3. `BrowserUseCard` 旧版（`111385`/`311901`）与新版（`222374`）在细节（`keepPreviewFrame`、`showPanelPlaceholder`）上略有差异，属不同构建分支；以 `222374` 为主参考。
