export const COMPUTER_TOOL_NAMES = Object.freeze(['codex_computer_read', 'codex_computer_action']);
export const BROWSER_TOOL_NAMES = Object.freeze(['codex_browser_status', 'codex_browser_setup', 'codex_browser_js', 'codex_browser_stop']);
export const LEGACY_CONFLICT_BUNDLES = Object.freeze({ computer: 'dsh-codex-computer-use', browser: 'dsh-codex-browser-use' });
export const COEXIST_BUNDLES = Object.freeze({ sidebarControl: 'dsh-sidebar-control', sidebarTool: 'builtin_browser' });

const OWN = 'dsh-codex-computer-use-unified';
const get = (object, key) => {
  try { return object?.[key]; } catch { return undefined; }
};

function collectEnabledBundles(source, found, seen = new Set(), depth = 0) {
  if (!source || depth > 5 || seen.has(source) || typeof source.then === 'function') return;
  if (typeof source === 'string') {
    if (Object.values(LEGACY_CONFLICT_BUNDLES).includes(source) || Object.values(COEXIST_BUNDLES).includes(source)) found.add(source);
    return;
  }
  if (typeof source !== 'object') return;
  seen.add(source);
  if (Array.isArray(source)) {
    for (const item of source) collectEnabledBundles(item, found, seen, depth + 1);
    return;
  }
  if (source instanceof Map) {
    for (const [key, value] of source) {
      if (value === false || get(value, 'enabled') === false || get(value, 'disabled') === true
        || ['disabled', 'uninstalled', 'removed'].includes(get(value, 'status'))) continue;
      collectEnabledBundles(key, found, seen, depth + 1);
      collectEnabledBundles(value, found, seen, depth + 1);
    }
    return;
  }
  const enabled = get(source, 'enabled') !== false && get(source, 'disabled') !== true
    && !['disabled', 'uninstalled', 'removed'].includes(get(source, 'status'));
  if (!enabled) return;
  const identity = [get(source, 'name'), get(source, 'id'), get(source, 'packageName'), get(source, 'pkg')].find(value => typeof value === 'string');
  if (identity && identity !== OWN) collectEnabledBundles(identity, found, seen, depth + 1);
  for (const key of ['plugins', 'installed', 'installedPlugins', 'enabledPlugins', 'entries', 'bundles', 'packages', 'children', 'value', 'config']) {
    const child = get(source, key);
    if (child && child !== source) collectEnabledBundles(child, found, seen, depth + 1);
  }
}

function inspectBundles(ctx) {
  const found = new Set();
  const roots = [get(ctx, 'loader'), get(ctx, 'registry'), get(ctx, 'plugins'), get(ctx, 'installedPlugins'), get(ctx, 'enabledPlugins')];
  try { roots.push(ctx?.get?.('pluginManager')); } catch {}
  for (const root of roots) {
    collectEnabledBundles(root, found);
    for (const method of ['listPlugins', 'getPlugins', 'list']) {
      try {
        const result = root?.[method]?.();
        collectEnabledBundles(result, found);
      } catch {}
    }
  }
  return found;
}

function sideResult(side, tools, bundles) {
  const legacy = LEGACY_CONFLICT_BUNDLES[side];
  const blocked = tools.length > 0 || bundles.length > 0;
  const reasons = [
    tools.length ? `同名工具已注册：${tools.join(', ')}` : null,
    bundles.length ? `旧插件仍启用：${bundles.join(', ')}` : null,
  ].filter(Boolean).join('；');
  return {
    blocked,
    tools,
    bundles,
    message: blocked
      ? `${side === 'computer' ? '电脑' : '浏览器'}侧冲突（${reasons}），已 fail-closed，未注册本插件对应工具。请先运行 \`dsh plugin remove ${legacy}\`，再重载或重启 DSH。`
      : '',
  };
}

export function detectConflicts(ctx, { ownedTools = new Set() } = {}) {
  const bundles = inspectBundles(ctx);
  const conflictingTools = { computer: [], browser: [] };
  for (const [side, names] of [['computer', COMPUTER_TOOL_NAMES], ['browser', BROWSER_TOOL_NAMES]]) {
    for (const name of names) {
      let existing;
      try { existing = ctx?.tools?.get?.(name); } catch {}
      if (existing && !ownedTools.has(name)) conflictingTools[side].push(name);
    }
  }
  const computerBundles = bundles.has(LEGACY_CONFLICT_BUNDLES.computer) ? [LEGACY_CONFLICT_BUNDLES.computer] : [];
  const browserBundles = bundles.has(LEGACY_CONFLICT_BUNDLES.browser) ? [LEGACY_CONFLICT_BUNDLES.browser] : [];
  const computer = sideResult('computer', conflictingTools.computer, computerBundles);
  const browser = sideResult('browser', conflictingTools.browser, browserBundles);
  const coexistenceNotes = [];
  if (bundles.has(COEXIST_BUNDLES.sidebarControl)) {
    coexistenceNotes.push('检测到 dsh-sidebar-control：v1 不占用其侧栏扩展点，可安全共存。');
  }
  let hasSidebarTool = bundles.has(COEXIST_BUNDLES.sidebarTool);
  try { hasSidebarTool ||= Boolean(ctx?.tools?.get?.(COEXIST_BUNDLES.sidebarTool)); } catch {}
  if (hasSidebarTool) {
    coexistenceNotes.push('检测到 builtin_browser：本插件 v1 不注册该工具名，可安全共存；IAB backend 留待 v1.1。');
  }
  return { hasConflicts: computer.blocked || browser.blocked, computer, browser, coexistenceNotes };
}
