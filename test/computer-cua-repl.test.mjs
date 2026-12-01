import assert from 'node:assert/strict';
import { access, mkdtempDisposable, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadComputerCua } from '../src/computer/computer-cua.mjs';
import { ERROR_CODES } from '../src/shared/errors.mjs';
import { normalizeRequestMeta } from '../src/shared/ids.mjs';

const image = 'data:image/png;base64,iVBORw0KGgo=';

async function fixture(t, { window3 = false, allowedApps = ['fixture.exe', 'LockApp.exe'] } = {}) {
  const temp = await mkdtempDisposable(join(tmpdir(), 'cxu-cua-fixture-'));
  const codexHome = join(temp.path, 'home');
  const env = { BROWSER_USE_TEST: 'discard', sky_cua_native_pipe: 'discard', SKY_CUA_NATIVE_PIPE_DIRECTORY: 'discard' };
  const calls = [];
  const approved = [];
  const ends = [];
  const main = { id: window3 ? 'fixture-window' : 7, app: 'fixture.exe', owner: 'native-owner', title: 'Offline fixture' };
  const windows = [main, { id: 8, app: 'other.exe' }, { id: 9, app: 'LockApp.exe' }];
  const methods = ['list_apps', 'list_windows', 'get_window', 'get_window_state', 'launch_app', 'activate_window', 'press_key', 'type_text',
    ...(window3 ? ['select_text', 'move', 'paste'] : [])];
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
        if (method === 'list_apps') return windows.map(window => ({ id: window.app, windows: [window], isRunning: true }));
        if (method === 'list_windows') return windows;
        if (method === 'get_window') return windows.find(window => window.id === input.id);
        if (method === 'get_window_state') {
          const screenshots = input.include_screenshot ? [{ id: 'native-shot', url: image, width: 20, height: 10, zIndex: 3 }] : [];
          for (const shot of screenshots) await nodeRepl.emitImage(shot.url);
          return { window: input.window, screenshots, accessibility: { tree: '1 edit' } };
        }
        if (method === 'press_key' && error) throw error;
        const decision = await nodeRepl.config.createElicitation({ meta: { connector_id: 'computer-use', tool_params: { app: input.app ?? input.window.app } } });
        assert.equal(decision.action, 'accept');
      });
    },
  };
  const config = { codexHome, allowedApps, observationTtlMs: 1000 };
  const context = { sessionId: 'session / fixture', turnId: 'turn:fixture', callId: 'fixture-call' };
  const loaded = await loadComputerCua(config, {
    env, allowedRoot: temp.path, requestMeta: context, now: () => clock,
    async discoverPackages() {
      return { packages: {
        sky: { root: temp.path, serviceEntry: join(temp.path, 'service.mjs'), replEntry: join(temp.path, 'repl.mjs'), version: 'fixture-sky' },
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
      const computer = { target: setup.target, ...Object.fromEntries(setup.methods.map(method => [method,
        input => host.rpc('sky', { type: 'execute', method, args: [input], window_protocol_version: 1 })])) };
      globalThis.cua = {
        computer,
        async getState(options) {
          const state = { apps: await computer.list_apps(), browsers: [] };
          if (options?.emit !== false) host.write(state);
          return state;
        },
        async getApp({ windowId }) {
          const window = await computer.get_window({ id: windowId });
          const observe = (options, include_screenshot) => computer.get_window_state({ window, include_screenshot,
            ...(window3 ? { disable_diff: options?.disableDiffing } : {}),
          });
          await observe({}, false);
          return {
            async getAXState(options) {
              const state = (await observe(options, false)).accessibility.tree;
              if (options?.emit !== false) host.write(state, 'cua.state');
              return state;
            },
            async getScreenshot(options) { await observe(options, true); return Uint8Array.of(1, 2, 3); },
            pressKey(key) { return computer.press_key({ window, key }); },
            typeText(text) { return computer.type_text({ window, text }); },
            paste(text) { return (computer.paste ?? computer.type_text)({ window, text, format: 'text' }); },
            selectText() { return computer.select_text({ window }); },
          };
        },
      };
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
  return { loaded, calls, approved, ends, env, main, context, imports: () => imports,
    advance(ms) { clock += ms; }, failWith(cause) { error = cause; },
    run: (code, options) => loaded.execute(code, { ...context, ...options }),
  };
}

async function bind(f) {
  return f.run('const app = await cua.getApp({windowId: ' + JSON.stringify(f.main.id) + '}); app.windowId');
}

test('computer-only CUA setup, text/image output, redeclaration and VM-only reset', async t => {
  const f = await fixture(t);
  assert.equal(f.loaded.status().native_call_verified, false);
  assert.equal(f.env.BROWSER_USE_TEST, undefined);
  assert.equal(f.env.sky_cua_native_pipe, undefined);
  assert.equal(f.env.SKY_CUA_NATIVE_PIPE_DIRECTORY, undefined);
  assert.equal(f.env.CUA_REPL_ENABLED_SURFACES, 'computer');
  assert.deepEqual(JSON.parse(f.env.NODE_REPL_TRUSTED_SERVICES), { sky: '@oai/sky/service' });
  assert.deepEqual(f.calls[0].metadata, normalizeRequestMeta(f.context.sessionId, f.context.turnId));
  assert.equal((await f.run('const state = await cua.getState(); state.apps.map(x => x.id)')).result[0], 'fixture.exe');
  assert.equal(f.loaded.status().native_call_verified, true);
  assert.equal((await bind(f)).result, f.main.id);
  const ax = await f.run('await app.getAXState()');
  assert.equal(ax.has_result, false);
  assert.deepEqual(ax.outputs, ['1 edit']);
  const imageResult = await f.run('await app.getScreenshot(); console.log("printed", app.app); nodeRepl.write("ready");');
  assert.equal(imageResult.has_result, false);
  assert.deepEqual(imageResult.outputs, ['printed fixture.exe', 'ready']);
  assert.deepEqual(imageResult.screenshots, [{ id: 'native-shot', base64: image.split(',')[1], mediaType: 'image/png', width: 20, height: 10, zIndex: 3 }]);
  assert.equal(imageResult.window.id, f.main.id);
  const beforeReset = f.imports();
  const reset = await f.run('[typeof app, typeof state]', { reset_repl: true });
  assert.equal(reset.reset_performed, true);
  assert.deepEqual(reset.result, ['undefined', 'undefined']);
  assert.equal(reset.window, undefined);
  assert.equal(f.imports(), beforeReset);
  assert.equal((await bind(f)).result, f.main.id);
  assert.deepEqual(await f.loaded.runTurnEnded(f.context), { ran: 1, errors: [] });
  assert.deepEqual(await f.loaded.runTurnEnded(f.context), { ran: 0, errors: [] });
  assert.deepEqual(f.ends, [normalizeRequestMeta(f.context.sessionId, f.context.turnId)]);
});

test('facade denies forbidden targets, launches allowed apps and consumes timely owner observations', async t => {
  const f = await fixture(t);
  for (const target of ['"other.exe"', '{app:"LockApp.exe"}', '""']) {
    await assert.rejects(f.run(`await cua.launchApp(${target})`), { code: ERROR_CODES.INVALID_ARGUMENT });
  }
  assert.equal(f.calls.some(call => call.method === 'launch_app'), false);
  for (const id of [8, 9]) await assert.rejects(f.run(`await cua.getApp({windowId:${id}})`), { code: ERROR_CODES.INVALID_ARGUMENT });
  assert.equal(f.calls.some(call => call.method === 'get_window'), false);
  const launched = await f.run('await cua.launchApp({app:"fixture.exe"})');
  assert.deepEqual(launched.result.map(window => window.app), ['fixture.exe']);
  await bind(f);
  await f.run('await app.activateWindow()');
  await assert.rejects(f.run('await app.pressKey("Return")'), /观察/);
  await f.run('await app.getAXState(); await app.activateWindow()');
  await assert.rejects(f.run('await app.pressKey("Return")'), /观察/);
  await f.run('await app.getAXState()');
  await assert.rejects(f.run('await app.pressKey("Super_L+r")'), /Meta/);
  await f.run('await app.pressKey("Return")');
  await assert.rejects(f.run('await app.pressKey("Return")'), /观察/);
  await f.run('await app.getAXState()');
  f.advance(1001);
  await assert.rejects(f.run('await app.pressKey("Return")'), /过期/);
  await f.run('await app.getAXState()');
  await assert.rejects(f.run('await app.pressKey("Return")', { sessionId: 'another-owner' }), /app is not defined/);
  assert.deepEqual(f.calls.filter(call => call.method === 'press_key').map(call => call.input.key), ['Return']);
  assert.equal(f.approved.length, 4);
});

for (const window3 of [false, true]) {
  test(`setup-method negotiation handles Window${window3 ? 3 : 2} paste and AX options`, async t => {
    const f = await fixture(t, { window3 });
    await bind(f);
    const observation = await f.run('await app.getAXState({disableDiffing:true}); typeof app.selectText');
    assert.equal(f.calls.at(-1).input.disable_diff, window3 ? true : undefined);
    assert.equal(observation.result, window3 ? 'function' : 'undefined');
    assert.deepEqual(observation.capabilities, { protocol: window3 ? 'window3' : 'window2', paste: window3, disable_diff: window3 });
    const pasted = await f.run('await app.paste("sample")');
    assert.equal(f.calls.at(-1).method, window3 ? 'paste' : 'type_text');
    if (!window3) assert.deepEqual(pasted.result, { fallback: 'type_text', clipboard: 'not_used' });
  });
}

test('native stop and uncertain input survive REPL catch and prevent further native work', async t => {
  const f = await fixture(t);
  await bind(f);
  for (const [message, code] of [['native offline', ERROR_CODES.ACTION_OUTCOME_UNKNOWN], ['Computer Use was stopped', ERROR_CODES.CODEX_COMPUTER_USE_STOPPED]]) {
    f.failWith(new Error(message));
    const count = f.calls.filter(call => call.method === 'list_apps').length;
    await assert.rejects(f.run('await app.getAXState(); try { await app.pressKey("Return"); } catch {} await cua.getState()'), { code });
    assert.equal(f.calls.filter(call => call.method === 'list_apps').length, count);
  }
});

test('computer-only host rejects non-Sky RPC, OTP and foreign forms', async t => {
  const f = await fixture(t);
  const host = globalThis.nodeRepl;
  await assert.rejects(host.rpc('browser', { type: 'setup' }), { code: ERROR_CODES.NODE_REPL_ADAPTER_FAILED });
  const meta = { connector_id: 'computer-use', tool_params: { app: f.main.app } };
  await assert.rejects(host.config.createElicitation({ meta: { ...meta, codex_approval_kind: 'browser_email_otp' } }), { code: ERROR_CODES.USER_DENIED });
  await assert.rejects(host.config.createElicitation({ meta, requestedSchema: { type: 'object', properties: { password: { type: 'string' } } } }), { code: ERROR_CODES.USER_DENIED });
  assert.deepEqual(f.approved, []);
});
