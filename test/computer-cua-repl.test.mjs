import assert from 'node:assert/strict';
import { access, mkdtempDisposable, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadComputerCua } from '../src/computer/computer-cua.mjs';
import { ERROR_CODES } from '../src/shared/errors.mjs';
import { normalizeRequestMeta } from '../src/shared/ids.mjs';

const image = 'data:image/png;base64,iVBORw0KGgo=';
// Verbatim from the native `computer-use/SKILL.md` Initialize section.
const INIT = 'if (!globalThis.sky) {\n  const { sky } = await import("@oai/sky");\n  globalThis.sky = sky;\n}';
const INPUT_METHODS = ['click', 'press_key', 'type_text', 'scroll', 'set_value', 'drag',
  'perform_secondary_action', 'activate_window', 'paste', 'select_text', 'move'];
const WINDOW = 'apps[0].windows[0]';
const KNOWN_MAIN = { id: 7, app: 'fixture.exe', title: 'Offline fixture', owner: 'native-owner' };

async function fixture(t, { window3 = false, allowedApps = ['fixture.exe', 'LockApp.exe'] } = {}) {
  const temp = await mkdtempDisposable(join(tmpdir(), 'cxu-cua-fixture-'));
  const codexHome = join(temp.path, 'home');
  const env = { BROWSER_USE_TEST: 'discard', sky_cua_native_pipe: 'discard', SKY_CUA_NATIVE_PIPE_DIRECTORY: 'discard' };
  const calls = [];
  const approved = [];
  const ends = [];
  const windows = [
    { id: 7, app: 'fixture.exe', owner: 'native-owner', title: 'Offline fixture' },
    { id: 8, app: 'other.exe' },
    { id: 9, app: 'LockApp.exe' },
    // A window whose title alone matches the security rules (Windows Security).
    { id: 10, app: 'fixture.exe', title: 'Windows Security' },
  ];
  const methods = ['list_apps', 'list_windows', 'get_window', 'get_window_state', 'launch_app',
    'click', 'press_key', 'type_text', 'scroll', 'set_value', 'drag', 'perform_secondary_action', 'activate_window',
    ...(window3 ? ['select_text', 'move', 'paste'] : [])];
  const accessibility = { tree: '1 edit\n2 button\n3 edit' };
  let clock = 0;
  let error;
  let imports = 0;
  const service = {
    async handleRpc(request) {
      const { type, method, args: [input] = [] } = request;
      const nodeRepl = globalThis.nodeRepl;
      if (type === 'setup') {
        calls.push({ method: 'setup', metadata: JSON.parse(nodeRepl.requestMeta['x-codex-turn-metadata']) });
        nodeRepl.addTurnEndedHandler({ run(meta) { ends.push(meta); }, timeoutMs: 4000 });
        return { target: 'windows', methods };
      }
      return nodeRepl.withSuspendedTimeout(async () => {
        calls.push({ method, input });
        if (method === 'list_apps') {
          return ['fixture.exe', 'other.exe', 'LockApp.exe'].map(app => ({
            id: app, displayName: app, isRunning: true,
            windows: windows.filter(window => window.app === app).map(window => ({ ...window })),
          }));
        }
        if (method === 'list_windows') return windows.map(window => ({ ...window }));
        if (method === 'get_window') return windows.find(window => String(window.id) === String(input.id));
        if (method === 'get_window_state') {
          const screenshots = input.include_screenshot
            ? [{ id: 'native-shot', url: image, width: 20, height: 10, zIndex: 3 }] : [];
          for (const shot of screenshots) await nodeRepl.emitImage(shot.url);
          // The native helper re-derives the window from its handle, so identity drift shows up here.
          const current = windows.find(window => String(window.id) === String(input.window.id)) ?? input.window;
          return { window: { ...current }, screenshots, accessibility: input.include_text ? accessibility : null };
        }
        if (INPUT_METHODS.includes(method) || method === 'launch_app') {
          if (error) throw error;
          const decision = await nodeRepl.config.createElicitation({ meta: {
            connector_id: 'computer-use', tool_params: { app: input?.window?.app ?? input?.app },
          } });
          assert.equal(decision.action, 'accept');
        }
      });
    },
  };
  const config = { codexHome, allowedApps, observationTtlMs: 1000 };
  const context = { sessionId: 'session / fixture', turnId: 'turn:fixture', callId: 'fixture-call' };
  const loaded = await loadComputerCua(config, {
    env, allowedRoot: temp.path, requestMeta: context, now: () => clock,
    async discoverPackages() {
      return { packages: {
        sky: { root: temp.path, entry: join(temp.path, 'index.mjs'), serviceEntry: join(temp.path, 'service.mjs'), version: 'fixture-sky' },
        cua: { root: temp.path, tinySkyEntry: join(temp.path, 'tinysky.mjs'), version: 'fixture-cua' },
      } };
    },
    async discoverCli() { return join(temp.path, 'codex.exe'); },
    async importModule(url) {
      imports++;
      assert.equal(await readFile(join(codexHome, 'config.toml'), 'utf8'), '[features]\nplugins = false\n');
      if (url.endsWith('/service.mjs')) return service;
      assert.ok(url.endsWith('/tinysky.mjs'));
      const host = globalThis.nodeRepl;
      const setup = await host.rpc('sky', { type: 'setup', window_protocol_version: 1 });
      const computer = {
        target: setup.target,
        ...Object.fromEntries(setup.methods.map(method => [method,
          input => host.rpc('sky', { type: 'execute', method, args: [input], window_protocol_version: 1 })])),
      };
      globalThis.cua = { computer };
    },
    onAppApproval(request) { approved.push(request); return true; },
  });
  t.after(async () => {
    loaded.close();
    assert.equal(globalThis.nodeRepl, undefined);
    assert.equal(globalThis.cua, undefined);
    await temp.remove();
    await assert.rejects(access(temp.path), { code: 'ENOENT' });
  });
  const run = (code, options) => loaded.execute(code, { ...context, ...options });
  return {
    loaded, calls, approved, ends, env, context,
    imports: () => imports,
    advance(ms) { clock += ms; },
    failWith(cause) { error = cause; },
    drift(app) { windows[0].app = app; },
    run,
    async init() {
      const result = await run(INIT);
      assert.equal(result.has_result, false);
      return result;
    },
    async listApps() {
      return (await run('globalThis.apps = await sky.list_apps(); apps')).result;
    },
    observe(extra = '') {
      return run(`globalThis.state = await sky.get_window_state({ window: ${WINDOW}${extra} }); state`);
    },
  };
}

test('native SKILL init cell, controlled sky surface, screenshot stripping and VM-only reset', async t => {
  const f = await fixture(t);
  assert.equal(f.loaded.status().native_call_verified, false);
  assert.equal(f.env.BROWSER_USE_TEST, undefined);
  assert.equal(f.env.sky_cua_native_pipe, undefined);
  assert.equal(f.env.SKY_CUA_NATIVE_PIPE_DIRECTORY, undefined);
  assert.equal(f.env.CUA_REPL_ENABLED_SURFACES, 'computer');
  assert.deepEqual(JSON.parse(f.env.NODE_REPL_TRUSTED_SERVICES), { sky: '@oai/sky/service' });
  assert.deepEqual(f.calls[0].metadata, normalizeRequestMeta(f.context.sessionId, f.context.turnId));

  await f.init();
  // D23 plan A: the old `globalThis.cua` facade is gone; only the controlled module remains.
  assert.equal((await f.run('typeof globalThis.cua')).result, 'undefined');
  assert.equal((await f.run('[typeof sky, sky.target, Object.isFrozen(sky), globalThis.sky === sky]')).result.join(','),
    'object,windows,true,true');
  assert.equal((await f.run('[typeof process, typeof require, typeof __bridge, typeof __cxuImport, typeof nodeRepl.write, typeof nodeRepl.emitImage]')).result.join(','),
    'undefined,undefined,undefined,function,function,function');

  assert.deepEqual((await f.listApps()).map(app => app.id), ['fixture.exe']);
  assert.equal(f.loaded.status().native_call_verified, true);
  // Windows are trimmed to the public `Window` shape and sensitive/foreign windows are filtered out.
  assert.deepEqual((await f.run('apps[0].windows')).result,
    [{ id: 7, app: 'fixture.exe', displayName: 'fixture.exe', title: 'Offline fixture' }]);

  const observed = await f.observe();
  assert.equal(observed.action, 'get_window_state');
  assert.deepEqual(observed.window, { id: 7, app: 'fixture.exe', displayName: 'fixture.exe', title: 'Offline fixture' });
  // Binary payloads go to the DSH attachment collector only.
  assert.deepEqual(observed.screenshots, [{ id: 'native-shot', base64: image.split(',')[1], mediaType: 'image/png', width: 20, height: 10, zIndex: 3 }]);
  assert.deepEqual(observed.result.screenshots,
    [{ id: 'native-shot', width: 20, height: 10, zIndex: 3, mediaType: 'image/png', bytes: 8 }]);
  assert.equal(observed.result.accessibility, null, 'include_text defaults to false');
  assert.equal(JSON.stringify(observed.result).includes('base64'), false);
  assert.equal(JSON.stringify(observed.result).includes('data:image'), false);
  assert.deepEqual(f.calls.at(-1).input,
    { window: KNOWN_MAIN, include_screenshot: true, include_text: false });

  // The native guidance coordinate path reuses `observation.screenshots[0].id` directly.
  const clicked = await f.run('await sky.click({ window: state.window, screenshotId: state.screenshots[0].id, x: 420, y: 260 }); "clicked"');
  assert.equal(clicked.result, 'clicked');
  assert.equal(clicked.action, 'click');
  assert.equal(clicked.window.id, 7);
  assert.deepEqual(f.calls.at(-1).input,
    { window: KNOWN_MAIN, screenshotId: 'native-shot', x: 420, y: 260, mouse_button: 'left', click_count: 1 });
  // Any input consumes the observation.
  await assert.rejects(f.run(`await sky.click({ window: ${WINDOW}, screenshotId: "native-shot", x: 1, y: 2 })`), /观察/);

  const beforeReset = f.imports();
  const reset = await f.run('[typeof sky, typeof state]', { reset_repl: true });
  assert.equal(reset.reset_performed, true);
  assert.deepEqual(reset.result, ['undefined', 'undefined']);
  assert.equal(reset.window, undefined);
  assert.equal(reset.action, undefined);
  assert.equal(f.imports(), beforeReset, 'reset_repl must only rebuild the VM, never the native helper');
  await f.init();
  assert.deepEqual((await f.listApps()).map(app => app.id), ['fixture.exe']);

  assert.deepEqual(await f.loaded.runTurnEnded(f.context), { ran: 1, errors: [] });
  assert.deepEqual(await f.loaded.runTurnEnded(f.context), { ran: 0, errors: [] });
  assert.deepEqual(f.ends, [normalizeRequestMeta(f.context.sessionId, f.context.turnId)]);
});

test('controlled module loader rejects every other specifier and keeps constructor escapes blocked', async t => {
  const f = await fixture(t);
  await f.init();
  for (const [code, expected] of [
    ['await import("node:fs")', /Module import is not allowed: node:fs/],
    ['await import(42)', /Module import is not allowed: 42/],
    ['await import("@oai/cua")', /Module import is not allowed: @oai\/cua/],
    ['await import("constructor")', /Module import is not allowed: constructor/],
    ['await import()', /Module import is not allowed: undefined/],
  ]) {
    await assert.rejects(f.run(code), expected);
  }
  // Promise semantics: never a synchronous throw, and an un-awaited import cannot crash the worker.
  assert.equal((await f.run('typeof import("node:fs").then')).result, 'function');
  assert.equal((await f.run('await import("node:fs").catch(error => error.message)')).result,
    'Module import is not allowed: node:fs');
  assert.equal((await f.run('import("node:fs"); 1')).result, 1);
  assert.equal(f.imports(), 2, 'module loads never round-trip through the Host bridge (service + tinysky imports only)');

  assert.equal((await f.run('Object.isFrozen(await import("@oai/sky"))')).result, true);
  assert.equal((await f.run('(await import("@oai/sky")).sky === sky')).result, true);
  for (const code of [
    '({}).constructor.constructor("return process")()',
    'globalThis.constructor.constructor("return process")()',
    '__cxuImport.constructor.constructor("return process")()',
    '(await import("@oai/sky")).constructor.constructor("return process")()',
    '(await import("@oai/sky")).sky.list_apps.constructor("return process")()',
  ]) {
    await assert.rejects(f.run(code), /Code generation from strings disallowed/, code);
  }
  const descriptor = await f.run(`(() => {
    const d = Object.getOwnPropertyDescriptor(globalThis, "__cxuImport");
    globalThis.__cxuImport = null;
    try { delete globalThis.__cxuImport; } catch {}
    return { writable: d.writable, enumerable: d.enumerable, configurable: d.configurable, kind: typeof __cxuImport };
  })()`);
  assert.deepEqual(descriptor.result, { writable: false, enumerable: false, configurable: false, kind: 'function' });
});

test('sensitive apps, allowedApps, launch approvals and window recovery stay hard-enforced', async t => {
  const f = await fixture(t);
  await f.init();
  assert.deepEqual((await f.listApps()).map(app => app.id), ['fixture.exe']);
  assert.deepEqual((await f.run('await sky.list_windows()')).result.map(window => window.id), [7]);

  for (const target of ['"other.exe"', '{ app: "LockApp.exe" }', '""', '"C:\\\\Windows\\\\System32\\\\LockApp.exe"']) {
    await assert.rejects(f.run(`await sky.launch_app({ app: ${target} })`), { code: ERROR_CODES.INVALID_ARGUMENT });
  }
  assert.equal(f.calls.some(call => call.method === 'launch_app'), false);
  assert.deepEqual(f.approved, []);

  // Id probing cannot fetch windows the model never legitimately observed.
  for (const code of ['await sky.get_window({ id: 8 })', 'await sky.get_window({ id: 9 })', 'await sky.get_window({ id: 42 })']) {
    await assert.rejects(f.run(code), { code: ERROR_CODES.INVALID_ARGUMENT });
  }
  await assert.rejects(f.run('await sky.get_window({ id: 9, app: "LockApp.exe" })'), { code: ERROR_CODES.INVALID_ARGUMENT });
  await assert.rejects(f.run('await sky.get_window({ id: 8, app: "other.exe" })'), { code: ERROR_CODES.INVALID_ARGUMENT });
  assert.equal(f.calls.some(call => call.method === 'get_window'), false);
  // A sensitive title is only visible after the native lookup, so the returned window is rejected.
  await assert.rejects(f.run('await sky.get_window({ id: 10, app: "fixture.exe" })'), /安全策略已阻止敏感应用/);

  const recovered = await f.run('await sky.get_window({ id: 7, app: "fixture.exe" })');
  assert.deepEqual(recovered.result, { id: 7, app: 'fixture.exe', displayName: 'fixture.exe', title: 'Offline fixture' });
  assert.equal(f.calls.at(-1).method, 'get_window');

  const launched = await f.run('await sky.launch_app({ app: "fixture.exe" })');
  assert.equal(launched.has_result, false);
  assert.equal(f.calls.at(-1).method, 'launch_app');
  assert.deepEqual(f.approved, [{ app: 'fixture.exe', displayName: 'fixture.exe' }]);

  // Fabricated handles never reach the native runtime.
  const before = f.calls.length;
  for (const code of [
    'await sky.get_window_state({ window: { id: 42, app: "fixture.exe" } })',
    'await sky.get_window_state({ window: { id: 7, app: "drifted.exe" } })',
    'await sky.click({ window: { id: 42, app: "fixture.exe" }, x: 1, y: 2 })',
    'await sky.click({ window: "7", x: 1, y: 2 })',
  ]) {
    await assert.rejects(f.run(code), { code: ERROR_CODES.INVALID_ARGUMENT });
  }
  assert.equal(f.calls.length, before);
});

test('input guards: observations, screenshot ownership, element indexes, Windows keys and set_value pre-check', async t => {
  const f = await fixture(t);
  await f.init();
  await f.listApps();
  await assert.rejects(f.run(`await sky.click({ window: ${WINDOW}, x: 1, y: 2 })`), /观察/);

  await f.observe(', include_screenshot: false, include_text: true');
  assert.equal((await f.run('state.accessibility.tree')).result, '1 edit\n2 button\n3 edit');
  assert.deepEqual((await f.run('state.screenshots')).result, []);

  await assert.rejects(f.run(`await sky.click({ window: ${WINDOW}, screenshotId: "native-shot", x: 1, y: 2 })`), /screenshotId/);
  await assert.rejects(f.run(`await sky.click({ window: ${WINDOW}, x: 1, y: 2, element_index: 1 })`), /不能同时/);
  await assert.rejects(f.run(`await sky.click({ window: ${WINDOW}, element_index: -1 })`), /非负整数/);
  await assert.rejects(f.run(`await sky.click({ window: ${WINDOW}, element_index: 1.5 })`), /非负整数/);
  await assert.rejects(f.run(`await sky.press_key({ window: ${WINDOW}, key: "Super_L+r" })`), /Meta/);
  await assert.rejects(f.run(`await sky.press_key({ window: ${WINDOW}, key: "Control_L+Win+x" })`), /Meta/);
  await assert.rejects(f.run(`await sky.press_key({ window: ${WINDOW}, key: "OS" })`), /Meta/);
  await assert.rejects(f.run(`await sky.press_key({ window: ${WINDOW}, key: "" })`), /key/);

  const setValueCalls = () => f.calls.filter(call => call.method === 'set_value').length;
  assert.equal(setValueCalls(), 0);
  await assert.rejects(f.run(`await sky.set_value({ window: ${WINDOW}, element_index: 2, value: "x" })`),
    error => error.code === ERROR_CODES.INVALID_ARGUMENT && error.outcome === 'not_executed');
  assert.equal(setValueCalls(), 0, 'the set_value pre-check must not dispatch any input');
  await f.run(`await sky.set_value({ window: ${WINDOW}, element_index: 1, value: "hello" })`);
  assert.deepEqual(f.calls.at(-1).input, { window: KNOWN_MAIN, element_index: 1, value: 'hello' });

  await f.observe(', include_screenshot: false, include_text: true');
  f.advance(1001);
  await assert.rejects(f.run(`await sky.press_key({ window: ${WINDOW}, key: "Return" })`), /过期/);
  await f.observe(', include_screenshot: false, include_text: true');
  await f.run(`await sky.press_key({ window: ${WINDOW}, key: "Return" })`);
  assert.deepEqual(f.calls.at(-1).input, { window: KNOWN_MAIN, key: 'Return' });
  assert.equal(f.calls.filter(call => call.method === 'press_key').length, 1);
  // A different owner gets a fresh VM and cannot reuse the previous observation.
  await assert.rejects(f.run(`await sky.press_key({ window: ${WINDOW}, key: "Return" })`, { sessionId: 'another-owner' }),
    /is not defined/);
});

test('window identity drift is rejected before any further input is dispatched', async t => {
  const f = await fixture(t);
  await f.init();
  await f.listApps();
  await f.observe();
  f.drift('drifted.exe');
  await assert.rejects(f.run(`await sky.get_window_state({ window: ${WINDOW} })`), /身份已变化/);
  await assert.rejects(f.run('await sky.click({ window: { id: 7, app: "drifted.exe" }, x: 1, y: 2 })'), /身份已变化/);
  assert.deepEqual((await f.run('await sky.list_windows()')).result, [], 'the drifted app is no longer allowed');
});

for (const window3 of [false, true]) {
  test(`setup-method negotiation exposes Window${window3 ? 3 : 2} sky methods without lying`, async t => {
    const f = await fixture(t, { window3 });
    await f.init();
    assert.deepEqual(f.loaded.status().capabilities, {
      protocol: window3 ? 'window3' : 'window2', paste: window3, disable_diff: window3,
    });
    assert.equal((await f.run('[typeof sky.paste, typeof sky.select_text, typeof sky.move]')).result.join(','),
      window3 ? 'function,function,function' : 'undefined,undefined,undefined');
    await f.listApps();
    await f.observe(', include_screenshot: false, include_text: true, disable_diff: true');
    assert.equal(f.calls.at(-1).input.disable_diff, window3 ? true : undefined);
    if (!window3) {
      await assert.rejects(f.run(`await sky.paste({ window: ${WINDOW}, text: "sample" })`), /not a function/);
      return;
    }
    await f.run(`await sky.paste({ window: ${WINDOW}, text: "sample" })`);
    assert.equal(f.calls.at(-1).method, 'paste');
    assert.deepEqual(f.calls.at(-1).input, { window: KNOWN_MAIN, text: 'sample' });
    await f.observe(', include_screenshot: false, include_text: true');
    await f.run(`await sky.select_text({ window: ${WINDOW} })`);
    assert.equal(f.calls.at(-1).method, 'select_text');
    await f.observe(', include_screenshot: false, include_text: true');
    await f.run(`await sky.move({ window: ${WINDOW}, x: 5, y: 6 })`);
    assert.equal(f.calls.at(-1).method, 'move');
    assert.deepEqual(f.calls.at(-1).input, { window: KNOWN_MAIN, x: 5, y: 6 });
  });
}

test('native stop and uncertain input survive REPL catch and prevent further native work', async t => {
  const f = await fixture(t);
  await f.init();
  await f.listApps();
  await f.observe(', include_screenshot: false, include_text: true');
  for (const [message, code] of [
    ['native offline', ERROR_CODES.ACTION_OUTCOME_UNKNOWN],
    ['Computer Use was stopped', ERROR_CODES.CODEX_COMPUTER_USE_STOPPED],
  ]) {
    f.failWith(new Error(message));
    const count = f.calls.filter(call => call.method === 'list_apps').length;
    await assert.rejects(
      f.run(`try { await sky.press_key({ window: ${WINDOW}, key: "Return" }) } catch {} await sky.list_apps()`),
      { code },
    );
    assert.equal(f.calls.filter(call => call.method === 'list_apps').length, count,
      'a stopped or unknown call must block further native work in the same REPL call');
    await f.observe(', include_screenshot: false, include_text: true');
  }
});

test('computer-only host rejects non-Sky RPC, OTP and foreign forms', async t => {
  const f = await fixture(t);
  const host = globalThis.nodeRepl;
  await assert.rejects(host.rpc('browser', { type: 'setup' }), { code: ERROR_CODES.NODE_REPL_ADAPTER_FAILED });
  const meta = { connector_id: 'computer-use', tool_params: { app: 'fixture.exe' } };
  await assert.rejects(host.config.createElicitation({ meta: { ...meta, codex_approval_kind: 'browser_email_otp' } }), { code: ERROR_CODES.USER_DENIED });
  await assert.rejects(host.config.createElicitation({ meta, requestedSchema: { type: 'object', properties: { password: { type: 'string' } } } }), { code: ERROR_CODES.USER_DENIED });
  assert.deepEqual(f.approved, []);
});

test('loadComputerCua rejects incomplete @oai/sky or @oai/cua entry sets without requiring legacy replEntry', async () => {
  const temp = await mkdtempDisposable(join(tmpdir(), 'cxu-cua-missing-'));
  try {
    const base = { root: temp.path, entry: join(temp.path, 'index.mjs'), serviceEntry: join(temp.path, 'service.mjs'), version: '0.8.1' };
    const cua = { root: temp.path, tinySkyEntry: join(temp.path, 'tinysky.mjs'), version: '0.2.8' };
    for (const packages of [
      { sky: { ...base, serviceEntry: undefined }, cua },
      { sky: { ...base, entry: undefined }, cua },
      { sky: base, cua: { ...cua, tinySkyEntry: undefined } },
      { sky: null, cua },
    ]) {
      await assert.rejects(
        loadComputerCua({ codexHome: join(temp.path, 'home') }, {
          allowedRoot: temp.path,
          discoverPackages: async () => ({ packages }),
          discoverCli: async () => join(temp.path, 'codex.exe'),
        }),
        { code: ERROR_CODES.RUNTIME_DISCOVERY_FAILED },
      );
    }
  } finally {
    await temp.remove();
  }
});
