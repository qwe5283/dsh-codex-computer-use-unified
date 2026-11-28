# P0-S7 / D14 · ActivityRow 与 BrowserUseCard 静态开发规格

> 对象：本机 Codex Desktop `26.1120.6357.1` 的已解包 `webview/`；结论仅来自静态代码与 CSS，不冒充实机视觉验收。
>
> 用途：WP-4 实现与 WP-6 在 `scripts/visual/harness.html` 中的几何、样式、状态断言。授权 UI 不在本文范围（D13 全部复用 DSH 原生卡）。
>
> 资源边界：下文只记录 DOM 层级、数值、颜色、时序、状态和源码定位；不得复制字体、SVG path、PNG/WebP、雪碧图或大段 bundle 源码。图标与光标必须自绘。

## 0. 最终结论（关闭 02 §7 #1 / #3，并核对 #2）

### 0.1 #1：Windows 电脑使用没有对话流内嵌预览卡分支

**结论：在当前版本的全部可达本地 thread-item 渲染路径中，Windows 电脑使用只产生 ActivityRow/活动组；没有“满足某 Statsig、结果含截图或某工具名就改渲染 ComputerUseCard/内嵌预览”的分支。**

证据链：

1. `407859.bb57f12697.js` 的活动图标分派器（`DWcE._/R`，约 byte 131096–132400）对 `item.type="mcp-tool-call"` 只选择图标：
   - `source.kind==="browserUse"` → 浏览器图标；
   - `source.kind==="computerUse"`、`invocation.server==="computer-use"`（`bwpB.tc`）及兼容 server → `dI55.J.useComputer`。
   此分支不创建预览 DOM。
2. 同一分派器对 `browser-card` 明确返回 `null` 图标；真正的浏览器画面卡由另一层的 `cloudBrowserActivity` 驱动，不是 computer tool result 的备用 renderer。
3. `49792.d8d33ace73.js` 的 `bwpB`（约 byte 5452614）中 `codex/toolSurface` 只提供 `kind/backend/browserFamily/app` 等分组与图标元数据；`computerUse.app` 不参与卡片形态选择。`LFli.$z` 仅生成活动行文案。
4. 全部 webview 中没有 `ComputerUseCard` 组件符号。`computer-preview.png` 的引用位于欢迎/设置等美术路径，不在 thread item 分派器中。
5. `728869.3fb9466725.js` 的 `remote-hosted-pip-*` / `computerUsePreview` 是独立 PiP、侧栏或宿主预览 surface；`812107.6b87b8f01b.js` 的 `computer-use-capture-updated` 是原生捕获/转场监听。二者都不是 ActivityRow 的子树，也不把截图塞入对话流卡片。

因此 WP-2/WP-4 **不得新增条件式 ComputerUseCard**。工具结果截图只能进入 ActivityRow 的可展开详情；运行态桌面顶栏仍由原生 helper 绘制。云端/macOS PiP 不是 Windows 内嵌卡片的反例。

### 0.2 #3：实际挂载 `311901`；`111385` 是 Aeon 副本；`222374` 在本构建中无可达调用点

入口与依赖图：

```text
webview/index.html
  → 六个入口 script + 348410.f0081c7d18.js runtime
  → 260766.9bde9243b2.js（主 conversation/turn renderer）
  → cB = lazy(n.e(311901).then(bind("jl7S")).ChatGptCloudBrowserInlineCard)
  → 311901.e504724e2b.js: jl7S.L
  → 同 chunk 内 wyxm.BrowserUseCard（函数 C）
```

- `260766...` 中 `cB` 的唯一定义在约 byte 328031；`n.e(311901)` 是真实 lazy import。
- 挂载还要求存在 `turn.cloudBrowserActivity`、主 conversation 上下文以及 `oGhM.s` 为真。`oGhM`（`247450.3d944214e8.js`）读取 **Statsig gate `2871250183`**，并附加路由/会话条件。这个 gate 决定“是否出现卡”，**不在三个实现之间做选择**。
- `111385.fd6068268a.js` 由 `197966.289512b605.js` / `741335.68f574941a.js` 的 `AeonMessagingRoomView` lazy path 加载。其 CDP 活动 wrapper 在约 byte 312815 调 `BrowserUseCard`，是受限消息/远程窗口视图，不是主 Windows 对话流分支。
- `222374.cadd18b7fb.js` 虽含 `wyxm.BrowserUseCard`，runtime `348410...` 也有其 JS/CSS 文件名映射（`222374:"cadd18b7fb"` / `222374:"ea279861b3f6"`），但全 `webview/` 无 `e(222374)`、无 `bind("wyxm")` 调用方、无入口 modulepreload。故本构建里它是**不可达拆包产物/死代码，不是 Statsig 实验分支**。
- 三份 `wyxm` 核心状态公式相同，并非两种互相竞争的视觉算法。差异来自外层 wrapper：主路径不传 `keepPreviewFrame`；Aeon 传 `keepPreviewFrame:true`，且父容器为 `mt-3 w-fit max-w-full`。

**对实现的裁定：以 `311901` 的 `jl7S.L → wyxm.C → b2ot.BrowserUsePreview` 为运行路径证据；`222374` 可用于交叉核对，但不得再称“新版实际挂载”。**

关键 props 的真实含义：

- `collapsed = handoffWithoutOpenTarget || (collapsedProp ?? status==="completed")`。
- `summaryFrame = collapsed && keepPreviewFrame!==true`。它只切换 summary 的 10px 圆角/半透底；**不是“保留上一张图片”的开关**。
- 图片自身的 previous/current 双帧切换由 `BrowserUsePreview` 完成，与 `keepPreviewFrame` 无关。
- `showPanelPlaceholder:true` 表示目标已在侧栏：预览上覆盖“Browser open in side panel”，底层对读屏隐藏并暂停装饰动画。`false` 也是有效非空值，会启用首帧淡入；`undefined` 才不包这层逻辑。
- 主 wrapper 不传 `keepPreviewFrame`，传 `showPanelPlaceholder=ew`；Aeon wrapper 传 `keepPreviewFrame:true`，不传 panel placeholder。

### 0.3 #2：`computer-use/config.json` 写入侧规则

来源：`.vite/build/early-bootstrap-916-47f4a741fd176386.js` 的 `oc/od/ou/os`（约 byte 464338–467500）。实际 JSON 只有以下顶层字段：

| 字段 | 精确派生规则 | 与亮/暗主题关系 |
|---|---|---|
| `locale` | trim 后的 `localeOverride` → trim 后的 `app.getLocale()` → `"en"`；保留完整 locale，如 `zh-CN` | 无关 |
| `direction` | `_` 改 `-` 后构造 `Intl.Locale`，读取 `textInfo.direction` 或 `getTextInfo().direction`；仅 `"rtl"` 映射 `rtl`，其他/异常均 `ltr` | 无关，纯 locale 推导 |
| `accentColor` | 显式 theme 为 `light/dark` 时直接使用；`system` 用 Electron `nativeTheme.shouldUseDarkColors`。读取对应 `chromeThemeSetting` 与 `codeThemeSetting`，经主题 resolver 后只取 `.accent` | 强相关 |
| `strings.usingComputer` | native locale JSON 的 `computerUseOverlay.usingComputer`，空串回退 `ChatGPT is using your computer` | 无关 |
| `strings.escToCancel` | native locale JSON 的 `computerUseOverlay.escToCancel`，空串回退 `Esc to cancel` | 无关 |

颜色细节：

- Electron 默认 resolver（`or`）亮/暗 accent 均为 **`#339cff`**；这是原生 overlay 默认值，不等于 DOM 的 `#0285ff`。
- ChatGPT 来源主题（`on`）亮/暗 accent 均为 **`#3a83f7`**。
- 自定义 accent 只接受 trim 后严格 `#RRGGBB`，输出小写；RGBA、短 hex 等不会由 `os()` 接受。
- 主题 resolver 里的 `ink/surface/contrast/fonts` 用于其它 UI 决策，**没有写入此 config**；前端不能据此推导 Swift overlay 的最终尺寸、圆角、阴影或合成后颜色。

locale 文件查找为完整名 `<locale>.json` → 基础语言 `<language>.json`；读取失败/非对象则回退英文硬编码。写入为同目录临时文件后 rename，且同一路径写入串行化。

---

## 1. 共用 Token 与 DSH `host` 映射

### 1.1 固定几何/字体

- spacing 基数 `4px`；圆角 `md=8`、`lg=10`、`xl=12`、`2xl=16px`。
- `basic=.15s`、`relaxed=.3s`；enter 曲线 `cubic-bezier(.19,1,.22,1)`；CSS `ease-out` 为 `cubic-bezier(0,0,.2,1)`。
- `icon-2xs=14×14`、`icon-xs=16×16`、`icon-sm=18×18`。
- 标题：`--codex-chat-font-size`，harness 固定为 `16px`；browser 展开态标题 `font-weight:500; line-height:1.25`。
- Browser 副标题：`13px / 18px / 510 / -0.08px`。
- 通用 `text-xs=11px`、`text-sm=12px`、`text-base=14px`；这些是本 bundle 的值，不套用常见 Tailwind 默认值。
- 默认字体必须走系统栈；OpenAI Sans 只允许 D2 的本机资源开关从安装目录运行时读取，不入包。

### 1.2 Codex 精确色值与 host 建议

| 语义 | Codex light | Codex dark | `appearance:host` 建议 |
|---|---|---|---|
| `text` | `#282828` | `#dcdcdc` | `--dsw-alias-label-primary` |
| `text-secondary` | `#5d5d5d` | `#afafaf` | `--dsw-alias-label-secondary` |
| `text-tertiary` | `#8f8f8f` | `#8f8f8f` | `--dsw-alias-label-tertiary` |
| `surface` / 图片与 CTA 底 | `#ffffff` | `#212121` | `--dsw-alias-bg-base`（CTA 可用 `button-elevated-fill`） |
| `surface-secondary` / 侧栏占位底 | `#f9f9f9` | `#181818` | `--dsw-alias-bg-layer-1` |
| `surface-elevated` / 展开卡 | `#ffffff` | `#303030` | `--dsw-alias-card-fill` |
| `surface-elevated-secondary` / summary 基色 | `#f9f9f9` | `#414141` | `--dsw-alias-bg-layer-2`；再乘 50% alpha |
| `border` | `#0d0d0d1a` | `#ffffff1f` | `--dsw-alias-border-l1` |
| handoff 遮罩 | `#00000033` | `#00000033` | `--dsw-alias-bg-mask-1`，harness 须验证解析后等价 20% 黑 |
| cursor glow | `--codex-theme-accent-color` | 同左 | `--dsw-alias-border-selected` 或插件解析出的 accent |
| focus ring | 主题 ring | 主题 ring | `--dsw-focus-ring-color`，宽度 2px |

注意：summary 的实际背景是基色 **50% alpha**，不是直接取一个不透明灰。所有类名放入 `.cxu-root` 并使用 `cxu-` 前缀；不得覆盖上述 `--dsw-*`。

---

## 2. ActivityRow：DOM、逐元素样式与状态机

### 2.1 证据定位

- `102734.cdd4b920b9.js`：`HBzQ`（header/disclosure）、`MFk9`（icon+summary 组装）、`cKhh`（running/展开状态）、`A7Ss`（高度动画）、`K5Kt`（详情缩进）。
- `102734` 对应 CSS：`5ed60c77375e.css`。
- `49792...`：`LFli.$z` 文案、`wbOy` 节奏扫光；`366996...`：`V8uZ.X7` 展开曲线。
- `407859...`：`DWcE._/R` 选择 `useComputer`；`dI55.J.useComputer` 提供 static original + `computer` alternate。
- `788459...`：`EtR0` crossfade 与 sprite renderer；`07c315b73861.css` 提供帧动画。

### 2.2 逻辑 DOM（WP-4 可换标签，但层级与盒模型须一致）

```text
div.cxu-activity-offset                       # py=0，继承 chat 字号
└─ div.cxu-activity-column                    # flex column, min-width:0
   ├─ div.cxu-activity-header                 # inline-flex, relative, self-start
   │  ├─ button.cxu-activity-hit              # absolute inset:0；有详情才挂载
   │  └─ span.cxu-activity-content            # inline-flex, items-center, gap:8px
   │     ├─ span.cxu-activity-icon            # 16×16, flex:none
   │     ├─ span.cxu-activity-summary         # flex:1, min-width:0, truncate
   │     ├─ [optional accessory]
   │     └─ span.cxu-activity-chevron-wrap    # flex；有详情才挂载
   │        └─ svg.cxu-activity-chevron       # 14×14
   └─ div.cxu-activity-reveal                 # 仅 expanded 有实际高度
      └─ div.cxu-activity-details             # pt:12px, padding-inline-start:24px
         └─ parameters / result / images…     # 纵向 gap:12px
```

### 2.3 逐元素精确规格

| 节点 | 几何/排版 | 颜色/边框 | 动效/交互 |
|---|---|---|---|
| header | `inline-flex; min-w:0; max-w:100%; self-start; align-items:center; padding:0`；无显式 min-height。16px 字号 + 默认 1.5 行高时自然高 24px | 透明 | 整行是按钮 hit area，而非只有箭头 |
| hit button | `absolute; inset:0; border-radius:8px; background:transparent` | focus-visible：2px inset ring | `aria-expanded`；`aria-labelledby` 指向 summary；Enter/Space 切换 |
| content | `inline-flex; min-w:0; align-items:center; gap:8px`。**可见图标—文字间距是 8px，不是外层类遗留的 4px** | 继承 | 长文 truncate |
| icon | 16×16，flex:none | original 静态图标继承文字色 | active 时 original→computer alternate crossfade `.15s easeOut`；completed/failed 回 static |
| summary | `flex:1; min-w:0; truncate; font-size:chat(16px)` | 默认 `text-tertiary/90` → light/dark 均约 `rgba(143,143,143,.9)`；hover 变 `text` | active 用节奏扫光，见 §2.4；终态立即移除扫光 |
| accessory | 可选，位于 summary 后、chevron 前 | 按内容 | 不应被整行 hit button 阻断链接/按钮 |
| chevron | 14×14，flex:none | tertiary；focus 时 text | 默认 opacity0；hover/focus-visible/含焦点时 1；expanded 强制 1 且 `rotate(90deg)`；旋转 `.3s` |
| reveal | collapsed：`height:0; opacity:0; overflow:hidden; pointer-events:none; inert`；expanded：`height:<实测内容px>; opacity:1`，完成后 overflow visible | — | `.3s cubic-bezier(.19,1,.22,1)`； reduced motion 时 duration0 |
| details | `padding-top:12px; padding-inline-start:24px`；activity stack gap12px | 详情边框若启用 steps：1px `border` | 默认 computer 详情不画 steps 竖线；steps 模式才有 inline-start:8px、top:12px 至底部的线 |

### 2.4 active 的真实扫光：不是持续 2 秒循环

ActivityRow 使用 `wbOy` 的 cadenced shimmer：

- 进入可见 active 状态后默认延迟 **600ms**；每次扫光 **1s**，然后每 **4s** 再触发一次（即一次结束后约 3s 间隔）。
- 页面隐藏、元素不可见或 reduced-motion 时停止并清理 timer/class。
- 扫光为双份文字：外层 mask 从 `translateX(-50%)→125%`，内层高亮从 `50%→-125%`，均 `1s steps(48,end) 1次`。
- mask：`linear-gradient(90deg, transparent 0%, black 20% 30%, transparent 50% 100%)`。
- 基色：`color-mix(in srgb, foreground 55%, transparent)`；默认高亮 light `#ffffffbf`，dark 主题走主题 highlight（全局工作态使用 `text`）。harness 应在 `.cxu-root` 明确定义 `--cxu-activity-shimmer-base/highlight`，避免受宿主历史 token 覆盖影响。
- **BrowserUseCard 标题才使用另一个持续 `2s steps(48,end) infinite` 的 shimmer**，二者不可共用同一个时间断言。

### 2.5 computer 雪碧图时序（美术必须自绘）

- viewport 16×16、overflow hidden；帧容器宽 `90×100%`，两行容器高 `200%`。
- 参数：`columns=90, rows=2, row-duration=1.5s, loop-duration=3s`。
- 主横向扫帧使用 `steps(columns,end)`；`strip` 另外执行 3s 的 hold 序列。
- hold 关键进度（translate 百分比均相对帧条自身）：
  - `0%: (0,0)`，`23.8889%: (-47.7778%,0)`；
  - `26.6667%: (-53.3333%,0)`，`48.8889%: (-97.7778%,0)`；
  - `50%: y=-50%` 换第二行；
  - `52.7778%: (-5.55556%,-50%)`，`95.5556%: (-91.1111%,-50%)`；
  - `100%: (0,0)`。
- 各段 timing 分别为 `steps(43,end)` / `steps(40,end)` / `steps(77,end)`，段间 `step-end`；不得简化成 180 帧匀速播放。
- `prefers-reduced-motion` 或资源不可用时显示自绘 static computer 图标。

### 2.6 状态机

| 输入状态 | 行形态 | 文案 | 图标/扫光 | 详情 |
|---|---|---|---|---|
| `active` | 正常紧凑行 | active 模板 | alternate 动画 + cadenced 扫光 | 可展开；运行中的展开状态由本地 disclosure 管理 |
| `completed` + collapsed | 正常紧凑行 | completed 模板 | static，无扫光 | 箭头默认仅 hover/focus 显示 |
| `completed` + expanded | 行 + 详情 | completed 模板 | static，无扫光 | 箭头 90°；高度/透明度 reveal |
| `failed` | 仍是同一行，无独立失败卡/红色容器 | computer 模板没有专用 failed 文案；终态调用仍用 completed 形式，错误由通用错误/详情表达 | static，无扫光 | 展开显示 error/result |
| `cancelled` | Codex computer 行没有独立 cancelled 视觉枚举 | 用插件 `localConversation.userStopped` 或自有“已停止”，不得伪造 Codex 文案 | static，无扫光 | 可展开；最终状态必须来自日志 |

### 2.7 文案模板与退化规则（`LFli.$z`）

参数优先级严格为：**有 detail 且有 app → WithDetailAndApp；只有 detail → WithDetail；只有 app → WithApp；均无 → 基础模板**。若某工具没有所请求的组合键，继续退化到更一般模板。

| toolKey | 基础 / WithApp | WithDetail 的含义 |
|---|---|---|
| `click` | `click.active/completed` / `*.activeWithApp/completedWithApp` | 无 |
| `drag` | `drag.*` | 无 |
| `get_app_state`, `get_state` | `getAppState.*` | 无 |
| `perform_accessibility_action`, `perform_secondary_action` | `performAccessibilityAction.*` | 无 |
| `press_key` | `pressKey.*` | 无 |
| `scroll` | `scroll.*` | `direction`，值仅 `up/down/left/right`（trim+lowercase） |
| `set_value` | `setValue.*` | `value ?? targetValue ?? target_value` |
| `type_text` | `typeText.*` | `text` |
| `list_apps`, `list_mac_apps` | `listMacApps` | 所有状态都相同 |

通用规则：

- detail 字符串先把连续空白折叠为一个空格并 trim；超过 48 字符时取前 48、再 trimEnd、加 `…`；空/非法值当缺失。
- app/displayName 等普通字符串同样折叠空白、trim，最长 120。
- app 参数搜索顺序：字符串 `app` → `app` 对象 → `currentApp` → `current_app` → `targetAppName/target_app_name` → `appName/app_name` → bundle id 各别名 → displayName 各别名。
- 对象内依次读 displayName/display_name/appName/app_name/name/title/bundle id 别名。
- Windows 平台参数必须传 **`"windows"`**（不是 `win32`）给此 formatter，才能识别 `process:`、路径中的 `*.exe`、`Publisher!App`、`Microsoft.AutoGenerated.{GUID}` 等。识别为内部 id 时优先 native metadata 的 displayName，再回退 `unknownApp=App/应用`；否则展示原字符串。
- 未识别 toolKey 返回 `null`，由上层通用 MCP 文案兜底。`launch_app/activate_window` 不在 Codex 表中，按 PLAN 使用插件自写键。

---

## 3. BrowserUseCard：DOM、逐元素样式与状态机

### 3.1 组件边界

```text
BrowserUseCard（311901: wyxm.C）
├─ Card shell（49792: fLcv.zU）
├─ Header（fLcv.Ni）
├─ PreviewSpace + absolute Preview
│  └─ preview callback → BrowserUsePreview（b2ot.C）
│     └─ renderOverlay → fCba.U → o5q2.O → Jvse.nD
└─ optional handoff CTA + full-card open/focus button
```

`ChatGptCloudBrowserInlineCard`（`jl7S.L`）负责把 turn/handoff/截图/cursor/侧栏可用性转成 props；WP-4 不应把这些运行时依赖硬编码进视觉组件。

### 3.2 逻辑 DOM

```text
div.cxu-browser-card[data-state][data-collapsed]
├─ [div|button].cxu-browser-header-hit
│  └─ span.cxu-browser-header
│     ├─ span.cxu-browser-icon-slot
│     │  └─ brand/browser icon             # 有缩略图时此处仅保留空间
│     ├─ span.cxu-browser-heading
│     │  ├─ span.cxu-browser-title
│     │  └─ span.cxu-browser-subtitle
│     │     ├─ provider/browser name
│     │     └─ span.sr-only status
│     └─ [optional trailing open icon]
├─ div.cxu-browser-preview-space
│  ├─ div aria-hidden spacer               # 决定 document flow 高度
│  │  └─ div.cxu-browser-preview-sizer
│  └─ div.cxu-browser-preview
│     ├─ div.cxu-browser-preview-content
│     │  └─ BrowserUsePreview / panel placeholder
│     └─ [optional handoff overlay + CTA]
└─ [optional button].cxu-browser-card-open  # 聚焦侧栏的整卡按钮
```

### 3.3 Card shell / header 精确规格

| 节点 | 展开（active/loading/handoff） | summary/collapsed |
|---|---|---|
| shell | `display:flex; flex-direction:column; overflow:hidden; width:360px; max-width:100%; border:1px solid border; border-radius:16px; background:surface-elevated` | 默认 `width:100%`、radius10、`surface-elevated-secondary/50`、仍有 1px border。真正 shrink-to-fit 来自外层（Aeon 明确为 `w-fit max-w-full`），WP-4 的 toolview 外层也应提供 `inline-flex/w-fit` 上下文 |
| header | flex、items-center、min-w0；`padding:12px; gap:12px` | header 实际用 shared `default` variant：`padding:12px; gap:10px`，不是误用 browser-preview 的 gap12 |
| icon slot | 无缩略图 28×28；有缩略图保留 54×36 | 同左；真实图由 absolute preview 移到此位置 |
| title | chat 16px、weight500、line-height20、truncate | chat 16px、weight500，沿用默认行高；无 leading-tight 类 |
| subtitle | secondary，13/18/510/-0.08px、truncate | secondary，字号 `chat-1px`（harness=15px） |
| trailing | 可打开且展开：chevron；collapsed Chrome 且已有打开目标：外链图标仅 hover/focus-within 显示 | 同规则；icons 继承 secondary/tertiary |

展开卡 shell 没有额外 Electron 阴影；不要自行加 `shadow-lg`。summary 也不加阴影（extension 专有样式不属于本项目目标）。

### 3.4 Preview 几何与帧状态

| 节点 | 精确规格 |
|---|---|
| previewSpace | `max-width:360px; display:grid; grid-template-rows:1fr; position:relative; overflow:clip`；collapsed 改 `0fr; position:static; overflow:visible` |
| sizer | `margin-inline:12px; margin-bottom:12px`；`aspect-ratio` 初值 `18/11` |
| absolute preview | `position:absolute; top:0; bottom:12px; inset-inline-start:12px; width:calc(100% - 24px)`；1px border、`surface` 底、展开 radius16 |
| 默认尺寸 | 外卡 360 为 border-box，内容宽358；preview/sizer 有效宽 **334px**；18/11 时预览高约 **204.111px**。含两行 header62、底部12和外框2，整卡约 **280.111px** |
| 自然比例 | 图片 `decode()` 成功后以 `naturalWidth/naturalHeight` 更新比例；例如 16:9 时 preview 高 **187.875px**，整卡约 **263.875px** |
| 展开图片 | absolute inset0、width100%、height由 `--browser-preview-content-height:auto` 控制、`object-fit:contain`、`background:surface`、`draggable=false` |
| summary 图 | `width:54px; aspect-ratio:3/2`（36px 高）、radius10、`object-fit:cover`、`pointer-events:none`；`inset-block:auto 50%; transform:translateY(50%)` |
| 首帧 | 仅 expanded 且 `showPanelPlaceholder!=null` 时，首帧从 opacity0→1，`.3s ease-out`；reduced-motion 禁止 |
| 后续帧 | previous 与 current 同时存在，新 current 从 opacity0 开始，`.15s ease-out` 交叉淡入；旧帧 alt 为空，current alt=`Browser screenshot` |
| 解码失败 | 若已有 current，不丢旧帧；若无 current，显示 `Couldn't load browser screenshot` |
| 加载占位 | 居中、padding16、11px secondary；active 显示18px spinner，sr-only `Waiting for a browser preview` |
| 无预览 | 同一大小的居中区域，非 active 显示 `No browser preview available`；collapsed 无 preview 时 preview 本身 `invisible`，不伪造缩略图 |

几何/过渡：

- shell：width `.15s enter`，border-radius `.15s ease`。
- icon slot：width/height `.15s`；previewSpace：grid rows `.15s`；sizer：aspect-ratio `.15s`；preview：width/aspect-ratio/radius `.15s`。
- 展开方向 preview ease-in；collapsed 方向改为 enter 曲线。
- `turnEnded:true` 时 icon slot、previewSpace、sizer、preview 的 transition-duration 为 **0**；shell 自身 width/radius 规则并未被该选择器关闭。
- 初次 entrance `.3s ease-out`：clip-path 从 `inset(0 80% 80% 0 round R)` 到 `inset(0 round R)`；伪元素边框从 `20%+.4px` 扩至 `100%+2px`。R 展开16/summary10。reduced-motion 全部关闭。

### 3.5 handoff 与侧栏占位

**handoff CTA：**

- 仅当最终状态为 handoff、有 `handoff` 数据、action 未 disabled，且解析到 `handoff.onClick ?? action.onClick ?? openTarget` 时出现。
- CTA 存在时标题强制为 `Needs your input`；reason=`authentication` → `Complete sign-in`，`captcha` → `Complete verification`，其余 → `Take over`。
- 遮罩：absolute inset0、flex items-end、左右 padding12、`#00000033`；内层 width100%、bottom padding12。
- 入场：遮罩 opacity0→1，内层 translateY(100%)→0，均 `.3s ease-out`。
- 按钮：width100%、min-height40、padding-inline16、14px/weight500、全圆角；`surface` 底、默认文字、0.5px hairline border、shadow-sm（`0 1px 2px -1px #00000014`）。
- 非 CDP handoff 若无 open target，会被规范化为 `idle + collapsed`，不显示 CTA；这是可达分支，不要漏测。

**showPanelPlaceholder=true：**

- absolute inset0 覆盖；flex column 居中、gap8、padding16、secondary 文本。
- 背景 `surface-secondary`（light `#f9f9f9` / dark `#181818`），文字 `text-sm=12px`。
- 自绘 24px pop-out 图标 + `Browser open in side panel`。
- 覆盖层淡入 `.3s easeInOut`、退出 `.2s`；图标 scale0→1，spring `visualDuration:.3,bounce:.375`，delay `.2s`。
- 这不是“打开侧栏”的按钮文案，而是“已经在侧栏打开”的状态。

### 3.6 「打开/在侧栏打开」真实交互语义

当前主 wrapper 没有一个独立的 PiP 菜单按钮：

1. `canOpen`、存在 surface/owner conversation 等条件满足时构造 `action={label:"Open browser",onClick}`。
2. 展开且 action 可用时，header 自身是 button，并显示 chevron；点击调用打开/聚焦浏览器预览，handoff 时可携带 `takeOver`。
3. 有 openTarget 时还会挂一张覆盖整卡的 button，读屏名由 title/subtitle/status 共同提供；点击缩略图/卡片是 **focus 既有预览**，不是另开一张对话流卡。
4. 已在侧栏时用 `showPanelPlaceholder=true` 替换画面，而非继续绘制实时帧。
5. 本组件无独立 PiP 状态；PiP 属于 `remoteHostedPIP`/其它 surface。WP-3 的「在侧栏打开」按钮应对齐上述 focus/open 语义，不要发明 Codex 中不存在的额外小菜单。

### 3.7 代理光标：真实 DOM 尺寸与弹簧参数

外层 `fCba.U`：

- 先计算 contain scale `min(containerWidth/imageWidth,containerHeight/imageHeight)`，再算 `scaleX/scaleY/offsetX/offsetY`。
- 浮层 absolute inset0、overflow hidden、pointer-events-none。
- 出现时 `--browser-agent-cursor-scale:0→20/24`，spring `visualDuration:.3,bounce:.375`；reduced motion 时直接终态。

`o5q2.O` 再挂 `absolute inset0; z-index:20; overflow:hidden; pointer-events:none`，`data-testid="browser-agent-cursor-overlay"`。

`Jvse.nD` 的真实绘制规格：

- **源 PNG 自然尺寸 46×48（2× 资源）；DOM `<img>` 为 23×24 CSS px**。不得错误画成 46×48 CSS px。
- 外层运动盒 24×24，`transform-origin:12px 12px`；内层先 `translate3d(12px,-2.5px,0)`。
- 图片初始旋转44°，origin0 0；位移基准为 `translate3d(x-12px,y-12px,0)`，再组合轴向旋转、stretch、整体 scale。
- glow：6px drop-shadow（accent 90%）+15px drop-shadow（accent 48%）。
- visibility 同时控制 opacity、整体 scale（0.4→1）和 blur（5→0px）。
- 移动距离 `<0.5px` 直接落点；`≤196px` 用 scoot；更远用 Bezier path。默认落点缺省为 viewport 的 `(58% width,55% height)` 并 clamp。
- 思考摆动最大12.5°，约1.41s 衰减；移动完成后发送 `browser-use-cursor-arrived`。

弹簧表（均为 `response秒 / dampingFraction`）：

| 通道 | 参数 |
|---|---|
| stretch | `.20 / .85` |
| visibility | `.42 / .86` |
| scoot progress | `.19 / .94` |
| position X/Y | `.19 / .90`（Bezier 时按路径重算 response，并 clamp 至 `.035–.12 × 系数` 逻辑） |
| rotation / scoot axis | `.12 / .90` |
| scoot rotation | `.055 / .82` |
| scoot stretch | `.12 / .86` |

积分器固定步长 `1/240s`，rAF 最小时间步 `1/60s`；WP-4 可用 WAAPI 近似，但测试应固定时钟。

**点击涟漪核对结果：当前三份相关实现中都没有独立 ripple/circle DOM 或 CSS keyframe；光晕不是点击涟漪。WP-4 不应凭旧调研自行增加涟漪。** 若产品仍要求点击反馈，需单列为插件扩展，不纳入“与 Codex 完全一致”的断言。

### 3.8 BrowserUseCard 状态矩阵

| 状态/条件 | shell | 标题/副标题 | preview | CTA/交互 |
|---|---|---|---|---|
| DSH `preparing` → 映射 `active`、无帧 | 360px 展开 | active 标题持续 shimmer；sr-only In progress | 18/11 + spinner/loading | 有 action 才能打开 |
| `active`、有帧 | 360px 展开 | active shimmer；provider 名 | 实时帧、contain、光标按可见性挂载 | 可 focus/open |
| `handoff`、有 open target | 展开 | `Needs your input`；sr-only Waiting for you | 保留帧，20% 黑遮罩 | CTA 按 reason；支持 takeOver |
| handoff、非 CDP 且无 target | 规范化 `idle` 且 collapsed | 标题不被强制改 handoff；Inactive | summary/无 CTA | 无可点击 open target |
| `completed` | 默认 collapsed+summaryFrame | 完成标题/summary，sr-only Completed | 有帧则54×36 cover；无帧则隐藏 | 聚焦既有预览（若可用） |
| `failed` 且 turn ended/cancelled result 使 wrapper 判定终态 | wrapper 传 collapsed，summary | sr-only Failed；无专属红色 shell | 有帧仍保留缩略图 | 可打开则仍可查看 |
| cancelled（无 failed 标记） | 核心组件无 cancelled 枚举；wrapper 常归一为 `idle`，不能擅自等同于 completed | Inactive | 按 collapsed prop 决定 | 插件最终态必须可重放 |
| panel open | 形态不变 | 原状态 | panel placeholder 覆盖并暂停底层动画 | 状态提示，不是“打开”按钮文案 |
| `keepPreviewFrame:true` + collapsed | 仍是16px preview surface/radius，但宽度进入 collapsed 规则 | 同 collapsed | 仍有54×36 缩略图 | Aeon 使用此组合；主路径默认 false |

---

## 4. WP-6 自动化断言清单

### 4.1 Harness 固定条件

1. `.cxu-root` 固定 `font-family:system-ui`、`--cxu-chat-size:16px`、root line-height1.5、spacing4px；容器宽480px。
2. 每个 fixture 带稳定选择器：`data-cxu="activity-row|browser-card"`、`data-state`、`data-expanded`、`data-theme`、`data-motion`。不得依赖 Codex 哈希类名。
3. 用 `getBoundingClientRect()` 与 `getComputedStyle()`；几何容差 **±1px**，比例容差 **±0.01**。颜色先解析为 RGBA 逐通道比较，alpha 容差 `±0.01`；无需截屏 pixelmatch。
4. 动效断言分两类：静态 computed duration/easing/keyframes；使用 `document.getAnimations()` + mock clock 验证时序。截图只留作人工辅助。
5. 每个组件至少跑 `light/dark × zh-CN/en × active/terminal × reduced-motion on/off`。字体的视觉像素差异不做 pixel 断言。

### 4.2 ActivityRow 可直接编码的检查表

| ID | selector/状态 | 断言 |
|---|---|---|
| A-01 | `[data-cxu=activity-row] .cxu-activity-header`，全状态 | inline-flex、padding0、max-width100%；默认自然高24±1px；无卡片背景/边框 |
| A-02 | `.cxu-activity-content` | 可见 gap **8±0px**；min-width0、align-items:center |
| A-03 | `.cxu-activity-icon` | 16×16±1px；completed/failed/cancelled 为 static；active 有 alternate |
| A-04 | `.cxu-activity-summary` | font-size16±1px；默认色 light/dark 均 `rgba(143,143,143,.9)`；hover 后 light `#282828` / dark `#dcdcdc` |
| A-05 | `.cxu-activity-chevron`，collapsed 无 hover | 14×14±1px、opacity0、rotate0 |
| A-06 | 同上，expanded 或 focus | opacity1、rotate90±0.1°、duration `.3s` |
| A-07 | `.cxu-activity-hit` | inset0、radius8±1px；focus-visible inset ring2px；`aria-expanded` 与状态一致 |
| A-08 | `.cxu-activity-reveal`，collapsed | height0±1px、opacity0、overflow hidden、inert=true |
| A-09 | 同上，expanded 完成动画 | height=details 实测高±1px、opacity1、overflow visible；曲线 `.19,1,.22,1`、`.3s` |
| A-10 | `.cxu-activity-details` | padding-top12±1px、inline-start24±1px、子项 gap12±1px；默认无竖线 |
| A-11 | active summary sweep | 初次延迟600ms；单次1s、steps48、周期4s；hidden/reduced-motion 无运行 animation |
| A-12 | active computer sprite | 16×16 viewport、90列2行、1.5s/3s；hold 关键帧进度符合 §2.5，非匀速替代 |
| A-13 | completed/failed/cancelled summary | 无 cadenced sweep、无 infinite shimmer、无 sprite 动画 |
| A-14 | formatter fixtures | detail+app→组合键；只有 detail/app 各自退化；49字符 detail 输出为48字符截断+省略号；非法 direction 退化为无 detail |
| A-15 | 展开图片/结果 fixture | 图片只出现在 details；不存在任何 inline ComputerUseCard/18:11 preview |

### 4.3 BrowserUseCard 可直接编码的检查表

| ID | selector/状态 | light/dark 期望 |
|---|---|---|
| B-01 | `[data-cxu=browser-card][data-state=active]` | width360±1px、radius16±1px、border1px；背景 `#fff/#303030`；边框 `#0d0d0d1a/#ffffff1f`；无额外阴影 |
| B-02 | active `.cxu-browser-header` | padding12±1px、gap12±1px；无帧 icon28×28，有缩略图 slot54×36 |
| B-03 | active title/subtitle | title16px/20px/500；subtitle13px/18px/510/-0.08px；文字色 `#282828/#dcdcdc` 与 `#5d5d5d/#afafaf` |
| B-04 | active 默认 preview | 有效宽334±1px、高204.111±1px、比例18/11±0.01；inline margin12、bottom12、radius16、border1px |
| B-05 | 16:9 首帧解码后 | 有效宽334±1px、高187.875±1px；卡片总高约263.875±1px；`object-fit:contain` |
| B-06 | loading/preparing 映射 active | 18px spinner、padding16、11px secondary；sr-only loadingPreview；标题 shimmer2s/steps48/infinite |
| B-07 | 首帧/后续帧 | 首帧 `.3s ease-out`；后续 `.15s ease-out`；旧帧保留至新帧 decode 完成；失败不清空旧帧 |
| B-08 | handoff 遮罩 | inset0、左右12、底部内 padding12、背景 RGBA(0,0,0,.2) 两主题一致 |
| B-09 | handoff CTA | min-height40±1px、width100%、inline padding16、14px/500、全圆角；底 `#fff/#212121`；hairline0.5px±DPR 容差 |
| B-10 | handoff reason | authentication/captcha/other 分别映射 sign-in/verification/take-over；无 callback 时不得出现可点击 CTA |
| B-11 | completed 默认 summary | radius10±1px；背景 `rgba(249,249,249,.5)/rgba(65,65,65,.5)`；缩略图54×36±1px、radius10、cover |
| B-12 | collapsed previewSpace | grid-template-rows 收敛到0fr；preview pointer-events:none；`inset-block:auto 50%`、translateY50% |
| B-13 | summary 无 preview | preview invisible；icon slot28×28；不得生成空白54×36 图片 |
| B-14 | failed terminal | sr-only Failed；有帧仍54×36；无红色容器假设； cancelled 单独跑 idle fixture |
| B-15 | panel placeholder | padding16、gap8、12px secondary；背景 `#f9f9f9/#181818`；24px 自绘图标；底层 aria-hidden |
| B-16 | 光标 overlay | absolute inset0、z20、pointer-events-none；源图自绘2×；DOM img23×24±1px、运动盒24×24；不得误为46×48 CSS px |
| B-17 | 光标运动 | 0.5px 以下直接落点、196px 为 scoot/Bezier 分界；弹簧参数符合 §3.7；glow 6px/90%+15px/48% accent |
| B-18 | 点击反馈结构 | 不存在未规定的 ripple DOM；若未来增加插件扩展，必须以独立 feature 标记，不修改此基线断言 |
| B-19 | open/focus 交互 | action 可用时 header 为 button；点击调用 open/focus 一次；panel-open 时显示状态而非重复打开；无 PiP 菜单 |
| B-20 | turnEnded/reduced motion | turnEnded 时 icon/preview 子树 duration0；reduced-motion 时 reveal、首帧、面板、光标均直接终态 |
| B-21 | 宽度受限 fixture（父宽320px） | shell max-width100%，不得横向溢出；preview 宽随父级重算，18/11 比例仍成立 |
| B-22 | `keepPreviewFrame:true` collapsed | 保留 preview 的16px surface/radius，同时缩略图54×36；与默认 summary 的10px/半透底做差分断言 |

### 4.4 状态回归必须覆盖的反例

- active 无帧不能误显示 `No preview`；completed 无帧不能误显示 spinner。
- handoff 无 open target 的 idle/collapsed 分支不能误显示 CTA。
- `keepPreviewFrame` 不得被用来决定图片 previous/current 是否保留。
- ActivityRow 的1s/4s cadence 不得错用 BrowserUseCard 的2s infinite shimmer。
- 电脑工具结果带截图仍只能展开 ActivityRow；不能“因为有图所以变成 BrowserUseCard”。
- summary 的宽度必须由 fixture 父容器验证，不能仅凭 `width:100%` 误称自身 `w-fit`。

---

## 5. 仍需实机/运行时确认的边角（不阻断 WP-4）

1. 当前账户的 Statsig `2871250183` 实际值、具体 route 是否满足挂载条件；静态代码只能确定 gate 逻辑，不能确定线上开关值。
2. 用户自定义 chrome/code theme 后最终 `accentColor`，以及 Swift helper 对颜色的进一步合成；原生顶栏的尺寸、圆角、阴影仍不属于 DOM 规格。
3. 不同 Windows DPI、系统字体与 DSH 字号设置下的文字总高；harness 用16px固定基线，P6 再由用户做3档 DPI 观感验收。
4. Bezier 光标的视觉手感受帧率/投影坐标影响；WP-6 可验证参数与状态，最终自然度需 P3 实机验收。
5. LiveFeed 丢帧、handoff 回调缺失等服务端数据组合应按本文退化规则处理；这不是再引入新视觉分支的理由。
