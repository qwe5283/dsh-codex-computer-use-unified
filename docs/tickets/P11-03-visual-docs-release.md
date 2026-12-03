# Ticket P11-03 · 视觉回归脚本与基线更新、文档同步与发版验收（D27）

- **状态**：开发与 Web 验证完成，安装包已核对，Desktop 实机终验见 U4/U5。
- **决策依据**：D27（修订 D1、D2；保留 D22）
- **写域**：
  - `scripts/check.mjs`
  - `scripts/visual/**`
  - `test/visual/baselines/**`
  - `test/p6-lifecycle-regression.test.mjs`（仅清理第 212 行遗留 `appearance: 'host'`，若发现 `Get-CimInstance` 因系统进程 `CreationDate` 为空偶发报错可一并加固 `$_.CreationDate` 空值防护）
  - `README.md`
  - `docs/MIGRATION.md`
  - `docs/third-party-notices.md`
  - `docs/validation.md`（仅追加 `## P11` 节）
  - `docs/validation-assets/p11-*.png`（新增本次渲染自检截图）
  - `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（`npm pack` 重打）
  - 本文件 `docs/tickets/P11-03-visual-docs-release.md`（「交付证据」节）

> 注意：不要修改 `docs/TRACKER.md`（由 lead 审阅后统一勾选），不要改动 `src/**` 或 `client/src/**`（除非在视觉自检中发现明显 UI 缺陷，如有缺陷请先记录并反馈给 lead，或在极小 CSS bug 时明确说明）。

## 1. 任务清单

1. **`scripts/check.mjs` 防回归校验（D27）**
   - 校验以下已清理文件不得残留：
     - `src/shared/asar-reader.mjs`
     - `assets/computer-sprite.png`
     - `client/src/local-assets.ts`
     - `scripts/generate-computer-sprite.mjs`
   - 校验 `cordis.patch.yml` 不含 `appearance:` 或 `useLocalCodexAssets:`。
   - 校验 `lib/client.js` 不含 `/cxu/local-asset/v1` 或 `data-appearance`。

2. **清理 `test/p6-lifecycle-regression.test.mjs` 遗留项**
   - 移除第 212 行遗留的 `appearance: 'host'`（不再触发废弃 warning）。
   - 检查 `Get-CimInstance Win32_Process` 命令中 `$_.CreationDate.ToUniversalTime()`：若有系统进程 `CreationDate` 为 `$null` 会导致 PowerShell 偶发退出码 1，可改为 `if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString("o") } else { "" }`（同时保持进程基线差分逻辑完全等价）。

3. **更新视觉回归脚本与基线（`scripts/visual/**` + `test/visual/baselines/**`）**
   - `scripts/visual/fixtures.tsx` & `scripts/visual/activity-assertions.ts`：
     - 适配 D27 新版 DSH 原生风格 `ActivityRow`：移除旧的 `appearance: 'codex' | 'host'` 双外观、雪碧图动画（`cxu-sprite-*`）、`CadencedShimmer` 和 16px 行高/行尾箭头断言；
     - 新增/更新断言验证：
       - 行头 `24px` 高度、`13px` 字号、宿主 `--dsw-alias-*` 映射与亮/暗回落；
       - 行首 `16px` 图标位（静止 14px 图标、可展开时悬停/聚焦/展开原地切 chevron 并旋转 90°）；
       - `[标题] · [摘要]` 双段排版与单行省略、失败红（`--cxu-error`）与中断黄（`--cxu-warn`）；
       - 运行态 `ContinuousShimmer` 动画及 `reducedMotion` / `prefers-reduced-motion` 归零；
       - 展开态 `.cxu-io-card`（`0.5px` 边框、`输入`/`输出`/`错误` sticky gutter、独立滚动）、截图区（`renderFactorySlot` 路径与降级缩略图）及悬停显现的 `.cxu-inspect-button`。
   - `scripts/visual/browser-fixtures.tsx` & `scripts/visual/browser-assertions.ts`：
     - 适配 D27 宿主风 `BrowserUseCard`（`0.5px` 边框、DSH 圆角 `12px`/`10px`、`14px`/`13px` 字号、宿主色变量、移除 `data-appearance`），完整保留预览比例、缩略图折叠、Handoff、`AgentCursor` 与动画验证。
   - `scripts/visual/harness.tsx`、`scripts/visual/run-web-activity.mjs`、`scripts/visual/run-web-browser.mjs`、`scripts/visual/run-web-dpi.mjs`：
     - 移除对旧 `/cxu/ui-config/v1` 中 `appearance`/`useLocalCodexAssets` 以及设置页「Card appearance / Use local Codex assets」的旧断言，更新为「Desktop status bar / 桌面状态栏」与精简后的 `/cxu/ui-config/v1`（`{ version: 1, overlay }`）。
   - 执行 `npm run build:harness`，运行 `run-activity-assertions.mjs`、`run-browser-assertions.mjs`，更新 `test/visual/baselines/**` 并验证 `run-visual-snapshots.mjs` 0 回归，必要时保存新的视觉自检截图到 `docs/validation-assets/p11-*.png`（至少覆盖活动行与浏览器卡片的亮/暗视图）。

4. **文档同步**
   - `README.md`、`docs/MIGRATION.md`、`docs/third-party-notices.md`：移除 `appearance` 与 `assets.useLocalCodexAssets` 配置说明、旧本机字体/雪碧图桥接描述，写明前端卡片全面采用 DSH 原生宿主风格（旧配置残留键会被自动忽略并输出提示，升级无痛），保留桌面原生 overlay 设置说明。
   - `docs/validation.md`：末尾追加 `## P11 · DSH 原生风格 UI 统一与开关精简` 验收记录。

5. **全量验证与发版打包**
   - `npm run build:client`
   - `npm run build:harness`
   - `npm run check`
   - `npm test`（全量通过）
   - `npm pack --pack-destination .tmp`（核查文件数、大小、SHA-1，确认零 `asar-reader.mjs`、零 `computer-sprite.png`、零 `skills/`、零 `commands.mjs`、含最新 `lib/client.js`）。
   - 若在实机渲染验证时启动了临时 `dsh --profile web` 进程，结束后务必确认进程退出且端口零残留。

## 2. 交付证据

- 已更新独立 Chrome 断言和四张视觉基线。活动行 16/16、浏览器卡片 22/22、行为回归 7/7 通过。DPI 三档全部通过。四张快照经文字遮罩后均为 0 像素差异。 [工具行截图](../validation-assets/p11-harness-activity.png) · [浏览器卡片截图](../validation-assets/p11-harness-browser.png)
- 隔离 DSH Web 真实渲染 12/12 组通过，包括亮暗主题、两种语言、三档 DPI、会话重放、实时帧、侧栏关闭、设置页和确认拒绝。确认拒绝后桌面 worker 未启动。临时端口和进程全部清理。 [Web 亮色截图](../validation-assets/p11-web-dpi-100-light-zh.png) · [Web 深色截图](../validation-assets/p11-web-dpi-150-activity-dark-zh.png)
- 已同步 [README](../../README.md)、[迁移指南](../MIGRATION.md)、[第三方组件说明](../third-party-notices.md) 与 [验证记录](../validation.md#p11--dsh-宿主风格与设置精简)。
- 客户端构建、静态检查和包清单检查通过。Windows 强制收尾用例在最终并行复跑和改造前基线中均复现 `IPC_STOP_FAILED`，详见验证记录。
- 安装包 56 个文件、194,349 B，SHA-1 `f13571b76ac00cd654b5e750e25dc487503baaba`。归档内的客户端与构建产物逐字节一致。 [安装包](../../.tmp/dsh-codex-computer-use-unified-0.1.0.tgz)
