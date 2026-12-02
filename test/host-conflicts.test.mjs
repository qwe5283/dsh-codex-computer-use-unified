import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../src/index.mjs';
import {
  COEXIST_BUNDLES, COMPUTER_TOOL_NAMES, LEGACY_CONFLICT_BUNDLES, detectConflicts,
} from '../src/host/conflicts.mjs';

function fixture({ tools = {}, plugins = [] } = {}) {
  const registered = new Map(Object.entries(tools));
  const commands = new Map();
  const warnings = [];
  const infos = [];
  const ctx = {
    baseDir: 'D:\\cxu-test-data',
    tools: { get: name => registered.get(name), register: tool => registered.set(tool.name, tool) },
    loader: { plugins },
    on: () => {}, effect: () => {},
    get: () => undefined,
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    logger: { error: text => warnings.push(text), warn: text => warnings.push(text), info: text => infos.push(text), debug: () => {} },
    inject: (deps, callback) => {
      if (deps.includes('commands')) callback({ commands: { register: command => commands.set(command.name, command) } });
    },
  };
  return { ctx, registered, commands, warnings, infos };
}

test('detectConflicts reports tool and legacy bundle conflicts with migration command', () => {
  const oldTool = { name: 'codex_computer_read' };
  const { ctx } = fixture({
    tools: { codex_computer_read: oldTool },
    plugins: [{ name: LEGACY_CONFLICT_BUNDLES.browser, enabled: true }],
  });
  const result = detectConflicts(ctx);
  assert.equal(result.hasConflicts, true);
  assert.deepEqual(result.computer.tools, ['codex_computer_read']);
  assert.equal(result.browser.blocked, true);
  assert.match(result.computer.message, /dsh plugin remove dsh-codex-computer-use/);
  assert.match(result.browser.message, /dsh plugin remove dsh-codex-browser-use/);
  assert.equal(detectConflicts(ctx, { ownedTools: new Set(['codex_computer_read']) }).computer.blocked, false);
});

test('all primary and legacy computer names conflict even when legacyTools is false', () => {
  const tools = Object.fromEntries(COMPUTER_TOOL_NAMES.map(name => [name, { name }]));
  const { ctx, registered } = fixture({ tools });
  const result = detectConflicts(ctx);
  assert.deepEqual(result.computer.tools, COMPUTER_TOOL_NAMES);
  assert.equal(detectConflicts(ctx, { ownedTools: new Set(COMPUTER_TOOL_NAMES) }).computer.blocked, false);
  assert.deepEqual(
    detectConflicts(ctx, { ownedTools: new Set(['codex_computer_js', 'codex_computer_status', 'codex_computer_stop']) }).computer.tools,
    ['codex_computer_read', 'codex_computer_action'],
  );

  apply(ctx, { computer: { legacyTools: false } });
  assert.deepEqual([...registered.keys()].filter(name => name.startsWith('codex_computer_')), COMPUTER_TOOL_NAMES);
  assert.equal([...registered.keys()].filter(name => name.startsWith('codex_browser_')).length, 4);
  assert(COMPUTER_TOOL_NAMES.every(name => registered.get(name) === tools[name]));
});

test('single-side conflict leaves the other toolset and skill available', async () => {
  const { ctx, registered, commands } = fixture({ plugins: [{ id: LEGACY_CONFLICT_BUNDLES.browser, enabled: true }] });
  let provider;
  ctx.plugin = ({ inject, apply: register }) => {
    assert.deepEqual(inject, ['skills']);
    register({ skills: { registerProvider: factory => { provider = factory({ invalidate() {} }); } } });
  };
  apply(ctx);
  assert.deepEqual([...registered.keys()].sort(), ['codex_computer_js', 'codex_computer_status', 'codex_computer_stop']);
  assert.equal(commands.size, 0);
  assert.equal(ctx.tools.get('codex_browser_js'), undefined);
  assert.deepEqual((await provider.list()).candidates.map(candidate => candidate.name), ['codex-computer-use']);
});

test('both legacy bundles block all seven primary tools, register no commands or skills, and log migration help', async () => {
  const { ctx, registered, commands, warnings } = fixture({
    plugins: [{ name: LEGACY_CONFLICT_BUNDLES.computer }, { name: LEGACY_CONFLICT_BUNDLES.browser }],
  });
  let provider;
  ctx.plugin = ({ inject, apply: register }) => {
    assert.deepEqual(inject, ['skills']);
    register({ skills: { registerProvider: factory => { provider = factory({ invalidate() {} }); } } });
  };
  apply(ctx);
  assert.equal(registered.size, 0);
  assert.equal(commands.size, 0);
  assert.equal(warnings.length, 2);
  assert(warnings.every(text => /fail-closed/.test(text)));
  assert(warnings.some(text => /dsh plugin remove dsh-codex-computer-use/.test(text)));
  assert(warnings.some(text => /dsh plugin remove dsh-codex-browser-use/.test(text)));
  assert.deepEqual((await provider.list()).candidates, []);
});

test('sidebar-control and builtin_browser coexist without fail-closed', () => {
  const { ctx, registered, infos } = fixture({
    plugins: [{ name: COEXIST_BUNDLES.sidebarControl }, { name: COEXIST_BUNDLES.sidebarTool }],
  });
  const result = detectConflicts(ctx);
  assert.equal(result.hasConflicts, false);
  assert.equal(result.coexistenceNotes.length, 2);
  apply(ctx);
  assert.equal(registered.size, 7);
  assert.equal(infos.length, 2);
});

test('builtin_browser tool alone produces a coexistence note without conflict', () => {
  const { ctx } = fixture({ tools: { builtin_browser: { name: 'builtin_browser' } } });
  const result = detectConflicts(ctx);
  assert.equal(result.hasConflicts, false);
  assert.equal(result.coexistenceNotes.length, 1);
  assert.match(result.coexistenceNotes[0], /builtin_browser/);
});

test('map registries detect enabled bundles without traversing disabled nested configs', () => {
  const { ctx } = fixture();
  ctx.registry = new Map([
    [LEGACY_CONFLICT_BUNDLES.browser, { enabled: true }],
    [LEGACY_CONFLICT_BUNDLES.computer, { enabled: false, config: { name: LEGACY_CONFLICT_BUNDLES.computer } }],
  ]);
  const result = detectConflicts(ctx);
  assert.equal(result.browser.blocked, true);
  assert.equal(result.computer.blocked, false);
});

test('disabled legacy bundles do not block and late tool conflicts are warned once per side', () => {
  const lateHandlers = new Map();
  const plugins = [{ name: LEGACY_CONFLICT_BUNDLES.computer, enabled: false }];
  const { ctx, registered, warnings } = fixture({ plugins });
  ctx.on = (event, callback) => lateHandlers.set(event, callback);
  apply(ctx);
  assert.equal(registered.size, 7);
  lateHandlers.get('tools/change')();
  assert.deepEqual(warnings, []);
  registered.set('codex_computer_js', { name: 'codex_computer_js' });
  plugins.push({ name: LEGACY_CONFLICT_BUNDLES.browser, enabled: true });
  lateHandlers.get('tools/change')();
  lateHandlers.get('tools/change')();
  assert.equal(warnings.filter(text => text.includes('晚到电脑工具冲突')).length, 1);
  assert.equal(warnings.filter(text => text.includes('晚到浏览器工具冲突')).length, 1);
});

test('never accesses pluginManager or calls listPlugins during detectConflicts, apply, or tools/change', () => {
  const lateHandlers = new Map();
  const { ctx } = fixture();
  let pluginManagerReads = 0;
  let listCalls = 0;
  const pluginManager = {
    listPlugins() {
      listCalls += 1;
      throw new Error('pluginManager.listPlugins must not be called');
    },
    getPlugins() {
      listCalls += 1;
      throw new Error('pluginManager.getPlugins must not be called');
    },
    list() {
      listCalls += 1;
      throw new Error('pluginManager.list must not be called');
    },
  };
  ctx.get = key => {
    if (key === 'pluginManager') {
      pluginManagerReads += 1;
      return pluginManager;
    }
    return undefined;
  };
  ctx.on = (event, callback) => lateHandlers.set(event, callback);

  const initial = detectConflicts(ctx);
  assert.equal(initial.hasConflicts, false);
  apply(ctx);
  for (let i = 0; i < 5; i += 1) lateHandlers.get('tools/change')();
  assert.equal(pluginManagerReads, 0);
  assert.equal(listCalls, 0);
});

test('Cordis loader.entries() inspects only entry.options without touching entry.disabled getter', () => {
  let disabledGetterHits = 0;
  const makeEntry = options => ({
    options,
    get disabled() {
      disabledGetterHits += 1;
      throw new Error('Cordis Entry.disabled getter must not be read');
    },
  });

  const { ctx: activeCtx } = fixture();
  activeCtx.loader = {
    *entries() {
      yield makeEntry({ id: 'own-entry', name: 'dsh-codex-computer-use-unified', disabled: false });
      yield makeEntry({ id: 'legacy-computer', name: LEGACY_CONFLICT_BUNDLES.computer });
      yield makeEntry({ id: 'legacy-browser-disabled', name: LEGACY_CONFLICT_BUNDLES.browser, disabled: true });
      yield makeEntry({ id: 'sidebar-coexist', name: COEXIST_BUNDLES.sidebarControl });
    },
  };
  const activeResult = detectConflicts(activeCtx);
  assert.equal(activeResult.computer.blocked, true);
  assert.equal(activeResult.browser.blocked, false);
  assert.equal(activeResult.coexistenceNotes.length, 1);
  assert.equal(disabledGetterHits, 0);

  const { ctx: exprCtx } = fixture();
  exprCtx.loader = {
    *entries() {
      yield makeEntry({
        id: 'expr-browser',
        name: LEGACY_CONFLICT_BUNDLES.browser,
        disabled: { __jsExpr: 'process.exit(1)' },
      });
    },
  };
  const exprResult = detectConflicts(exprCtx);
  assert.equal(exprResult.computer.blocked, false);
  assert.equal(exprResult.browser.blocked, true);
  assert.equal(disabledGetterHits, 0);
});

test('tools/change stops scanning and warning after plugin disposal', async () => {
  const lateHandlers = new Map();
  const cleanups = [];
  let entryScans = 0;
  const entriesList = [];
  const { ctx, warnings } = fixture();
  ctx.loader = {
    entries() {
      entryScans += 1;
      return entriesList[Symbol.iterator]();
    },
  };
  ctx.on = (event, callback) => lateHandlers.set(event, callback);
  ctx.effect = callback => {
    const cleanup = callback();
    if (typeof cleanup === 'function') cleanups.push(cleanup);
  };

  apply(ctx);
  assert.equal(entryScans, 1);

  for (const cleanup of cleanups) await cleanup();

  entriesList.push({ options: { id: 'late-browser', name: LEGACY_CONFLICT_BUNDLES.browser } });
  lateHandlers.get('tools/change')();
  assert.equal(entryScans, 1);
  assert.equal(warnings.length, 0);
});
