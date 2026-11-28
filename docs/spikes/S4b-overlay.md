# P0-S4b · `requestMeta`、受控动作与原生 overlay 触发实测

> 日期：2026-11-28（Asia/Shanghai）  
> 结论：**通过（原生 overlay 触发、中文文案、改配及缺失/损坏退化均得到实测证据）。**  
> 触发条件：在非空 `requestMeta` 下，`get_window_state` 仍不触发；对本次空白 Notepad 调用 `activate_window` 后出现 helper 所有的可见 overlay，立即停止阶梯，**未执行 `type_text`**。  
> 重要版本事实：本机实际类名是 `CodexComputerUseCursorOverlay`，没有出现 `codex-computer-use-status-pill`；中文状态文本位于该窗口的 `GetWindowText` / UIA `Name` 中。  
> 清理：本轮新增 helper、overlay、Notepad 和临时 txt 均为 0。机器上仍有测试前已存在的 ChatGPT Swift helper，因此不能声称系统绝对进程数为 0；未触碰该用户进程。

## 1. 范围、复现与安全边界

- 新增探针：[probe-s4b.mjs](../../spikes/p0-s4/probe-s4b.mjs)
- 扩展采集器：[native-evidence.ps1](../../spikes/p0-s4/native-evidence.ps1)
- 原 S4 探针 [probe-s4.mjs](../../spikes/p0-s4/probe-s4.mjs) 保持原样。
- 原始汇总（gitignored）：[probe-s4b-results.json](../../.tmp/s4-codex-home/evidence-s4b/probe-s4b-results.json)
- 各轮原始记录：`initial-result.json`、`purple-result.json`、`missing-result.json`、`corrupt-result.json`，均位于 `.tmp/s4-codex-home/evidence-s4b/`。

复现命令（仓库根目录）：

```powershell
node spikes/p0-s4/probe-s4b.mjs
```

父进程只调度；每轮都启动新的 Node 子进程。子进程在导入 `@oai/sky` 前设置：

```text
CODEX_HOME=D:\Projects\GitHubClone\dsh-codex-computer-use-unified\.tmp\s4-codex-home
CODEX_CLI_PATH=<包内动态发现的 codex.exe>
```

父进程、用户和系统环境均未修改。本轮脚本**完全没有访问 `~/.codex`**，也没有写入 Codex 安装目录。

安全措施：

1. 启动前存在任何 Notepad 或可见 overlay 时安全拒绝；本轮两者均为 0。
2. 仅创建 `s4b-blank-<workerPid>-<timestamp>.txt`；以本次进程命令行、PID 和唯一标题三重锁定，再匹配唯一的 `sky.list_windows()` 项。
3. `createElicitation` 仅接受该窗口的精确 app id `Microsoft.WindowsNotepad_8wekyb3d8bbwe!App`；其他 elicitation 一律 `decline`。
4. 阶梯为 `get_window_state` → `activate_window` → 单次 `type_text('cxu-s4b')`；检测到任何可见 helper 所有顶层窗口即停止，避免固定类名漏报。
5. `finally` 中执行 `sky.close()`、仅按已验证 PID/创建时间终止本次 Notepad、删除临时 txt；保留 `taskkill /F /PID` 兜底。本轮未启用兜底。

## 2. 首轮：触发阶梯定位

### 2.1 隔离与调用身份

```json
{
  "workerPid": 33672,
  "requestMeta": {
    "session_id": "s4b-session-ac87796f-5060-4805-ab16-8255cda429f7",
    "turn_id": "s4b-turn-1"
  },
  "sky": "0.7.26",
  "helperPid": 18404,
  "systemCursorManagerPid": 8200,
  "notepadPids": [26384, 33292]
}
```

主 helper 命令行为 `codex-computer-use.exe --parent-pid 33672`，精确指向本次 worker。`activate_window` 后又出现 PID 8200 的 `--system-cursor-manager 18404 ...` 子进程；两者都计入本次 owned helper 集合。

### 2.2 阶梯结果

| 顺序 | 调用 | 调用结果 | 调用后可见 overlay | 结论 |
|---|---|---:|---:|---|
| 前置 | `list_windows()` | 成功，1450 ms | 否 | 仅枚举不触发 |
| 前置 | 锁定本次 Notepad | PID/命令行/唯一标题均匹配 | 否 | 目标唯一 |
| 阶梯 1 | `get_window_state({include_screenshot:true,include_text:true})` | 成功，3129 ms | 否 | **非空 `requestMeta` + 只读观察仍不足** |
| 阶梯 2 | `activate_window({window})` | 成功，239 ms | **是** | **本次最小已证触发动作** |
| 阶梯 3 | `type_text` | **未执行** | — | 阶梯 2 已出现 overlay，立即停止升级 |

原始 `ladder`：

```json
[
  {"step":"list_windows","detected":false,"exactStatusPill":false},
  {"step":"target_acquired","detected":false,"exactStatusPill":false},
  {"step":"get_window_state","detected":false,"exactStatusPill":false},
  {"step":"activate_window","detected":true,"exactStatusPill":false}
]
```

因此，当前可以断言的**充分链路**是“非空 `session_id`/`turn_id` + 对获授权目标执行 `activate_window`”。本轮没有单独测试空 `requestMeta` 下的 `activate_window`，所以不能反向断言非空 metadata 是该动作触发 overlay 的必要条件；可以确定的是，**仅补 metadata 后再次只读观察仍不会显示 overlay**。

overlay 出现后先采集，再保持约 5 秒并复采；两轮文本一致。`inputActionsSent` 为 `false`，没有任何点击、键盘或文本输入。

## 3. 本次 helper 的全部 HWND 与 UIA 证据

### 3.1 采集器修正

`native-evidence.ps1` 现在先枚举 `codex-computer-use*.exe` PID，再用 Win32 `EnumWindows` + `GetWindowThreadProcessId` 保留这些 PID 的**全部顶层 HWND**，不再只筛选 `codex-computer-use*` className。每个窗口记录：

- HWND、PID、className、visible；
- `GetWindowRect` 和 `GetWindowText`；
- UIA `Name`、control type、class、bounds、最多 64 个 descendants 及 descendant 总数；
- 可选 GDI 屏幕区域 PNG。

另一个必要修正是将 Windows PowerShell 5.1 的重定向 stdout 显式设为 UTF-8。首轮采集中，Notepad 自身的“文本编辑器”也一起乱码，证明乱码在采集传输层而非 helper 配置；修复后重跑得到以下有效中文证据。

### 3.2 `activate_window` 后、5 秒保持开始时

本次主 helper PID 18404 的所有顶层窗口如下；system-cursor-manager PID 8200 没有顶层窗口。

| HWND | className | visible | Win32 rect | `GetWindowText` / UIA Name | UIA 类型 | descendants |
|---|---|---:|---|---|---|---:|
| `0xE0CB4` (920756) | `CodexComputerUseCursorOverlay` | true | `(0,0)-(1707,960)`，1707×960 | `Codex Computer Use Cursor Overlay` | Pane | 0 |
| `0x7D0CC6` (8195270) | `CodexComputerUseCursorOverlay` | true | `(0,0)-(1707,960)`，1707×960 | **`正在使用你的电脑. 按 Esc 取消`** | Button | 0 |

两窗口的 UIA bounds 均为 2560×1440，与 Win32 逻辑坐标的差异符合当前 150% DPI。5 秒后的同类窗口和文案仍存在。

**明确回答本地化问题：**

- `正在使用你的电脑`：**出现，已由 Win32 标题和 UIA Name 双重证实**。
- `按 Esc 取消`：**出现，同上**。
- helper 把两段配置文案组合为 `正在使用你的电脑. 按 Esc 取消`，中间的 `. ` 是原生组合格式。
- **没有出现类名 `codex-computer-use-status-pill`**；实际类名为 `CodexComputerUseCursorOverlay`。若采集器仍只认旧字符串，本轮会被误报为“无 overlay”。

截图：[初始蓝色光标光晕](../../.tmp/s4-codex-home/evidence-s4b/screenshots/initial/helper-8195270-639314603638514673.png)。GDI 图里可看到蓝色光标光晕；独立顶栏像素未在该捕获中呈现，因此本报告不凭此图断言顶栏像素外观，中文结论来自更直接的 Win32/UIA 证据。

## 4. 二次改配与退化验证

仅在首轮捕获 overlay 且优雅关闭后执行；每轮均使用新 worker、新 `session_id`，同一 `s4b-turn-1`，并沿同一阶梯在 `activate_window` 触发。

| 用例 | 配置 | 触发 | 实测 UIA / GetWindowText | 结果 |
|---|---|---|---|---|
| 初始 | `#0285ff`，中文 | `activate_window` | `正在使用你的电脑. 按 Esc 取消` | 通过 |
| 紫色新 worker | `#7c3aed`，`正在使用你的电脑（紫色测试）` | `activate_window` | **`正在使用你的电脑（紫色测试）. 按 Esc 取消`** | 新文案生效；光晕由蓝变紫 |
| 删除 `config.json` | 文件缺失 | `activate_window` | **`Codex is using your computer. Esc to cancel`** | helper 不崩溃，默认英文 |
| 写入非法 JSON | 文件损坏 | `activate_window` | **`Codex is using your computer. Esc to cancel`** | helper 不崩溃，默认英文 |

紫色配置 SHA-256：`03b737e291ba13ca508d452e70a6ecd4b21cc5a7713ef5d5b292bde93c618cc6`。初始中文配置 SHA-256 仍为 `8777661cbc27dcfdf9c7cf48092ad3a4c07563bce41f82b905244da78320b5e5`。

紫色截图：[紫色光标光晕](../../.tmp/s4-codex-home/evidence-s4b/screenshots/purple/helper-986232-639314604186132464.png)。与初始图对照可确认 `accentColor` 至少已作用于原生光标光晕；这不是对独立顶栏颜色的量化像素验收。

四个用例均满足：`mainStepsCompleted=true`、child exit code 0、`sky.close().ok=true`、`gracefulClose=true`、本次 Notepad 清理完成。缺失与损坏没有导致 worker/helper 异常退出。

## 5. 关闭与最终残留

首轮关闭结果：

```json
{
  "skyClose": {"ok":true},
  "ownedHelperPids": [18404,8200],
  "remainingOwnedHelpersAfterClose": [],
  "remainingOwnedOverlayWindowsAfterClose": [],
  "gracefulClose": true,
  "notepadCleanup": {
    "killed": [26384,33292],
    "taskkilled": [],
    "remainingOwned": [],
    "exited": true
  }
}
```

四轮结束后，父进程另行启动采集器；19:04:35 本地时间又独立复查一次：

- 本轮新增 `codex-computer-use*.exe`：**0**；
- 本轮新增/可见 overlay：**0**；
- Notepad：**0**；
- `s4b-blank-*.txt`：**0**。

### 基线例外（必须保留在结论中）

测试开始前已有 `codex-computer-use-swift.exe` PID 29420，父进程是既有 `ChatGPT.exe` PID 6496，创建于 17:12:11；它有不可见的 `CodexComputerUseSwiftOverlay` 和 `IME` HWND。最终它仍以相同 PID/创建时间存在且不可见。探针没有关闭、激活或输入该进程/窗口。

所以最终**系统绝对计数**是 helper=1、隐藏 helper 窗口=2、可见 overlay=0、Notepad=0，而不是绝对 helper=0。为了满足安全边界，不能用杀掉用户既有 ChatGPT helper 的方式制造“零残留”。`zeroNewResidue=true` 是本轮有效的清理结论，`zeroResidue=false` 如实保留了该基线例外。

## 6. 对 `ipc.md` 与 P2 的最终接线建议

1. **在 computer worker 注入真实 turn 作用域。** 每次原生调用前，`globalThis.nodeRepl.requestMeta` 应包含由可信 Host 上下文映射的非空 `session_id` / `turn_id`，与 IPC `sessionId` / `turnId` 使用同一规范化映射；生产代码不得使用探针的假 ID。只读诊断也不能用 `{}` 冒充真实轮次。
2. **把 overlay 显示接到动作路径，而不是只读观察。** 已证实 `get_window_state` 不显示 overlay；首个实际窗口动作前可对已获授权且仍匹配的窗口调用 `activate_window`，以尽早显示原生反馈。纯 `list_windows` / `get_window_state` 诊断不应为了显示顶栏而额外激活用户窗口。
3. **关闭仍走 `sky.close()` / 轮次收尾。** 本轮证明它会同时清掉主 helper、system-cursor-manager 和全部本次 overlay。`ipc.md` 的 `turn-ended`、owner 切换、异常停止和池隔离规则可继续沿用；不能把“窗口不可见”单独当作 helper 已退出。
4. **原生状态检测必须按 owned PID，不得只匹配固定类名。** 当前 0.7.26 实测类名是 `CodexComputerUseCursorOverlay`，中文在 Button 的根 UIA Name，不在 descendants。诊断应枚举 helper 全部 HWND，并把 className 仅作为附加证据；未来升级仍需动态复核。
5. **P2-06 可正式复用私有配置 adapter。** 在 helper 启动前写 `accentColor`、`direction`、`locale`、`strings`。配置变化采用新 worker 生效；本轮已证明重启改配，不要把结果外推成“支持热重读”。Host 应校验并原子写配置，损坏时原生虽能退回英文，插件仍应尽早报告配置错误。
6. **缺失/损坏退化无需自绘应急顶栏。** 两种情况下 helper 都继续工作并显示 `Codex is using your computer. Esc to cancel`；P2 只需保留原生降级并暴露诊断，不必另画一套 DOM overlay。
7. **验收措辞保持精确。** 中文文案与蓝/紫光标强调色已实测；独立顶栏的像素、动效和 DPI 对齐仍应在 S7/golden 或用户肉眼视觉验收中检查，不能用本轮 GDI 图替代全部视觉验收。
8. **应用授权契约不变。** 原生 elicitation 仍只需精确应用授权响应，无需伪造 `approvals_reviewer`；Host 必须根据真实用户决定 accept/decline。探针的自动 accept 仅限本次新建的空白 Notepad，不能迁移成生产自动批准。
