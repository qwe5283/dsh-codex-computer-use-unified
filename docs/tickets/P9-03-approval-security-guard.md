# Ticket P9-03 · 审批边界解耦、敏感应用拦截与安全管线

- **所属阶段**：P9 Wave 1（D15 / D20，修订 D12）
- **负责工作包**：WP-1（共享安全策略与配置）+ WP-2（应用授权）+ WP-3（浏览器/站点授权）
- **状态**：待 lead 审阅（本 ticket 写域与定向测试完成，2026-12-01；并行写域的全量回归阻断项见第 5 节）
- **依赖**：无（写域与 `P9-S1` / `P9-01` / `P8-03` 完全不相交；`ctx.tools.guard()` 在 `src/index.mjs` 的挂载由 Wave 2 `P9-02` 接线）

## 1. 背景与目标

实测对照与 DSH `0.2.2-rc.5` 官方 `dsh-cua`（`application-access.ts:135-177`）核实确认：
1. 当前 `src/computer/app-consent.mjs:46-50` 与 `src/browser/elicitation.mjs:35,99` 在 `danger-full-access + approval=never` 下直接跳过应用、浏览器访问与站点授权，与原生 Codex 及官方 `dsh-cua`（应用许可独立于会话工具审批策略）错位。
2. 当前仅硬拦 `LockApp.exe` 与 `Win/Meta` 键，缺少系统化的敏感应用硬拦截表与同步 `ctx.tools.guard()` 防线。
3. P9 新增配置键（`computer.legacyTools`、`toolActivation`、`autoApprove.sites`）需要先行在 `src/config.mjs` 中定义、校验并保持所有 v1.0 / A / B 旧配置键向后兼容。

## 2. 写域（Write Scope）

- `src/shared/security-policy.mjs`（新建：敏感应用拦截表 + 判定函数 + 同步 `createToolGuard`）
- `src/computer/app-consent.mjs`
- `src/browser/elicitation.mjs`
- `src/config.mjs`
- `test/security-policy.test.mjs`（新建）
- `test/config.test.mjs`
- `test/computer-approval.test.mjs`
- `test/browser-elicitation.test.mjs`
- `test/p4-approval-matrix.test.mjs`
- 本 ticket「5. 交付证据」节

**严格禁止修改** `src/index.mjs`、`src/host/tools.*.mjs`、`src/computer/controller.mjs`、`client/**` 等其他 Wave 1/2 写域文件。

## 3. 改造规格

### 3.1 `src/shared/security-policy.mjs`（新建）

1. **敏感应用硬拦截表（默认开启，不可由普通确认绕过）**：
   - 覆盖 Windows 安全/凭据边界与主流密码管理器/认证器（大小写不敏感匹配进程名、AUMID、可执行路径或窗口应用标识）：
     - 系统锁屏与安全边界：`LockApp.exe`、`LogonUI.exe`、`CredentialUIBroker.exe`、`consent.exe`（UAC）、`SecHealthUI.exe`、`Microsoft.SecHealthUI_*`、`WindowsSecurity`、`Taskmgr.exe`（注：需谨慎避免误杀普通工具——核心必拦锁屏/UAC/凭据对话框/Windows 安全中心/密码管理器：`LockApp.exe`、`LogonUI.exe`、`CredentialUIBroker.exe`、`consent.exe`、`SecHealthUI.exe`、`Microsoft.SecHealthUI`、`1Password`、`Bitwarden`、`KeePass`、`KeePassXC`、`Dashlane`、`LastPass`、`Enpass`、`RoboForm`、`ProtonPass`、`Keychain`、`Authenticator`）。
   - 导出：
     - `SENSITIVE_APP_RULES`（可审计规则清单，含 `id`、`category`、`reason`）
     - `matchSensitiveApp(target)`：接收字符串或 `{ app, id, displayName, title }`，命中时返回 `{ blocked: true, ruleId, category, reason }`，未命中返回 `null`（纯函数，避免误匹配无关子串，如按 basename/完整标识/词边界匹配）。
     - `isSensitiveApp(target)`：布尔便捷函数。
     - `assertNotSensitiveApp(target)`：命中时抛 `UnifiedError`（`code: ERROR_CODES.INVALID_ARGUMENT` 或专用安全拒绝对齐现有 `OUTCOMES.NOT_EXECUTED`）。
2. **同步 `createToolGuard(config)`（适配 DSH `ctx.tools.guard(guard)` 签名）**：
   - 签名：`guard(exec)` **同步**返回 `string | { reason, info } | undefined`（绝不返回 Promise，绝不做异步 I/O，符合 DSH `dsh-tools/src/index.ts:379-400` 契约）。
   - 仅检查本插件工具（`codex_computer_*`、`codex_browser_*`）：
     - `codex_computer_action` 的 `launch_app` 若 `args.app` 命中 `matchSensitiveApp` → 同步返回拒绝原因对象 `{ reason, info: { ruleId, category } }`；若 `config.computer.allowedApps` 非空且 `args.app` 不在其中 → 同步拒绝。
     - `codex_computer_action` 的 `press_key` 若含 `Win/Meta/Super/Command` 修饰键 → 同步拒绝。
     - `codex_computer_js` 若 `args.code` 明确字面量企图 `launch_app` 敏感应用（轻量静态快检，非替代运行时拦截）或为空白 → 同步拒绝。
     - 其余合法调用返回 `undefined`（放行进入执行期与 worker 侧完整校验）。

### 3.2 审批边界解耦（D20，修订 D12）

1. **`src/computer/app-consent.mjs`**：
   - **移除** `danger-full-access + approval=never` 自动放行分支（原 `:46-50`）。
   - 保留授权顺序：
     1. 敏感应用拦截（`matchSensitiveApp({ app, displayName })`）：若命中直接拒绝（返回 `false` 或抛出清晰拒绝错误，不可被 `autoApprove.apps` 绕过！）。
     2. `permissionStore.checkApp(sessionId, app)`（`session` 或 `always`）→ `true`。
     3. 显式配置 `config.autoApprove?.apps === true || config.autoApproveApps === true` → `true`。
     4. 否则一律走 `askUserChoice`（`userQuestions.ask` → 原生 `conversation.approval.card`），无视 `danger-full-access + approval=never`。
2. **`src/browser/elicitation.mjs`**：
   - **移除** `createBrowserAccessApprover`（原 `:35`）与 `createElicitationHandler`（原 `:99`）中的 `isFullAccessNoApproval` 免审放行。
   - 站点授权新增显式配置开关支持：`config.autoApprove?.sites === true || config.autoApproveSites === true`（默认 `false`）才免询问；否则严格走 `permissionStore.checkSite` → `askUserChoice`。
   - 浏览器访问授权仍支持 `config.autoApprove?.browserAccess === true || config.autoApproveBrowserAccess === true`（默认 `false`）与 `permissionStore.checkBrowserAccess`。
   - 若 `isFullAccessNoApproval` 仍有外部导入/测试引用，保留导出并标注 `@deprecated` 或同步更新对应测试。

### 3.3 `src/config.mjs` 扩展（向后兼容）

- 新增配置项（保持原有全部旧键别名与校验不回归）：
  - `toolActivation`：`'skill' | 'always'`，默认 `'skill'`（控制是否按 Skill `when` 动态解锁工具，无 `skills`/`skill` 工具时自动降级为常驻）。
  - `computer.legacyTools`：`boolean`，默认 `false`（是否同时注册旧离散工具 `codex_computer_read`/`codex_computer_action`）。
  - `autoApprove.sites`：`boolean`，默认 `false`（兼容可选旧别名 `autoApproveSites`）。
  - `computer.warmHelper`：`boolean`，默认 `false`（为 `P9-04` 预留，由 `P9-S1` 与 `P9-04` 决定开启策略）。
- 对非法枚举/类型值做清晰校验并回退/抛错，与现有 `config.mjs` 风格一致。

## 4. 验收标准与验证命令

- 更新 `test/p4-approval-matrix.test.mjs`、`test/computer-approval.test.mjs`、`test/browser-elicitation.test.mjs`、`test/config.test.mjs` 并新增 `test/security-policy.test.mjs`：
  - 明确断言 `danger-full-access + approval=never` 下，未授权的应用、浏览器访问与站点**必须弹出人工询问**（不再静默放行）；已有 `session`/`always` 授权或显式 `autoApprove.*: true` 时放行。
  - 敏感应用（如 `1Password.exe`、`KeePassXC.exe`、`CredentialUIBroker.exe`、`LockApp.exe`、`consent.exe`）即使开启 `autoApprove.apps: true` 也被拒绝；普通应用（如 `mspaint.exe`、`notepad.exe`、`Code.exe`）不误杀。
  - `createToolGuard` 同步返回且不阻断非本插件工具。
- 命令：`npm run check`、`npm test` 全绿。

## 5. 交付证据

- **变更文件**：
  - 新建 `src/shared/security-policy.mjs`：17 条可审计敏感应用规则；`matchSensitiveApp` / `isSensitiveApp` / `assertNotSensitiveApp`；严格同步的 `createToolGuard`，覆盖敏感启动、`allowedApps`、Windows/Meta/Super/Command 键及 `codex_computer_js` 空白代码与字面量敏感启动快检。Lead 审阅后进一步将 `title` 与 `app` / `id` / `displayName` 解耦：标题仅匹配明确的 `titleNames` 精确列表，不再对普通窗口标题做 `consent` / `keychain` / `authenticator` 等词边界匹配。
  - `src/computer/app-consent.mjs`：在授权缓存和 `autoApprove.apps` 之前硬拦敏感应用；删除 `danger-full-access + approval=never` 免审分支。
  - `src/browser/elicitation.mjs`：删除 Browser Access 与站点的 `approval=never` 免审分支；新增 `autoApprove.sites` / `autoApproveSites` 显式免审；OTP/表单仍优先 fail-closed；保留废弃标记的兼容导出。
  - `src/config.mjs`：新增 `toolActivation: 'skill'`、`computer.legacyTools: false`、`computer.warmHelper: false`、`autoApprove.sites: false` 与 `autoApproveSites` 别名，并校验非法类型/枚举；旧键别名与 wire projection 保持不变。
  - 新建 `test/security-policy.test.mjs`，更新 `test/config.test.mjs`、`test/computer-approval.test.mjs`、`test/browser-elicitation.test.mjs`、`test/p4-approval-matrix.test.mjs`，覆盖四象限人工审批、持久/会话授权、显式自动批准、敏感应用不可绕过及普通应用不误杀。
- **DSH 契约核对**：安装版 `0.2.2-rc.5` 的 `dsh-tools/src/contracts.ts:410` 与 `src/index.ts:393-399` 确认 guard 从 `exec.arguments` 同步读取并返回 `string | { reason, info } | undefined`；实现未使用 Promise 或异步 I/O。
- **指定验证**：
  - 对 `src/shared/security-policy.mjs`、`src/computer/app-consent.mjs`、`src/browser/elicitation.mjs`、`src/config.mjs` 分别执行 `node --check`：4/4 通过。
  - `node --test test/security-policy.test.mjs test/config.test.mjs test/computer-approval.test.mjs test/browser-elicitation.test.mjs test/p4-approval-matrix.test.mjs`：Lead 边界审阅修复后最终 **31/31 通过，0 失败**（约 373 ms）。新增反误杀断言覆盖 `app-consent.mjs - Visual Studio Code`、`Keychain & Authenticator notes - Notepad` 与非精确 UAC 标题；`consent.exe`、其 System32 路径及精确 `User Account Control` 标题仍拦截。
  - `npm run check`：最终复验通过（JavaScript 语法、插件清单、内置 Skill、本地化、图标与 Client 构建检查）。中间一次并行 P9-01 重复声明已由 `wp1-p9-01-skills` 修复。
- **全量回归记录**：最新 `npm test` 共 362 项，**361 通过、1 失败**；此前 P8-03 的 `activity-map` 与 `client-build` 旧断言已修复。剩余 `test/host-tools.test.mjs:158` 仍期待 `notepad.exe`，而新规格返回可读名称 `Notepad`；本 ticket 五个目标测试文件在全量运行中均通过，未越权修改 Host 写域，需 lead 协调该旧断言。
- **写域确认**：未修改 `src/index.mjs`、`src/host/**`、`src/computer/controller.mjs`、`client/**` 或 `docs/TRACKER.md`；`ctx.tools.guard()` 的入口挂载仍按 ticket 依赖留给 P9-02。
