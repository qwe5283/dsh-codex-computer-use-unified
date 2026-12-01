# 项目协作规则（所有 Agent 必读）

本项目是 DeepSeek Harness 插件 `dsh-codex-computer-use-unified`：复用本机 Codex 运行时，在 DSH 中还原 Codex 的电脑使用与浏览器使用体验。

## 角色（PLAN §6，D8）

- 用户：产品决策、视觉验收、E2E 测试（desktop profile）。
- lead：架构与技术选型、接口契约、派发与审阅、TRACKER 维护；不直接写实现代码。
- 子代理：全部编码实现与单元测试；开发期用 web profile（`dsh --profile web` 的带 token URL）做渲染自检；交付时向 lead 汇报证据，由 lead 勾选 TRACKER。

## 开工

1. 先读 [docs/PLAN.md](docs/PLAN.md) §0（交接须知），再读 [docs/TRACKER.md](docs/TRACKER.md) 的「当前状态」。
2. 只做 TRACKER 中的「下一步」或用户指定的条目；若该条目已拆出单任务 ticket（`docs/tickets/<ID>-*.md`，D16），子代理直接按 ticket 的写域与规格开工，无需通读历史归档。
3. 涉及 DSH 插件 API 时先加载 `dsh-doc` skill，以已安装版本的文档和源码为准；需要 Codex 事实时查 `docs/research/`，必要时回到 `.research/` 或 Codex 安装目录核对。

## 红线（详见 PLAN §0.5）

- 允许只读访问 `~/.codex` 与 Codex 安装目录（调研/对照原生插件与日志，以及宿主进程只读镜像原生 `computer-use`/`chrome` Skill 至插件私有运行数据目录，D17/D23），严禁写入或修改 `~/.codex` 与 Codex 安装目录；插件运行时须继续使用插件数据目录的独立私有 `CODEX_HOME`。不打包、不提交任何 OpenAI 专有资源（`.research/`、`docs/research/assets/`、`golden/` 及运行时镜像的原生 Skill/文档）。
- 浏览器与电脑运行时保持分处独立进程（安全/故障/生命周期隔离，D19）；不削弱 `BrowserAccessBroker` 默认拒绝、敏感应用硬拦截表、`confirm:true` 人工确认、OTP/表单 fail-closed 与三档权限边界（D20/D22）。
- 会在用户桌面上实际点击或输入的操作（如 P0-S4、P0-S7、实机测试），执行前先征得用户同意。
- Client 类名加 `cxu-` 前缀；toolview key 等于工具 wire name 且 `priority:-1`。

## 收工

- 勾选条目必须附证据；已拆 ticket 的任务由子代理把详细交付证据写回自己的 `docs/tickets/<ID>-*.md`（避免并发编辑 `docs/TRACKER.md`），由 lead 审阅后勾选 TRACKER、更新「当前状态」并追加会话日志。
- 改变规格的决策先记入 TRACKER 决策日志，再同步 PLAN。
- 多个 Agent 并行时按 PLAN §6 与 ticket 的写域分工。
