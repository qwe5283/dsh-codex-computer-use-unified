# 第三方组件说明 / Third-Party Notices

本插件源码以及随包发布的原创图形资源（`icon.svg`、`docs/preview.svg`、`assets/computer-sprite.png`、`assets/browser-cursor.png` 与客户端内联 SVG 图标）均采用 [MIT 许可证](../LICENSE)。

本插件为社区插件，**不是 OpenAI 或 DeepSeek 官方产品**，亦无官方从属关系。

## 1. 原生 Skill 文档（运行期只读镜像，不随包分发）

本插件**不再随包分发任何 Skill 文档**：`package.json` 的 `files` 不含 `skills`，仓库与 `.tgz` 中均无 `skills/` 目录。`codex-computer-use` 与 `codex-browser-use` 两套 Skill 由宿主进程在沙箱外**只读镜像**用户本机已安装 Codex Desktop 的原生插件文件（D23）：

- `resources/plugins/openai-bundled/plugins/computer-use/skills/computer-use/SKILL.md` 与 `docs/{guidance,api,confirmations}.md`
- `resources/plugins/openai-bundled/plugins/chrome/skills/control-chrome/SKILL.md`

镜像目标是插件私有运行数据目录 `<pluginDataDir>/native-skills/<codexVersion>/`；磁盘镜像保持原生内容逐字节不变，仅在返回给模型的正文顶部动态拼接本项目撰写的精简 DSH 宿主适配头（工具名映射与 `title`/`reset_repl`/`confirm` 约定）。上述原生文档版权归 OpenAI 所有，**不随本插件分发、不入 git、不打包进 `.tgz`**，仅在用户本机运行期被只读引用。

镜像白名单**明确排除** `plugins/browser`（IAB）以及任何原生二进制/脚本；`chrome/scripts/browser-client.mjs` 只写入 2 行纯注释占位桩（真实入口由 `codex_browser_js` 的白名单加载器接管，不复制任何 OpenAI `browser-client.mjs` 源码）。`scripts/check.mjs` 会校验仓库根下不得存在 `skills/` 目录，并扫描 `src|bin|test|package.json|cordis.patch.yml` 的 OpenAI 专有许可证/版权残留。

## 2. DeepSeek Harness 宿主包

运行期由宿主 DeepSeek Harness（`0.2.2-rc.5`）提供的包与客户端模块（`@deepseek-ai/*`、宿主提供的 `react` / `react/jsx-runtime` 等）均遵循其各自许可证，不随本插件分发。本插件运行期 `dependencies` 为空；开发期工具（`esbuild`、`react`、`react-dom`）仅用于构建与测试。

## 3. 本机动态发现的外部 Codex 组件（不随包分发）

本插件在运行期**仅以只读方式动态发现并调用**用户本机已安装的以下外部组件，**绝不包含、不修改、不打包、不再分发**任何 OpenAI 专有代码、二进制程序、字体、美术资源、浏览器扩展或用户账户凭据：

- **Codex Desktop Windows 运行时与 CLI**：`@oai/cua`（含 `tinyskyAlt` 与原生 helper 协议类型）、`@oai/sky`、`@oai/browser-desktop`、`codex.exe` 及 Windows 原生 Computer Use 辅助程序（`codex-computer-use*.exe` 等），版权归 OpenAI 所有。电脑侧持久 REPL 与浏览器侧持久 REPL 都只在本机加载这些模块，模块路径与版本由运行期动态发现。
- **外部浏览器原生消息宿主与扩展**：`com.openai.codexextension`（`codex-chrome-native-host.exe` / `extension-host.exe`）及用户在 Microsoft Edge / Google Chrome 中自行安装的 ChatGPT 浏览器扩展，版权归 OpenAI 所有。

本插件的 MIT 许可证仅适用于本仓库源码与自绘资源，**不适用于上述任何外部专有组件，也不适用于运行期只读镜像到插件数据目录的原生 Skill/文档**。使用本插件前，用户应已合法安装并遵守其本机 Codex Desktop 及相关扩展的许可条款。

## 4. 可选本机资源桥（`assets.useLocalCodexAssets`，默认关闭）

本插件默认仅使用系统字体与自绘资源。若用户在设置中**主动开启** `assets.useLocalCodexAssets: true`，Host 进程会以只读方式从用户本机 Codex 安装目录读取界面字体与雪碧图，并仅通过带鉴权的本地回环接口提供给当前 DSH 页面渲染使用；这些资源不会被复制到插件包中，也不会对外分发。若本机文件不可用、版本变化或开关关闭，插件自动退回默认系统字体与自绘资源。

## 5. 隐私与本地目录边界

- 本插件**运行时不读写用户的 `~/.codex` 目录**，亦不向 Codex 安装目录写入任何文件（只读访问 `~/.codex` 仅用于开发期调研与对照，不属插件运行时行为）。
- 原生 Skill 镜像只写入 DSH 插件数据目录内的私有路径 `<pluginDataDir>/native-skills/<codexVersion>/`（并按版本自动清理旧目录），不写入 Codex 安装目录、不写入用户主目录。
- 电脑操控工作进程使用位于 DSH 插件数据目录内的隔离私有 `CODEX_HOME`，仅写入原生桌面状态条配置（`computer-use/config.json`）与最小离线防护配置（`config.toml`，关闭后台插件同步以避免无关网络请求与残留进程）。
