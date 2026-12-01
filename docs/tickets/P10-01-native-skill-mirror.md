# Ticket P10-01 · 沙箱外原生 Skill 镜像器与 Provider 重构（无降级回退）

- **所属阶段**：P10 Wave 1（D23）
- **负责工作包**：WP-1（Host 发现与 Skill Provider）+ WP-7（打包清单与校验）
- **状态**：已完成（Lead 审阅通过，2026-12-01）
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

> 完工时间：2026-12-01 · 子代理 `wp1-p10-01-native-skills`（未 git commit，等 lead 审阅）

### 6.1 实现摘要

- **`src/shared/discovery.mjs`**：`discoverCodexPackage()` 返回值新增 `openaiBundledPluginsDir = join(resourcesDir, 'plugins', 'openai-bundled', 'plugins')`；既有 `~/.codex` 禁止访问校验、Windows 路径别名校验零改动。
- **`src/host/native-skills.mjs`（新建，314 行）**：
  - `NATIVE_SKILL_SPECS` 冻结配置表，字段与 ticket §2 完全一致（computer：`computer-use` + 3 份 docs + 中文 `descriptionSuffix`；browser：`control-chrome` + 2 行 `scripts/browser-client.mjs` 占位桩）。
  - `syncNativeSkillsMirror({ codexPackage, pluginDataDir, fs, logger })`：
    - 先校验 `pluginDataDir` 为绝对路径、且不落在 `~/.codex`（含任意 `.codex` 路径段）或 `codexPackage.installLocation` 内，非法即抛错且**不产生任何 IO**；`win32` 下所有比较统一 `.toLowerCase()`，大小写变体（`.CODEX`、盘符/目录名大小写）无法绕过；
    - 版本号清洗为 `[A-Za-z0-9._-]`（截断 96 字符），`.`/`..`/空 → 双侧报错不落盘；目标根为 `<pluginDataDir>/native-skills/<safeVersion>/`；
    - 每侧独立核查 `join(openaiBundledPluginsDir, pluginDir, relPath)` 全部存在且为普通文件，任一缺失只跳过该侧并写入 `errors[side]`（不生成半成品、无内置降级）；
    - 缓存：`.mirror-manifest.json` 校验 `version`/`codexVersion`/`sourceDir` + 每个源文件 `size` + `mtimeMs` + 占位桩版本 + 目标文件存在；命中时**零写入**（实测第二次同步 `mkdir/writeFile/rename/rm` 调用数为 0）；
    - 写入：单文件临时名 + `rename` 原子替换，Windows 覆盖失败（`EPERM/EACCES/EEXIST/ENOTEMPTY/EBUSY`）时先删目标再重试；随后写 manifest，并清理 `native-skills/` 下其他版本目录（删除失败仅 `logger.warn`）；
    - 只读镜像白名单文件，`plugins/browser`（IAB）、`extension-host.exe`、原生 `browser-client.mjs` 源码等**从不复制**（测试断言镜像目录精确文件集）。
  - `buildHostAdapterPreamble(side, entry)`：紧凑确定的 Markdown 适配头（电脑侧 373 字符、浏览器侧 725 字符），覆盖 ticket §4.2 全部映射（`node_repl`→`codex_computer_js`/`title`、`status`/`stop`、`confirm:true`+`reason`、`@oai/sky`；`mcp__node_repl__js`→`codex_browser_js`、`reset_repl:true` 取代 `js_reset`、忽略 `@exec max_output_tokens` pragma、仅外部 Chrome/Edge（无 `dot`/`iab`）、镜像插件根 POSIX 绝对路径、`setupBrowserRuntime` 受控拦截、`codex_browser_status` 诊断）。
- **`src/host/skills.mjs`**：Provider 重构为唯一读取镜像；`list()` 过滤 conflict-blocked 侧、缓存发现与镜像结果、`complete` 区分持久/瞬时失败；`get()` 重新解析并注入适配头（`content = preamble + "\n\n---\n\n" + 原生正文`），持久失败 `control.invalidate()` + `undefined`；`UNIFIED_SKILL_NAMES`/`BUNDLED_SKILL_RANK`/`parseSkillMarkdown`/`createSkillActivationGate` 保留（gate 代码逐字节未改，既有 12 条用例零回归）。发现/镜像**全部延迟到 `list`/`get`**，注册阶段不探测 Codex（单测断言 `discoverCalls === 0`）。
- **`src/index.mjs`**：仅 `registerUnifiedSkills(ctx, runtime, { pluginDataDir, logger })` 一行传参。
- **删除仓库 `skills/` 全部 7 份文件**；`package.json` `files` 移除 `"skills"`。
- **`scripts/check.mjs`**：新增 D23 断言——`files` 不得含 `skills`、仓库根不得存在 `skills/` 目录、`native-skills.mjs`/`skills.mjs` 导出与冻结契约（注册名/原生名/插件目录/镜像清单/2 行占位桩/禁止 `plugins/browser`/适配头关键字与 POSIX 绝对路径）完整、`src|bin|test|package.json|cordis.patch.yml` 无 OpenAI 专有残留、`src|assets|bin|lib|locale` 无原生专有资源文件名。

### 6.2 修改文件清单

| 文件 | 动作 |
|---|---|
| `src/shared/discovery.mjs` | 修改（+`openaiBundledPluginsDir`） |
| `src/host/native-skills.mjs` | **新建** |
| `src/host/skills.mjs` | 重构 Provider（gate/解析器不变） |
| `src/index.mjs` | 1 行传参 |
| `package.json` | `files` 移除 `"skills"` |
| `scripts/check.mjs` | 重写 D23 检查 |
| `test/discovery.test.mjs` | 新增 `openaiBundledPluginsDir` 断言 |
| `test/host-skills.test.mjs` | 全量重写（23 条） |
| `skills/codex-computer-use/**`、`skills/codex-browser-use/**`（7 文件） | **删除** |
| `docs/tickets/P10-01-native-skill-mirror.md` | 状态栏 + 本节证据 |

### 6.3 验收命令实测输出

`node scripts/check.mjs`（exit 0）：

```
JavaScript 语法、插件清单、原生 Skill 镜像契约（D23）、本地化、图标与 Client 构建检查通过。
```

`node --test test/discovery.test.mjs test/host-skills.test.mjs test/host-tools.test.mjs`（exit 0）：

```
ℹ tests 51
ℹ pass 51
ℹ fail 0
ℹ duration_ms 4526.4517
```

附加全量回归 `node --test test/*.test.mjs`（exit 0，含并行 `P10-02` 新增用例）：

```
ℹ tests 422
ℹ pass 422
ℹ fail 0
```

`test/host-skills.test.mjs` 26 条覆盖：双侧镜像与精确文件集、同版本缓存零重拷、升级清理旧版本、单侧缺失、禁止写入 `~/.codex`/安装目录/相对路径（0 IO）、**Windows 大小写变体绕过拦截（`.CODEX`/`.Codex`/安装目录大小写）**、版本清洗与 `..` 拒绝、Codex 缺失/缺 `openaiBundledPluginsDir`、适配头映射与确定性、真实注册（`codex-native`/POSIX `resourceBase`/描述 ≤500/正文逐字节保留）、无 Codex 无降级、单侧 conflict 过滤、持久失效 `invalidate` 与瞬时重试、**镜像文件运行期被删后 `get()` invalidate + 下次 `list()` 重同步自愈**、**`list()` 持久读失败同样丢弃镜像缓存并在下次重同步**、瞬时发现失败重试、rank 覆盖、`ctx.inject`/直接 registry/minimal host、gate 既有 4 条零回归。

本机真实 Codex `26.1120.6357.1` 只读镜像冒烟（临时 `pluginDataDir`，测后删除）：

```
codexPackage.version = 26.1120.6357.1
openaiBundledPluginsDir = C:\Program Files\WindowsApps\OpenAI.Codex_26.1120.6357.1_x64__2p2nqsd0c76g0\app\resources\plugins\openai-bundled\plugins
mirrorRoot = C:\Users\Wu\AppData\Local\Temp\cxu-real-mirror-*\native-skills\26.1120.6357.1
errors = {"computer":null,"browser":null}
computer -> codex-computer-use nativeName=computer-use bodyChars=1416
browser  -> codex-browser-use  nativeName=control-chrome bodyChars=13104 stubs=1
browser stub = "// Virtual browser-client entry intercepted inside codex_browser_js.\nexport {};\n"
```

真实 Provider 冒烟（真实 `discoverCodexPackage` + 真实镜像，mock `ctx.skills`）：

```
complete = true
codex-computer-use | source=codex-native | rank=30 | descChars=102 | resourceBase=C:/Users/Wu/AppData/Local/Temp/cxu-real-provider-*/native-skills/26.1120.6357.1/computer-use/skills/computer-use
  contentChars=1796 | endsWithNativeBody=true
codex-browser-use | source=codex-native | rank=30 | descChars=185 | resourceBase=C:/Users/Wu/AppData/Local/Temp/cxu-real-provider-*/native-skills/26.1120.6357.1/chrome/skills/control-chrome
  contentChars=13838 | endsWithNativeBody=true
```

（`bodyChars` 1416 / 13104 与 ticket §1 前置实测事实一致；`endsWithNativeBody=true` 证明 `get()` 只在顶部追加适配头、原生正文逐字节保留。）

### 6.4 交接备注（不属本 ticket 写域）

- `README.md`、`docs/MIGRATION.md`、`docs/third-party-notices.md`、`docs/validation.md` 仍描述“随包分发 `skills/` 原创文档”，与 D23 现状不符；按 ticket 分工留给 **P10-04**（“更新 README/MIGRATION/notices/locale/validation”）一并修正，本 ticket 未越界修改。
- `src/shared/repl-eval.mjs`、`src/computer/**`、`src/browser/**`、`src/host/tools.*.mjs`、`src/host/status.mjs`、`client/**`、`docs/TRACKER.md`、`docs/PLAN.md` 均未改动（`git status` 中 `repl-eval.mjs`/`repl-eval-import.test.mjs` 为并行 `P10-02` 子代理改动，与本 ticket 无关）。
- 未执行 `git commit`，等 lead 审阅 diff 后统一处理。

### 6.5 Lead 复审补修（2026-12-01，已完成）

1. **Windows 大小写无关路径拦截**（`src/host/native-skills.mjs`）：新增 `pathComparator(platform)`，`win32` 下把 `pluginDataDir` 与 `~/.codex`、`codexPackage.installLocation` 及每个路径段统一 `.toLowerCase()` 后再比较；`syncNativeSkillsMirror` 新增可选 `platform` 参数（默认 `process.platform`，供测试注入）。补单测 `syncNativeSkillsMirror blocks case-variant Codex paths on Windows`：`.CODEX`、`Data/.Codex`、安装目录大小写反转（`OPENAI.CODEX_INSTALL` vs `openai.codex_install/mirror`）全部拒绝且**零 IO**；正常 `pluginDataDir` 仍放行。
2. **持久读失败后清空镜像缓存以自愈**（`src/host/skills.mjs`）：`get()` 在 `read.persistent === true` 时除 `control.invalidate()` 外新增 `mirrorState = undefined`；`list()` 遇到 `read.persistent` 同样重置缓存（瞬时失败仍只置 `complete: false`）。补 2 条单测：
   - `a mirror file deleted at runtime invalidates and the next list re-syncs to self-heal`：删除镜像内 `SKILL.md` → `get()` 返回 `undefined` 且 `invalidate` 1 次 → 下次 `list()` 重新调用 `syncMirror`（计数 1→2）、文件被重新镜像、两侧候选恢复；
   - `list() also drops the cached mirror after a persistent read failure`：删除镜像文件后 `list()` 只返回另一侧且 `complete: true`、不触发 `invalidate`；下次 `list()` 重新同步并自愈。
3. 复跑验收（同一工作树，全绿）：`node scripts/check.mjs` exit 0；`node --test test/discovery.test.mjs test/host-skills.test.mjs test/host-tools.test.mjs` → **51/51 pass**；全量 `node --test test/*.test.mjs` → **422/422 pass**。
   - 注：复跑过程中曾有一次 `check.mjs` 因并行 `P10-02` 子代理正在编辑的 `src/shared/repl-eval.mjs`（第 915 行注释）瞬时语法错误而失败，等待其落盘后已恢复 exit 0；该文件不属本 ticket 写域、也未由本 ticket 改动。
