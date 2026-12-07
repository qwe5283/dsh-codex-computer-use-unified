import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfig } from './config.mjs';
import { BrowserAccessBroker } from './browser/access-broker.mjs';
import { createBrowserAccessApprover, createElicitationHandler } from './browser/elicitation.mjs';
import { createAppApprover } from './computer/app-consent.mjs';
import { buildOverlayConfig, validateWorkerCodexHome } from './computer/overlay-config.mjs';
import { probeWin32Permissions } from './computer/win32-permissions.mjs';
import { createPermissionStore } from './shared/permission-store.mjs';
import { PerSessionPool, SingleOwnerPool } from './shared/pools.mjs';
import { createLogger } from './shared/logging.mjs';
import { createToolGuard } from './shared/security-policy.mjs';
import { BROWSER_TOOL_NAMES, COMPUTER_TOOL_NAMES, detectConflicts } from './host/conflicts.mjs';
import { createLifecycle } from './host/lifecycle.mjs';
import { createLiveFeedHub, registerLiveFeedRoutes } from './host/livefeed.mjs';
import { registerComputerTools } from './host/tools.computer.mjs';
import { registerBrowserTools } from './host/tools.browser.mjs';
import { UNIFIED_SKILL_NAMES, createSkillActivationGate, registerUnifiedSkills } from './host/skills.mjs';
import { registerSettingsRoutes } from './host/settings-api.mjs';
import { createUiState, registerUiAssetRoutes } from './host/ui-assets.mjs';

export const name = 'dsh-codex-computer-use-unified';
export const inject = ['tools', 'sandboxPolicy', 'attachments'];
export { storeScreenshots } from './host/screenshots.mjs';
export { renderComputerResult } from './host/tools.computer.mjs';
export { renderBrowserResult } from './host/tools.browser.mjs';

const pathValue = value => typeof value === 'string' && value.trim() ? value : null;
function servicePath(ctx, key) {
  try { return pathValue(ctx?.get?.(key)); } catch { return null; }
}
function ownPath(ctx, key) {
  try { return Object.hasOwn(ctx, key) ? pathValue(ctx[key]) : null; } catch { return null; }
}
function disposeResource(resource) {
  if (typeof resource === 'function') return resource();
  if (typeof resource?.dispose === 'function') return resource.dispose();
  return undefined;
}

function pluginDataDirectory(ctx, rawConfig) {
  const explicit = pathValue(rawConfig.__dataDir);
  const dataDir = explicit ?? servicePath(ctx, 'dataDir');
  const serviceBase = dataDir ? null : servicePath(ctx, 'baseDir');
  const ownData = explicit || dataDir || serviceBase ? null : ownPath(ctx, 'dataDir');
  const ownBase = explicit || dataDir || serviceBase || ownData ? null : ownPath(ctx, 'baseDir');
  const candidate = dataDir
    ?? (serviceBase ? join(serviceBase, 'data', name) : null)
    ?? ownData
    ?? (ownBase ? join(ownBase, 'data', name) : null)
    ?? join(process.env.LOCALAPPDATA || tmpdir(), name);
  const directory = resolve(candidate);
  validateWorkerCodexHome(join(directory, 'computer-home-validation'), { allowedRoot: directory });
  return directory;
}

export function createUnifiedPlugin(ctx, rawConfig = {}, injected = {}) {
  const overrides = injected && typeof injected === 'object' ? injected : {};
  const logger = overrides.logger ?? createLogger(ctx);
  const rawOverlay = rawConfig?.computer?.overlay;
  const normalizedConfig = !Array.isArray(rawOverlay) && typeof rawOverlay?.accentColor === 'string'
    ? { ...rawConfig, computer: { ...rawConfig.computer, overlay: { ...rawOverlay, accentColor: rawOverlay.accentColor.trim() } } }
    : rawConfig;
  const config = resolveConfig(normalizedConfig, { logger });
  if (rawOverlay?.direction != null) config.computer.overlay.direction = buildOverlayConfig({ direction: rawOverlay.direction }).direction;
  const pluginDataDir = pluginDataDirectory(ctx, rawConfig);
  const computerPool = overrides.computerPool ?? new SingleOwnerPool({
    workerPath: fileURLToPath(new URL('./computer/worker.mjs', import.meta.url)),
    baseEnv: { ...process.env, DSH_CXU_COMPUTER_DATA_ROOT: pluginDataDir },
    logger,
  });
  const browserPool = overrides.browserPool ?? new PerSessionPool({
    workerPath: fileURLToPath(new URL('./browser/worker.mjs', import.meta.url)),
    baseEnv: { ...process.env },
    createBroker: () => new BrowserAccessBroker(),
    logger,
  });
  const permissionStore = overrides.permissionStore ?? createPermissionStore(ctx, {
    onRevoke: ({ kind }) => kind === 'app'
      ? computerPool.stopAll('用户已撤销该应用的 Computer Use 授权。')
      : browserPool.stopAll('用户已撤销外部浏览器相关授权。'),
  });
  const approveApp = overrides.approveApp ?? createAppApprover(ctx, config, { permissionStore });
  const approveBrowserAccess = overrides.approveBrowserAccess ?? createBrowserAccessApprover(ctx, config, { permissionStore });
  const handleElicitation = overrides.handleElicitation ?? createElicitationHandler(ctx, config, { permissionStore });
  const conflicts = detectConflicts(ctx, { ownedTools: overrides.ownedTools });
  const liveFeed = overrides.liveFeed ?? createLiveFeedHub({ logger });
  const gateContext = {
    on: ctx.on.bind(ctx),
    get: (key, ...rest) => ctx.get?.(key, ...rest),
    tools: ctx.tools,
    get agents() {
      try {
        const found = ctx.get?.('agents', false);
        if (found) return found;
      } catch {}
      try { return ctx.get?.('agents'); } catch { return undefined; }
    },
  };
  let skillRegistration;
  const hasSkillsService = () => Boolean(skillRegistration?.isSkillsMounted?.());
  const skillGates = {
    computer: createSkillActivationGate(gateContext, {
      skillName: UNIFIED_SKILL_NAMES.computer, toolNames: COMPUTER_TOOL_NAMES, mode: config.toolActivation, hasSkillsService,
    }),
    browser: createSkillActivationGate(gateContext, {
      skillName: UNIFIED_SKILL_NAMES.browser, toolNames: BROWSER_TOOL_NAMES, mode: config.toolActivation, hasSkillsService,
    }),
  };
  const lifecycle = createLifecycle(ctx, { computerPool, browserPool, approveApp, approveBrowserAccess, permissionStore, liveFeed, logger });
  const runtime = {
    ctx, config, logger, pluginDataDir, computerPool, browserPool, liveFeed, permissionStore,
    approveApp, approveBrowserAccess, handleElicitation, lifecycle, conflicts, skillGates,
    uiState: createUiState(), inspectBrowserEnvironment: overrides.inspectBrowserEnvironment,
    discoverOaiPackages: overrides.discoverOaiPackages,
    probeWin32Permissions: overrides.probeWin32Permissions ?? probeWin32Permissions,
  };

  skillRegistration = registerUnifiedSkills(ctx, runtime, { pluginDataDir, logger });
  const guardDisposer = ctx.tools.guard?.(createToolGuard(config));
  lifecycle.disposal.signal.addEventListener('abort', () => {
    disposeResource(guardDisposer);
    for (const gate of Object.values(skillGates)) gate.dispose();
    disposeResource(skillRegistration);
  }, { once: true });

  const registered = [];
  for (const side of ['computer', 'browser']) {
    if (conflicts[side].blocked) logger.error(conflicts[side].message);
  }
  for (const note of conflicts.coexistenceNotes) logger.info(note);
  if (!conflicts.computer.blocked) registered.push(...registerComputerTools(ctx, runtime, skillGates.computer));
  if (!conflicts.browser.blocked) registered.push(...registerBrowserTools(ctx, runtime, skillGates.browser));
  ctx.inject?.(['webServer', 'connection'], child => {
    registerUiAssetRoutes(child, runtime);
    registerLiveFeedRoutes(child, runtime);
    registerSettingsRoutes(child, runtime);
  });

  let warnedComputer = conflicts.computer.blocked;
  let warnedBrowser = conflicts.browser.blocked;
  const ownedTools = new Map(registered.map(tool => [tool.name, tool]));
  ctx.on?.('tools/change', () => {
    if (lifecycle.disposal.signal.aborted || (warnedComputer && warnedBrowser)) return;
    const late = detectConflicts(ctx, { ownedTools });
    if (late.computer.blocked && !warnedComputer) {
      warnedComputer = true;
      logger.warn(`晚到电脑工具冲突：${late.computer.message}`);
    }
    if (late.browser.blocked && !warnedBrowser) {
      warnedBrowser = true;
      logger.warn(`晚到浏览器工具冲突：${late.browser.message}`);
    }
  });
  return { ...runtime, tools: registered };
}

export function apply(ctx, rawConfig = {}) {
  return createUnifiedPlugin(ctx, rawConfig, rawConfig?.__test ?? {});
}
