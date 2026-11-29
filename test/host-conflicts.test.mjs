import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../src/index.mjs';
import {
  COEXIST_BUNDLES, LEGACY_CONFLICT_BUNDLES, detectConflicts,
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

test('single-side conflict fails closed without blocking the other side', () => {
  const { ctx, registered, commands } = fixture({ plugins: [{ id: LEGACY_CONFLICT_BUNDLES.browser, enabled: true }] });
  apply(ctx);
  assert.deepEqual([...registered.keys()].sort(), ['codex_computer_action', 'codex_computer_read']);
  assert.equal(commands.size, 2);
  assert.equal(ctx.tools.get('codex_browser_js'), undefined);
});

test('both legacy bundles block all six tools and commands return migration help', async () => {
  const { ctx, registered, commands } = fixture({
    plugins: [{ name: LEGACY_CONFLICT_BUNDLES.computer }, { name: LEGACY_CONFLICT_BUNDLES.browser }],
  });
  apply(ctx);
  assert.equal(registered.size, 0);
  const agent = { session: { id: 's1' } };
  for (const name of ['codex-computer-use', 'codex-browser-use']) {
    const result = await commands.get(name).handler({ agent, rawInput: 'status', attachments: [], signal: new AbortController().signal });
    assert.equal(result.kind, 'error');
    assert.match(result.text, /fail-closed/);
    assert.match(result.text, /dsh plugin remove/);
  }
});

test('sidebar-control and builtin_browser coexist without fail-closed', () => {
  const { ctx, registered, infos } = fixture({
    plugins: [{ name: COEXIST_BUNDLES.sidebarControl }, { name: COEXIST_BUNDLES.sidebarTool }],
  });
  const result = detectConflicts(ctx);
  assert.equal(result.hasConflicts, false);
  assert.equal(result.coexistenceNotes.length, 2);
  apply(ctx);
  assert.equal(registered.size, 6);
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

test('disabled legacy bundles do not block and late tool conflicts are warned', () => {
  const lateHandlers = new Map();
  const plugins = [{ name: LEGACY_CONFLICT_BUNDLES.computer, enabled: false }];
  const { ctx, registered, warnings } = fixture({ plugins });
  ctx.on = (event, callback) => lateHandlers.set(event, callback);
  apply(ctx);
  assert.equal(registered.size, 6);
  plugins.push({ name: LEGACY_CONFLICT_BUNDLES.browser, enabled: true });
  lateHandlers.get('tools/change')();
  assert(warnings.some(text => text.includes('晚到浏览器工具冲突')));
});
