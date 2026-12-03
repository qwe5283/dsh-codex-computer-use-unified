# Ticket P11-02 · Client DSH 原生风格工具行、宿主风浏览器卡片与精简设置页（D27）

- **状态**：待审阅（`wp4-p11-02-client-native-ui`，2026-12-02）
- **决策依据**：D27（修订 D1、D2；保留 D22）
- **写域（严格限定，禁止越界）**：
  - `client/src/**`（含删除 `client/src/local-assets.ts`、`client/src/primitives/SpriteIcon.tsx`、`client/src/primitives/IconCrossfade.tsx`；可新建轻量的静态电脑图标组件或放进 `ActivityRow.tsx` / `Disclosure.tsx`）
  - `assets/computer-sprite.png`（删除）
  - `scripts/generate-computer-sprite.mjs`（删除）
  - `lib/client.js`（由 `npm run build:client` 重新生成）
  - `test/client-build.test.mjs`
  - `test/activity-map.test.mjs`
  - `test/browser-ui.test.mjs`
  - `test/settings-ui.test.mjs`
  - `test/approval-ui.test.mjs`
  - 本文件 `docs/tickets/P11-02-client-dsh-native-ui.md`（「交付证据」节）

> 红线提醒：
> - 严禁 `require('@deepseek-ai/dsh-client-ui-primitives')` 或其它 Harness Client 包；
> - 所有类名保持 `cxu-` 前缀，不覆盖 `--dsw-*`，所有 `tool.call.toolview` 保持 `priority: -1`；
> - 不要修改 `src/**`、`cordis.patch.yml`、`scripts/check.mjs`、`scripts/visual/**`、`docs/TRACKER.md`。

## 1. 目标与规格

### 1.1 `client/src/tokens.css` 与 `client/src/ui-bridge.ts`
- **`tokens.css`**：彻底移除 Codex 独立外观与 `[data-appearance="host"]` 双分支。`.cxu-root` 直接映射到 DSH 宿主语义变量并附带亮/暗 fallback（用于离线单测与 harness）：
  - 文字：`--cxu-text: var(--dsw-alias-label-primary, #282828)`、`--cxu-text-secondary: var(--dsw-alias-label-secondary, #5d5d5d)`、`--cxu-text-tertiary: var(--dsw-alias-label-tertiary, #8f8f8f)`、`--cxu-text-caption: var(--dsw-alias-label-caption, #9ca3af)`
  - 表面与边框：`--cxu-surface: var(--dsw-alias-bg-base, #ffffff)`、`--cxu-surface-secondary: var(--dsw-alias-bg-layer-1, #f7f7f7)`、`--cxu-surface-elevated: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1, #ffffff))`、`--cxu-surface-elevated-secondary: var(--dsw-alias-bg-layer-2, #f2f2f2)`、`--cxu-code-surface: var(--dsw-alias-markdown-code-block, var(--cxu-surface-secondary))`、`--cxu-border: var(--dsw-alias-border-l1, rgba(13, 13, 13, 0.1))`、`--cxu-border-subtle: var(--dsw-alias-border-l2, rgba(13, 13, 13, 0.08))`、`--cxu-border-strong: var(--dsw-alias-border-l3, rgba(13, 13, 13, 0.16))`
  - 状态色：`--cxu-error: var(--dsw-alias-state-error-primary, #b42318)`（暗色 fallback `#f97066`）、`--cxu-warn: var(--dsw-alias-state-warn-label, #b54708)`（暗色 fallback `#fdb022`）
  - 强调色（延续 D22）：`--cxu-accent: #0285ff`、`--cxu-focus-ring: var(--dsw-focus-ring-color, #0285ff)`
  - 字号与字体：`font-family: inherit`（不再强制覆盖系统字体栈）；`--cxu-row-font-size: var(--dsh-content-font-size-secondary, 13px)`、`--cxu-row-line-height: calc(24px + var(--dsh-content-font-delta, 0px))`、`--cxu-card-title-size: var(--dsh-content-font-size, 14px)`、`--cxu-code-font: var(--dsw-font-markdown-code-block-small, 12px/18px var(--ds-font-family-code, ui-monospace, Consolas, monospace))`
  - 暗色块（`:where(body[data-ds-dark-theme]) .cxu-root:not([data-theme="light"]), .cxu-root[data-theme="dark"]`）仅提供暗色 fallback 值（仍优先吃 `var(--dsw-alias-*)`）。
  - 删除 `--cxu-sprite-*`、`--cxu-activity-shimmer-*`、`--cxu-default-chat-size` 等 Codex 遗留变量。
- **`ui-bridge.ts`**：
  - 删除 `Appearance` 类型、`useLocalCodexAssets`、`spriteUrl`、`fontFamily` 及 `local-assets.ts` 导入。
  - `UiConfig` 精简为 `{ locale: string }`；保留 `startUiBridge(localeService)` 持续同步 `locale`/`colorScheme`/`hostAccentColor` 到 `POST cxu/ui-state/v1`（供原生桌面 overlay 使用）；`refreshUiConfig` 改为轻量查询 `GET cxu/ui-config/v1`（不再加载本地字体/雪碧图）。
- 删除 `client/src/local-assets.ts`、`client/src/primitives/SpriteIcon.tsx`、`client/src/primitives/IconCrossfade.tsx`、`assets/computer-sprite.png`、`scripts/generate-computer-sprite.mjs`；`client/src/primitives/Shimmer.tsx` 移除 `CadencedShimmer`，仅保留轻量纯 CSS `ContinuousShimmer`（同时更新 `primitives.css` 删除雪碧图动画和双层 mask 动画）。

### 1.2 紧凑活动行改造（对齐 DSH 原生 `ToolRow`）
参考 DSH 原生实现（只读参考，不 import）：
- `D:\Program Files\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-client-ui-tool\src\client\tool\components\ToolRow.module.css`
- `D:\Program Files\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-client-ui-skill\src\client\SkillRow.tsx`

改造要点（`Disclosure.tsx`、`ActivityRow.tsx`、`activity-row.css`、`ComputerToolView.tsx`、`BrowserToolView.tsx`、`types.ts`、`locale.ts`）：
1. **行头布局（严格贴近 DSH `ToolRow`）**：
   - 单行高度基准 `var(--cxu-row-line-height)`（默认 `24px`，随 `--dsh-content-font-delta` 联动），字号 `var(--cxu-row-font-size)`（默认 `13px`），静止文字色 `var(--cxu-text-tertiary)`，悬停/展开切 `var(--cxu-text-secondary)` / `var(--cxu-text)`。
   - **行首 `16px` 图标位 + `6px` gap**：
     - 静止时显示 `14px` 静态线性图标（电脑侧用 `StaticComputerIcon` 14px，浏览器辅助行用 `BrowserIcon` 14px，通过 `ActivityRow` 的 `icon` prop 传入，不再放行尾 `accessory`）；
     - 当可展开（`hasDetails`）且**行头悬停、键盘聚焦或已展开**时，行首原地切为 `14px` chevron（未展开向右或向下悬停态，展开旋转为向下，过渡 150ms；无详情时始终保持静态图标不可点）。
     - 去掉原来的行尾 chevron。
   - **双段式标题 + 摘要**：
     - `[title]`（如「电脑操控」/ `Computer use`，浏览器辅助行「浏览器操控」/ `Browser use`，`flex: none; font-weight: 400`）；
     - 有 `summary` 时接 `2×2px` 圆点分隔符 `.cxu-activity-sep`（`margin: 0 8px; background: var(--cxu-text-caption)`）+ 单行省略 `.cxu-activity-summary`（`flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap`）；
     - 运行态（`state === 'active'`）：整段标题/摘要走 `ContinuousShimmer` 连续扫光；
     - 失败态（`state === 'failed'`）：摘要文本变红（`var(--cxu-error)`），优先显示错误首行或失败摘要；
     - 中断态（`state === 'cancelled'`）：摘要文本用警告色（`var(--cxu-warn)`），显示「已停止 / Stopped」。
2. **展开态内容（对齐 DSH `ToolRow` `ioCard` + `imageBody` + `inspectButton`）**：
   - 外层 `.cxu-activity-body`（替换原裸 `<pre>`）；
   - **DSH `ioCard` 卡片**（`.cxu-io-card`）：
     - `margin: 4px 0 4px 4px; border: 0.5px solid var(--cxu-border); border-radius: var(--dsw-radius-lg, 10px); background: var(--cxu-code-surface); font: var(--cxu-code-font);`
     - 按段（`输入 / Input`、`输出 / Output`、`错误 / Error`）分 `.cxu-io-section`（`display: grid; grid-template-columns: max-content 1fr; column-gap: 14px; align-items: baseline; padding: 12px 16px; max-height: 150px; overflow-y: auto;`），段间放 `0.5px` `.cxu-io-divider`（`background: var(--cxu-border-subtle)`）；
     - 左侧 `.cxu-io-label` 使用 `position: sticky; top: 0; align-self: start; color: var(--cxu-text-caption);`；
     - 右侧 `.cxu-io-text`（`white-space: pre-wrap; word-break: break-word; color: var(--cxu-text-secondary)`，错误段 `data-error="true"` 时用 `var(--cxu-error)`）。
     - **`codex_computer_js` `code` 直显**：当工具为 `codex_computer_js` 且解析出的 `args.code` 为非空字符串时，`输入` 段直接展示原始多行 `code`（与 DSH `run_code` 一致），不再把脚本转义成 JSON 字符串！其他工具（或无 `code`）继续显示格式化 JSON。
   - **原生图片画廊复用（`conversation.images.content` Factory）**：
     - `ToolViewProps`（`client/src/types.ts`）补充：
       - `inspect?: () => void`
       - `renderFactorySlot?: (name: string, input: Record<string, unknown>) => ReactNode`
     - `ActivityRow` 接收 `renderFactorySlot` 与 `inspect`。
     - 当 `images.length > 0` 时：
       - 若存在合法 `attachment`（具 `attachmentId`/`mediaType`/`width`/`height`/`bytes`）且 `typeof renderFactorySlot === 'function'`，在 `.cxu-image-body` 内直接调用 `renderFactorySlot('conversation.images.content', { images: attachmentItems, loadImage, align: 'start' })`（注意仅在展开态渲染，与延迟加载保持一致，并把任意无 `attachment` 的纯 `src` 图作为降级补齐）；
       - 若 `renderFactorySlot` 不存在（单测 / 离线 harness），优雅降级为 `.cxu-detail-image-button` 缩略图（支持点击放大/缩小）。
   - **原生悬停 `Inspect`（查看轨迹）胶囊按钮**：
     - 当 `inspect` 回调存在且处于展开态时，在 `.cxu-activity-body` 底部渲染 `<button type="button" className="cxu-inspect-button" onClick={inspect}>`（带 12px 线性查看图标 + 本地化文案「查看 / Inspect」）；
     - 样式复刻 DSH `ToolRow.module.css:185-233`：`margin: 4px 0 2px 4px; padding: 2px 8px; border: 0.5px solid var(--cxu-border-strong); border-radius: 999px; background: var(--cxu-surface); color: var(--cxu-text-secondary); font-size: 11px; line-height: 16px; opacity: 0; transition: opacity 100ms ease;`；悬停整行 `.cxu-root[data-cxu="activity-row"]:hover` 或 `:focus-visible` 时 `opacity: 1`；触摸设备 `@media (hover: none)` 常显。
   - 保留 `useDisclosure()` 接入和 `Reveal`（或简洁展开容器，确保无障碍与 `inert`/动画兼容 `prefers-reduced-motion`）。

### 1.3 浏览器大卡片与侧栏预览（`BrowserUseCard`、`BrowserPreviewPane`、`browser-card.css`、`BrowserToolView.tsx`）
- 移除 `appearance`、`fontFamily` props 与 `data-appearance` 切换逻辑，默认全面继承 DSH 宿主样式：
  - 卡片圆角收紧对齐 DSH 卡片家族：`--cxu-browser-card-radius: var(--dsw-radius-xl, 12px)`（折叠摘要态 `var(--dsw-radius-lg, 10px)`），预览窗圆角 `var(--dsw-radius-lg, 10px)`；
  - 卡片边框改为 `0.5px solid var(--cxu-border)`（匹配 DSH hairline 边框，保留 `::after` 入场边框同步 0.5px/inherit）；
  - 卡片底色 `var(--cxu-surface-elevated)`，摘要态底色 `var(--cxu-surface-secondary)`，预览区底色 `var(--cxu-surface)`；
  - 字体与字号：继承宿主 `font-family: inherit`；标题 `font-size: var(--cxu-card-title-size)`（默认 `14px`，行高 `20px`，`font-weight: 500`），副标题 `font-size: var(--cxu-row-font-size)`（默认 `13px`，行高 `18px`，`font-weight: 400`，移除 Codex `510` / `-0.08px`）；折叠态标题/副标题同样用 `var(--cxu-card-title-size)` / `var(--cxu-row-font-size)`；
  - `BrowserPreviewPane` 同步移除 `data-appearance` 与 `fontFamily` 覆写，直接走宿主 `--cxu-*`（即 `--dsw-alias-*`）变量。
  - 完整保留核心功能：实时画面预览、折叠缩略图动画、Handoff 遮罩与 CTA、`AgentCursor` 光标动画、打开右侧预览栏。

### 1.4 精简设置页（`ComputerSettingsSection.tsx`、`settings/api.ts`、`settings/messages.ts`）
- `ComputerSettingsSection.tsx`：
  - 移除「卡片外观（Codex / 跟随宿主）」按钮组；
  - 移除「使用本机 Codex 资源」开关及说明；
  - 面板标题由 `settings.computer.appearance`（「外观与桌面状态栏」）改为 `settings.computer.overlayPanel`（「桌面状态栏 / Desktop status bar」）；
  - 完整保留：Windows 权限与运行时、紧急中断 `Esc` 说明、已授权应用、桌面状态栏开关（`overlay.enabled`）与强调色设置（`overlay.accentColor`）。
- `settings/api.ts` 与 `settings/messages.ts`：
  - 移除 `appearance`、`useLocalCodexAssets` 字段和对应文案键，更新 `ComputerSettingsResponse` / `SavedSettingsConfig` / `SettingsConfigPatch` 类型。

### 1.5 构建与测试更新
- 运行 `npm run build:client` 重建 `lib/client.js` 并核验包体积下降且无 `computer-sprite` / `local-asset` 残留。
- 更新并跑通：
  - `test/client-build.test.mjs`（新增 `renderFactorySlot('conversation.images.content', ...)` 复用断言、`inspect` 胶囊断言、`codex_computer_js` `code` 直显断言、验证已移除 `/cxu/local-asset/v1` 调用）
  - `test/activity-map.test.mjs`
  - `test/browser-ui.test.mjs`
  - `test/settings-ui.test.mjs`
  - `test/approval-ui.test.mjs`

## 2. 验收命令

```powershell
npm run build:client
node --check lib/client.js
node --test test/client-build.test.mjs test/activity-map.test.mjs test/browser-ui.test.mjs test/settings-ui.test.mjs test/approval-ui.test.mjs
```

## 3. 交付证据

### 3.1 改动清单
- **删除文件（5 个）**：
  - `client/src/local-assets.ts`
  - `client/src/primitives/SpriteIcon.tsx`
  - `client/src/primitives/IconCrossfade.tsx`
  - `assets/computer-sprite.png`
  - `scripts/generate-computer-sprite.mjs`
- **主题 Token 与 UI Bridge**：
  - `client/src/tokens.css`：移除 Codex 独立外观与 `[data-appearance="host"]` 双分支及 `--cxu-sprite-*`/`--cxu-activity-shimmer-*`/`--cxu-default-chat-size`；`.cxu-root` 直接绑定 DSH `--dsw-alias-*`、`--dsh-content-font-size*`、`--dsh-content-font-delta` 与 `font-family: inherit`（附亮/暗 fallback，保留 D22 `--cxu-accent: #0285ff`）。
  - `client/src/ui-bridge.ts`：移除 `Appearance`、`useLocalCodexAssets`、`spriteUrl`、`fontFamily` 与本地资源加载；`UiConfig` 精简为 `{ locale: string }`；保留 `POST cxu/ui-state/v1` 状态同步与轻量 `GET cxu/ui-config/v1` 刷新。
  - `client/src/primitives/Shimmer.tsx`：移除 `CadencedShimmer`，仅保留轻量纯 CSS `ContinuousShimmer`。
- **紧凑活动行（对齐 DSH 原生 `ToolRow`）**：
  - `client/src/types.ts`：`ToolViewProps` 新增 `inspect?: () => void` 与 `renderFactorySlot?: (name: string, input: Record<string, unknown>) => ReactNode`。
  - `client/src/locale.ts`：补齐 `activity.title.computer`、`activity.title.browser`、`activity.inspect`、`details.input`、`details.output` 中英文文案。
  - `client/src/primitives/Disclosure.tsx` & `client/src/primitives/primitives.css`：行首 `16px` 图标位（随 `--dsh-content-font-delta` 联动）默认展示 14px 静态线性图标，有详情且悬停/聚焦/展开时原地切换 chevron（展开旋转 90° 向下，150ms 过渡，无详情保持不可点），移除行尾箭头与雪碧图/双层 mask 动画。
  - `client/src/computer/ActivityRow.tsx`、`client/src/computer/activity-row.css`、`client/src/computer/ComputerToolView.tsx`：
    - 双段式行头 `[电脑操控/Computer use] · [自然语言摘要]`（运行态 `ContinuousShimmer`，失败态摘要 `--cxu-error` 且优先显示错误首行，中断态 `--cxu-warn` 显示「已停止 / Stopped」）；
    - 展开态改为 DSH `.cxu-io-card`（`0.5px` 边框、`--cxu-code-surface` 底色、`输入`/`输出`/`错误` sticky gutter + `max-height: 150px` 独立滚动）；
    - `codex_computer_js` 当 `args.code` 非空时直接显示原始多行 `code`，其余工具继续格式化 JSON；
    - 截图区在展开态且 `renderFactorySlot` 可用时直接复用 `renderFactorySlot('conversation.images.content', { images, loadImage, align: 'start' })`（离线/纯 `src` 图降级为 `.cxu-detail-image-button` 缩略图）；
    - 接入 `inspect` 回调，在展开态底部渲染悬停显现（`@media (hover: none)` 常显）的 `.cxu-inspect-button`（「查看 / Inspect」胶囊）。
- **浏览器大卡片与右侧预览栏**：
  - `client/src/browser/BrowserToolView.tsx`、`client/src/browser/BrowserUseCard.tsx`、`client/src/browser/BrowserPreviewPane.tsx`、`client/src/browser/browser-card.css`：移除 `appearance`/`fontFamily`/`data-appearance`，卡片边框统一 `0.5px solid var(--cxu-border)`、圆角对齐 `--dsw-radius-xl`（12px）/ `--dsw-radius-lg`（10px）、字号绑定 `--cxu-card-title-size` / `--cxu-row-font-size`，`BrowserActivityToolView` 接入双段行头、行首 `BrowserIcon(14px)`、`inspect` 与 `renderFactorySlot`。
- **精简设置页**：
  - `client/src/settings/ComputerSettingsSection.tsx`、`client/src/settings/api.ts`、`client/src/settings/messages.ts`：移除「卡片外观」与「使用本机 Codex 资源」控件及类型/文案，面板标题改为 `settings.computer.overlayPanel`（「桌面状态栏 / Desktop status bar」），完整保留权限/运行时、紧急中断 `Esc`、已授权应用、桌面状态栏开关与强调色设置。
- **测试更新与补强**：
  - `test/client-build.test.mjs`、`test/browser-ui.test.mjs`、`test/settings-ui.test.mjs`（新增 `renderFactorySlot('conversation.images.content', ...)` 复用与折叠懒加载、`inspect` 胶囊、`codex_computer_js` 原始多行 `code` 直显、零 `/cxu/local-asset/v1` 调用、浏览器卡片 `0.5px` 边框与 DSH 圆角等断言）。

### 3.2 `lib/client.js` 体积对比与红线自检
- 改动前：`136,081` bytes
- 改动后：`121,220` bytes（净减少 `14,861` bytes / `-10.92%`）
- 嵌入资源：仅保留 1 张自绘 `assets/browser-cursor.png`，无 `computer-sprite` / `/cxu/local-asset/v1` / `data-appearance` / `cxu-computer-hold` 残留。
- CSS 红线校验：全部 5 个样式文件均满足所有类名带 `cxu-` 前缀、零 `--dsw-*` 覆盖，所有 `tool.call.toolview` 保持 `priority: -1`，外部依赖仍仅限 `['react', 'react/jsx-runtime']`。

### 3.3 验收命令结果
- `npm run build:client`：退出码 `0`
- `node --check lib/client.js`：退出码 `0`
- `node --test test/client-build.test.mjs test/activity-map.test.mjs test/browser-ui.test.mjs test/settings-ui.test.mjs test/approval-ui.test.mjs`：**82 / 82 通过（0 失败，耗时 ~2.82s）**

### 3.4 注意事项
- 严格遵守写域隔离，未改动 `src/**`、`cordis.patch.yml`、`scripts/check.mjs`、`scripts/visual/**` 与 `docs/TRACKER.md`。
- 后续视觉验收脚本（`scripts/visual/**`）如仍向 `ActivityRow`/`BrowserUseCard` 传递已废弃的 `appearance`/`spriteUrl`/`fontFamily` props 或读取 `assets/computer-sprite.png`，可在视觉回归收口任务中一并清理。

### 3.5 审阅补修：图片 Factory 未注册时的缩略图回退

- 已核对安装版 DSH `0.2.2-rc.5`。`renderFactorySlot` 始终返回 `FactoryOutlet`，由该组件在 Factory 未注册时渲染 `options.fallback ?? null`。[调用绑定](<D:/Program Files/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-renderer/src/client/scoped-slots.tsx#L45-L59>) · [空注册分支](<D:/Program Files/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-renderer/src/client/scoped-slots.tsx#L1028-L1034>)
- `ActivityRow` 为交给原生画廊的有效附件传入由 `DetailImage` 渲染的 `options.fallback`。混合图片中的纯 `src` 图和无效附件仍走原有缩略图路径。无 renderer 时整组图片继续走原有缩略图路径，折叠时仍延迟渲染。[ActivityRow.tsx](../../client/src/computer/ActivityRow.tsx#L186-L195) · [types.ts](../../client/src/types.ts#L57)
- 扩展既有混合图集断言，覆盖原生 Factory 存在、renderer 存在但 Factory 未注册、无 renderer 三种情况。修复前，定向用例复现仅有效附件缩略图消失。修复后，§2 的 Client 定向五组测试 **82 / 82 通过**，其中构建用例重建并校验了 `lib/client.js` 的语法。独立视觉回归由 P11-03 并行处理。[client-build.test.mjs](../../test/client-build.test.mjs#L449-L469)
