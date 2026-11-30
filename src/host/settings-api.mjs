import { normalizeAvailableBackends, resolveConfig } from '../config.mjs';
import { resolveEffectiveOverlay } from '../computer/overlay-config.mjs';
import { canonicalAppKey, canonicalOrigin } from '../shared/permission-store.mjs';
import { getBrowserStatus, getComputerStatus } from './status.mjs';

const MAX_BODY_BYTES = 4 * 1024;
const pluginName = 'dsh-codex-computer-use-unified';
const allowedConfig = {
  appearance: null,
  assets: { useLocalCodexAssets: null },
  computer: { overlay: { enabled: null, accentColor: null } },
  browser: { availableBackends: null },
};
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const json = (res, status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
const fail = (res, status, code, error) => json(res, status, { ok: false, code, error });

function assertShape(value, shape) {
  if (!isObject(value)) throw new TypeError('需要 JSON 对象。');
  for (const [key, item] of Object.entries(value)) {
    if (!Object.hasOwn(shape, key)) throw new TypeError(`不支持设置字段 ${key}。`);
    if (shape[key]) assertShape(item, shape[key]);
    else if (item !== null && typeof item === 'object') throw new TypeError(`设置字段 ${key} 的值无效。`);
  }
}

function mergeConfigPatch(current, patch) {
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) next[key] = isObject(value) ? mergeConfigPatch(current?.[key], value) : value;
  return next;
}

function savedConfig(config) {
  const { appearance, assets, computer, browser } = config;
  const { enabled, accentColor } = computer.overlay;
  return { appearance, assets, computer: { overlay: { enabled, accentColor } }, browser: { availableBackends: browser.availableBackends } };
}

function findEditableEntry(ctx, editor) {
  if (typeof editor?.edit !== 'function' || typeof editor.entries !== 'function') return;
  const entries = editor.entries();
  let entry;
  try { entry = ctx.fiber?.entry; } catch { /* The child context may not expose the plugin fiber. */ }
  return entry && entries.includes(entry) ? entry : entries.find(item => item.options?.id === pluginName);
}

async function readBody(req) {
  if (Number(req.headers?.['content-length']) > MAX_BODY_BYTES) throw new TypeError('请求体不能超过 4 KiB。');
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > MAX_BODY_BYTES) throw new TypeError('请求体不能超过 4 KiB。');
    chunks.push(bytes);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length)));
}

function revokeAction(store, body) {
  if (isObject(body)) {
    const keys = Object.keys(body);
    if (body.kind === 'app' && keys.length === 2 && canonicalAppKey(body.id)) return () => store.revokeApp(body.id);
    if (body.kind === 'site' && keys.length === 2 && canonicalOrigin(body.origin)) return () => store.revokeSite(body.origin);
    if (body.kind === 'browserAccess' && keys.length === 1) return () => store.revokeBrowserAccess();
  }
  throw new TypeError('撤销请求需要有效的应用、站点或浏览器访问授权标识。');
}

function browserDiagnostic(browsers, key, displayName) {
  const browser = browsers?.[key];
  const host = browser?.nativeHost;
  return {
    key, displayName: browser?.displayName ?? displayName,
    installed: browser?.installed === true, ready: browser?.ready === true, diagnostic: browser?.diagnostic ?? '',
    nativeHost: { registered: host?.registered === true, valid: host?.valid === true,
      viaChromeFallback: host?.viaChromeFallback === true, error: host?.error ?? null },
    extensions: (browser?.extensions ?? []).map(({ id, label, profileName, version, enabled }) => ({ id, label, profileName, version, enabled })),
  };
}

export function registerSettingsRoutes(ctx, runtime) {
  const { config, uiState, permissionStore, probeWin32Permissions } = runtime;
  const pluginCtx = runtime.ctx ?? ctx;
  function editableConfig() {
    const editor = pluginCtx.get?.('configEditor');
    return { editor, entry: findEditableEntry(pluginCtx, editor) };
  }

  function route(name, method, handle) {
    const path = `/cxu/settings/${name}/v1`;
    const register = () => ctx.webServer.register({ kind: 'exact', path, async handler(req, res) {
      res.setHeader('cache-control', 'no-store');
      const rejected = ctx.connection.requestRejection(req);
      if (rejected !== undefined) return res.writeHead(rejected).end();
      if (req.method !== method) return res.writeHead(405, { allow: method }).end();
      let body;
      if (method === 'POST') {
        try { body = await readBody(req); }
        catch {
          req.resume?.();
          return fail(res, 400, 'INVALID_ARGUMENT', '请求体必须是 4 KiB 以内的有效 UTF-8 JSON。');
        }
      }
      try { return await handle(body, res); }
      catch (error) {
        runtime.logger?.warn?.(`设置请求失败 ${path}：${error.message}`);
        return fail(res, 500, 'SETTINGS_UNAVAILABLE', '无法完成设置请求。');
      }
    } });
    if (ctx.effect) ctx.effect(register, `cxu: ${path}`);
    else register();
  }

  route('computer', 'GET', async (_body, res) => {
    const [permissions, status, { persistentAvailable, apps, sessionApps }] = await Promise.all([
      probeWin32Permissions(), getComputerStatus(runtime), permissionStore.snapshot(),
    ]);
    const { enabled, accentColor, locale } = config.computer.overlay;
    const overlay = resolveEffectiveOverlay(config, uiState.get());
    return json(res, 200, {
      version: 1,
      config: {
        appearance: config.appearance, useLocalCodexAssets: config.assets.useLocalCodexAssets,
        overlay: { enabled, accentColor, locale, effectiveAccentColor: overlay.accentColor, effectiveLocale: overlay.locale, direction: overlay.direction },
        allowedAppsFilter: config.computer.allowedApps,
      },
      configWritable: Boolean(editableConfig().entry),
      permissions: { ...permissions, error: permissions.error ?? null },
      runtime: { runtimeFound: status.runtime_found, runtimeVersion: status.runtime_version ?? null,
        codexCliReady: Boolean(status.codex_cli_path), workerRunning: status.worker.running === true,
        error: status.runtime_error ?? status.codex_cli_error ?? null },
      grants: { persistentAvailable, apps, sessionApps },
    });
  });

  route('browser', 'GET', async (_body, res) => {
    const [status, { persistentAvailable, sites, sessionSites, browserAccess }] = await Promise.all([
      getBrowserStatus({ ...runtime, inspect: runtime.inspectBrowserEnvironment }), permissionStore.snapshot(),
    ]);
    const { availableBackends, timeoutMs, approvalTimeoutMs } = config.browser;
    return json(res, 200, {
      version: 1,
      config: { availableBackends, timeoutMs, approvalTimeoutMs },
      configWritable: Boolean(editableConfig().entry),
      diagnostics: {
        runtimeFound: status.runtimeFound === true, runtimeVersion: status.runtime?.version ?? null,
        runtimeError: status.runtimeError ?? null, codexAppVersion: status.codexAppVersion ?? null,
        readyBrowsers: status.readyBrowsers ?? [], activeExtensionPipes: status.activeExtensionPipes ?? [],
        browsers: { edge: browserDiagnostic(status.browsers, 'edge', 'Microsoft Edge'),
          chrome: browserDiagnostic(status.browsers, 'chrome', 'Google Chrome') },
        workerActiveSessions: status.worker.activeSessions ?? 0,
      },
      grants: { persistentAvailable, sites, sessionSites, browserAccess },
    });
  });

  route('config', 'POST', async (patch, res) => {
    try {
      assertShape(patch, allowedConfig);
      if (patch.browser && Object.hasOwn(patch.browser, 'availableBackends')) {
        patch.browser.availableBackends = normalizeAvailableBackends(patch.browser.availableBackends);
      }
      resolveConfig(mergeConfigPatch(config, patch));
    } catch (error) {
      return fail(res, 400, 'INVALID_ARGUMENT', error.message);
    }
    const { editor, entry } = editableConfig();
    if (!entry) return fail(res, 503, 'CONFIG_READ_ONLY', '当前 profile 不支持持久修改插件配置。');
    let updated;
    try {
      await editor.edit(entry, current => {
        const next = mergeConfigPatch(current, patch);
        updated = savedConfig(resolveConfig(next));
        return next;
      });
    } catch (error) {
      return fail(res, 409, 'CONFIG_REJECTED', error.message);
    }
    return json(res, 200, { ok: true, config: updated ?? savedConfig(resolveConfig(mergeConfigPatch(config, patch))) });
  });

  route('grants/revoke', 'POST', async (body, res) => {
    let revoke;
    try { revoke = revokeAction(permissionStore, body); }
    catch (error) { return fail(res, 400, 'INVALID_ARGUMENT', error.message); }
    await revoke();
    return json(res, 200, { ok: true, grants: await permissionStore.snapshot() });
  });
}
