# 2026-12-01 · 原生 Codex vs DSH 插件实测与 Agent Loop 对齐诊断

> 归档用途：沉淀 2026-12-01 实测对比数据与 DSH `0.2.2-rc.5` 源码核实结论（源码行号锚定于基线提交 `b5c054c`），作为 [PLAN.md](../PLAN.md) 中 P8/P9 排期及 `docs/tickets/` 的事实依据。注：实测对比中双方模型不同（`deepseek-flash` vs `gpt-6.2-sol`），分词器与图片计费存在模型差异，后续回归验收应以“单步工具结果文本字节数/图片数”等模型无关指标为主、token 增量为辅。本文件为快照记录，只增不改。

## 1. 实测对比对象与变量隔离

- **共同任务**：「打开 Windows 画图工具，输入 `hello world`」
- **原生 Codex**：Codex Desktop `26.1120.6357.1`（`gpt-6.2-sol`, `effort=low`, `workspace-write`, `approval=on-request`），工具链为 `exec` 代码编排 + `mcp__node_repl__js` + `@oai/sky`。
- **本插件 v1.0**：DSH `0.2.2-rc.5`（`deepseek-flash`, `danger-full-access`, `approval=never`），工具链为 `codex_computer_read` + `codex_computer_action` + `@oai/sky 0.7.26`。
- **变量说明**：
  - 双方最终均成功在 Windows 画图输入 `hello world`，原生光标光晕与 `1145×744` JPEG 截图清晰度一致。
  - 原生总时长 `78.15s`（vs 插件 `43.15s`）中，含开场读 4 份文档 `13.56s` 与 `launch_app` 审批等待 `24.80s`（DSH 因 `danger-full-access + never` 命中 `app-consent.mjs:46–50` 自动免审放行）；扣除这两项，原生视觉操作环路为 **25.7s、0 报错**。
  - 双方 `sky.list_apps()` 均未返回画图（原生 helper 按字母截断在 40 条 `Game Bar`），属底层 `@oai/sky` 限制，非插件退化。

## 2. 核心实测指标对照

| 指标 | 原生 Codex（`node_repl` + `@oai/sky`） | 插件 v1.0（`codex_computer_*`） | 差距 |
|---|---:|---:|---|
| 操作阶段上下文净增长 | **+5,703 tokens**（`36.8k → 42.5k`） | **+35,306 tokens**（`31.8k → 67.1k`） | **~6.2× 净增长** |
| 视觉操作单步上下文增量 | `+410 ~ +1,235` tokens/步 | **`+5,413 ~ +5,807`** tokens/步 | **~4.5–5× 膨胀** |
| `list_apps` 回传上下文 | JS `.filter()` 后写回 `[]`（2 字符，`+120` tokens） | 40 条完整 JSON（7,263 字符，`+2,488` tokens） | `+2,368` tokens 纯噪音 |
| 模型总输出 tokens | **827** | **2,291** | 2.8× |
| 操作工具回合数 | 9 次 `node_repl`（0 失败） | 11 次（含 `status`、`set_value` 失败、强制重观察、`stop`） | 多出 4 次非必要/恢复回合 |

## 3. 插件 v1.0 实证缺陷清单（归入 P8）

1. **上下文爆炸与废步诱导（→ `P8-01`）**：
   - `src/computer/controller.mjs:63–65` 与 `src/host/tools.computer.mjs:46` 将 `include_text` 默认设为 `true`（原生 `@oai/sky` 默认 `false`），每次动作刷新强制序列化整棵 AX 树（画图 WinUI3 199 行含 3 份重复 `TextToolbarPopup`/`文本编辑框` 子树，单步 10.3–11.1 KB）。
   - `list_apps` / `list_windows` 不支持筛选过滤。
   - `src/host/tools.computer.mjs:182` 诱导模型开场先调 `status`（4.03s）、结束手动调 `stop`（4.61s），尽管 `turn/end` 本身已自动关闭。
   - `src/computer/controller.mjs:152` 硬断言 `observation.state.accessibility?.focused_element`，在无 UIA 焦点的画布/自绘软件或纯截图模式下会直接拒绝 `type_text`。
2. **错误吞没与文案重复（→ `P8-02`）**：
   - Step 7 对不带 `(settable, string)` 标记的 `126 文本编辑框` 调 `set_value` 失败；`src/computer/controller.mjs:188–195` 将异常消息覆写为通用句，`src/shared/errors.mjs:97–107` `toWireError()` 丢弃 `cause.message`，`src/host/tools.computer.mjs:79–85` `hinted()` 又叠加 `formatModelHint()`，模型仅收到两遍重复空话而不知根因。
3. **ActivityRow 4 项渲染缺陷（→ `P8-03`）**：
   - `src/host/status.mjs:44` 直接写入 `Microsoft.Paint_8wekyb3d8bbwe!App` / `.exe`，被 `client/src/computer/activity-map.ts:40–55` 折为「应用」（`client/src/locale.ts:47`），对话流连续刷屏「已打开 应用 / 已在 应用 中点击」。
   - `client/src/computer/activity-map.ts:98` 对 `failed` 走 `.completed` 文案（失败的 Step 7 误显「已设为“hello world”」），且 `client/src/computer/activity-row.css` 无 `[data-state="failed"]` 样式。
   - `src/host/screenshots.mjs:34–52` `buildFrameRef()` 倒序取最后一张，在多图层弹窗时把 `1145×744` 主窗口（`screenshot-0`, `zIndex: 0`）错选为 `770×68` 文本工具条浮窗（`screenshot-1`, `zIndex: 1`）。
   - 执行中因入参无 `app` 仅显示「正在点击」，完成后才跳变，且未利用语义 `title` / 精简 `reason`。
4. **`@oai/sky` 能力缺口（→ `P8-04`）**：未透出 `paste`、`get_window`、`disable_diff`。

## 4. DSH Agent Loop 架构错位审查（归入 P9）

对照本机 DSH `0.2.2-rc.5`（`dsh-skill`、`dsh-tool-skill`、`dsh-skill-office`、`dsh-tools`、`dsh-tool-executor-ptc`、`dsh-cua`）与原生 Codex（`plugins/openai-bundled/{computer-use,chrome,unified-computer-use}`）：

1. **技能注册完全缺失（→ `P9-01`）**：原生按需加载 4 份文档（~28.5 KB）与浏览器路由 `SKILL.md`；DSH 已具备对等的 `ctx.skills.register()` / `registerProvider()` + `dsh-tool-skill`（含 `/name` 用户显式触发），本插件注册了 0 个 Skill，全靠工具 `description` 硬塞几百字。
2. **工具定义与实现分裂（→ `P9-02`）**：原生电脑与浏览器统一走延迟暴露的极简 `node_repl`/`cua_repl` JS 工具（带语义 `title`）；本插件常驻 6 个 Eager 工具、空 `output.schema: {}`（不适配 DSH PTC `run_code` SDK），且浏览器侧是 REPL 而电脑侧是离散单步 JSON 工具。
3. **审批边界错位（→ `P9-03`）**：`src/computer/app-consent.mjs:46–50` 在 `danger-full-access + approval=never` 下直接跳过应用级授权，而原生 Codex 与 DSH 官方 `dsh-cua` 均要求应用授权独立于会话工具审批策略；且代码层仅硬拦 `LockApp.exe` 与 `Win/Meta` 键，缺敏感应用拦截表。
4. **回合末冷关闭（→ `P9-04`）**：`src/computer/worker.mjs:57–61` 在 `turn/end` 直接 `sky.close()` 销毁 helper，而非原生发送 `end_turn` RPC 保持常驻暖连接；未评估 Named Pipe、音频录制与全桌面会话模式。
