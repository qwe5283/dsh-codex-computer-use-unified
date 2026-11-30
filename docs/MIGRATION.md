# 旧插件迁移指南（A / B → 统一插件）

本插件 `dsh-codex-computer-use-unified` 取代早期的两个独立社区插件：

- 旧浏览器插件（A）：`dsh-codex-browser-use`
- 旧电脑操控插件（B）：`dsh-codex-computer-use`

三者共用同一套工具名（`codex_computer_*` 与 `codex_browser_*`）。如果检测到旧插件仍处于安装/启用状态，本插件会按单侧 **fail-closed** 策略拒绝注册冲突侧工具，并在日志与斜杠命令中给出卸载提示。

> 与 `dsh-sidebar-control`（内置浏览器工具 `builtin_browser`）**无冲突，可安全共存**；v1 不占用其工具名与内置浏览器控制链路（内置浏览器作为 IAB backend 计划在 v1.1 引入）。

---

## 1. 迁移步骤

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

## 2. 旧配置键 → 新配置键对照表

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
| `autoApproveBrowserAccess` | `autoApprove.browserAccess` | `false` | `true` 时非完全权限也跳过外部浏览器访问授权；`confirm: true` 仍始终询问 |
| `autoApproveApps` | `autoApprove.apps` | `false` | `true` 时非完全权限也跳过应用首次授权；`confirm: true` 仍始终询问 |

### 统一插件新增配置键

| 新配置键 | 默认值 | 说明 |
|---|---|---|
| `computer.overlay.enabled` | `true` | 是否在插件私有 `CODEX_HOME` 写入原生桌面状态条配置（绝不读写 `~/.codex`） |
| `computer.overlay.accentColor` | `null` | 原生状态条强调色（`#rrggbb`）；`null` 时随主题派生 |
| `computer.overlay.locale` | `null` | 原生状态条语言（如 `zh-CN` / `en-US`）；`null` 时跟随 DSH 界面语言 |
| `appearance` | `'codex'` | 对话流卡片配色：`codex`（Codex 风格）或 `host`（继承 DSH 主题） |
| `assets.useLocalCodexAssets` | `false` | 可选只读桥：默认关闭（系统字体 + 自绘资源）；开启后仅从本机 Codex 安装目录只读加载本地界面字体/雪碧图 |

---

## 3. 配置迁移示例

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
    appearance: codex
    assets:
      useLocalCodexAssets: false
```

---

## 4. 迁移后验证

1. **离线自检（零桌面操作、不接管真实标签页）**：
   ```powershell
   npx dsh-codex-computer-use-unified doctor
   ```
   确认 `computer.runtimeFound`、`browser.runtimeFound` 与双只读探针 `probes.browser.ok` / `probes.computer.ok` 均为 `true`。
2. **宿主内检查**：
   - 在任意会话运行 `/codex-computer-use status` 与 `/codex-browser-use status`，确认无冲突报错。
   - 打开 **设置 → 电脑操控 / 浏览器操控**，确认 Windows 权限状态、Edge/Chrome 扩展诊断、已授权列表与外观选项正常显示。
3. **授权说明**：旧插件基于内存的会话授权不会自动迁移；升级后如开启了「始终允许」，会在当前 DSH profile 作用域内持久保存，并可随时在设置页一键撤销（撤销即刻停止对应工作进程）。
