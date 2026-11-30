# 开发进度追踪（TRACKER）

> 本文件是项目**唯一可变的状态来源**，跨 Agent、跨会话共享。规格（架构、验收标准、决策依据）见 [PLAN.md](PLAN.md)；条目编号与 PLAN 的阶段（P0–P7）、Spike（S1–S7）、工作包（WP-1…7）一致。

## 当前状态

| 项 | 值 |
|---|---|
| 当前阶段 | **P6 已全部完成（P6-01..04 全绿）→ 准备进入 P7 · 文档与发布（P7-01..04）** |
| 下一步 | 推进 P7 文档、第三方声明、A/B 迁移指南与 tgz 打包安装验证（`P7-01..04`），并安排用户执行 Desktop 实机终验 `U4` |
| 阻塞 | 无 |
| 最后更新 | 2026-11-30 · lead |

## 更新规则

1. **认领**：在条目末尾加 `（进行中：<agent 名或会话>，<日期>）`。一个条目同一时间只有一个负责人；认领前先确认没有别人在做。
2. **完成**：把 `[ ]` 改成 `[x]`，并在条目后附**证据**：文件链接、测试命令及结果、截图路径或 `validation.md` 小节。**没有证据不得勾选。** 子代理交付后由 lead 审阅并勾选（D8）。
3. **阻塞**：在条目后加 `（阻塞：<具体原因>）`，同时更新上方「当前状态 · 阻塞」。
4. **决策**：新决策追加到下方决策日志（D15 起编号）；影响规格时同步修改 PLAN.md 对应章节，并在那里注明决策号。
5. **范围变化**：条目只增不删。废弃的条目用 ~~删除线~~ 并写明原因；新增条目使用该阶段的下一个编号。
6. **收工**：每次会话结束前更新「当前状态」，并在会话日志末尾追加一条记录。
7. **看板**：会话内的 team task 看板只在当前会话有效。开工时把本阶段未完成项导入看板，收工时把结果写回本文件。

---

## P0 · 技术验证 Spike（阻断后续阶段）

- [x] **P0-00** 初始化 git 仓库并首次提交；确认 `.research/`、`docs/research/assets/` 未被跟踪 · 证据：首个提交 `6d0b940`（8 个文件，仅文档）；`git check-ignore -v` 确认 `.research/`、`docs/research/assets/`、`golden/` 均被忽略；新增 `.gitattributes` 统一 LF
- [x] **P0-01** web profile 验证环境（D7）：以受管后台任务启动 `dsh --profile web`，取得带 token 的 URL，chrome-devtools 能打开并看到对话页；写明安装/卸载插件到 web profile 的命令，记入 `validation.md` · 证据：[validation.md §P0-01](validation.md#p0-01)；web 模型回复 `CXU_WEB_OK`；入口 `http://127.0.0.1:3080/?token=***`（token 不入库，向 lead 索取）；web profile 为 `patchReload: live`，本地链接安装/卸载无需重启
- [x] **P0-S1** `tool.call.toolview` + `priority:-1` 替换卡片 · 证据：[validation.md §P0-S1](validation.md#p0-s1)、[运行态截图](validation-assets/p0-s3-live.png)、[刷新后历史卡](validation-assets/p0-s1-result.png)；探针 [client.js](../spikes/p0-probe/client.js)。注：验证的是自有 key `cxu_probe`；Desktop 与 PTC 嵌套调用待集成验证
- [x] **P0-S2** 卡片读取模型看不到的结构化结果 · 证据：[validation.md §P0-S2](validation.md#p0-s2)；`output.presentationMeta` → `block.meta.cxu`，解码会话日志确认模型请求只含 render 文本；草稿 [card-meta.md](contracts/card-meta.md)
- [x] **P0-S3** 工具执行期间 Host→Client 推送 · 证据：[validation.md §P0-S3](validation.md#p0-s3)；result 前收到 9 帧，20 帧延迟 1–4 ms，运行中刷新可回放续收。`ctx.connection.rpc` 在安装版激活时报 `cannot get property "webServer" without inject`（DSH 内部问题，见 validation），改用 `ctx.webServer` 鉴权 long-poll（D10）；草稿 [livefeed.md](contracts/livefeed.md)
- [x] **P0-S4** computer worker 使用插件私有 `CODEX_HOME` 并写 `computer-use/config.json` · 证据：[S4-overlay.md](spikes/S4-overlay.md)、[S4b-overlay.md](spikes/S4b-overlay.md)、[validation.md §P0-S4](validation.md#p0-s4) / [§P0-S4b](validation.md#p0-s4b)；私有 `CODEX_HOME` 下 `@oai/sky 0.7.26` 发现、`codex.exe`、只读与动作调用、`createElicitation`（确认无需 `approvals_reviewer`）、中文顶栏与强调色改配、缺失/损坏退化及 `sky.close()` 全链路通过
- [x] **P0-S4b** 在自建空白临时记事本上携带 `requestMeta`（`session_id`/`turn_id`）并执行受控动作，核实原生蓝色状态条触发条件与中文化 · 证据：[S4b-overlay.md](spikes/S4b-overlay.md)、[validation.md §P0-S4b](validation.md#p0-s4b)；`activate_window` 即触发（未输入文字），实际类名 `CodexComputerUseCursorOverlay`，Win32/UIA 证实 `正在使用你的电脑. 按 Esc 取消`、紫色改配生效、缺失/损坏退回默认英文，新增残留全 0
- [x] **P0-S5** 以 Windows provider 身份注册官方 `computerUse` 单槽并复用 `dsh-cua` 授权卡 · 证据：[S5-provider.md](spikes/S5-provider.md)、[validation.md §P0-S5](validation.md#p0-s5)；结论确定 **D5 = 路线 A（继续自有工具，不占单槽）**，吸收 `intent.kind='approval'`、win32 权限语义与 `storageDomain` consent 存储模式
- [x] **P0-S6** composer chain 接管自有 PendingApproval 并渲染自定义授权卡 · 证据：[validation.md §P0-S6](validation.md#p0-s6)、[§P0-U1](validation.md#p0-u1补齐-p0-s6--p0-s6b-人工同意路径)、[截图](validation-assets/p0-s6-approval.png)；合成点击拦截、拒绝、45 s 超时、停止与用户本人点击「允许一次」（审计 `261→262→263 allowed-once→264`）全路径通过。发现 `ctx.approval.request` 在完全权限（`never`）下 1 ms 内自动拒绝 → 经 P0-S6b 形成 D12
- [x] **P0-S6b** `confirm:true` 在完全权限下的确认入口 · 证据：[validation.md §P0-S6b](validation.md#p0-s6b)、[§P0-U1](validation.md#p0-u1补齐-p0-s6--p0-s6b-人工同意路径)、[完全权限下的确认卡](validation-assets/p0-s6b-full-access-card.png)、[三种结果](validation-assets/p0-s6b-results.png)；`userQuestions.ask` 在完全权限与工作区内修改下都弹出并阻塞，合成点击无效，超时/停止 fail-closed（审计 184→185、209→210、224→225+turn/end 227），用户本人点击「确认执行」通过（审计 `287→288 confirmed→295`）→ 决策 D12
- [x] **P0-S6c** 第三方插件 composer chain 调用 `props.renderFactorySlot('conversation.approval.card', ...)` 复用 DSH 原生提权卡片（含 `subject`、`warning`、`onAlways`）的运行期实测（D13，仅需 web profile） · 证据：[S6c-native-approval.md](spikes/S6c-native-approval.md)、[validation.md §P0-S6c](validation.md#p0-s6c)、[原生卡截图](validation-assets/p0-s6c-native-card.png)、[风险浮层](validation-assets/p0-s6c-warning.png)；完全权限下渲染、风险浮层、拒绝（seq 21→22）与 6 s 超时取消（seq 36→37）全通过，3080 已清理
- [x] **P0-S7** 静态代码/CSS 推演（D14） · 证据：[S7-static-spec.md](spikes/S7-static-spec.md)、[validation.md §P0-S7](validation.md#p0-s7)；关闭 02 §7 #1/#3 并核对 #2，校正 4 项像素/动画细节（1s/4s 扫光、23×24 DOM 光标、无涟漪 DOM、311901 实际挂载），产出 37 条 WP-6 自动化断言清单（A-01..A-15 / B-01..B-22）
- [x] **P0-C1** 冻结 `docs/contracts/ipc.md` · 证据：[ipc.md](contracts/ipc.md)（状态 `frozen`，协议版本 `1`，合入 D5/D11/D12/D13 与 S4b 实测接线）
- [x] **P0-C2** 冻结 `docs/contracts/livefeed.md` · 证据：[livefeed.md](contracts/livefeed.md)（状态 `frozen`，协议版本 `1`，对齐 D10 long-poll 与 S7 `handoff.reason`/光标坐标）
- [x] **P0-C3** 冻结 `docs/contracts/card-meta.md` · 证据：[card-meta.md](contracts/card-meta.md)（状态 `frozen`，协议版本 `1`，对齐 D9 `presentationMeta` 与 S7 #1/`detail`/`handoff.reason`）
- [x] **P0-G** P0 评审 · 证据：[validation.md §P0-G](validation.md#p0-gp0-评审与契约冻结)；S1–S7 全量通过，D1–D14 全部定案，三份契约已冻结，准予进入 P1

## P1 · 骨架与运行时迁移（WP-1/2/3）

- [x] **P1-01** `package.json`（`files` 含 `lib/`、`os:["win32"]`、engines、`dsh.bundle`、`dsh.client`）+ `cordis.patch.yml`（显式默认 config） · 证据：[package.json](../package.json)、[cordis.patch.yml](../cordis.patch.yml)、[icon.svg](../icon.svg)、`locale/{en,zh}.json`；零运行时 `dependencies`，`esbuild 0.25.12` 已安装
- [x] **P1-02** `src/config.mjs`：`computer.*`/`browser.*` 命名空间、旧键别名、范围校验、`appearance`、`assets.useLocalCodexAssets` · 证据：[config.mjs](../src/config.mjs)、[config.test.mjs](../test/config.test.mjs)（6/6 通过，含 D11 回填夹紧 warn、显式新键校验与图像上限校验）
- [x] **P1-03** `shared/ipc.mjs` + `shared/pools.mjs`（PerSessionPool ≤8 / SingleOwnerPool），按 `contracts/ipc.md` 实现 · 证据：[ipc.mjs](../src/shared/ipc.mjs)、[pools.mjs](../src/shared/pools.mjs)、[ipc.test.mjs](../test/ipc.test.mjs)（19/19 通过，覆盖 `ipc.md §9.1–§9.12` 全清单）
- [x] **P1-04** `shared/discovery.mjs`：Codex 包、`cua_node`、`@oai/*`、`codex.exe` 发现与版本指纹 · 证据：[discovery.mjs](../src/shared/discovery.mjs)、[discovery.test.mjs](../test/discovery.test.mjs)（4/4 通过，动态发现四包与 CLI 优先级、不触碰 `~/.codex`）
- [x] **P1-05** `shared/approval.mjs`（confirm 任何模式都确认）+ 迁移 images / errors / frame-codec，新增 logging · 证据：[approval.mjs](../src/shared/approval.mjs)、`src/shared/{images,errors,frame-codec,ids,logging}.mjs`、[shared-approval.test.mjs](../test/shared-approval.test.mjs)（7/7 通过）、[frame-codec.test.mjs](../test/frame-codec.test.mjs)（4/4 通过）；Wave 1 合计 40/40 通过且全量 `node --check` 通过
- [x] **P1-06** computer 运行时迁移（worker / controller / app-consent / sky-loader）+ B 的测试 · 证据：`src/computer/{controller,app-consent,overlay-config,sky-loader,worker}.mjs`、`test/computer-*.test.mjs`（**56/56 通过**，覆盖原插件 B 全部 controller/approval/runtime/worker 场景，含真实 `fork` 离线集成测试与私有 `CODEX_HOME` 强制校验）
- [x] **P1-07** browser 运行时迁移（worker / node-repl-adapter / repl-eval / browser-cua / access-broker / elicitation / config-store）+ A 的测试；补 `markDeliverable`/`markHandoff` 装饰 · 证据：`src/browser/{access-broker,browser-cua,config-store,elicitation,node-repl-adapter,repl-eval,worker}.mjs`、`test/browser-*.test.mjs`（**34/34 通过**，含 2 项 `@oai/browser-desktop 0.1.1` 空 backend 真实 Ed25519 直嵌测试；`approvals_reviewer: 'user'` 严格按 `ipc.md §3.1` 与原生 `RJ(e)` 核实结果仅限真实人工决定）
- [x] **P1-08** Host 层：6 个工具、`/codex-computer-use` 与 `/codex-browser-use` 命令、生命周期钩子 · 证据：[src/index.mjs](../src/index.mjs)、`src/host/{tools.computer,tools.browser,commands,lifecycle,screenshots,status}.mjs`、[host-tools.test.mjs](../test/host-tools.test.mjs)、[host-lifecycle.test.mjs](../test/host-lifecycle.test.mjs)（`test/host-*.test.mjs` **21/21 通过**，含 `CardMetaV1` 投影、截图保存剥离、`confirm:true` 强确认、`stopBrowserSession` 保留共享轮次与原生停止锁）
- [x] **P1-09** 与 A/B/C 同时安装的冲突检测（fail-closed + 迁移提示） · 证据：[conflicts.mjs](../src/host/conflicts.mjs)、[host-conflicts.test.mjs](../test/host-conflicts.test.mjs)（A/B 工具或旧 bundle 冲突 fail-closed + 迁移命令提示、单侧隔离、`dsh-sidebar-control`/`builtin_browser` 安全共存）
- [x] **P1-10** `scripts/check.mjs` + `bin/cli.mjs doctor` · 证据：[check.mjs](../scripts/check.mjs)（`npm run check` exit 0）、[cli.mjs](../bin/cli.mjs)（`node bin/cli.mjs doctor` exit 0，Browser 空 backend 探针 `ok:true`/`approvedCount:1`、Computer 临时私有 `CODEX_HOME` 只读 `status`+`list_windows` `ok:true`/4 窗口、临时目录零残留）
- [x] **P1-11** Client 构建链路：`client/src` → esbuild → `lib/client.js`，空壳注册后在 GUI 中成功加载 · 证据：[build-client.mjs](../scripts/build-client.mjs)、[client/src/index.tsx](../client/src/index.tsx)、[lib/client.js](../lib/client.js)（1188 B）、[client-build.test.mjs](../test/client-build.test.mjs)（2/2 通过）；`web` profile GUI 控制台实证 `[cxu] client shell mounted` 零报错，见 [validation.md §P1-11](validation.md#p1-11client-构建链路与-gui-空壳加载)
- [x] **P1-G** 验收：`npm run check`、`npm test` 全绿（A 27 + B 36 个用例）；在 DSH 中真实调用两个只读工具成功 · 证据：`npm run check` exit 0、`npm test` **154/154 通过**、`node bin/cli.mjs doctor` 双只读探针 exit 0；DSH `web` profile 会话 `session-b150ef2e-b057-4551-976f-345336a76f24` 实测 `codex_computer_read(status)`（seq 23→24）与 `codex_browser_status({})`（seq 25→26）成功并落盘 `meta.cxu`，截图 [p1-g-readonly-tools.png](validation-assets/p1-g-readonly-tools.png)，详见 [validation.md §P1-G](validation.md#p1-gp1-骨架与运行时迁移验收)

## P2 · 设计系统与电脑使用活动行（WP-4）

- [x] **P2-01** `tokens.css`：Codex 与 host 两套映射（D1），亮/暗主题，`.cxu-root` 作用域 · 证据：[tokens.css](../client/src/tokens.css)；Codex/Host 双映射 + `body[data-ds-dark-theme]` / `[data-theme="dark"]` 切换，零 `--dsw-*` 覆盖；浏览器 A-04 与 Host 10 项 alias 映射全通过，见 [validation.md §P6-01](validation.md#p6-01视觉回归脚手架与-a-01a-15-浏览器断言)
- [x] **P2-02** 基础组件：Shimmer、Reveal、Disclosure、IconCrossfade · 证据：`client/src/primitives/{Shimmer,Reveal,Disclosure,IconCrossfade,motion}.ts*`、[primitives.css](../client/src/primitives/primitives.css)；600ms/1s/steps(48)/4s 节奏扫光与三态抑制（A-11）、2s 持续扫光、0→268px `Reveal` + `inert`（A-08/09）、整行 `Disclosure` + 14×14 chevron（A-05–07）、16×16 `IconCrossfade`（A-03）全通过
- [x] **P2-03** 自绘 computer 雪碧图 + SpriteIcon；支持本机 Codex 资源开关（D2，默认关） · 证据：[generate-computer-sprite.mjs](../scripts/generate-computer-sprite.mjs)、[computer-sprite.png](../assets/computer-sprite.png)（原创 2880×64 RGBA 9,552 B，180 帧校验通过）、[SpriteIcon.tsx](../client/src/primitives/SpriteIcon.tsx)（A-12 8 关键帧与 43/40/77 分段步数全匹配）、[local-assets.ts](../client/src/local-assets.ts)、[asar-reader.mjs](../src/shared/asar-reader.mjs)（零依赖只读 ASAR + Electron `process.noAsar` 同步恢复）、[ui-assets.mjs](../src/host/ui-assets.mjs)、[host-ui-assets.test.mjs](../test/host-ui-assets.test.mjs)（10/10 通过，默认关零读盘）
- [x] **P2-04** `activity-map.ts` + locale 文案（含 `launch_app`、`activate_window` 自写文案） · 证据：[activity-map.ts](../client/src/computer/activity-map.ts)、[locale.ts](../client/src/locale.ts)、[activity-map.test.mjs](../test/activity-map.test.mjs)（**24/24 通过**）及浏览器端 A-14 实测全通过
- [x] **P2-05** ActivityRow：active / completed / failed 三态，展开显示参数、结果和截图 · 证据：[ActivityRow.tsx](../client/src/computer/ActivityRow.tsx)、[ComputerToolView.tsx](../client/src/computer/ComputerToolView.tsx)、[activity-row.css](../client/src/computer/activity-row.css)、[client/src/index.tsx](../client/src/index.tsx)（`codex_computer_read`/`codex_computer_action` 以 `priority: -1` 注册）、[client-build.test.mjs](../test/client-build.test.mjs)（5/5 通过）及 A-01..A-15（含 A-15 仅详情内显示截图）
- [x] **P2-06** overlay 配置：按 S4 结论实现 accent 与 locale 跟随 · 证据：[overlay-config.mjs](../src/computer/overlay-config.mjs)（`deriveTextDirection`/`resolveEffectiveOverlay`/同路径写入串行化）、[tools.computer.mjs](../src/host/tools.computer.mjs)（`codexHome` 指纹随有效配置自动切换）、[ui-bridge.ts](../client/src/ui-bridge.ts)（向 `/cxu/ui-state/v1` 同步 locale/theme/hostAccent）、[computer-overlay.test.mjs](../test/computer-overlay.test.mjs) 与 [host-tools.test.mjs](../test/host-tools.test.mjs) 全绿
- [x] **P2-G** 验收：与 golden 对比，布局盒偏差 ≤1px，颜色 ΔE<2（文字区域除外） · 证据：按 D14 执行 S7 §4.2 全部 **A-01..A-15（15/15 通过）**、`npm run check` exit 0、`npm test` **198/198 通过**；DSH `web` profile 实机只读 `status`（`session-5fd81976-8b3c-4a23-a580-006e568fea10`）展收、刷新重放、中/英、亮/暗与 `/cxu/ui-config|ui-state/v1` 全通过，控制台 0 报错、3080 零残留；截图 [矩阵](validation-assets/p2-harness-activity.png)、[Web 亮色](validation-assets/p2-web-activity-light.png)、[Web 暗色](validation-assets/p2-web-activity-dark.png)，详见 [validation.md §P2-G](validation.md#p2-g设计系统电脑使用活动行与-overlay-跟随验收)（Desktop 观感待用户 U4 终验）

## P3 · 浏览器使用卡片与 LiveFeed（WP-1/3/4）

- [x] **P3-01** browser worker 动作 hook：截帧（≤2fps、≤1280px 宽）+ 点击坐标 · 证据：[images.mjs](../src/shared/images.mjs#L45-L110)（纯 JS PNG/JPEG/WebP/GIF 宽高解析）、[live-capture.mjs](../src/browser/live-capture.mjs)（`FeedEmitter` 边界优先/预览合并与 `LiveCaptureSession` ≤2fps/≤1280px/≤256 KiB 门控、坐标对齐与 AX 不伪造坐标）、[node-repl-adapter.mjs](../src/browser/node-repl-adapter.mjs)、[browser-cua.mjs](../src/browser/browser-cua.mjs)、[worker.mjs](../src/browser/worker.mjs)（RPC/图片观察、`markHandoff`、`browser_auth`/`browser_email_otp` 本地 fail-closed 附人工接手提示、`_cxu_preview`）、[browser-live-capture.test.mjs](../test/browser-live-capture.test.mjs) 与 `test/browser-*.test.mjs` **64/64 通过**
- [x] **P3-02** LiveFeed Host 端 + Client 端 `feed.ts`，按 `contracts/livefeed.md` 实现 · 证据：Host 端 [livefeed.mjs](../src/host/livefeed.mjs)（`/cxu/livefeed/v1` `requestRejection`+owner Peer 校验、`Cache-Control: no-store`、2s 长轮询、`res.close`/`req.aborted` 断连清理、64 条/2 MiB 优先保留边界、512 KiB 分片与 429 限流）、[tools.browser.mjs](../src/host/tools.browser.mjs)（`onFeed` 透传、`_cxu_preview` 剥离、双 WeakMap 兼容 DSH 结果克隆、UI-only `frameRef` 兜底）、[screenshots.mjs](../src/host/screenshots.mjs#L34-L53)（逆序取最新合法帧）、[status.mjs](../src/host/status.mjs)、[lifecycle.mjs](../src/host/lifecycle.mjs)、[index.mjs](../src/index.mjs) 与 `test/host-*.test.mjs` **50/50 通过**；Client 端 [feed.ts](../client/src/feed.ts)（单连接引用计数复用、去重/忽略未知类型、401/403 停轮询、150ms–2s 退避、结果/卸载即 `abort`）与 [browser-ui.test.mjs](../test/browser-ui.test.mjs) 通过
- [x] **P3-03** BrowserUseCard + Preview（18/11、首帧淡入、加载与无预览占位） · 证据：[BrowserUseCard.tsx](../client/src/browser/BrowserUseCard.tsx)、[BrowserUsePreview.tsx](../client/src/browser/BrowserUsePreview.tsx)、[browser-card.css](../client/src/browser/browser-card.css)、[BrowserToolView.tsx](../client/src/browser/BrowserToolView.tsx)（`codex_browser_js` 卡片 + `codex_browser_setup/status/stop` 紧凑活动行）；CDP 断言 `B-01..B-07`、`B-20..B-22` 全绿
- [x] **P3-04** AgentCursor 光标浮层（弹簧动画、双层 accent 光晕；按 S7 §3.7/B-18 不加未规定涟漪 DOM） · 证据：[generate-browser-cursor.mjs](../scripts/generate-browser-cursor.mjs)、[browser-cursor.png](../assets/browser-cursor.png)（原创 46×48 RGBA 2× 源图）、[AgentCursor.tsx](../client/src/primitives/AgentCursor.tsx)（23×24 CSS px DOM、24×24 运动盒、contain 投影、0.5px/196px scoot 与 Bezier 1/240s 弹簧参数、双层 accent glow、`browser-use-cursor-arrived`）；CDP 断言 `B-16..B-18` 全绿
- [x] **P3-05** handoff 态与 CTA（登录、验证码、OTP fail-closed） · 证据：[HandoffOverlay.tsx](../client/src/browser/HandoffOverlay.tsx)、[BrowserUseCard.tsx](../client/src/browser/BrowserUseCard.tsx)（20% 黑遮罩、40px 全圆角 CTA、`authentication`/`captcha`/`other` 映射、无目标规范化 `idle+collapsed` 不出 CTA）；CDP 断言 `B-08..B-10` 与 §4.4 全绿
- [x] **P3-06** 完成后的 summary 形态（宽度自适应、54×36 缩略图） · 证据：[BrowserUseCard.tsx](../client/src/browser/BrowserUseCard.tsx)、[browser-card.css](../client/src/browser/browser-card.css)（10px 圆角、`surface-elevated-secondary/50`、`54×36` cover 缩略图、无图隐藏不伪造、外层 `w-fit` 实测收缩）；CDP 断言 `B-11..B-14`、`B-22` 全绿
- [x] **P3-07** `sidebar.right.pane.tab` 侧栏预览面板 · 证据：[panel-store.ts](../client/src/browser/panel-store.ts)、[BrowserPreviewPane.tsx](../client/src/browser/BrowserPreviewPane.tsx)、[client/src/index.tsx](../client/src/index.tsx)（可选 `ctx.inject(['sidebarRight','sidebarRightTabs'])` 注册 `cxu-browser-preview` 类型、`sidebar.right.pane.tab` 与标题槽）、[package.json](../package.json)；CDP 断言 `B-15`、`B-19` 与 Web 实机运行中/历史侧栏开关复位均通过
- [x] **P3-G** 验收：多步任务中卡片实时刷新；刷新页面后最终态完整；S7 `B-01..B-22` 断言 + Web 实机验证通过 · 证据：无头 Chrome CDP **B-01..B-22（22/22）** + **S7 §4.4（6/6）** + **A-01..A-15（15/15 零回归）**、`npm run build:client` & `npm run check` exit 0、`npm test` **245/245 通过**；独立 `dsh --profile web`（端口 `52930`，已清零残留）实测 `/cxu/livefeed/v1` 401/200/400、`codex_browser_status` 活动行、`codex_browser_js` 蓝→绿实时双帧与运行中右侧栏占位联动、终态最新绿帧 `frameRef` 持久化与刷新暗色英文重放（0 刷新后轮询、0 控制台报错）；截图 [矩阵](validation-assets/p3-harness-browser.png)、[运行中侧栏](validation-assets/p3-web-browser-panel-live.png)、[亮色中文终态](validation-assets/p3-web-browser-summary.png)、[暗色英文重放](validation-assets/p3-web-browser-replay.png)、[历史侧栏](validation-assets/p3-web-browser-sidebar.png)，详见 [validation.md §P3-G](validation.md#p3-g)（Desktop 观感与真实扩展多步/接管并入 U4）

## P4 · 授权与设置（WP-5）

- [x] **P4-01** 授权卡适配层（D12/D13）：`conversation.composer` chain 按 `cxu-` 前缀桥接 `PendingQuestion` → `renderFactorySlot('conversation.approval.card', …)`，覆盖应用授权（含 `subject`/`warning`/「始终允许」）、站点授权、浏览器访问授权与 `confirm:true` · 证据：[select.ts](../client/src/approval/select.ts)、[CxuApprovalCard.tsx](../client/src/approval/CxuApprovalCard.tsx)、[messages.ts](../client/src/approval/messages.ts)、[client/src/index.tsx](../client/src/index.tsx)（`priority: -1` + `isTrusted` 捕获期防合成事件守卫 + `confirm`/`browser-confirm` 双保险禁「始终允许」）、[approval.mjs](../src/shared/approval.mjs)（自绘 SVG `SUBJECT_ICONS` 与规范化 `subject`/`display`）、[approval-ui.test.mjs](../test/approval-ui.test.mjs)（**11/11 通过**）及 Web 实机截图 [强确认风险](validation-assets/p4-approval-confirm-risk.png)、[原生三按钮卡](validation-assets/p4-approval-native-always.png)
- [ ] ~~**P4-02** SiteAccessCard（允许此站点 / 所有站点）~~（已由 D13 合并入 P4-01 原生 `conversation.approval.card` 复用，不再单独自绘）
- [x] **P4-03** 授权持久化：「始终允许」采用 profile-scoped `storageDomain` + `revoked/revision` 模式（D5），会话级授权放内存 · 证据：[permission-store.mjs](../src/shared/permission-store.mjs)（动态解析 `storageDomain`/`profileContext`、`cxu_permissions_<sha256>` 域名、锁文件并发序列化、原型污染防护、`revoked/revision` 代际检查与撤销即停 worker）、[pools.mjs](../src/shared/pools.mjs)（`stopAll`）、[app-consent.mjs](../src/computer/app-consent.mjs)、[elicitation.mjs](../src/browser/elicitation.mjs)、[lifecycle.mjs](../src/host/lifecycle.mjs)、[permission-store.test.mjs](../test/permission-store.test.mjs) 与隔离 Web 实测全页刷新保留/即时撤销（worker `1→0`，`revoked 0→1`），见 [validation.md §P4-G](validation.md#p4-g)
- [x] **P4-04** `settings.section` 电脑操控：win32 权限状态（`sessionLocked/captureAvailable/elevated`）、已授权应用与撤销、overlay 强调色、`appearance` 切换、本机资源开关 · 证据：[win32-permissions.mjs](../src/computer/win32-permissions.mjs)、[settings-api.mjs](../src/host/settings-api.mjs)（`/cxu/settings/{computer,config,grants/revoke}/v1` + `configEditor` 持久化）、[ComputerSettingsSection.tsx](../client/src/settings/ComputerSettingsSection.tsx)、[SettingsIcons.tsx](../client/src/settings/SettingsIcons.tsx)、[settings.css](../client/src/settings/settings.css)、[win32-permissions.test.mjs](../test/win32-permissions.test.mjs)、[host-settings-api.test.mjs](../test/host-settings-api.test.mjs)、[settings-ui.test.mjs](../test/settings-ui.test.mjs) 及截图 [中文亮色](validation-assets/p4-settings-computer-light.png)、[英文暗色](validation-assets/p4-settings-computer-dark.png)
- [x] **P4-05** 浏览器 `settings.section`：默认 backend、已授权站点、扩展诊断 · 证据：[settings-api.mjs](../src/host/settings-api.mjs)（`/cxu/settings/browser/v1`）、[BrowserSettingsSection.tsx](../client/src/settings/BrowserSettingsSection.tsx)、[api.ts](../client/src/settings/api.ts)、[messages.ts](../client/src/settings/messages.ts)、[settings-ui.test.mjs](../test/settings-ui.test.mjs) 及截图 [浏览器设置](validation-assets/p4-settings-browser-light.png)、[持久授权状态](validation-assets/p4-settings-browser-granted.png)
- [x] **P4-G** 验收：workspace-write 与 danger-full-access 两种模式的审批矩阵测试全绿；原生 `conversation.approval.card` 渲染与「始终允许」/撤销实测通过 · 证据：[p4-approval-matrix.test.mjs](../test/p4-approval-matrix.test.mjs)、`npm run build:client` & `npm run check` exit 0、`npm test` **300/300 通过**（0 失败 0 跳过）；隔离 `dsh --profile web` 实测设置 API `401/200`、`configWritable=true`/`persistentAvailable=true`、外观 `Codex → Host → Codex` 持久化与复原、`confirm:true` 完全权限下无「始终允许」+ 合成点击拦截 + 实时中英切换 + 拒绝零桌面副作用、空 backend 探针下「始终允许 → `storageDomain` 落盘刷新保留 → 设置页撤销 worker `1→0` → 再次弹卡」闭环全通过，控制台报错 0、进程与配置零残留，详见 [validation.md §P4-G](validation.md#p4-g)（Desktop 最终观感并入 U4）

## P6 · 视觉回归与 QA（WP-6，贯穿各阶段）

- [x] **P6-01** `scripts/visual/harness.html` + fixture props · 证据：[harness.html](../scripts/visual/harness.html)、[fixtures.tsx](../scripts/visual/fixtures.tsx)、[build-harness.mjs](../scripts/visual/build-harness.mjs)、[run-activity-assertions.mjs](../scripts/visual/run-activity-assertions.mjs)、[run-web-activity.mjs](../scripts/visual/run-web-activity.mjs)；独立无头 Chrome CDP 驱动 A-01..A-15 **15/15 通过**，见 [validation.md §P6-01](validation.md#p6-01视觉回归脚手架与-a-01a-15-浏览器断言)
- [x] **P6-02** pixelmatch 与 golden 对比，文字区域 mask · 证据：[pixelmatch.mjs](../scripts/visual/pixelmatch.mjs)（零依赖 PNG 编解码 + 标准 YIQ 感知色差 + 矩形掩码）、[run-visual-snapshots.mjs](../scripts/visual/run-visual-snapshots.mjs)（支持 D14 自回归基线与 `--baseline-dir golden` 外部对比）、[visual-pixelmatch.test.mjs](../test/visual-pixelmatch.test.mjs)（**8/8 通过**）、[baselines/manifest.json](../test/visual/baselines/manifest.json)（4/4 基线 0 差异；文本扰动 52→0 差异；背景变异检出 67,692 像素 / 8.44%）；截图 [文字屏蔽预览](validation-assets/p6-pixelmatch-mask-preview.png)、[变异差异图](validation-assets/p6-pixelmatch-mutation-diff.png)，见 [validation.md §P6-02](validation.md#p6-02自回归像素对比与文字区域-mask)
- [x] **P6-03** 实机校验：zh/en × 亮/暗 × 3 档 DPI · 证据：[run-dpi-matrix.mjs](../scripts/visual/run-dpi-matrix.mjs)、[browser-assertions.ts](../scripts/visual/browser-assertions.ts)（补齐 `B-01/B-04/B-21` 原生 DPR 1px 量化校验，100%/125%/150% 三档均 **A-01..15 15/15 + B-01..22 22/22 + S7 §4.4 6/6 + 4/4 handoff CTA**、0 溢出）、[run-web-dpi.mjs](../scripts/visual/run-web-dpi.mjs)（隔离 `dsh --profile web` **12/12** `zh-CN/en × light/dark × 100%/125%/150%` 全绿，0 溢出 / 0 裸露翻译键 / 0 控制台报错 / 0 残留，PNG IHDR 精确 `1380×1040` / `1725×1300` / `2070×1560`）；代表截图 [100% 亮色中文](validation-assets/p6-dpi-100-light-zh.png)、[125% 暗色英文](validation-assets/p6-dpi-125-dark-en.png)、[125% 设置页](validation-assets/p6-dpi-125-settings-light-zh.png)、[150% 暗色中文](validation-assets/p6-dpi-150-dark-zh.png)、[150% 审批卡](validation-assets/p6-dpi-150-approval-dark-en.png)，详见 [validation.md §P6-03](validation.md#p6-03zhen--亮暗--3-档-dpi-实机校验)（Desktop Electron 原生顶栏与物理缩放观感按 D7/D8/D14 归属 U4）
- [x] **P6-04** 生命周期回归：取消、超时、turn/end、会话切换、插件停用后 worker、管道、overlay 都已清理 · 证据：[p6-lifecycle-regression.test.mjs](../test/p6-lifecycle-regression.test.mjs)（16 项实进程与原生只读清理回归全绿）及定位并根治 5 项生产清理缺陷（[lifecycle.mjs](../src/host/lifecycle.mjs) 会话级 `AbortSignal` 与 `forgetSession`、[tools.browser.mjs](../src/host/tools.browser.mjs) `codex_browser_stop` 卸载守卫、[pools.mjs](../src/shared/pools.mjs) `endedTurns`/`nativeLocks` 回收、[node-repl-adapter.mjs](../src/browser/node-repl-adapter.mjs) 有界 `dispose` 防挂起钩子泄漏 `tmpDir`、[overlay-config.mjs](../src/computer/overlay-config.mjs)+[sky-loader.mjs](../src/computer/sky-loader.mjs) 私有 `config.toml` `plugins=false` 根治原生 `git.exe` 孤儿 `EBUSY`）；`npm run build:client && npm run build:harness && npm run check` exit 0、`npm test` **336/336 通过**、`node bin/cli.mjs doctor` 双探针通过且零残留，详见 [validation.md §P6-04](validation.md#p6-04生命周期清理回归与缺陷收口)

## P7 · 文档与发布（WP-7）

- [ ] **P7-01** README、DETAIL（单图）、自绘 icon
- [ ] **P7-02** third-party-notices、`validation.md` 定稿
- [ ] **P7-03** A/B 用户迁移指南（旧配置键对照）
- [ ] **P7-04** 打 tgz，检查包内含 `lib/client.js` 且不含 `.research`；`dsh plugin add` 安装并重启验证

## P5 · DSH 内置浏览器作为 IAB backend（v1.1，D4 已延后）

- [ ] **P5-01** IAB adapter（兼容 `cua.getTab` 子集，lease / `capturePage` / `executeJavaScript` / `sendInputEvent`）
- [ ] **P5-02** 侧栏 Codex 风格工具栏（32px 高）

---

## 决策日志

| # | 日期 | 决策 | 详见 |
|---|---|---|---|
| D1 | 2026-11-28 | 配色 `appearance: codex \| host`，默认 codex | PLAN §8 |
| D2 | 2026-11-28 | 默认系统字体与自绘资源；`assets.useLocalCodexAssets` 默认关闭 | PLAN §8 |
| D3 | 2026-11-28 | 统一插件取代 A、B；同时安装时 fail-closed | PLAN §8 |
| D4 | 2026-11-28 | IAB（P5）延后到 v1.1 | PLAN §8 |
| D5 | 2026-11-28 | 继续路线 A（自有 `codex_computer_*` 工具），不注册官方 `computerUse` 单槽（官方 Windows 支持开发中且槽名硬编码互斥、权限页在 Windows 不可达、sky→CuaBackend 缺口大）；低成本吸收 `intent.kind='approval'`、win32 权限语义与 `storageDomain` consent 存储模式 | spikes/S5-provider.md；PLAN §8 |
| D6 | 2026-11-28 | 产品名允许含「Codex」（复用 Codex CUA 运行时）；标明社区插件，不用 OpenAI/ChatGPT logo（解决 Q1） | PLAN §7、§8 |
| D7 | 2026-11-28 | 开发期在 `dsh --profile web` 的带 token URL 上验证；最终面向 desktop profile（解决 Q2） | PLAN §0.3、P6 |
| D8 | 2026-11-28 | 角色：用户负责产品决策、视觉验收、E2E；lead 负责架构选型、工程质量、进度追踪；子代理负责全部编码 | PLAN §6、AGENTS.md |
| D9 | 2026-11-28 | 卡片元数据走 `output.presentationMeta` → `block.meta.cxu`（模型不可见），render 只放给模型的文本/图片；实时帧字节不进 meta（S2） | contracts/card-meta.md |
| D10 | 2026-11-28 | LiveFeed v1 用 `ctx.webServer` 精确路由 + `requestRejection` 鉴权的 long-poll；不用 `ctx.connection.rpc`（安装版激活报错）。Desktop 协议下的鉴权在 P3 复核 | contracts/livefeed.md |
| D11 | 2026-11-28 | IPC 草案 §8 四项裁定：旧 `timeoutMs` 两侧回填并按范围夹紧；强退用 `taskkill /T /F` 并以 exit+返回码为释放判据；交互后用剩余预算、保底 10 s；派发后审批超时一律停 worker | contracts/ipc.md §8 |
| D12 | 2026-11-28 | 插件发起的所有人工交互（`confirm:true` 确认、应用授权、站点授权）统一走 `userQuestions.ask` + 自有 composer chain（`priority:-1`，按 `question.id` 前缀 `cxu-` 接管，官方问题卡兜底）。`ctx.approval.request` 只用于沙箱提权（它在 `approval=never` 下自动拒绝，S6）。`confirm:true` 永远询问；应用/站点授权在完全权限 + never 下沿用 A/B 的 autoApprove 策略 | validation.md §P0-S6/S6b；P4 |
| D13 | 2026-11-28 | 用户拍板（选项 A）：所有授权卡与确认卡统一直接复用 DSH 原生 `conversation.approval.card` 工厂槽（`renderFactorySlot`），不再自绘 Codex 风格授权卡；像素级 1:1 聚焦 ActivityRow 与 BrowserUseCard | PLAN §5 P4、§8；P0-S6c |
| D14 | 2026-11-28 | 用户拍板：P0-S7 改为基于 `.research/codex-asar/webview/` 的静态代码/CSS 推演（产出 `S7-static-spec.md`），不提前手工在 Codex 采集截图集；最终视觉观感由用户在 P2/P3/P6 验收（D8） | PLAN §5 P0/P6、§8 |

## 用户 E2E 待验清单（D8：由用户执行）

| # | 内容 | 前置 | 状态 |
|---|---|---|---|
| U1 | 在 web profile 探针中亲手点击：①授权卡「允许一次」→ 结果 `allowed-once`；②确认卡「确认执行」→ 结果 `confirmed` | spike 探针已装（`dsh-cxu-p0-probe`） | ✅ 已完成（2026-11-28，审计 `261–264` / `287–288`） |
| U2 | P0-S4b：原生蓝色顶栏使用插件私有 `CODEX_HOME` 后显示中文（含用户肉眼核实） | `spike-s4b` 已通过（Win32/UIA 实证中文与蓝/紫光晕，顶栏像素观感并入 P2 Desktop 实机验收） | ✅ 已通过（2026-11-28） |
| ~~U3~~ | ~~P0-S7：在 Codex 中跑固定剧本采集 golden 截图~~ → 已由 D14 改为静态代码推演，最终视觉验收并入 P2/P3/P6 | — | 已替代（D14） |
| U4 | P2/P3/P4/P6 视觉与 Desktop 实机验收：在 `desktop` profile 下核对 ActivityRow、BrowserUseCard（含真实外部浏览器扩展多步任务与人工接管）、原生审批卡与设置页在 3 档 DPI、亮/暗主题与原生顶栏下的最终观感（D8/D14） | P2-G、P3-G、P4-G 与 P6 全部自动化回归均已通过（可现在单验或待 P7 打包后一并验收） | ⏳ 待用户验收 |

## 待定问题

| # | 问题 | 何时解决 |
|---|---|---|
| ~~Q1~~ | ~~包名和显示名含「Codex」商标~~ → 已由 D6 解决 | — |
| ~~Q2~~ | ~~如何在 Agent 会话中访问 DSH GUI~~ → 已由 D7 解决 | — |

## 会话日志

| 日期 | 会话 / Agent | 完成内容 | 交接备注 |
|---|---|---|---|
| 2026-11-27 | lead + oai-runtime / codex-ui / dsh-plugins / dsh-platform | 四份调研报告 `docs/research/01–04` | 调研均为静态分析，见 PLAN §0.6 |
| 2026-11-28 | lead | PLAN.md 初稿；用户确认 D1–D4；补充交接须知、TRACKER、AGENTS.md | 下一步见「当前状态」 |
| 2026-11-28 | lead | 用户确认 D6–D8（产品名、web profile 验证、角色分工）；完成 P0-00（git 初始化） | 下一步 P0-01，然后派发 S1/S2/S3/S5/S6 |
| 2026-11-28 | lead + spike-ui / contract-ipc | P0-01、S1、S2、S3 通过；S6 部分；三份契约草稿；D9–D11 | web 任务 `pwsh-1342bf3e64fa416b`（端口 3080）仅在本会话有效，新会话需重启 web profile；spike-provider（S5）仍在进行 |
| 2026-11-28 | lead + spike-confirm | S6b 通过；D12（人工交互统一走 userQuestions） | web 任务已换成 `pwsh-70cd50c02de54752`（属 spike-confirm 会话），旧 token 失效 |
| 2026-11-28 | lead + spike-provider | S5 完成并确定 D5（继续路线 A，不占官方单槽）；同步 PLAN / IPC / LiveFeed 草案与 D5/D11/D12；核实 3080 web 进程已随子代理退出 | 无桌面操作的 P0 项已全部通过；下一步待用户确认 U1 / S4 / S7 安排 |
| 2026-11-28 | lead + spike-overlay + 用户 | 用户完成 U1（P0-S6/S6b 全闭环，审计 `261–264`/`287–288`）；S4 部分通过（私有 `CODEX_HOME` 发现/只读/授权/优雅关闭通，只读路径未触发 status pill → 新增 P0-S4b）；编写 S7 采集剧本并建立 `golden/`；停止临时 3080 web 服务并确认桌面无残留 helper | 可立即在 Codex Desktop 执行 S7；随后视用户确认跑 S4b |
| 2026-11-28 | lead + 用户 | 确认 D13（选项 A：所有授权/确认卡统一复用 DSH 原生 `conversation.approval.card`）；同步 PLAN P4/§8、TRACKER（新增 P0-S6c、合并 P4-02）与精简 S7 剧本 | 下一步：web-only 验证 P0-S6c；待用户 S7 与 S4b 授权 |
| 2026-11-28 | lead + spike-s6c / spike-s4b / spike-s7-static | 确认 D14（S7 改静态推演）；S6c（原生提权卡复用）、S4b（`activate_window` 触发 `CodexComputerUseCursorOverlay` 中文化/改配/退化）、S7（449 行静态开发规格 + 37 条断言 + 4 项关键像素校正）全部通过；P0-G 评审通过并正式冻结 `ipc.md`、`livefeed.md`、`card-meta.md` v1 | **P0 全面收官**；下一步进入 P1 骨架与双运行时迁移 |
| 2026-11-29 | lead + wp1-core / wp1-client-shell / wp2-computer-finish / wp3-browser-verify / wp1-host-impl | 完成 P1 全部 12 项（`P1-01..11` + `P1-G`）：骨架/配置/共享 IPC 与池/发现/审批、双运行时迁移（补齐 `markDeliverable`/`markHandoff` 与 `approvals_reviewer` 原生 `RJ(e)` 核实裁定）、Host 6 工具+2 命令+A/B/C 冲突检测+`check`/`doctor`、esbuild Client 空壳；修复审阅 5 项细节及 `web` profile 实机挂载暴露的 Cordis 严格 Proxy `baseDir` 问题；`npm run check` exit 0、`npm test` **154/154 通过**、`doctor` 双探针通过、`web` profile 实测 `[cxu] client shell mounted` 与 `codex_computer_read(status)` + `codex_browser_status({})` 成功并落盘 `meta.cxu` | **P1 全面收官**（`web` profile 已链接统一插件并清理 3080 进程）；下一步进入 **P2 · 设计系统与电脑使用活动行（WP-4）** |
| 2026-11-30 | lead + wp2-overlay-assets / wp4-design-activity / wp6-visual-harness | 完成 P2 全部 7 项（`P2-01..06` + `P2-G`）及 `P6-01` 视觉回归脚手架：`.cxu-root` 双外观/亮暗 Token、四原语（600ms/1s/4s 节奏扫光、2s 持续扫光、Reveal/`inert`、Disclosure、IconCrossfade）、原创 90×2 雪碧图与非匀速 8 关键帧、D2 零依赖只读 ASAR 本机资源桥（含 Electron `process.noAsar` 同步恢复，默认关零读盘）、`activity-map` 四级退化与双语、`ActivityRow` + `codex_computer_*` `priority:-1` toolview、overlay 方向/accent/locale 跟随与指纹换 worker；审阅收口 4 项细节；独立无头 Chrome CDP 跑通 **A-01..A-15（15/15）**，`npm run check` exit 0，`npm test` **198/198 通过**，`web` profile 实机只读 `status` 展收/刷新重放/中英/亮暗与 `/cxu/ui-config|ui-state/v1` 全通过且零残留 | **P2 全面收官**（工作区待按需提交，Desktop 观感记入 U4）；下一步进入 **P3 · 浏览器使用卡片与 LiveFeed（WP-1/3/4）** |
| 2026-11-30 | lead + wp3-browser-capture / wp1-livefeed-host / wp4-browser-ui / wp6-browser-visual | 完成 P3 全部 8 项（`P3-01..07` + `P3-G`）：纯 JS 图像宽高解析与 browser worker 动作截帧/坐标/优先级防丢发射器、Host `LiveFeedHub` + `/cxu/livefeed/v1`（`requestRejection`+owner Peer 校验与 `res.close` 断连清理）、双 WeakMap 兼容 DSH 结果克隆与 UI-only 持久 `frameRef`、Client `feed.ts` 与原创 46×48 RGBA 光标 + `AgentCursor` 1/240s 弹簧引擎、`BrowserUseCard`/Preview/Handoff/Summary、`sidebar.right.pane.tab` 预览面板与 4 个浏览器 toolview；实机捕获并收口多截图终态逆序取最新帧修复；独立无头 Chrome CDP 跑通 **B-01..B-22（22/22）** + **S7 §4.4（6/6）** + **A-01..A-15（15/15）**，`npm run build:client` & `npm run check` exit 0，`npm test` **245/245 通过**，隔离 `web` profile 全链路实机通过且零残留 | **P3 全面收官**（工作区待按需提交，Desktop 观感与真实扩展多步/接管记入 U4）；下一步进入 **P4 · 授权与设置（WP-5）** |
| 2026-11-30 | lead + wp1-p4-host / wp5-p4-approval-ui / wp5-p4-settings-ui / wp5-p4-integrate-verify | 完成 P4 全部 5 项（`P4-01`、`P4-03..05` + `P4-G`）：profile-scoped `storageDomain` + 锁文件 + `revoked/revision` 持久授权库（会话级授权留内存，撤销即停 worker 池）、只读 Win32 权限探针（`sessionLocked/captureAvailable/elevated`）、4 个带鉴权 `/cxu/settings/*` 路由与 `configEditor` 持久化、复用 DSH 原生 `conversation.approval.card` 的 `CxuApprovalCard`（捕获期 `isTrusted` 防合成点击、图标白名单、`confirm` 双保险禁「始终允许」）及电脑/浏览器双 `settings.section` 与自绘导航图标；审阅并收口 `storageDomain` 动态服务查找与实机暴露的 `ctx.locale.subscribe` 接收者绑定问题；`npm run build:client` & `npm run check` exit 0，`npm test` **300/300 通过**（含全量 `workspace-write`/`danger-full-access` 审批矩阵），隔离 `web` profile 全链路实机（配置读写复原、强确认拦截/拒绝、空 backend 探针「始终允许 → 刷新保留 → 即时撤销 worker `1→0` → 再次弹卡」）全通过且零残留 | **P4 全面收官**（工作区待按需提交，Desktop 观感并入 U4）；下一步进入 **P6 收尾（`P6-02..04`）与 P7 文档发布（`P7-01..04`）** |
| 2026-11-30 | lead + wp6-pixelmatch / wp6-dpi-web / wp6-lifecycle-qa + wp1-lifecycle-fix / wp2-computer-orphan-fix / wp3-adapter-dispose-fix | 完成 P6 收尾全部 3 项（`P6-02..04`）：零依赖 PNG + YIQ `pixelmatch` 与自动 DOM 文字区域 mask（4/4 自绘基线 0 差异、文本扰动 52→0、背景变异检出 67,692 像素、8/8 离线单测）；100%/125%/150% 三档原生 DPI Harness（修正 `B-01/B-04/B-21` 物理量化断言后全量 **15/15 + 22/22 + 6/6 + 4/4 handoff** 全绿）与隔离 `dsh --profile web` **12/12** 矩阵（`zh-CN/en × light/dark × 3 DPI`，0 溢出/0 裸键/0 报错/0 残留）；16 项实进程与原生只读生命周期回归，实证定位并根治 5 项生产清理缺陷（`codex_browser_stop` 卸载守卫、`disposeSession` 会话级 `AbortSignal` 防晚到审批复活 worker/授权、两池 `forgetSession` 回收 `endedTurns`/`nativeLocks`、`adapter.dispose()` 有界等待防挂起钩子泄漏 `tmpDir`、私有 `CODEX_HOME/config.toml` `plugins=false` 根治原生 `codex.exe` 异步 `git.exe` 孤儿 `EBUSY`）；总复测 `npm run build:client && npm run build:harness && npm run check` exit 0、`npm test` **336/336 通过**、`run-visual-snapshots` 4/4 绿、`run-dpi-matrix` 三档全绿、`run-web-dpi` 12/12 绿、`doctor` 双探针通过且零残留 | **P6 全面收官**（工作区待按需提交，Desktop 实机观感归属 U4）；下一步进入 **P7 · 文档与发布（`P7-01..04`）** |
