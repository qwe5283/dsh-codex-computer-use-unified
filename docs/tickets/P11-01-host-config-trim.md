# Ticket P11-01 · Host 配置、设置 API 与 UI 资产路由精简（D27）

- **状态**：待审阅（`wp1-p11-01-host-trim`，2026-12-02）
- **决策依据**：D27（修订 D1、D2；保留 D22）
- **写域（严格限定，禁止越界）**：
  - `src/config.mjs`
  - `src/host/ui-assets.mjs`
  - `src/host/settings-api.mjs`
  - `src/shared/asar-reader.mjs`（删除）
  - `cordis.patch.yml`
  - `test/config.test.mjs`
  - `test/host-ui-assets.test.mjs`
  - `test/host-settings-api.test.mjs`
  - `test/computer-overlay.test.mjs`
  - `test/host-tools.test.mjs`
  - 本文件 `docs/tickets/P11-01-host-config-trim.md`（「交付证据」节）

> 注意：不要修改 `client/**`、`scripts/check.mjs`、`scripts/visual/**` 或 `docs/TRACKER.md`（`client/**` 由并行子代理 `P11-02` 负责，`scripts/check.mjs` 静态校验和文档同步由 Wave 2 `P11-03` 统一收口）。

## 1. 目标与规格

1. **`src/config.mjs` 与 `cordis.patch.yml`**
   - 从 `DEFAULT_CONFIG` 与 `cordis.patch.yml` 中移除 `appearance` 与 `assets`（`useLocalCodexAssets`）。
   - **向后兼容（关键）**：用户既有 `desktop` / `web` profile 的 `cordis.patch.yml` 里可能仍保存了 `appearance` 或 `assets` 字段。`resolveConfig(rawConfig, { logger })` 遇到这两个旧字段时**不得抛错**，而是宽容忽略，并在 `warnings` 中追加简洁中文提示（同时调用 `logger?.warn?.(...)`），确保无痛升级。
   - 不影响其他任何配置字段（`computer.*`、`browser.*`、`autoApprove.*`、`toolActivation`）。

2. **`src/host/ui-assets.mjs` 与删除 `src/shared/asar-reader.mjs`**
   - 删除 `src/shared/asar-reader.mjs`（确认全仓只有 `ui-assets.mjs` 和 `host-ui-assets.test.mjs` 引用）。
   - `ui-assets.mjs` 移除 `/cxu/local-asset/v1` 路由及所有 `asar-reader.mjs` / `useLocalCodexAssets` / `localAssets` 逻辑。
   - `GET /cxu/ui-config/v1` 保持鉴权（`ctx.connection.requestRejection(req)`、`cache-control: no-store`、405），返回精简体：
     ```json
     { "version": 1, "overlay": { "enabled": true, "accentColor": "#339cff", "locale": "zh-CN", "direction": "ltr" } }
     ```
   - `POST /cxu/ui-state/v1` 与 `createUiState()` 完整保留（用于接收前端同步的 `locale`、`colorScheme`、`hostAccentColor` 以供原生 Windows overlay 使用，D22 行为不变）。

3. **`src/host/settings-api.mjs`**
   - `allowedConfig` 移除 `appearance` 与 `assets`，仅保留：
     ```js
     const allowedConfig = {
       computer: { overlay: { enabled: null, accentColor: null } },
       browser: { availableBackends: null },
     };
     ```
   - `savedConfig(config)` 返回 `{ computer: { overlay: { enabled, accentColor } }, browser: { availableBackends } }`。
   - `GET /cxu/settings/computer/v1` 的 `config` 仅返回 `{ overlay: { enabled, accentColor, locale, effectiveAccentColor, effectiveLocale, direction }, allowedAppsFilter }`（移除 `appearance` 和 `useLocalCodexAssets`）。
   - `POST /cxu/settings/config/v1` 拒绝传入 `appearance` / `assets`（返回 400 `INVALID_ARGUMENT`，因为 `assertShape` 不再允许它们）。
   - 当用户旧 `cordis.patch.yml` 中残留 `appearance` / `assets` 时，通过 `editor.edit` 保存 overlay/browser 设置不应崩溃（`resolveConfig(next)` 宽容忽略旧键；若顺手清理 `delete next.appearance; delete next.assets` 也可，但不要破坏用户其他合法配置键）。

4. **单元测试同步**
   - 更新 `test/config.test.mjs`（覆盖默认配置无 `appearance`/`assets`、传入旧 `appearance`/`assets` 宽容忽略并产生 warning、不影响其他非法配置报错）。
   - 更新 `test/host-ui-assets.test.mjs`（移除 `asar-reader` 与 `/cxu/local-asset/v1` 用例；验证 `/cxu/ui-config/v1` 精简结构、`/cxu/ui-state/v1` 鉴权/校验/overlay 联动、401/405/400 边界）。
   - 更新 `test/host-settings-api.test.mjs`（验证 `GET /cxu/settings/computer/v1` 无 `appearance`/`useLocalCodexAssets`、`POST /cxu/settings/config/v1` 拒绝旧开关字段并正常保存 `computer.overlay` 与 `browser.availableBackends`）。
   - 更新 `test/computer-overlay.test.mjs` 与 `test/host-tools.test.mjs`（去除 `/cxu/local-asset/v1` 路由断言及旧 `appearance` 参数）。

## 2. 验收命令

```powershell
node --check src/config.mjs src/host/ui-assets.mjs src/host/settings-api.mjs
node --test test/config.test.mjs test/host-ui-assets.test.mjs test/host-settings-api.test.mjs test/computer-overlay.test.mjs test/host-tools.test.mjs
```

## 3. 交付证据

### 改动清单（严格在写域内）

- `src/config.mjs`：从 `DEFAULT_CONFIG` 与 `resolveConfig()` 返回体移除 `appearance`、`assets`；`resolveConfig(rawConfig, { logger })` 遇到旧配置残留的 `appearance` / `assets`（包括非标准旧值）时不抛错，宽容忽略并向 `warnings` 及 `logger?.warn?.(...)` 追加中文废弃提示，不影响其他字段校验。
- `cordis.patch.yml`：移除默认配置中的 `appearance: codex` 与 `assets.useLocalCodexAssets: false`。
- `src/shared/asar-reader.mjs`：**已删除**（全仓仅 `src/host/ui-assets.mjs` 与 `test/host-ui-assets.test.mjs` 引用）。
- `src/host/ui-assets.mjs`：移除 `asar-reader.mjs` 引用、`/cxu/local-asset/v1` 路由与所有本地资产探测/读取逻辑；`GET /cxu/ui-config/v1` 保持鉴权、`cache-control: no-store`、405 校验，精简返回 `{ version: 1, overlay }`；保留 `POST /cxu/ui-state/v1` 与 `createUiState()`。
- `src/host/settings-api.mjs`：`allowedConfig`、`savedConfig` 与 `GET /cxu/settings/computer/v1` 移除 `appearance` 及 `assets.useLocalCodexAssets`，保留 `computer.overlay.{enabled, accentColor}` 与 `browser.availableBackends`；`POST /cxu/settings/config/v1` 拒绝传入 `appearance` / `assets`（返回 400 `INVALID_ARGUMENT`），并在 `editor.edit` 写入前顺手清理旧配置对象中残留的 `appearance` / `assets` 键，同时保留其他无关合法配置键。
- `test/config.test.mjs`：断言默认配置与解析结果不含 `appearance` / `assets`；新增旧字段宽容忽略 + `warnings` / `logger.warn` + 混入其他非法键仍报 `INVALID_ARGUMENT` 的覆盖用例。
- `test/host-ui-assets.test.mjs`：移除 `asar-reader` 与 `/cxu/local-asset/v1` 用例；验证仅注册 `/cxu/ui-config/v1` 与 `/cxu/ui-state/v1`、`/cxu/ui-config/v1` 返回精简 `{ version: 1, overlay }`、`/cxu/local-asset/v1` 为 404，以及 401/403/405/400 和 overlay 联动边界。
- `test/host-settings-api.test.mjs`：验证 `GET /cxu/settings/computer/v1` 不含 `appearance` / `useLocalCodexAssets`、`POST /cxu/settings/config/v1` 拒绝旧开关字段（400 `INVALID_ARGUMENT`）、`editor.edit` 保存 overlay/browser 设置时安全清理旧 `appearance`/`assets` 且保留其他字段。
- `test/computer-overlay.test.mjs`、`test/host-tools.test.mjs`：移除测试入参中的旧 `appearance: 'host'` 以及路由列表中的 `/cxu/local-asset/v1` 断言。

### 验收命令与输出

```powershell
node --check src/config.mjs src/host/ui-assets.mjs src/host/settings-api.mjs
# exit code: 0

node --test test/config.test.mjs test/host-ui-assets.test.mjs test/host-settings-api.test.mjs test/computer-overlay.test.mjs test/host-tools.test.mjs
# tests 51 | pass 51 | fail 0 | skipped 0
```

分文件通过数：
- `test/computer-overlay.test.mjs`：12/12
- `test/config.test.mjs`：7/7
- `test/host-settings-api.test.mjs`：5/5
- `test/host-tools.test.mjs`：23/23
- `test/host-ui-assets.test.mjs`：4/4

### 边界与注意事项

- 严格遵守写域隔离：未修改 `client/**`、`scripts/check.mjs`、`scripts/visual/**`、`docs/TRACKER.md` 及其他写域外文件。
- 顺带核查（只读）：写域外的 `test/p6-lifecycle-regression.test.mjs:212` 仍传入 `appearance: 'host'`，因 `resolveConfig` 已宽容忽略旧字段，该测试不受阻塞，后续可在 Wave 2 顺手清理；`docs/MIGRATION.md` 与 `scripts/visual/**` 中的旧引用留待 `P11-03` 统一收口。
