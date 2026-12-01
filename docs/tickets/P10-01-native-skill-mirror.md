# Ticket P10-01 · 沙箱外原生 Skill 镜像器与 Provider 重构（无降级回退）

- **所属阶段**：P10 Wave 1（D23）
- **负责工作包**：WP-1（Host 发现与 Skill Provider）+ WP-7（打包清单与校验）
- **状态**：待派发
- **依赖**：无（与 `P10-02` 写域完全不相交，可并行开工）

## 1. 背景、前置实测事实与目标

按 **D23** 裁定，本插件不再自维护原创内置 `skills/` 副本，也不保留降级回退逻辑；桌面与外部浏览器两套 Skill 唯一源自本机已安装的 Codex Desktop 原生插件目录（仅复用 `plugins/computer-use` 与 `plugins/chrome`，明确排除 `plugins/browser` IAB）：

- **DSH `0.2.2-rc.5` 实测事实**：
  - `@deepseek-ai/dsh-fs-sandbox`（`src/index.ts:7-8`）：`Reads pass through untouched: every mode permits reading.` — 在 `read-only` / `workspace-write` / `danger-full-access` 三档下，`read` 工具读取工作区外的插件镜像目录及相对 `resourceBase` 的 `../../docs/*.md` 全部放行。
  - `@deepseek-ai/dsh-tool-fs`（`src/read-render.ts:14`）：`READ_MAX_BYTES = 50 * 1024`，`READ_LIMIT = 2000`；本机 Codex `26.1120.6357.1` 的 `computer-use` 文档（`SKILL.md` 1.5 KB、`guidance.md` 13.9 KB / 260 行、`api.md` 8.0 KB / 141 行、`confirmations.md` 4.6 KB / 88 行）单次读取均无截断。
  - 现有 [parseSkillMarkdown](../../src/host/skills.mjs) 已实测零修改解析两份本机原生 `SKILL.md`（`computer-use` 正文 1,416 字符、`control-chrome` 正文 13,104 字符）。
- **核心设计要求**：
  - 宿主进程在沙箱外只读镜像本机 Codex 原生 Skill/文档至 `<pluginDataDir>/native-skills/<codexVersion>/`，绝不修改 Codex 安装目录或 `~/.codex`，绝不入 git / `.tgz`。
  - **无降级回退**：彻底删除仓库 `skills/` 目录并从 `package.json` `files` 移除 `"skills"`；Codex 未安装或原生文件缺失时明确记录错误日志并跳过注册，不再回退内置文案。
  - **注册名采用方案一**：DSH 中注册的 Skill 名保持 `codex-computer-use` / `codex-browser-use`（兼容既有 `/codex-computer-use`、`/codex-browser-use` 命令、`createSkillActivationGate` 且避免与官方 `dsh-cua` 或用户自装 Skill 撞名）。
  - **不改原生文件 + 顶部薄 DSH 适配头**：磁盘镜像保持原生内容不变，仅在 `provider.get()` 返回给模型的 `content` 顶部动态拼接精炼的 DSH 宿主适配头。

## 2. 冻结契约（供 Wave 2 与测试消费）

1. **`src/shared/discovery.mjs`**：
   - `discoverCodexPackage(options)` 成功返回值新增字段：
     ```js
     openaiBundledPluginsDir: join(resourcesDir, 'plugins', 'openai-bundled', 'plugins')
     ```
2. **`src/host/native-skills.mjs`（新建）**：
   - `NATIVE_SKILL_SPECS`（冻结配置表）：
     - `computer`：
       - `registeredName: 'codex-computer-use'`
       - `nativeName: 'computer-use'`
       - `pluginDir: 'computer-use'`
       - `skillRelPath: 'skills/computer-use/SKILL.md'`
       - `resourceRelDir: 'skills/computer-use'`
       - `mirrorFiles: ['skills/computer-use/SKILL.md', 'docs/guidance.md', 'docs/api.md', 'docs/confirmations.md']`
       - `descriptionSuffix: '（Windows 桌面应用观察与操控；通过 codex_computer_js 复用本机 Codex Computer Use 原生规程）'`（附加在原生英文 `description` 后，避免中文对话漏触发，总长严格 ≤ 500 字符）
     - `browser`：
       - `registeredName: 'codex-browser-use'`
       - `nativeName: 'control-chrome'`
       - `pluginDir: 'chrome'`
       - `skillRelPath: 'skills/control-chrome/SKILL.md'`
       - `resourceRelDir: 'skills/control-chrome'`
       - `mirrorFiles: ['skills/control-chrome/SKILL.md']`
       - `stubFiles: [{ relPath: 'scripts/browser-client.mjs', content: '// Virtual browser-client entry intercepted inside codex_browser_js.\nexport {};\n' }]`
   - `syncNativeSkillsMirror({ codexPackage, pluginDataDir, fs, logger })`：
     - 返回 `{ version, mirrorRoot, entries: { computer?: MirrorEntry, browser?: MirrorEntry }, errors: Record<string, string> }`；
     - 每个 `MirrorEntry` 含 `{ side, registeredName, nativeName, skillPath, resourceBaseDir, pluginRoot, stubPaths }`。
   - `buildHostAdapterPreamble(side, entry)`：返回紧凑、确定的 DSH 宿主适配头 Markdown（置于原生 `SKILL.md` 正文之前，以 `---` 分隔）。
3. **`src/host/skills.mjs`**：
   - 保持导出：`UNIFIED_SKILL_NAMES`、`BUNDLED_SKILL_RANK`、`parseSkillMarkdown`、`registerUnifiedSkills(ctx, runtime, options)`、`createSkillActivationGate`。
   - `registerUnifiedSkills` 支持测试注入：`options.discoverPackage`、`options.syncMirror`、`options.readFile`、`options.pluginDataDir`、`options.rank`。

## 3. 写域（Write Scope）

- `src/shared/discovery.mjs`
- `src/host/native-skills.mjs`（新建）
- `src/host/skills.mjs`
- `src/index.mjs`（仅调整 `registerUnifiedSkills(ctx, runtime)` 传入/配合所需配置，不改动其他工具、审批或池逻辑）
- 删除 `skills/codex-computer-use/**` 与 `skills/codex-browser-use/**`（移除整个 `skills/` 目录）
- `package.json`（仅从 `files` 移除 `"skills"`）
- `scripts/check.mjs`
- `test/host-skills.test.mjs`
- `test/discovery.test.mjs`
- 本 ticket「6. 交付证据」节

**严格禁止修改**：`src/shared/repl-eval.mjs`、`src/computer/**`、`src/browser/**`、`src/host/tools.*.mjs`、`src/host/status.mjs`、`client/**`、`docs/TRACKER.md`、`docs/PLAN.md`。

## 4. 改造规格

### 4.1 发现与原子镜像器（`src/shared/discovery.mjs` + `src/host/native-skills.mjs`）

1. `discoverCodexPackage()` 返回对象补充 `openaiBundledPluginsDir`。不得弱化现有禁止访问 `~/.codex` 的路径校验。
2. `syncNativeSkillsMirror()` 镜像逻辑：
   - 必须先校验 `pluginDataDir` 为绝对路径且不指向 `~/.codex` 或 Codex 安装目录；版本目录名须经过安全清洗（如仅允许 `[A-Za-z0-9._-]`，防路径穿越），目标根目录为 `join(pluginDataDir, 'native-skills', safeVersion)`。
   - 对每一侧（`computer`、`browser`）单独核查其 `mirrorFiles` 在 `join(codexPackage.openaiBundledPluginsDir, spec.pluginDir, relPath)` 下全部存在且为普通文件；任一必需文件缺失则记录到 `errors[side]` 并跳过该侧（不生成半成品、不做内置降级）。
   - 命中缓存：读取 `<mirrorRoot>/.mirror-manifest.json`，若 `codexVersion`、`sourceDir` 与所有源文件的 `size` + `mtimeMs` 及占位桩版本一致且目标文件存在，直接复用免重复拷贝。
   - 写入更新：先写临时目录或单文件临时名后原子替换（Windows `rename`/覆写容错），写入 `.mirror-manifest.json`；**清理同一 `native-skills/` 下的其他旧版本目录**（容忍删除失败仅记 `logger.warn`）。
   - 严禁镜像 `plugins/browser`（IAB）或任何非白名单二进制/图片/脚本资源；`chrome/scripts/browser-client.mjs` 仅写入 2 行纯注释占位桩（不复制任何 OpenAI `browser-client.mjs` 源码）。

### 4.2 薄 DSH 宿主适配头（`buildHostAdapterPreamble`）

- **电脑侧（`computer`）**：
  - 明确说明在 DSH 中，下文原生文档里的 `node_repl` 对应工具 **`codex_computer_js`**（每次调用必须传简短非空的 `title` 说明当前动作与目标应用）；
  - 只读环境诊断用 `codex_computer_status`，显式停止本会话电脑运行时用 `codex_computer_stop`（常规步骤勿调用）；
  - 涉及原生确认文档要求动作当刻确认的高风险操作时，可传 `confirm: true` 与 `reason` 触发 DSH 确认卡片；
  - `await import("@oai/sky")` 由 `codex_computer_js` 沙箱直接提供受控 `sky`，勿搜索或启动外部 helper。
- **浏览器侧（`browser`）**：
  - 明确说明在 DSH 中，下文原生文档里的 `mcp__node_repl__js` 对应工具 **`codex_browser_js`**（传简短非空 `title`，重置上下文用 `reset_repl: true` 代替 `js_reset`，无需执行 tool discovery 搜索 `node_repl js`）；
  - 忽略 Codex 专属的 `// @exec: {"max_output_tokens": ...}` pragma；本插件当前仅提供外部 Chrome/Edge 扩展（无 `dot` 与 `iab`）；
  - `<plugin root>` 为当前镜像插件根路径（输出明确 POSIX/Windows 绝对路径），`import("<plugin root>/scripts/browser-client.mjs")` 由 `codex_browser_js` 沙箱直接拦截并返回受控 `setupBrowserRuntime`（会话 `agent` 亦已预初始化，也可先用 `codex_browser_setup` 预检）；
  - 扩展未安装或通信异常时优先用 `codex_browser_status` 诊断，勿引导用户前往 Codex Desktop 的 `Settings → Computer use`；高风险确认可传 `confirm: true` 与 `reason`。

### 4.3 Provider 重构（`src/host/skills.mjs`）

1. `list(listOptions)`：
   - 过滤掉 `runtime?.conflicts?.[side]?.blocked === true` 的一侧；
   - 通过 `discoverPackage` + `syncMirror` 获取可用侧镜像（缓存同次生命周期内有效的发现与镜像结果；失败且非持久错误时可按 `complete: false` 允许后续重试，Codex 缺失或文件缺失时记清晰 `warn` 日志且**不回退任何静态内置 Skill**）；
   - 读取对应镜像 `SKILL.md`，用 `parseSkillMarkdown` 校验 frontmatter 的 `name === spec.nativeName`；
   - 生成 candidate：`name: spec.registeredName`（`codex-computer-use` / `codex-browser-use`）、`description`（电脑侧拼 `descriptionSuffix` 并确保 ≤ 500 字符；浏览器侧用原生 `description`）、`source: 'codex-native'`、`provider: 'cxu'`、`rank: options.rank ?? BUNDLED_SKILL_RANK`、`resourceBase: { kind: 'directory', path: posix(entry.resourceBaseDir) }`、`locator`。
2. `get(candidate, getOptions)`：
   - 重新校验目标侧镜像 `SKILL.md` 并解析，返回 `{ ...summary, content: `${buildHostAdapterPreamble(side, entry)}\n\n---\n\n${parsed.content}` }`；
   - 持久读失败（`ENOENT`/`ENOTDIR`/非法 frontmatter）时调用 `control.invalidate()` 并返回 `undefined`。
3. 保留 `createSkillActivationGate` 完整行为不变（仍基于 `codex-computer-use` / `codex-browser-use` 与无 `skills` 服务降级常驻）。

### 4.4 清理旧 `skills/` 与更新 `scripts/check.mjs`

1. 删除 `skills/` 目录全部 7 份文件；从 `package.json` 的 `files` 数组删除 `"skills"`。
2. 更新 `scripts/check.mjs`：
   - 校验 `package.json` `files` **不得**包含 `"skills"`，且仓库根下不得存在打包残留的 `skills/` 目录或 OpenAI 专有文件；
   - 校验 `src/host/native-skills.mjs` 与 `src/host/skills.mjs` 语法与导出完整；
   - 其余既有检查（JS 语法、manifest、locale、图标、client 构建产物等）全部保持绿灯。

## 5. 验收标准与验证命令

- `test/discovery.test.mjs`：覆盖 `discoverCodexPackage()` 返回 `openaiBundledPluginsDir`。
- `test/host-skills.test.mjs`：全量更新并覆盖：
  - `syncNativeSkillsMirror`：正常双侧镜像（含 `computer-use/docs/*.md` 相对路径结构保持与 `chrome/scripts/browser-client.mjs` 2 行占位桩）、同版本命中缓存跳过重拷贝、升级新版本自动清理旧版本镜像、单侧文件缺失只产出另一侧且记录 `errors`、禁止写入 `~/.codex` 或 Codex 安装目录；
  - `registerUnifiedSkills`：成功注册为 `codex-computer-use` / `codex-browser-use`、`resourceBase` 指向镜像目录、`get()` 顶部注入适配头且原生正文逐字节保留、Codex 未安装或原生文件缺失时**无降级回退**（不注册、记 warn）、单侧 conflict 过滤、持久错误触发 `control.invalidate()`；
  - `createSkillActivationGate`：既有 100% 用例零回归。
- 验证命令：
  - `node scripts/check.mjs`
  - `node --test test/discovery.test.mjs test/host-skills.test.mjs test/host-tools.test.mjs`

## 6. 交付证据

> 待子代理完工后在此填写实现摘要、修改文件清单与上述命令实测输出。
