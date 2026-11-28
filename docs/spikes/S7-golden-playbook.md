# P0-S7 · Codex Desktop Golden 采集剧本与核查清单

> 用途：在真实 Codex Desktop 上采集视觉对齐基准图（`golden/`，已 `.gitignore`，**绝不提交到 git**），并核实 [02-codex-ui.md](../research/02-codex-ui.md#L661-L665) 遗留的 3 个未核实问题。
> 执行人：用户（D8）；采集完成后通知 lead，由 WP-6（QA 子代理）用于 P2/P3/P4/P6 的像素回归比对。

---

## 1. 核查的 3 个待确认问题（对应 02-codex-ui.md §7）

跑完剧本后请顺手记下这 3 项的观察结论（填在文末或直接回复 lead）：

1. **Q-S7-1（Windows 电脑使用对话流形态）**：在 Windows 上触发记事本点击/输入时，对话流中是**只有「活动行（ActivityRow）」+ 桌面原生蓝色顶栏**，还是对话流里也会出现带截图预览的 `ComputerUseCard`？
2. **Q-S7-2（原生顶栏精确外观）**：由于原生蓝色顶栏设置了 `WDA_EXCLUDEFROMCAPTURE`（Windows 普通截屏/Win+Shift+S 会自动隐藏它），请肉眼确认（或手机拍一张不入库的参考照）：顶栏大致高度、位置（顶部居中胶囊）、文字排布（左侧扫光文案 + 竖分隔线 + `Esc to cancel`）、以及暗/亮主题下颜色是否变化。
3. **Q-S7-3（`BrowserUseCard` 真实态细节）**：浏览器任务运行中、handoff（「等待你操作」）、完成折叠后（54×36 缩略图 summary 态）的实际边框、阴影、光标与按钮排布是否与 [02-codex-ui.md](../research/02-codex-ui.md#L171-L241) 的新版（`222374`）一致。

---

## 2. 固定剧本（建议在一个干净的 Codex 对话中执行）

### 场景 A · 电脑使用（应用授权 + 活动行）
1. 在 Codex 中发送（确保记事本未预先「始终允许」，或先在 Codex 设置 › 电脑操控 中撤销记事本授权）：
   > 打开记事本，输入 `CXU golden test`，然后读取窗口状态确认文本已输入。
2. **截取 A1（应用授权弹窗）**：弹出「允许使用 记事本 吗？」时截图（含展开「风险/Risks」后的截图 A1b）。
3. 点击「允许此对话」，观察操作过程：
   - **截取 A2（运行态活动行）**：正在点击/输入时（带 shimmer 扫光 + computer 动画图标）。
   - **截取 A3（完成态活动行 — 折叠与展开）**：完成后截取默认折叠行（A3a），再点开折叠箭头截取展开态（A3b）。

### 场景 B · 浏览器使用（站点授权 + BrowserUseCard + Handoff + 完成态）
1. 确保 Edge（或 Chrome）已启用 ChatGPT 扩展，且 `example.com` 未预先授权。
2. 在 Codex 中发送：
   > 用浏览器打开 https://example.com，读取页面主标题并汇报。
3. **截取 B1（站点授权弹窗）**：弹出「允许访问 example.com？」时截图。
4. 点击「允许此站点」，观察卡片变化：
   - **截取 B2（运行态 `BrowserUseCard`）**：卡片宽度 360px、头部图标+shimmer 标题+状态、下方 18/11 截图预览（如抓到代理光标更好）。
   - **截取 B3（完成态 summary 卡片）**：任务完成后收缩为自适应宽 + 54×36 缩略图。
5. **截取 B4（Handoff 态，尽量触发）**：发送一条会跳到登录页的指令（如打开任意未登录网站的登录页，如 `https://github.com/login` 并要求「停在登录页等我登录，不要代填密码」），触发卡片「等待你操作 / Complete sign-in / Take over」状态时截图。

### 场景 C · 设置页（若与之前截的不同主题/DPI）
- Codex 设置 › 电脑操控（C1）与 设置 › 浏览器（C2）。

---

## 3. 覆盖矩阵与文件命名（放入 `golden/` 目录）

把截图放到 `D:\Projects\GitHubClone\dsh-codex-computer-use-unified\golden\`（已 gitignore）：

### 必备基线（当前默认 DPI + 亮/暗两套主题，共 ~16 张）
文件名格式：`<theme>-<dpi>-<scene>.png`（`theme` = `light` | `dark`，`dpi` = `100` | `125` | `150`）：

- `light-<dpi>-a1-app-approval.png`（及可选 `-risks.png`）
- `light-<dpi>-a2-cu-active.png`
- `light-<dpi>-a3a-cu-completed.png` / `light-<dpi>-a3b-cu-expanded.png`
- `light-<dpi>-b1-site-access.png`
- `light-<dpi>-b2-bu-active.png`
- `light-<dpi>-b3-bu-completed.png`
- `light-<dpi>-b4-bu-handoff.png`
- 暗色主题同上（前缀改 `dark-<dpi>-...`）

### 多 DPI 抽样（减少切换缩放次数，其余 2 档 DPI 只截核心 3 张即可）
切到另外两档 Windows 显示缩放（从 100% / 125% / 150% 中补齐其余两档）时，只需各截 3 张代表图（任选亮或暗主题）：
- `<theme>-<dpi>-a3a-cu-completed.png`
- `<theme>-<dpi>-b2-bu-active.png`
- `<theme>-<dpi>-a1-app-approval.png`

> 提示：如果暂时不想反复切系统 DPI，**先采完当前默认 DPI 的亮/暗全套**就足够通过 P0-S7 并启动 P1/P2，另外两档 DPI 可以在 P6 收尾验收时补齐。
