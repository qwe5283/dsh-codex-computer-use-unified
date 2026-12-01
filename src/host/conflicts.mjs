export const COMPUTER_TOOL_NAMES = Object.freeze([
  'codex_computer_read', 'codex_computer_action', 'codex_computer_js', 'codex_computer_status', 'codex_computer_stop',
]);
export const BROWSER_TOOL_NAMES = Object.freeze(['codex_browser_status', 'codex_browser_setup', 'codex_browser_js', 'codex_browser_stop']);
export const LEGACY_CONFLICT_BUNDLES = Object.freeze({ computer: 'dsh-codex-computer-use', browser: 'dsh-codex-browser-use' });
export const COEXIST_BUNDLES = Object.freeze({ sidebarControl: 'dsh-sidebar-control', sidebarTool: 'builtin_browser' });

const OWN = 'dsh-codex-computer-use-unified';
const TRACKED_BUNDLES = new Set([
  ...Object.values(LEGACY_CONFLICT_BUNDLES),
  ...Object.values(COEXIST_BUNDLES),
]);
const get = (object, key) => {
  try { return object?.[key]; } catch { return undefined; }
};

function recordBundle(value, found) {
  if (typeof value === 'string' && value !== OWN && TRACKED_BUNDLES.has(value)) found.add(value);
}

function isExplicitlyDisabled(record) {
  if (!record || typeof record !== 'object') return false;
  if (get(record, 'disabled') === true || get(record, 'enabled') === false) return true;
  const status = get(record, 'status');
  return status === 'disabled' || status === 'uninstalled' || status === 'removed';
}

function inspectLoaderEntry(entry, found) {
  const options = get(entry, 'options');
  if (!options || typeof options !== 'object') return;
  if (get(options, 'disabled') === true || get(options, 'enabled') === false) return;
  const name = get(options, 'name');
  const id = get(options, 'id');
  if (name === OWN || id === OWN) return;
  recordBundle(name, found);
  recordBundle(id, found);
}

function inspectRecord(item, found) {
  if (!item) return;
  if (typeof item === 'string') {
    recordBundle(item, found);
    return;
  }
  if (typeof item !== 'object') return;
  if (isExplicitlyDisabled(item)) return;
  const name = get(item, 'name');
  const id = get(item, 'id');
  const packageName = get(item, 'packageName');
  const pkg = get(item, 'pkg');
  if (name === OWN || id === OWN || packageName === OWN || pkg === OWN) return;
  recordBundle(name, found);
  recordBundle(id, found);
  recordBundle(packageName, found);
  recordBundle(pkg, found);
}

function inspectCollection(collection, found) {
  if (!collection || typeof collection !== 'object' || typeof collection.then === 'function') return;
  if (Array.isArray(collection) || collection instanceof Set) {
    for (const item of collection) inspectRecord(item, found);
    return;
  }
  if (collection instanceof Map) {
    for (const [key, value] of collection) {
      if (value === false || isExplicitlyDisabled(value)) continue;
      inspectRecord(key, found);
      inspectRecord(value, found);
    }
  }
}

function inspectBundles(ctx) {
  const found = new Set();
  const loader = get(ctx, 'loader');
  if (loader && typeof loader === 'object') {
    const entriesMethod = get(loader, 'entries');
    if (typeof entriesMethod === 'function') {
      try {
        const iterable = entriesMethod.call(loader);
        if (iterable && typeof iterable[Symbol.iterator] === 'function') {
          for (const entry of iterable) inspectLoaderEntry(entry, found);
        }
      } catch {}
    }
    inspectCollection(get(loader, 'plugins'), found);
  }
  inspectCollection(get(ctx, 'registry'), found);
  inspectCollection(get(ctx, 'plugins'), found);
  inspectCollection(get(ctx, 'installedPlugins'), found);
  inspectCollection(get(ctx, 'enabledPlugins'), found);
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
      const owned = ownedTools instanceof Map ? ownedTools.get(name) === existing : ownedTools.has(name);
      if (existing && !owned) conflictingTools[side].push(name);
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
