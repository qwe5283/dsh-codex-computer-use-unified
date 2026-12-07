# 开发进度追踪（TRACKER）

> 本文件是项目**活跃状态的唯一索引**（跨 Agent、跨会话共享）。稳定架构规格见 [PLAN.md](PLAN.md)；v1.0 完整历史条目与旧会话日志见只读归档 [archive/v1.0-tracker.md](archive/v1.0-tracker.md)；单任务详细规格与交付证据按渐进式 ticket 维护在 `docs/tickets/`（D16）。

## 当前状态

| 项 | 值 |
|---|---|
| 当前阶段 | **P11 · DSH 宿主风格与设置精简（D27）开发与 Web 验证已收官；待 Desktop U4/U5 终验** |
| 下一步 | 使用 [P11 安装包](../.tmp/dsh-codex-computer-use-unified-0.1.0.tgz) 进行 Desktop U4/U5 终验 |
| 验证备注 | 隔离 Web DPI 12/12、快照 4/4；2026-12-07 热修适配 `@oai/sky 0.8.1`（移除硬性 `./repl` 校验）后全量 **447/447** 与 `doctor` 双探针全绿，已重打 `.tgz` 并重装至 DSH `desktop` profile |
| 最后更新 | 2026-12-07 · lead |

## 更新规则

1. **渐进式 Ticket（D16）**：活跃待办在开工前拆为单文件 `docs/tickets/<ID>-<slug>.md`；主文件只保留 1 行摘要与链接，保持轻量不截断。
2. **认领与单写者防冲突**：子代理不直接修改本文件（避免并行冲突）；认领与进展更新由子代理写入自己的 ticket 状态栏，lead 统一在本文件对应条目后标注 `（进行中：<agent 名>，<日期>）`。
3. **完成与证据**：子代理将详细交付证据写回自己的 ticket「交付证据」节并向 lead 汇报；由 lead 审阅 diff 与测试后将 `[ ]` 改为 `[x]` 并附简短证据摘要（D8）。**没有证据不得勾选。**
4. **阻塞**：在条目后加 `（阻塞：<具体原因>）`，同时更新上方「当前状态 · 阻塞」。
5. **决策**：新决策追加到下方决策日志（D24 起编号）；影响规格时同步 [PLAN.md](PLAN.md) 并注明决策号。
6. **范围变化**：活跃条目只增不删，废弃条目用 ~~删除线~~ 注明原因；完整收官的发布周期整体归档至 `docs/archive/`。
7. **收工**：更新「当前状态」并在会话日志末尾追加一条记录（本文件仅保留近期会话，旧日志定期归档）。

---

## v1.0 已收官归档（P0–P4、P6、P7）

| 阶段 | 状态 | 摘要与归档链接 |
|---|---|---|
| P0 · 技术验证 Spike（S1–S7） | ✅ 全绿 | 冻结 `ipc.md`/`livefeed.md`/`card-meta.md` v1；确定 D5/D9–D14 · 见 [v1.0 归档](archive/v1.0-tracker.md#p0--技术验证-spike阻断后续阶段) |
| P1 · 骨架与双运行时迁移 | ✅ 全绿 | 6 工具 + 2 命令 + 双 worker 池 + 冲突检测 + `doctor` · 见 [v1.0 归档](archive/v1.0-tracker.md#p1--骨架与运行时迁移wp-123) |
| P2 · 设计系统与 ActivityRow | ✅ 全绿 | Codex/Host 双主题 Token、自绘雪碧图、ActivityRow（`A-01..15`）与私有 overlay · 见 [v1.0 归档](archive/v1.0-tracker.md#p2--设计系统与电脑使用活动行wp-4) |
| P3 · BrowserUseCard 与 LiveFeed | ✅ 全绿 | 动作截帧、`LiveFeedHub`、`AgentCursor`、Handoff/Summary、右侧预览栏（`B-01..22`） · 见 [v1.0 归档](archive/v1.0-tracker.md#p3--浏览器使用卡片与-livefeedwp-134) |
| P4 · 授权与设置 | ✅ 全绿 | 复用原生 `conversation.approval.card`、`storageDomain` 持久授权、双设置页（300/300 单测） · 见 [v1.0 归档](archive/v1.0-tracker.md#p4--授权与设置wp-5) |
| P6 · 视觉回归与生命周期 QA | ✅ 全绿 | pixelmatch、3 档 DPI（Web 12/12）与 16 项生命周期零残留回归（336/336） · 见 [v1.0 归档](archive/v1.0-tracker.md#p6--视觉回归与-qawp-6贯穿各阶段) |
| P7 · 文档、发布与启动热修 | ✅ 全绿 | 完整文档与 `.tgz`（53 文件 / 168.4 kB）；`conflicts.mjs` 纯内存热修（339/339） · 见 [v1.0 归档](archive/v1.0-tracker.md#p7--文档与发布wp-7) & [validation.md](validation.md) |

---

## P11 · DSH 原生风格 UI 统一与开关精简（已收官，D27）

> 用户拍板（2026-12-02，D27）：将 CUA 紧凑活动行与浏览器大卡片统一改造成 DSH 原生宿主风格，精简移除 `appearance`（Codex/跟随宿主）与 `assets.useLocalCodexAssets` 两个开关及本机 ASAR 资产加载链路；保留桌面原生 overlay 设置与 D22 强调色约定。

### Wave 1（2 路不相交写域并行）

- [x] **P11-01** Host 配置、设置 API 与 UI 资产路由精简（移除 `appearance`/`assets.useLocalCodexAssets` 默认项与 `/cxu/local-asset/v1`、删除 `src/shared/asar-reader.mjs`、对旧 `cordis.patch.yml` 残留键宽容忽略并记录 warning，WP-1/2）· 证据：[config.mjs](../src/config.mjs)、[ui-assets.mjs](../src/host/ui-assets.mjs)、[settings-api.mjs](../src/host/settings-api.mjs)、[cordis.patch.yml](../cordis.patch.yml)、[ticket](tickets/P11-01-host-config-trim.md)；`node --check` exit 0，定向 5 组单测 **51/51** 全绿
- [x] **P11-02** Client DSH 原生风格工具行、宿主风浏览器卡片与精简设置页（`tokens.css` 统一走 `--dsw-alias-*`、`ActivityRow` 对齐 DSH `ToolRow` 行头/ioCard/code 直显/复用 `conversation.images.content` 画廊+灯箱/悬停 `Inspect` 按钮、`BrowserUseCard`/`BrowserPreviewPane` 切宿主风格、删雪碧图/本地资产与双开关控件，WP-4/5）· 证据：[tokens.css](../client/src/tokens.css)、[ActivityRow.tsx](../client/src/computer/ActivityRow.tsx)、[ComputerToolView.tsx](../client/src/computer/ComputerToolView.tsx)、[Disclosure.tsx](../client/src/primitives/Disclosure.tsx)、[BrowserUseCard.tsx](../client/src/browser/BrowserUseCard.tsx)、[ComputerSettingsSection.tsx](../client/src/settings/ComputerSettingsSection.tsx)、[ticket](tickets/P11-02-client-dsh-native-ui.md)；`build:client` + `check` exit 0、`lib/client.js` 瘦身 `-10.92%`（`121,220 B`），Client 5 组单测 **82/82** 全绿

### Wave 2（依赖 Wave 1 审阅通过）

- [x] **P11-03** 视觉回归脚本与基线更新、DSH `web` profile 渲染自检、文档同步与 `.tgz` 发版验收（WP-6/7）· 证据：[ticket](tickets/P11-03-visual-docs-release.md)、[validation.md](validation.md#p11--dsh-宿主风格与设置精简)、[DPI 脚本](../scripts/visual/run-web-dpi.mjs)、[基线](../test/visual/baselines/manifest.json)、[Web 截图](validation-assets/p11-web-dpi-100-light-zh.png)；活动行 16/16、浏览器 22/22 + 7/7、快照 4/4、隔离 Web 12/12 与零残留全绿；56 文件 / 194,349 B `.tgz`（SHA-1 `f13571b76ac00cd654b5e750e25dc487503baaba`）；全量并行与串行均 **443/444**，唯一 `IPC_STOP_FAILED` 在基线提交 `14ccbc5` 同样复现

---

## P10 · 原生 Codex Skill 运行时复用与双侧兼容层（已收官基线，D23）

> 前置实测证据（2026-12-01，本机 `DSH 0.2.2-rc.5` + `OpenAI.Codex 26.1120.6357.1` + `Node v24.14.0`）：
> 1. `dsh-fs-sandbox/src/index.ts:7-8` 三档权限均不拦截 `read`；`dsh-tool-fs/src/read-render.ts:14` 单次读取上限 `50 KB / 2000 行`（原生 `computer-use` 单份 docs 最大 `13.9 KB / 260 行`）。
> 2. Node v24 无 `--experimental-vm-modules` 时 `vm.Script({ importModuleDynamically })` 抛 `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG`；实测词法重写 `import(...)` → 白名单 `__cxuImport(...)` 在电脑侧 hardened VM 与浏览器侧 `node:repl` 双双跑通（零实验 flag + VM 纵深防御）。
> 3. DSH 工具管线无全局文本截断；原生 `chrome/docs/` 适用 `extension` included 文档 11 份 `25,359 chars` + `api.json` `76,501 chars`，离线探针验证 `agent.browsers.{list,get,getDefault,getForUrl}` 与 `agent.documentation.get` 直通；`MAX_OUTPUT_CHAR_BUDGET` 提至 `160,000` 可完整输出 `browser.documentation()`。
> 4. 现有 `parseSkillMarkdown` 零修改解析原生 `computer-use`（1,416 chars）与 `control-chrome`（13,104 chars）。

### Wave 1（2 路不相交写域并行，已审阅收官）

- [x] **P10-01** 沙箱外原生 Skill 镜像器与 Provider 重构（唯一读取本机 Codex `computer-use` + `chrome` 镜像、无降级回退、注册名保持 `codex-computer-use`/`codex-browser-use`、顶部薄 DSH 适配头、移除仓库 `skills/` 与打包项，WP-1/7）· 证据：[native-skills.mjs](../src/host/native-skills.mjs)、[skills.mjs](../src/host/skills.mjs)、[discovery.mjs](../src/shared/discovery.mjs)、[check.mjs](../scripts/check.mjs)、[ticket](tickets/P10-01-native-skill-mirror.md)；Lead 复审补修 Windows 大小写无关路径拦截与持久读失败 `mirrorState` 自愈；`npm run check` exit 0、`discovery`+`host-skills`+`host-tools` **51/51**、真实本机 Codex `26.1120.6357.1` 只读镜像与 Provider 冒烟通过
- [x] **P10-02** 受控动态 `import()` 词法拦截器与 REPL 持久化适配（`rewriteDynamicImports` + 白名单 `__cxuImport`、双模式通用 + VM 纵深防御，WP-1/2）· 证据：[repl-eval.mjs](../src/shared/repl-eval.mjs)、[repl-eval-import.test.mjs](../test/repl-eval-import.test.mjs)、[ticket](tickets/P10-02-repl-dynamic-import.md)；Lead 复审完善 Promise 语义与 hardened 兜底防 unhandled rejection；`repl-eval-import`+`browser-config-repl-images`+`computer-cua-repl` **24/24**、全量合并 **422/422** 通过

### Wave 2（2 路不相交写域并行，依赖 Wave 1 审阅通过，已审阅收官）

- [x] **P10-03** 电脑侧受控 `sky` 兼容层（彻底统一为 `import("@oai/sky")` → 受控 `sky.*` Window2/3 契约、移除 `globalThis.cua` 双接口、截图自动发射附件 + 轻量化元数据、保留全部安全/D22/ActivityRow 行为，WP-2/1）· 证据：[computer-cua.mjs](../src/computer/computer-cua.mjs)、[tools.computer.mjs](../src/host/tools.computer.mjs)、[status.mjs](../src/host/status.mjs)、[ipc.md](contracts/ipc.md)、[ticket](tickets/P10-03-computer-sky-bridge.md)；定向 **89/89**（含原生 `P9-04` 冷/暖零残留回归）
- [x] **P10-04** 浏览器侧原生 `control-chrome` 衔接、输出预算提升（160K）与文档/验收（白名单拦截 `.../scripts/browser-client.mjs`、实测 `browser.documentation()`、更新 README/MIGRATION/notices/locale/validation 与全量回归，WP-3/1/7）· 证据：[worker.mjs](../src/browser/worker.mjs)、[node-repl-adapter.mjs](../src/browser/node-repl-adapter.mjs)、[tools.browser.mjs](../src/host/tools.browser.mjs)、[README.md](../README.md)、[MIGRATION.md](MIGRATION.md)、[third-party-notices.md](third-party-notices.md)、[ticket](tickets/P10-04-browser-native-verify.md)；浏览器侧 **53/53** 通过、140K 文档完整/170K 正确截断、locale 中英 11/11 逐键一致
- [x] **P10-G** 集成验收与发版（`build:client`+`build:harness`+`check`+`npm test`+3 档 DPI+`doctor`+验证 `.tgz` 零 `skills/` 文件，交付用户 Desktop 终验 `U4/U5`，WP-6/lead）· 证据：[validation.md §P10](validation.md#p10--原生-codex-skill-运行时复用与双侧兼容层)；`build:client`/`build:harness`/`check` exit 0、`npm test` **436/436**、`npm run doctor` exit 0、3 档 DPI（**A16/B22/§4.4 7/7**）全绿零残留、`.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（59 文件 / 213.5 kB，SHA-1 `935c3d7e356594361f89f5669d5aced57ec57f05`，含 `lib/client.js`，零 `skills/` 与禁入文件）
- [x] **P10-05** `codex_computer_js` 工具描述与 `renderComputerJsResult` 对齐原生 `node_repl`（移除“优先用 AX”提示偏差、模型侧渲染仅输出 `nodeRepl.write` 文本与纯图片块、保留结构化 `value`/`presentationMeta`/legacy 渲染零破坏，D24，WP-1）· 证据：[tools.computer.mjs](../src/host/tools.computer.mjs#L158-L192)、[host-tools.test.mjs](../test/host-tools.test.mjs#L545-L697)、[ticket](tickets/P10-05-computer-js-native-parity.md)；`node --check` & `npm run check` exit 0、`host-tools` **22/22**、`npm test` **437/437** 全绿，重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（59 文件 / 214.0 kB，SHA-1 `f2ee0edecd1c865bc09fc3098bb54290f0cb7413`）
- [x] **P10-06** 电脑侧原生 Skill 目录描述改为定向正则替换 `/\bfrom ChatGPT\b/gu` → `from DeepSeek Harness`（移除中文 `descriptionSuffix` 与未解锁工具名，对齐原版极简目录风格，D25，WP-1）· 证据：[native-skills.mjs](../src/host/native-skills.mjs#L314-L322)、[skills.mjs](../src/host/skills.mjs#L81-L85)、[host-skills.test.mjs](../test/host-skills.test.mjs#L363-L447)；`node --check` & `npm run check` exit 0、`host-skills` **27/27**、`npm test` **438/438** 全绿，重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（59 文件 / 214.0 kB，SHA-1 `f1eb3ac497d9a178eb339688588e36deb5bb8b2f`）
- [x] **P10-07** 彻底移除同名斜杠指令 `/codex-computer-use` 与 `/codex-browser-use`，改为纯 Skill 入口并清理死代码（删除 `src/host/commands.mjs`、移除 `src/index.mjs` 命令注册与 `createSkillActivationGate` 死方法 `activate`、同步测试与 README/MIGRATION，D26，WP-1/7）· 证据：[index.mjs](../src/index.mjs)、[skills.mjs](../src/host/skills.mjs#L316-L329)、[check.mjs](../scripts/check.mjs#L49-L52)、[host-tools.test.mjs](../test/host-tools.test.mjs)、[host-conflicts.test.mjs](../test/host-conflicts.test.mjs)、[host-skills.test.mjs](../test/host-skills.test.mjs#L680-L687)、[README.md](../README.md#L66-L95)、[MIGRATION.md](MIGRATION.md)；`npm run check` exit 0、`npm test` **438/438** 全绿，重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（58 文件 / 212.6 kB，SHA-1 `9d10a59c4dc292c3fb1338f02302c8eb8ec15a7a`，零 `commands.mjs` 与 `skills/`）
- [x] **P10-08** 浏览器 IPC JSON 序列化清洗（根治 `IPC 成功结果不是合法 JSON` 与预览帧全灭）、跨轮生命周期诊断与零 RPC 错误 `outcome` 修正、`BrowserUseCard` 元数据持久与内部 RPC 动词去噪（WP-3/1）· 证据：[node-repl-adapter.mjs](../src/browser/node-repl-adapter.mjs)、[live-capture.mjs](../src/browser/live-capture.mjs)、[worker.mjs](../src/browser/worker.mjs)、[lifecycle.mjs](../src/host/lifecycle.mjs)、[tools.browser.mjs](../src/host/tools.browser.mjs)、[ticket](tickets/P10-08-browser-ipc-json-and-meta-fixes.md)；`npm run check` exit 0、`npm test` **445/445** 全绿，重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（58 文件 / 214.5 kB，SHA-1 `425228dea091793721b44e13fa247d8fe7b97a50`）
- [x] **P10-09** 修复 `toolActivation: 'skill'` 在 DSH Desktop Preset 作用域下失效（`ctx.tools.get('skill', agent)` + 非严格 Cordis `skills`/`agents` 查找 + `isSkillsMounted()`）与 `codex_browser_setup` / Worker IPC 返回体非截断严格 JSON 清洗（`toStrictJson`，根治 `codex_browser_setup` 报 `IPC 成功结果不是合法 JSON`，WP-1/3）· 证据：[skills.mjs](../src/host/skills.mjs)、[index.mjs](../src/index.mjs)、[worker.mjs](../src/browser/worker.mjs)、[host-skills.test.mjs](../test/host-skills.test.mjs)、[browser-worker.test.mjs](../test/browser-worker.test.mjs)、[ticket](tickets/P10-09-skill-gate-scope-and-setup-json.md)；`npm run check` exit 0、`npm test` **449/449** 全绿，重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（58 文件 / 215.5 kB，SHA-1 `3206938d95c362148abc08ee62cbd5e46067d0c1`）

---

## P9 · Agent Loop 与原生 Codex CUA 深度对齐（已收官基线，D15/D18–D22）

> 诊断与调研依据：[2026-12-01-codex-parity.md](diagnostics/2026-12-01-codex-parity.md)、DSH `0.2.2-rc.5` 源码核实与原生 `@oai/cua/tinyskyAlt` 调研。

### Wave 1（不相交写域并行，已全部审阅收官）

- [x] **P9-S1** Spike：computer-only `NodeReplHost` 加载 `@oai/cua/tinyskyAlt` + `@oai/sky/service`、`withSuspendedTimeout`、`end_turn` 暖连接与受控 facade 验证（WP-2）· 证据：[P9-S1-cua-computer.md](spikes/P9-S1-cua-computer.md)、[ticket](tickets/P9-S1-cua-computer-spike.md)、`native-evidence.json`/`facade-evidence.json`（均 `success:true`，0 桌面动作，0 新增残留，定案 D21）
- [x] **P9-01** 渐进式 Skill 注册体系与原创内置 Skill（`ctx.plugin({name,inject:['skills'],apply})` + `registerProvider` + `createSkillActivationGate` + `skills/**`，WP-1/7）· 证据：[skills.mjs](../src/host/skills.mjs)、`skills/` 7 份全原创文档、[ticket](tickets/P9-01-skills-provider.md)；审阅修正 Cordis `{name,inject,apply}` 签名，`npm run check` exit 0、`host-skills.test.mjs` **12/12 通过**
- [x] **P9-03** 审批边界解耦与安全管线（移除 `danger-full-access + never` 免审、敏感应用拦截表、`ctx.tools.guard()` 与新配置项，WP-1/2/3/5）· 证据：[security-policy.mjs](../src/shared/security-policy.mjs)、[app-consent.mjs](../src/computer/app-consent.mjs)、[elicitation.mjs](../src/browser/elicitation.mjs)、[config.mjs](../src/config.mjs)、[ticket](tickets/P9-03-approval-security-guard.md)；审阅修正 `title` 精确匹配防误杀，5 组目标测试 **31/31 通过**
- [x] **P8-03** 对话流 ActivityRow 渲染修复 + `title` 流式展示 + `codex_computer_js`/`_status`/`_stop` toolview 注册（WP-1/4）· 证据：[status.mjs](../src/host/status.mjs)、[screenshots.mjs](../src/host/screenshots.mjs)、[tool-title.ts](../client/src/computer/tool-title.ts)、[index.tsx](../client/src/index.tsx)、[ticket](tickets/P8-03-activity-row-ui.md)；`build:client`/`build:harness`/`check` 全绿，定向 **53/53**，视觉 **A 16/16 + B 22/22 + regression 7/7**（Lead 复验 Wave 1 合并 9 组测试 **96/96 通过**）

### Wave 2（依赖 Wave 1 与 `P9-S1` 结论，D21）

- [x] **P9-02** 共享加固 `NodeReplHost`/`ReplEvaluator`、电脑侧持久 JS REPL（`codex_computer_js`/`_status`/`_stop`）、Skill `when` 动态解锁、结构化 `output.schema`（PTC 兼容）与工具描述瘦身；同步合并 `P8-01`/`P8-02`/`P8-04`（WP-1/2/3/4）· 证据：[repl-eval.mjs](../src/shared/repl-eval.mjs)、[node-repl-host.mjs](../src/shared/node-repl-host.mjs)、[computer-cua.mjs](../src/computer/computer-cua.mjs)、[index.mjs](../src/index.mjs)、[tools.computer.mjs](../src/host/tools.computer.mjs)、[tools.browser.mjs](../src/host/tools.browser.mjs)、[ticket](tickets/P9-02-computer-repl-toolsets.md)；`npm run check` exit 0、`doctor` 双探针通过、`wp2` 66/66 + `wp1` 32/32 + DSH `0.2.2-rc.5` 真实 `validateJsonSchemaValue`/PTC 9 工具全通过（仅剩 2 份生命周期测试待 `P9-04` 适配 `legacyTools:true`）
- [x] **P9-04** 原生 Helper `end_turn` 暖连接保活与 P6-04 零残留回归（含 `ipc.md` 契约、可选 `warmHelper` 字段不升协议 `v`、补齐 `ipc.mjs` `js`/`paste` 与 `computer-cua.mjs` 语义化 `pluginsDisabled` 修复及生命周期测试适配，WP-2/1/6）· 证据：[pools.mjs](../src/shared/pools.mjs)、[worker.mjs](../src/computer/worker.mjs)、[lifecycle.mjs](../src/host/lifecycle.mjs)、[ipc.mjs](../src/shared/ipc.mjs)、[ipc.md](contracts/ipc.md)、[ticket](tickets/P9-04-warm-helper-lifecycle.md)；`npm test` **399/399 通过**，冷/暖原生只读 `codex_computer_js` 基线差分 0 新增残留
- [x] **P9-G** 集成验收与发布（WP-6/7/lead）· 证据：[validation.md §P9](validation.md#p9agent-loop-与原生-codex-cua-深度对齐--p8-实机缺陷合并收口)、[README.md](../README.md)、[MIGRATION.md](MIGRATION.md)、[third-party-notices.md](third-party-notices.md)、[cordis.patch.yml](../cordis.patch.yml)；`build:client`+`build:harness`+`check` exit 0、`npm test` **399/399**、3 档 DPI（**A16/B22/§4.4 7/7**）全绿、`doctor` 双探针 exit 0、`.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（65 文件 / 207.0 kB，含 `lib/client.js` 与 7 份 `skills/**`、零禁入文件），待用户 Desktop 终验 `U4/U5`

## P8 · 旧离散工具与实机缺陷治理（D18：协同并入 P9 Wave 1/2，已随 P9-02 收官）

- [x] **P8-01** 旧离散工具上下文止血与观测优化（`text_mode: 'focus'` 保留 worker 控件树、`query`、放宽 `type_text` 焦点门槛、清理 `worker.mjs` 与描述废步诱导）· 证据：已随 `P9-02` 合并落地于 [controller.mjs](../src/computer/controller.mjs)、[worker.mjs](../src/computer/worker.mjs)、[tools.computer.mjs](../src/host/tools.computer.mjs)（`computer-controller.test.mjs` 全绿）
- [x] **P8-02** 错误根因脱敏透传、`set_value` 派发前预检（`NOT_EXECUTED`）与提示去重 · 证据：已随 `P9-02` 合并落地于 [errors.mjs](../src/shared/errors.mjs)、[controller.mjs](../src/computer/controller.mjs)、[tools.computer.mjs](../src/host/tools.computer.mjs)（`shared-errors.test.mjs` + `computer-controller.test.mjs` 全绿）
- [x] **P8-03** → 已于 Wave 1 审阅收官（53/53 + A16/B22）· Ticket：[P8-03-activity-row-ui.md](tickets/P8-03-activity-row-ui.md)
- [x] **P8-04** `@oai/sky` 高价值能力补齐（按 `P9-S1` 动态协商 `paste`/`get_window`/`disable_diff`）· 证据：已随 `P9-02` 合并落地于 [sky-loader.mjs](../src/computer/sky-loader.mjs)、[controller.mjs](../src/computer/controller.mjs)、[computer-cua.mjs](../src/computer/computer-cua.mjs)（`computer-controller.test.mjs` + `computer-cua-repl.test.mjs` 全绿）
- [ ] ~~**P8-G** 独立 v1.0.1 发版~~（D18：合并入 `P9-G` 统一回归发版）

## P5 · DSH 内置浏览器作为 IAB backend（v1.1，D4 已延后；开工前拆 Ticket）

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
| D5 | 2026-11-28 | 继续路线 A（自有 `codex_computer_*` 工具），不注册官方 `computerUse` 单槽；吸收 `intent.kind='approval'`、win32 权限语义与 `storageDomain` | spikes/S5-provider.md |
| D6 | 2026-11-28 | 产品名允许含「Codex」；标明社区插件，不用 OpenAI/ChatGPT logo（解决 Q1） | PLAN §7、§8 |
| D7 | 2026-11-28 | 开发期用 `dsh --profile web` 带 token URL 验证；最终面向 desktop profile（解决 Q2） | PLAN §0.3、P6 |
| D8 | 2026-11-28 | 角色：用户负责决策/视觉验收/E2E；lead 负责架构/契约/审阅/TRACKER；子代理负责编码 | PLAN §6、AGENTS.md |
| D9 | 2026-11-28 | 卡片元数据走 `output.presentationMeta` → `block.meta.cxu`（模型不可见）；实时帧字节不进 meta | contracts/card-meta.md |
| D10 | 2026-11-28 | LiveFeed v1 用 `ctx.webServer` 精确路由 + `requestRejection` 鉴权的 long-poll | contracts/livefeed.md |
| D11 | 2026-11-28 | IPC 四项裁定：旧 `timeoutMs` 回填夹紧、`taskkill /T /F` 强退判据、交互后保底 10 s、派发后审批超时停 worker | contracts/ipc.md §8 |
| D12 | 2026-11-28 | 人工交互统一走 `userQuestions.ask` + `cxu-` composer chain；`ctx.approval.request` 仅用于沙箱提权；`confirm:true` 永远询问（完全权限下应用/站点免审策略已由 D20 修订移除） | validation.md §P0-S6b；D20 |
| D13 | 2026-11-28 | 授权/确认卡统一复用 DSH 原生 `conversation.approval.card`；视觉 1:1 聚焦 ActivityRow 与 BrowserUseCard | PLAN §5 P4、§8 |
| D14 | 2026-11-28 | P0-S7 改为 `.research/codex-asar/webview/` 静态推演（`S7-static-spec.md`），最终视觉由用户实机验收 | spikes/S7-static-spec.md |
| D15 | 2026-12-01 | 基于实机对照与 DSH Agent Loop 审查，排期 P8 与 P9 对齐工作（排期与合并策略由 D18 细化） | diagnostics/2026-12-01-codex-parity.md；PLAN §5 |
| D16 | 2026-12-01 | 文档冷热分离与渐进式 Ticket 治理（用户同意）：v1.0 归档至 `docs/archive/v1.0-tracker.md`；诊断沉淀至 `docs/diagnostics/`；活跃待办拆为 `docs/tickets/<ID>-*.md`，子代理不并发编辑 `TRACKER.md` | PLAN §0.2、AGENTS.md |
| D17 | 2026-12-01 | `~/.codex` 访问边界修订（用户拍板）：允许只读访问 `~/.codex`（调研/对照原生插件与日志），仍严禁写入或修改；插件运行时仍使用插件数据目录的独立私有 `CODEX_HOME` | PLAN §0.5、AGENTS.md |
| D18 | 2026-12-01 | P9 优先排期与 P8 合并治理（解决 Q5）：优先将 Skill、Toolset 与插件架构向原生 Codex CUA 对齐；`P8-03` 前置至 Wave 1 并行，`P8-01/02/04` 与 `P9-02` 共享写域合并至 Wave 2 一次收口，`P8-G` 并入 `P9-G` | PLAN §5 |
| D19 | 2026-12-01 | Skill / Toolset 对齐与架构定案（解决 Q3）：① 修订 F5，保留双独立 worker 进程作安全/故障隔离并抽取共享 `NodeReplHost`/`ReplEvaluator`；② 子插件 `ctx.plugin({inject:['skills']})` 注册原创内置 Skill `codex-computer-use`/`codex-browser-use`；③ 电脑主工具升级为 `codex_computer_js`（前置 `title`、受控 `cua` facade）+ `codex_computer_status` + `codex_computer_stop`，旧 `codex_computer_read`/`_action` 经 `computer.legacyTools` 默认关闭（`false`）但保留历史 toolview；④ 默认 `toolActivation: 'skill'`（复刻 `dsh-tool-office` `when` 解锁，无 `skills`/`skill` 工具时自动降级），全工具补齐结构化 `output.schema` | PLAN §1 F5、§4、P9-01/02 |
| D20 | 2026-12-01 | 审批边界与安全管线对齐（修订 D12，解决 Q4）：对齐原生 Codex 与官方 `dsh-cua`，移除 `app-consent.mjs`/`elicitation.mjs` 中 `danger-full-access + approval=never` 的自动免审；应用/浏览器/站点授权严格依赖既有授权或显式 `autoApprove.{apps,browserAccess,sites}: true`；新增敏感应用硬拦截表与 `ctx.tools.guard()` | PLAN §4、P9-03 |
| D21 | 2026-12-01 | 电脑侧 REPL 方案定案（基于 `P9-S1`）：采用方案 A（`@oai/cua/tinyskyAlt` + `@oai/sky/service` 于独立 computer worker）+ Host 受控 facade + 加固 VM/JSON 桥（禁字符串代码生成与动态 import）；按 `service_info`/`setup.methods` 动态协商 Window2/Window3；最终清理由 worker 正常退出触发（零残留） | spikes/P9-S1-cua-computer.md；PLAN §8 |
| D22 | 2026-12-01 | 用户实机验收拍板（修订 D20）：① `danger-full-access + approval=never` 下恢复应用、浏览器访问与站点自动放行（保留敏感应用硬拦截、OTP fail-closed 与 `confirm:true` 永远询问）；② overlay 默认强调色始终保持蓝色 `#339cff`（DOM `--cxu-accent` 保持 `#0285ff`），不再被 `appearance: host` 下灰色的 `--dsw-alias-border-selected`（`#adb2b8`）覆盖 | PLAN §8；overlay-config.mjs；app-consent.mjs；elicitation.mjs |
| D23 | 2026-12-01 | 复用本机 Codex 原生 Skill 与双侧兼容层（用户拍板，修订 D19/D21）：① 仅复用桌面 `plugins/computer-use` 与外部浏览器 `plugins/chrome`（排除 `plugins/browser` IAB）；② **无降级回退**：移除仓库原创 `skills/` 与 `package.json` `"skills"` 打包项，宿主在沙箱外只读镜像至 `<pluginDataDir>/native-skills/<codexVersion>/`（不改原生文件、不入 git/`.tgz`），`provider.get()` 顶部注入极薄 DSH 适配头；③ 注册名采用方案一，保持 `codex-computer-use` / `codex-browser-use`；④ 电脑侧接口采用方案一，`codex_computer_js` 彻底统一为受控 `import("@oai/sky")` → `sky.*`（不再保留 `globalThis.cua` 双接口）；⑤ 词法重写 `import(...)` → 白名单 `__cxuImport(...)`（零实验 flag + VM 纵深防御）同时拦截 `@oai/sky` 与 `.../scripts/browser-client.mjs` | PLAN §0.5、§4、§5 P10、§8；tickets/P10-*.md |
| D24 | 2026-12-02 | `codex_computer_js` 工具描述与输出渲染对齐原生 `node_repl`（同配置对照实测后用户拍板）：① 移除 `codex_computer_js.description` 中「优先用 AX 控件编号」的策略偏向，改为对齐原生 `mcp__node_repl__js` 的 REPL 契约说明（`nodeRepl.write`、默认截屏、`globalThis`、规程交原生 Skill）；② `renderComputerJsResult` 对齐原生 `node_repl` 返回格式，仅向模型输出显式 `outputs` 文本与纯图片块（无外层 JSON 信封、`coordinate_note`、`screenshot_id=` 行与末尾赋值回显；仅在 `reset_performed`/`outputs_truncated`/`screenshots_dropped`/实际缩放时附加极简提示，全空时兜底 `(no output)`），同时完整保留结构化 `value` 供 `output.schema` 与 `presentationMeta` 使用 | PLAN §8；tools.computer.mjs；tickets/P10-05-computer-js-native-parity.md |
| D25 | 2026-12-02 | 电脑侧 Skill 目录描述改为定向替换 `from ChatGPT`（用户拍板，修订 D23）：移除 `NATIVE_SKILL_SPECS.computer.descriptionSuffix` 中文后缀与未解锁工具名，改为经 `adaptSkillDescription` 定向替换 `/\bfrom ChatGPT\b/gu` → `from DeepSeek Harness`（未命中时原样透传原生描述），对齐原版极简目录风格并消除宿主身份冲突 | PLAN §8；native-skills.mjs；skills.mjs |
| D26 | 2026-12-02 | 彻底移除同名斜杠指令，改为纯 Skill 入口（用户拍板，修订 D19/D23）：DSH 中同名 `ctx.commands` 会在 `/` 菜单重复展示并在行首抢占同名 `ctx.skills`；删除 `src/host/commands.mjs` 与 `registerCommands`，移除 `createSkillActivationGate` 专供指令的死方法 `activate`；用户通过原生 `/codex-computer-use` / `/codex-browser-use` Skill 触发（同轮确定性注入正文 + `skill-invocation` 自动解锁工具），模型通过 `skill()` 自动触发，状态诊断与停止走设置页或对应 `*_status`/`*_stop` 工具 | PLAN §2–§4、§8；index.mjs；skills.mjs；README.md；MIGRATION.md |
| D27 | 2026-12-02 | 前端 UI 全面切到 DSH 原生宿主风格并精简双外观/本机资源开关（用户拍板，修订 D1、D2；保留 D22）：① 移除 `appearance`（`codex\|host`）与 `assets.useLocalCodexAssets` 配置项、设置页控件、`/cxu/local-asset/v1` 路由、`src/shared/asar-reader.mjs`、`client/src/local-assets.ts` 与电脑雪碧图动画资产（`resolveConfig` 对旧 `cordis.patch.yml` 残留的 `appearance`/`assets` 宽容忽略并记录 warning，升级无痛）；② 紧凑活动行（`codex_computer_*` 与 `codex_browser_setup`/`_status`/`_stop`）对齐 DSH 原生 `ToolRow`（`--dsh-content-font-size-secondary` 13px/24px、行首 14px 静态图标悬停/展开切 chevron、`标题 · 摘要` 双段、纯 CSS 连续 shimmer、DSH `ioCard` 独立滚动与 `codex_computer_js` `code` 直显、截图直接复用官方 `conversation.images.content` Factory 画廊/灯箱并保留降级、接入原生 `inspect` 胶囊按钮、错误红与中断黄）；③ 浏览器大卡片 `BrowserUseCard` 与右侧 `BrowserPreviewPane` 同步切到 DSH 宿主主题变量与字体/圆角/字号体系；④ 完整保留桌面原生 overlay 及其设置开关（默认蓝色 `#339cff` 与 DOM `--cxu-accent` `#0285ff` 延续 D22） | PLAN §8；tickets/P11-*.md |

## 用户 E2E 待验清单（D8：由用户执行）

| # | 内容 | 前置 | 状态 |
|---|---|---|---|
| U1 | Web 探针点击授权卡「允许一次」与确认卡「确认执行」 | 已完成 | ✅ 已通过（2026-11-28） |
| U2 | P0-S4b 原生顶栏中文与改配核实 | 已完成 | ✅ 已通过（2026-11-28） |
| ~~U3~~ | ~~P0-S7 手工采集 golden 截图~~ | — | 已替代（D14） |
| U4/U5 | Desktop 合并终验：Skill 镜像与按需解锁、桌面 REPL 和工具行、宿主图片灯箱与轨迹、真实浏览器扩展多步操作与接管、权限与设置、原生桌面状态栏和暖连接 | P11 安装包 | ⏳ 待 Desktop 实机复测 |

## 待定问题

| # | 问题 | 何时解决 |
|---|---|---|
| ~~Q1~~ | ~~包名和显示名含「Codex」商标~~ → 已由 D6 解决 | — |
| ~~Q2~~ | ~~如何在 Agent 会话中访问 DSH GUI~~ → 已由 D7 解决 | — |
| ~~Q3~~ | ~~P9-02 工具集兼容与动态解锁~~ → 已由 D19 解决（主 `codex_computer_js`/`_status`/`_stop`、`computer.legacyTools: false` 默认隐藏但保留历史 toolview、`toolActivation: 'skill'` 自动降级） | — |
| ~~Q4~~ | ~~P9-03 权限边界（是否修订 D12）~~ → 已由 D20 解决（移除 `danger-full-access + never` 免审、对齐原生与 `dsh-cua`、加敏感应用拦截表） | — |
| ~~Q5~~ | ~~P8 与 U4 顺序~~ → 已由 D18 解决（P9 优先对齐，`P8-03` 并行 Wave 1，`P8-01/02/04` 并入 Wave 2 `P9-02`） | — |

## 会话日志（近期；v1.0 历史见 [archive/v1.0-tracker.md](archive/v1.0-tracker.md)）

| 日期 | 会话 / Agent | 完成内容 | 交接备注 |
|---|---|---|---|
| 2026-11-30 | lead + wp1-conflicts-boot-fix | 修复 Desktop 启动期 `detectConflicts` 阻塞主线程（`conflicts.mjs` 改为纯内存读取 `ctx.loader.entries()`）；`npm test` **339/339 通过**；重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`；A/B 实测启动提速 2.5–5× | 详见 [validation.md](validation.md) |
| 2026-12-01 | lead | 完成原生 Codex vs 插件 v1.0 实测对照与 DSH Agent Loop 审查，沉淀诊断报告 [2026-12-01-codex-parity.md](diagnostics/2026-12-01-codex-parity.md)，新增 P8/P9 排期与 `D15`、`D16` 文档瘦身归档 | 见上方归档链接 |
| 2026-12-01 | lead + res-dsh-agentloop / res-codex-cua | 完成 DSH `0.2.2-rc.5`（`ctx.skills`/`when`/`output.schema`/`dsh-cua`/`toolview`）与原生 Codex CUA（`@oai/cua/tinyskyAlt`/`@oai/sky/service`/`turn_ended`）双路源码核实；定案 `D17–D20`（解决 `Q3–Q5`）；更新 `AGENTS.md`/`PLAN.md`/`TRACKER.md` 并生成 `docs/tickets/P9-*.md` 与修订 `P8-*.md` | 转入 Wave 1 派发 |
| 2026-12-01 | lead + wp2-p9-s1-spike / wp1-p9-01-skills / wp1-p9-03-security / wp4-p8-03-ui / wp2-p9-02-runtime / wp1-p9-02-host / wp2-p9-04-lifecycle-r2 / wp7-p9-docs-r2 | **P9（含 P8 合并项）全面收官**：完成 Wave 1（`P9-S1` 定案 D21、`P9-01` 7 份原创 Skill 与 Provider、`P9-03` 审批解耦与敏感应用硬拦截、`P8-03` ActivityRow 修复与流式 `title`）与 Wave 2（`P9-02` 加固 VM/JSON 桥 REPL + Toolset/PTC 对齐 + `P8-01/02/04`、`P9-04` `warmHelper` 暖连接与零残留生命周期、WP-7 全套文档与 `cordis.patch.yml` 同步）；审阅并根治 Cordis `ctx.plugin` 签名、`title` 误杀、`ipc.mjs` `js`/`paste`/`warmHelper` 及 `config.toml` 原生 `notify` 重写 4 项关键问题；总复验 `build:client`+`build:harness`+`check` exit 0、`npm test` **399/399**、3 档 DPI（A16/B22/§4.4 7/7）全绿、`doctor` 双探针通过，产出 65 文件 207.0 kB `.tgz` | 4 笔提交已落 `master`（`9afa5bb`..`cec6f6c`） |
| 2026-12-01 | lead + wp1-d22-fix | **D22 实机验收热修**：恢复 `danger-full-access + approval=never` 下常规应用/浏览器访问/站点自动放行（保留敏感应用硬拦截、OTP fail-closed 与 `confirm:true`）；默认 overlay 强调色固定保留 `#339cff`、DOM `--cxu-accent` 保留 `#0285ff`（根治 `appearance: host` 读取灰色 `--dsw-alias-border-selected: #adb2b8` 变灰问题）；同步修正 Skill 文档与测试；`build:client`/`build:harness`/`check` exit 0、`npm test` **399/399**、3 档 DPI 全绿、重打 `.tgz` 并提交 | 提交 `920abff` 已落 `master` |
| 2026-12-01 | lead | **P10 前置实测与正式方案立项（D23）**：实地核验 DSH `0.2.2-rc.5`（`dsh-fs-sandbox` 三档放行 `read`、50 KB 单读上限、`dsh-tools` 无全局截断）、Node v24（排坑 `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG`，验证词法重写 `import()` → 白名单 `__cxuImport()` 在 hardened VM 与 `node:repl` 均零 flag 通过）与本机 Codex `26.1120.6357.1` 原生 `computer-use` / `chrome` Skill 与文档；按用户拍板（双方案一、无降级回退、仅计章程暂不派发）更新 `AGENTS.md`/`PLAN.md`/`TRACKER.md` 并拆分 `docs/tickets/P10-01..04` | 提交 `6605b29` 已落 `master` |
| 2026-12-01 | lead + wp1-p10-01-native-skills / wp2-p10-02-repl-import / wp2-p10-03-sky-bridge / wp3-p10-04-browser-native | **P10 全面收官（D23）**：Wave 1（`P10-01` 沙箱外原生 Skill 镜像器 + 无回退 Provider + 删除仓库 `skills/`、`P10-02` 词法级 `rewriteDynamicImports` + 双模式只读 `__cxuImport`）审阅补修 3 处边界并提交 `78d5c3d`；Wave 2（`P10-03` 电脑侧彻底统一至受控 `import("@oai/sky")` → `sky.*` 并补齐 `ipc.md` `action?`、`P10-04` 浏览器侧白名单拦截 `browser-client.mjs` + 160K 预算 + 文档/locale 同步）审阅通过；`P10-G` 总复验 `build:client`/`build:harness`/`check` exit 0、`npm test` **436/436**、`npm run doctor` exit 0、3 档 DPI（A16/B22/§4.4 7/7）全绿零残留，产出 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（59 文件 / 213.5 kB，零 `skills/`） | 新 `.tgz` 已就绪，待用户 Desktop `U4/U5` 实机终验 |
| 2026-12-02 | lead + wp1-p10-05-computer-js-parity | **P10-05 同配置对照精修（D24）**：完成 `gpt-6.2-sol`/`low`/`danger-full-access` 原生 Codex vs 插件 P10 同配置实测对照；对齐 `codex_computer_js.description`（移除「优先用 AX 控件编号」偏向，改按原生 `mcp__node_repl__js` 说明 REPL 契约）与 `renderComputerJsResult`（去外层 JSON 信封、`coordinate_note`、`screenshot_id=` 行与末尾赋值回显，仅输出 `nodeRepl.write` 文本、边界提示与纯图片块，保留结构化 `value`/`presentationMeta`/legacy 渲染零破坏）；`npm run check` exit 0、`npm test` **437/437** 全绿，重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（59 文件 / 214.0 kB，SHA-1 `f2ee0edecd1c865bc09fc3098bb54290f0cb7413`） | 提交 `164de68` 已落 `master` |
| 2026-12-02 | lead + wp1-p10-06-skill-desc-parity | **P10-06 Skill 目录描述原生对齐（D25）**：移除 `NATIVE_SKILL_SPECS.computer.descriptionSuffix` 中文后缀与未解锁工具名，新增 `adaptSkillDescription` 仅定向替换 `/\bfrom ChatGPT\b/gu` → `from DeepSeek Harness`（未命中时原样透传）；`npm run check` exit 0、`host-skills` **27/27**、`npm test` **438/438** 全绿，重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（59 文件 / 214.0 kB，SHA-1 `f1eb3ac497d9a178eb339688588e36deb5bb8b2f`） | 待用户安装新版 `.tgz` 复测并确认是否 `git commit` |
| 2026-12-02 | lead + wp1-p10-07-remove-commands | **P10-07 移除同名斜杠指令与死代码清理（D26）**：核实 DSH `0.2.2-rc.5` 同名 Command 会在 `/` 菜单重复展示并在行首抢占同名 Skill 后，按用户拍板彻底删除 `src/host/commands.mjs`、移除 `src/index.mjs` 的 `registerCommands` 与 `createSkillActivationGate` 死方法 `activate`，新增 `scripts/check.mjs` 防回归校验并同步 `test/host-{tools,conflicts,skills}.test.mjs`、`README.md`、`docs/MIGRATION.md`、`docs/PLAN.md`、`docs/TRACKER.md`；`npm run check` exit 0、`npm test` **438/438** 全绿，重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（58 文件 / 212.6 kB，SHA-1 `9d10a59c4dc292c3fb1338f02302c8eb8ec15a7a`） | 待用户安装新版 `.tgz` 复测并确认是否 `git commit` |
| 2026-12-02 | lead + wp3-p10-08-browser-ipc-meta / wp2-overlay-banner-text | **P10-08 浏览器实机 P0/P1 修复 + 桌面顶栏中文文案更新**：基于 2026-12-02 原生 Codex vs `session.v4.jsonl` 浏览器实机对照，定位并修复 3 项核心问题：① `sanitizeResponseMeta`/`recordNotification` 严格剥离 `undefined` 键与非有限数，根治原生 `n7e()` `history.screenshot: undefined` 引发的写操作 `IPC 成功结果不是合法 JSON` 及预览帧全灭；② `lifecycle.mjs` 补齐 `endTurn` 拒绝/钩子错误 `warn` 日志与 `agent/disposed`/`session/disposed` 活跃停机 `info` 日志，`worker.mjs` 在零 RPC 纯 JS 报错时精确标 `not_executed`；③ `live-capture.mjs` 解析 `tab_ax_get_state` 头部标题/URL 并通过同 worker `sessionMemory` 跨调用保留 `browserName`/`tabMeta`，`tools.browser.mjs` 过滤内部 RPC 动词防泄露到 `meta.cxu.detail`；随后按用户要求将 `overlay-config.mjs` 默认中文顶栏文案由 `正在使用你的电脑` 改为 `DeepSeek Harness 正在使用你的电脑` 并同步 `computer-overlay`/`p6-lifecycle-regression` 断言。`npm run check` exit 0、`computer-overlay`+`p6-lifecycle-regression` **30/30**、重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（58 文件 / 214.5 kB，SHA-1 `545136ba566391fbdc37fcc1ff584afa51588d1e`） | 新 `.tgz` 已就绪，待用户 Desktop 复测并确认是否 `git commit` |
| 2026-12-02 | lead + wp1-p10-09-skill-gate-setup-json | **P10-09 修复 Skill 门控作用域失效与 `codex_browser_setup` IPC JSON 清洗**：分析 P10-08 复测会话（23 步 / 91.8s）并核实本机 `@deepseek-ai/dsh-web-app/cordis.patch.yml:547-554`（Desktop 禁用全局 `tool-skill` 行、改由各 Agent Preset 作用域挂载），修复两项 P0 根因：① `skills.mjs`/`index.mjs` 在 `skillsAvailable(agent)` 中按 `ctx.tools.get('skill', agent)` 作用域查找，并配合 `registerUnifiedSkills().isSkillsMounted()` 与非严格 Cordis `ctx.get('skills'|'agents', false)`，恢复 `toolActivation: 'skill'` 门控；② `worker.mjs` 导出非截断的 `toStrictJson()` 统一清洗 `handleSetup()` 与 `onCall` 返回体（零截断保留 >100 KB 文档与 base64），根治 `codex_browser_setup` 报 `IPC 成功结果不是合法 JSON`。Lead 复审通过，`npm run check` exit 0、`npm test` **449/449** 全绿，重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（58 文件 / 215.5 kB，SHA-1 `3206938d95c362148abc08ee62cbd5e46067d0c1`） | 新 `.tgz` 已就绪，待用户 Desktop 复测并确认是否 `git commit` |
| 2026-12-03 | lead + wp1-p11-01-host-trim / wp4-p11-02-client-native-ui / p11-harness / p11-web-docs / p11-gallery | **P11 原生风格 UI 统一收官（D27）**：电脑/浏览器活动行与预览卡切至 DSH 宿主主题；移除 `appearance`、本机界面资源桥与 ASAR 读取器，旧配置宽容忽略；接入宿主图片 Factory、截图 fallback 与 Inspect；更新文档、视觉脚本和四张基线。`check` exit 0；活动行 16/16、浏览器 22/22 + 7/7、快照 4/4、隔离 Web 12/12；重打 `.tgz`（56 文件 / 194,349 B，SHA-1 `f13571b76ac00cd654b5e750e25dc487503baaba`）。最终全量 **443/444**；`IPC_STOP_FAILED` 在基线 `14ccbc5` 同样复现，证据见 [validation.md](validation.md#p11--dsh-宿主风格与设置精简) | 待用户 Desktop U4/U5 终验；未提交 git |
| 2026-12-07 | lead（用户授权直修） | **适配 Codex Desktop `26.1201.5006.0`（`@oai/sky 0.8.1` 移除 `./repl`）热修**：① `discovery.mjs` 将 `@oai/sky` 的 `./service` 保留为必选（`requireSkyService`），`./repl` 改为按 `exports` 可选解析，并在 `inspectUnifiedEnvironment()` 校验 `sky.entry`、`sky.serviceEntry` 与 `cua.tinySkyEntry`；② `computer-cua.mjs` 移除多余的 `!sky.replEntry` 校验，改为校验 `cua.tinySkyEntry`/`sky.entry`/`sky.serviceEntry`；③ `status.mjs`/`tools.computer.mjs`/`index.mjs` 让 `codex_computer_status` 与设置页同步校验 `serviceEntry` 与 `@oai/cua`，`bin/cli.mjs` 的 `doctor` 电脑探针升级覆盖 `codex_computer_js(sky.list_windows)` 只读路径；④ 补齐 `discovery`/`computer-cua-repl`/`host-tools` 回归测试。`npm run check` exit 0、`npm test` **447/447**（含原生 `Sky 0.8.1` 冷/暖零残留）、`npm run doctor` exit 0；重打 `.tmp/dsh-codex-computer-use-unified-0.1.0.tgz`（56 文件 / 194.9 kB，SHA-1 `ef8f8ff400cccd2cc31afb7818b488c4512ed243`）并热更新至本机 DSH `desktop` profile | 待用户在 DSH 重启后复测 |
