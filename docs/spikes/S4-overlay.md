# P0-S4 · 私有 `CODEX_HOME` 与原生 Computer Use overlay 实测

> 日期：2026-11-28（Asia/Shanghai）  
> 结论：**部分通过，不满足 PLAN §5 的 S4 全量验收标准。**  
> 已通过：独立 Node worker、动态发现、私有 `CODEX_HOME` 下的只读调用与应用授权、JPEG 截图元数据、优雅关闭。  
> 未通过：`get_window_state` 后没有观察到 `codex-computer-use-status-pill`，因此不能确认 helper 使用中文文案或自定义 accent；`~/.codex` 前后快照存在 1 个后台日志 WAL 的 mtime 变化，不能声明严格“零修改”。

## 1. 范围、安全边界与复现

- 测试脚本：[probe-s4.mjs](../../spikes/p0-s4/probe-s4.mjs)
- Win32/UIA 采集器：[native-evidence.ps1](../../spikes/p0-s4/native-evidence.ps1)
- 私有 home：`D:\Projects\GitHubClone\dsh-codex-computer-use-unified\.tmp\s4-codex-home\`
- 原始证据（gitignored，重跑会覆盖）：`.tmp/s4-codex-home/evidence/probe-results.json` 与 `initial-result.json`
- 复现命令（仓库根目录）：

```powershell
node spikes/p0-s4/probe-s4.mjs
```

父进程只负责调度与快照；每轮 sky 都在新的 Node 子进程中运行。子进程内设置：

```text
CODEX_HOME=<repo>\.tmp\s4-codex-home
CODEX_CLI_PATH=<动态发现的 codex.exe>
```

没有修改父进程、用户或系统环境。`globalThis.nodeRepl` 仅存在于子进程，并在 `finally` 删除。

测试只调用 `list_windows`、`list_apps`、`get_window_state`、`service_info`（若存在）和 `close`。**没有 click、scroll、press_key、type_text、set_value、drag 或 activate_window。** 临时 Notepad 使用随机空白文件 `s4-blank-<pid>-<timestamp>.txt`，启动前若已有 Notepad 进程会安全拒绝；目标必须同时满足本次进程命令行和唯一窗口标题。仅该精确 app id 的 elicitation 返回 `accept`，其他请求一律 `decline`。临时文件与进程均已清理。

写入的初始配置：

```json
{
  "accentColor": "#0285ff",
  "direction": "ltr",
  "locale": "zh-CN",
  "strings": {
    "usingComputer": "正在使用你的电脑",
    "escToCancel": "按 Esc 取消"
  }
}
```

## 2. 六项核实结果

| # | 项目 | 结果 | 实测摘要 |
|---|---|---|---|
| 1 | 启动、发现与 elicitation | **通过** | 发现 `@oai/sky 0.7.26` 和包内 `codex.exe`；独立 worker 内设置私有 env 后加载成功。收到完整 Notepad 应用授权，精确匹配后 `{action:"accept"}` 生效。 |
| 2 | CLI 定位与鉴权 | **通过** | `list_windows` 9 项，1408 ms；`list_apps` 40 项，21 ms；无鉴权、配置或 CLI 错误。 |
| 3 | 原生 overlay、本地化、截图与 capabilities | **未通过 / 部分有答案** | helper 启动且只读截图成功，但 `list_windows` 后、`get_window_state` 后及 6 秒保持期间都未枚举到 status pill，UIA 文本为空。截图为 JPEG、1 区域。公共 `sky` 不暴露 `service_info`，无法确认 `window3_v1`。 |
| 4 | `~/.codex` 未被修改 | **未达到严格证明** | 零新增、零删除；`logs_2.sqlite-wal` 的 mtime 改变、size 不变。已有 `codex.exe app-server` 在测试前长期运行，但快照本身不能证明变化归属，因此不能声称零修改。 |
| 5 | 优雅关闭 | **通过** | `sky.close()` 成功；所属 helper PID 30392 退出，status pill 为 0；本次 Notepad 两个相关 PID 均退出。最终独立复查 helper/overlay/Notepad 均为 0。 |
| 6 | 二次配色、重启与缺失/损坏配置 | **按约定跳过** | 首次中文文案未成功，未运行 purple 新 worker 和缺失/损坏用例。初始 worker 内做过配置热修改，但因无 overlay，无法判断热重读。 |

## 3. 发现、调用与授权证据

### 3.1 运行时

```text
sky version: 0.7.26
sky root: C:\Program Files\WindowsApps\OpenAI.Codex_26.1120.6357.1_x64__2p2nqsd0c76g0\app\resources\cua_node\bin\node_modules\@oai\sky
codex.exe: C:\Program Files\WindowsApps\OpenAI.Codex_26.1120.6357.1_x64__2p2nqsd0c76g0\app\resources\codex.exe
worker PID: 15896
helper PID: 30392
helper command: "...\codex-computer-use.exe" --parent-pid 15896
```

helper 的 `--parent-pid` 精确指向本次隔离 worker，证明它不是其他 Codex 会话的进程。

### 3.2 只读调用

```json
{
  "list_windows": { "ok": true, "durationMs": 1408, "count": 9 },
  "list_apps": { "ok": true, "durationMs": 21, "count": 40 },
  "get_window_state": { "ok": true, "durationMs": 3130 }
}
```

私有 home 下没有复制任何凭据；上述调用仍成功。因此，**当前 window2 只读路径不依赖读取默认 `~/.codex` 中的登录凭据**，私有 `CODEX_HOME` 也没有妨碍 `codex.exe` 动态定位。这里没有推断其他写入路径或完整 Codex 登录功能都不依赖默认 home。

### 3.3 `createElicitation` 完整请求

```json
{
  "message": "Allow Codex to use 记事本?",
  "meta": {
    "codex_approval_kind": "mcp_tool_call",
    "connector_id": "computer-use",
    "connector_name": "Computer Use",
    "persist": ["session", "always"],
    "riskLevel": "low",
    "tool_params": {
      "app": "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App"
    },
    "tool_params_display": [
      { "name": "app", "display_name": "App", "value": "记事本" }
    ]
  }
}
```

请求中没有 `approvals_reviewer`。本次仅返回：

```json
{ "action": "accept" }
```

原生调用随即成功，说明在这条 Computer Use 应用授权路径上，**不需要额外伪造 `approvals_reviewer:"user"`**。决定来源应由 DSH Host 的真实用户答复和审计记录表达。

## 4. Overlay 与 UIA / Win32 实测

### 4.1 时间线

- `list_windows` 成功后：helper 已启动，但 `codex-computer-use-status-pill` 为 0。
- 对本次唯一空白 Notepad 调用 `get_window_state` 成功后：status pill 仍为 0。
- 16:50:33–16:50:41（本地时间）保持约 6 秒并再次采集：status pill 仍为 0。
- 因窗口不存在，没有窗口位置/大小、`GetWindowText` 或 UIA `Name` 可记录；中文 `正在使用你的电脑 / 按 Esc 取消` 未获证实。

最终证据片段：

```json
{
  "overlayVisibleAfterListWindows": false,
  "overlayTexts": [],
  "overlayVisible": false,
  "chineseConfirmed": false,
  "afterHoldTexts": [],
  "serviceInfo": { "exposed": false }
}
```

采集器使用 C# `EnumWindows` 获取全部顶层窗口，再筛选 `codex-computer-use*`，对匹配项调用 Win32 `GetClassName` / `GetWindowText` / `GetWindowRect` 和 UIA `AutomationElement.FromHandle`。过程中修正了 PowerShell 回调漏报及 UIA 离屏元素 `Infinity` 坐标问题；最终有效轮次使用修正后的 C# 枚举器。

**仍需用户肉眼补充确认**：在上述 6 秒时间段是否实际看到蓝色顶栏。若看到，说明还存在采集盲区；若未看到，则可确认当前只读 window2 路径没有触发 display overlay。没有要求用户执行点击或输入。

### 4.2 对 F1 的影响

静态调研 F1 的配置文件契约没有被本次否定，但“驱动同一个 public `sky` helper 就天然在只读调用时显示顶栏”这一运行前提未获证实。由于默认英文顶栏也未出现，当前结果更像是 **overlay 的触发条件未满足**，而不是单独的中文配置失效；不能据此判断 helper 是否读取了 `config.json`。

私有配置文件 SHA-256：

```text
8777661cbc27dcfdf9c7cf48092ad3a4c07563bce41f82b905244da78320b5e5
```

该 hash 只证明写入内容，不证明 helper 实际读取。后续应先在真实 Codex 或一个另行授权的受控动作路径确认 status pill 的触发条件，再验证 locale/accent，不能把 P2 的原生中文顶栏视为已完成验收。

## 5. S5 两个未验证项的答案

### 5.1 #6：窗口截图格式与区域

本次 `get_window_state({include_screenshot:true,include_text:true})` 返回：

```json
{
  "screenshotRegionCount": 1,
  "screenshots": [
    {
      "id": "screenshot-0",
      "width": 1141,
      "height": 735,
      "originX": 178,
      "originY": 171,
      "zIndex": 0,
      "mediaType": "image/jpeg",
      "approximateDecodedBytes": 31800
    }
  ]
}
```

`nodeRepl.emitImage` 也收到 `image/jpeg`。因此 **window2 窗口路径同样是 JPEG，不是 PNG**；若接 S5 provider 的 `image/png` 契约，必须转码。此次只有 1 个区域，菜单/对话框等多区域合成行为仍未验证。

### 5.2 #8：`window3_v1`

公共 `sky` 对象没有暴露 `service_info` 方法（`typeof sky.service_info === 'undefined'`），本轮没有绕过公共 API 直接连接 helper。故本机 helper 是否广告 `window3_v1` **仍未验证**；不能从 `get_window_state` 成功反推该 capability。

## 6. `~/.codex` 快照 diff

只进行 `readdir` / `lstat`，最多两层，不读取任何凭据或文件内容。最终有效轮次：

```json
{
  "added": [],
  "deleted": [],
  "modified": [
    {
      "path": "logs_2.sqlite-wal",
      "before": { "mtimeMs": 1795855809532.28, "size": 4268352 },
      "after": { "mtimeMs": 1795855849535.264, "size": 4268352 }
    }
  ],
  "unchanged": false
}
```

测试前系统已有以下进程（并非本轮启动）：

```text
codex.exe app-server -c thread_unload_delay_secs=0
CreationDate: 2026-11-28 13:10:49 +08:00
```

多轮快照中变化均只涉及 `logs_2.sqlite` / `logs_2.sqlite-wal`，符合既有 app-server 持续写日志的背景噪声；但 stat 快照不能建立严格的进程归属。结论只能是：

- 没有观察到新增或删除；
- 除后台日志 mtime 外，没有其他两层内条目变化；
- **不能把本轮标记为“`~/.codex` 零修改已证明”，也不能断言该日志变化由 S4 helper 造成。**

若必须得到严格零 diff，需要在用户明确允许暂停既有 app-server、且无其他 Codex 写入者的维护窗口重测；本轮没有停止或修改任何既有 Codex 进程。

## 7. 关闭与最终残留

```json
{
  "skyClose": { "ok": true },
  "ownedHelperPids": [30392],
  "remainingOwnedHelpersAfterClose": [],
  "remainingOwnedPillsAfterClose": [],
  "notepadCleanup": {
    "killed": [29188, 30608],
    "remainingOwned": [],
    "exited": true
  }
}
```

16:51:59 本地时间再次独立运行采集器：

```json
{"windows":[],"helperProcesses":[],"notepadProcesses":[],"targetProcess":null}
```

因此当前没有本轮新增的 `codex-computer-use*.exe`、status pill 或临时 Notepad，用户可以继续 S7。3080 上的 DSH web 进程未被访问或修改。

## 8. 对 `ipc.md` 与 P2 的接线结论

1. **保留 `ipc.md` §6 的私有 `codexHome` 设计**：Host 生成路径，worker 校验必须位于插件数据目录，在独立 computer worker 内设置；动态发现与只读链已证明可行。
2. **应用授权 IPC 不需要 `approvals_reviewer`**：原生请求未包含它，`{action:"accept"}` 已足够；Host 仍必须根据真实用户答复决定 accept/decline，不能把自动批准标成用户决定。
3. **S4 不能勾全通过**：PLAN 的“原生顶栏显示中文”尚未满足，严格零修改快照也未满足。TRACKER 应由 lead 标为部分/阻塞并保留证据，不应进入“已完成原生本地化”的状态。
4. **P2 可以先实现配置写入 adapter，但必须带降级**：`accentColor`、`locale`、`strings` 的写入格式可复用本探针；实际 overlay 触发与读取需另验。验收前不得声称中文/accent 已生效，必要时保留默认英文 overlay。
5. **补充 provider 适配事实**：window2 截图需要 JPEG→PNG；单区域已实测，多区域与 `window3_v1` 仍待验证。
6. **后续最小验证建议**：先在真实 Codex 中观察同一 helper 何时创建 status pill，再在独立 worker 中复现触发条件；只有出现顶栏后，热修改、新 worker、缺失/损坏配置的结论才有意义。
