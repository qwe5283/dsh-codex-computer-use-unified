# 旧插件迁移指南（A / B → 统一插件）

本插件 `dsh-codex-computer-use-unified` 取代早期的两个独立社区插件：

- 旧浏览器插件（A）：`dsh-codex-browser-use`
- 旧电脑操控插件（B）：`dsh-codex-computer-use`

三者共用同一套工具名（`codex_computer_*` 与 `codex_browser_*`）。如果检测到旧插件仍处于安装/启用状态，本插件会按单侧 **fail-closed** 策略拒绝注册冲突侧工具，并在日志与斜杠命令中给出卸载提示。

> 与 `dsh-sidebar-control`（内置浏览器工具 `builtin_browser`）**无冲突，可安全共存**；v1 不占用其工具名与内置浏览器控制链路（内置浏览器作为 IAB backend 计划在 v1.1 引入）。

---

## 1. 从 v1.0 升级到 P9（v1.1）

P9 把插件从 v1.0 的 6 个工具（电脑侧为离散 `codex_computer_read` / `codex_computer_action`）升级为对齐原生 Codex CUA 的 Skill + 持久 REPL 形态（7 个主工具，可选恢复 2 个旧工具）。升级无需手工迁移配置，但以下三处行为变化需要确认。

### 1.1 电脑主工具切换为持久 JS REPL

- 电脑主工具由 `codex_computer_read` / `codex_computer_action` 切换为 `codex_computer_js`（前置 `title`，在独立 worker 的持久 JavaScript REPL 中通过受控 `cua` facade 观察与操作桌面）、`codex_computer_status`（只读诊断，不启动 worker）与 `codex_computer_stop`（显式停止并失效旧观察）。
- 若旧提示词、技能或自动化脚本仍按离散工具名调用，可显式配置 `computer.legacyTools: true` 恢复注册；默认 `false` 时这两个工具不进入模型工具表。
- v1.0 历史会话中的 `codex_computer_read` / `codex_computer_action` 调用日志仍以 ActivityRow 正常渲染（toolview 永久保留），与 `legacyTools` 取值无关。

### 1.2 默认按 Skill 动态解锁工具

- 默认 `toolActivation: 'skill'`：电脑侧与浏览器侧工具分别在加载 `codex-computer-use` / `codex-browser-use` Skill（`skill()` 或对应斜杠命令）后才对模型可见，与 `dsh-tool-office` 的 `when` 模式一致。
- 如需工具始终常驻（例如外部编排直接调用工具名），配置 `toolActivation: 'always'`。
- 宿主缺少 `skills` 服务或 `skill` 工具时自动降级为常驻，无需额外配置。

### 1.3 权限边界（D20 → D22）

- `danger-full-access` 且审批策略为 `never` 时，应用授权、外部浏览器访问授权与站点授权**自动放行**（D22 回归 v1.0 与 `b5c054c` 体验）；其他权限模式下仍需人工授权。
- 如希望在非完全权限下也全自动，请显式开启 `autoApprove.{ apps, browserAccess, sites }: true`，或在授权卡上点击「始终允许」（按 DSH profile 持久保存，可随时在设置页撤销）。
- 敏感应用（锁屏/登录界面、UAC 与凭据对话框、Windows 安全中心、任务管理器、密码管理器、认证器）由 Host 同步 `ctx.tools.guard()` 与 worker 受控 facade 双层硬拒绝，先于任何自动放行，任何配置都无法通过；`confirm: true` 仍始终要求当次人工确认，OTP/表单仍 fail-closed。

---

## 2. 迁移步骤

### 第一步：记录旧配置（如有自定义）

先查看当前 profile 下的旧配置（如有覆盖项请记下，用于按下方对照表迁移到新命名空间）：

```powershell
dsh --profile desktop --dump-config
```

### 第二步：卸载旧插件

按实际已安装情况移除 A 和/或 B：

```powershell
dsh plugin --profile desktop remove dsh-codex-browser-use
dsh plugin --profile desktop remove dsh-codex-computer-use
```

### 第三步：安装统一插件并重启 DSH

从发布包（`.tgz`）或本地源码目录安装：

```powershell
# 从发布包安装
dsh plugin --profile desktop add "C:\路径\dsh-codex-computer-use-unified-0.1.0.tgz" --ignore-scripts

# 或从本地源码目录安装（安装前需先 npm run build:client）
dsh plugin --profile desktop add "C:\路径\dsh-codex-computer-use-unified" --ignore-scripts
```

安装完成后**重启 DeepSeek Harness**，使 Host 与 Client 卡片、设置页和命令生效。

---

## 3. 旧配置键 → 新配置键对照表

本插件支持自动读取旧顶层配置键作为兼容回退，**但推荐迁移到新的命名空间配置**。

优先级规则：**单次工具参数覆盖（如 `codex_browser_js.timeout_ms`） > 显式新命名空间键 > 旧顶层别名键 > 内置默认值**。

| 旧配置键（A / B） | 新配置键（统一插件） | 默认值与范围 | 迁移说明 |
|---|---|---|---|
| `timeoutMs` | `computer.timeoutMs` | `30000`（`1000–120000` ms） | 若未显式设置新键，旧顶层 `timeoutMs` 会自动回填到两侧；超出 `120000` ms 时 `computer.timeoutMs` 自动夹紧至 `120000` ms 并记录 warning |
| `timeoutMs` | `browser.timeoutMs` | `60000`（`1000–300000` ms） | 同上，浏览器上限为 `300000` ms |
| `approvalTimeoutMs` | `computer.approvalTimeoutMs` / `browser.approvalTimeoutMs` | `120000`（`1–600000` ms） | 与工具执行超时独立；交互审批期间会暂停 IPC 执行计时 |
| `skyDir` | `computer.skyDir` | `null`（自动发现） | 显式指定本机 `@oai/sky` 目录 |
| `codexPath` | `computer.codexPath` | `null`（自动发现） | 显式指定本机 `codex.exe` 路径 |
| `allowedApps` | `computer.allowedApps` | `[]`（不限制） | 允许操控的应用 ID 白名单 |
| `observationTtlMs` | `computer.observationTtlMs` | `120000`（`1000–600000` ms） | `get_window_state` 返回的 `observation_id` 有效期 |
| `browserDesktopDir` | `browser.browserDesktopDir` | `null`（自动发现） | 显式指定本机 `@oai/browser-desktop` 目录 |
| `availableBackends` | `browser.availableBackends` | `'chrome'` | 外部浏览器扩展 backend；v1 会自动过滤 `iab` |
| `autoApproveBrowserAccess` | `autoApprove.browserAccess` | `false` | `true` 时跳过外部浏览器访问授权询问；`confirm: true` 仍始终询问 |
| `autoApproveApps` | `autoApprove.apps` | `false` | `true` 时跳过应用首次授权；`confirm: true` 与敏感应用拦截仍始终生效 |
| `autoApproveSites` | `autoApprove.sites` | `false` | `true` 时跳过站点授权询问；OTP/表单仍 fail-closed（P9 新增别名） |

### 统一插件新增配置键

| 新配置键 | 默认值 | 说明 |
|---|---|---|
| `computer.overlay.enabled` | `true` | 是否在插件私有 `CODEX_HOME` 写入原生桌面状态条配置（绝不读写 `~/.codex`） |
| `computer.overlay.accentColor` | `null` | 原生状态条强调色（`#rrggbb`）；`null` 时始终为 Codex 蓝 `#339cff`（不跟随宿主主题色） |
| `computer.overlay.locale` | `null` | 原生状态条语言（如 `zh-CN` / `en-US`）；`null` 时跟随 DSH 界面语言 |
| `toolActivation` | `'skill'` | `'skill'`：按内置 Skill 的 `when` 动态解锁工具（缺 `skills`/`skill` 时自动降级常驻）；`'always'`：工具始终注册 |
| `computer.legacyTools` | `false` | 是否额外注册旧离散工具 `codex_computer_read` / `codex_computer_action`；历史会话 toolview 与冲突检测不受影响 |
| `computer.warmHelper` | `false` | 预留的 helper 暖连接保活开关（由 `P9-04` 生命周期回归决定启用策略，默认关闭） |
| `autoApprove.sites` | `false` | `true` 时跳过站点授权询问；OTP/表单输入仍 fail-closed（兼容旧别名 `autoApproveSites`） |
| `appearance` | `'codex'` | 对话流卡片配色：`codex`（Codex 风格）或 `host`（继承 DSH 主题） |
| `assets.useLocalCodexAssets` | `false` | 可选只读桥：默认关闭（系统字体 + 自绘资源）；开启后仅从本机 Codex 安装目录只读加载本地界面字体/雪碧图 |

---

## 4. 配置迁移示例

将旧的平铺配置：

```yaml
# 旧配置（A + B）
- id: dsh-codex-computer-use
  config:
    timeoutMs: 45000
    allowedApps:
      - 'process:C:\Windows\System32\notepad.exe'
- id: dsh-codex-browser-use
  config:
    timeoutMs: 90000
    availableBackends: chrome
```

合并为统一插件配置（也可直接在 DSH「设置 → 电脑操控 / 浏览器操控」中可视化修改）：

```yaml
- id: dsh-codex-computer-use-unified
  name: dsh-codex-computer-use-unified
  config:
    computer:
      timeoutMs: 45000
      approvalTimeoutMs: 120000
      allowedApps:
        - 'process:C:\Windows\System32\notepad.exe'
      observationTtlMs: 120000
      legacyTools: false
      warmHelper: false
      overlay:
        enabled: true
        accentColor: null
        locale: null
    browser:
      timeoutMs: 90000
      approvalTimeoutMs: 120000
      availableBackends: chrome
    autoApprove:
      browserAccess: false
      apps: false
      sites: false
    toolActivation: skill
    appearance: codex
    assets:
      useLocalCodexAssets: false
```

---

## 5. 迁移后验证

1. **离线自检（零桌面操作、不接管真实标签页）**：
   ```powershell
   npx dsh-codex-computer-use-unified doctor
   ```
   确认 `computer.runtimeFound`、`browser.runtimeFound` 与双只读探针 `probes.browser.ok` / `probes.computer.ok` 均为 `true`。
2. **宿主内检查**：
   - 在任意会话运行 `/codex-computer-use status` 与 `/codex-browser-use status`，确认无冲突报错。
   - 打开 **设置 → 电脑操控 / 浏览器操控**，确认 Windows 权限状态、Edge/Chrome 扩展诊断、已授权列表与外观选项正常显示。
3. **授权说明**：旧插件基于内存的会话授权不会自动迁移；升级后如开启了「始终允许」，会在当前 DSH profile 作用域内持久保存，并可随时在设置页一键撤销（撤销即刻停止对应工作进程）。
4. **P9 升级检查**：
   - 默认 `toolActivation: 'skill'` 下，新会话先调用 `skill({ name: 'codex-computer-use' })`（或执行 `/codex-computer-use`），确认 `codex_computer_js` / `codex_computer_status` / `codex_computer_stop` 出现在工具表；未加载 Skill 时它们不可见属预期行为。
   - 若自动化脚本仍按 `codex_computer_read` / `codex_computer_action` 调用，请设置 `computer.legacyTools: true`。
   - 完全权限（`danger-full-access` + `approval=never`）下应用/浏览器/站点授权仍自动放行（D22），无需为升级额外配置；其他权限模式下才需要在授权卡点击「始终允许」或显式配置 `autoApprove.{ apps, browserAccess, sites }`。
