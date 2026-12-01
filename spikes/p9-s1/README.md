# P9-S1 只读探针

## 运行

在仓库根目录、Windows + 本机 Codex Desktop 环境执行：

```powershell
node spikes/p9-s1/run-native.mjs
node spikes/p9-s1/facade-probe.mjs
```

输出：

- `native-evidence.json`：真实 computer-only `@oai/cua/tinyskyAlt` + `@oai/sky/service` 只读证据。
- `facade-evidence.json`：合成 native 上的 VM/facade 安全与 reset 证据。

## 安全边界

- 真实探针只允许 `setup`、`list_apps` 和回合结束/进程退出清理；RPC 守卫拒绝其他 native 方法。
- 不调用 `getApp`、`paste`、点击、输入、窗口激活或应用启动；应用授权统一无 UI 拒绝。
- `paste`、Window3 diff 和 Window2 fallback 的行为差异仅用合成对象验证，不操作用户剪贴板或桌面。
- 私有 `CODEX_HOME` 建在 `%TEMP%/p9-s1-cua-computer-*`，写入 `[features] plugins=false`；父 runner 在子 worker 退出后核实进程差分并删除目录。
- 不清杀基线已有的 Codex/helper 进程；只有本次子 worker 拥有的异常残留才会进入兜底清理。

详细结论见 `docs/spikes/P9-S1-cua-computer.md`。
