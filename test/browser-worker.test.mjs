import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { rm, stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createElicitationHandler } from '../src/browser/elicitation.mjs';
import { NodeReplAdapter } from '../src/browser/node-repl-adapter.mjs';
import { startBrowserWorker, toStrictJson } from '../src/browser/worker.mjs';
import { formatErrorWithHint, fromWireError } from '../src/shared/errors.mjs';
import { normalizeRequestMeta } from '../src/shared/ids.mjs';
import { validateWorkerMessage } from '../src/shared/ipc.mjs';

const sessionId = 'session 日';
const turnId = 'turn/3';
const config = { timeoutMs: 30_000, approvalTimeoutMs: 1_000, availableBackends: '' };
const accessEnv = {
  BROWSER_USE_ACCESS_EXECUTOR_ID: 'fixture-executor',
  BROWSER_USE_ACCESS_PIPE_PATH: 'fixture-pipe',
  BROWSER_USE_ACCESS_VERIFYING_IDENTITY: 'fixture-identity',
};
const handoffFeed = { type: 'handoff', stage: 'waiting', reason: 'captcha', detail: 'Complete verification' };
const shutdown = { v: 1, type: 'shutdown' };

function fixture(t, { onSetup, holdFeed = false, workerOptions, handleRpc, documentation, browsersList, openTabs, runtimeInfo } = {}) {
  const transport = new EventEmitter();
  const messages = [];
  const feedCallbacks = [];
  let serial = 0;
  let rawNodeRepl;
  transport.send = (message, callback) => {
    messages.push(message);
    transport.emit('sent', message);
    if (holdFeed && message.type === 'feed') {
      feedCallbacks.push(callback);
      return false;
    }
    callback();
    return true;
  };
  const exited = Promise.withResolvers();
  const browserRpc = (type, params) => rawNodeRepl.rpc('browser', {
    method: 'execute', params: { type, browser_id: 'test-browser', tab_id: 'test-tab', ...params },
  });
  const tab = { id: 'test-tab', title: 'Fixture', url: 'https://example.test/', ax: {
    click: target => browserRpc('tab_ax_action', { action: { kind: 'click', target } }),
    get: async mode => {
      const result = await browserRpc('tab_ax_get_state', { mode });
      return mode === 'screenshot' ? Buffer.from(result.data, 'base64') : result.state;
    },
  } };
  const browser = {
    tabs: { list: async () => [tab], get: async () => tab },
    ...(openTabs ? { user: { openTabs: async () => openTabs } } : {}),
    documentation: documentation ?? (async () => 'Browser docs'),
  };
  const calls = [];
  const agent = {
    tab,
    browsers: {
      list: async () => (browsersList ? browsersList() : [{ id: 'test-browser', family: 'fixture' }]),
      get: async () => browser,
    },
    documentation: { get: async name => `Documentation for ${name}` },
    metadata: () => JSON.parse(rawNodeRepl.requestMeta['x-codex-turn-metadata']),
    async elicit(request) {
      const response = await rawNodeRepl.createElicitation(request);
      calls.push(response);
      return response;
    },
    async probeAfterElicitation() {
      await this.elicit({ message: 'wait for user' });
      await assert.rejects(rawNodeRepl.rpc('browser', {}), { name: 'AbortError' });
      calls.push('native RPC blocked');
    },
  };
  const worker = startBrowserWorker({
    transport, exit: exited.resolve,
    discover: async () => (runtimeInfo ?? { version: 'test-version', source: 'test-double', codexAppVersion: 'test-app' }),
    load: async () => ({
      browserService: { handleRpc: request => handleRpc?.(request, rawNodeRepl) },
      browserClient: {
        setupBrowserRuntime(options) {
          assert.equal(options.environment, 'codex-app');
          rawNodeRepl = globalThis.nodeRepl;
          options.decorateTab(tab);
          onSetup?.(rawNodeRepl);
          return agent;
        },
      },
    }),
    ...workerOptions,
  });
  t.after(() => worker.shutdown());

  const receive = message => new Promise(resolve => setImmediate(() => { transport.emit('message', message); resolve(); }));
  const call = (action, args = {}, turn = turnId) => ({
    v: 1, type: 'call', id: `ipc-${++serial}`, sessionId, turnId: turn, callId: `call-${serial}`, action, args, config, accessEnv,
  });
  const end = (turn = turnId) => ({ v: 1, type: 'turn-ended', id: `ipc-${++serial}`, sessionId, turnId: turn });
  async function reply(request, type) {
    await receive(request);
    for (;;) {
      const found = messages.find(message => message.id === request.id && (type
        ? message.type === type : ['result', 'error', 'turn-ended-result'].includes(message.type)));
      if (found) return found;
      await once(transport, 'sent');
    }
  }
  return { call, end, messages, reply, receive, exited: exited.promise, feedCallbacks, calls, transport };
}

test('browser v1 setup, snapshots, persistent JS and reset_repl preserve wire identity', { timeout: 5_000 }, async t => {
  const f = fixture(t);
  const setup = f.call('setup', { include_docs: true });
  const result = await f.reply(setup);
  assert.deepEqual({ ...result, value: undefined }, {
    v: 1, type: 'result', id: setup.id, sessionId, callId: setup.callId, value: undefined,
  });
  assert.equal(result.value.initialized, true);
  assert.equal(result.value.runtime_version, 'test-version');
  assert.equal(result.value.available_backends, '');
  assert.equal(result.value.documentation, 'Browser docs');
  assert.deepEqual(result.value.browsers[0].open_tabs, [{
    id: 'test-tab', title: 'Fixture', url: 'https://example.test/', claimed: true,
  }]);
  assert.equal((await f.reply(f.call('setup', { doc_name: 'accessibility' }))).value.documentation, 'Documentation for accessibility');
  const js = await f.reply(f.call('js', { code: 'const saved = await Promise.resolve(42); console.log("hello"); agent.metadata()' }));
  assert.deepEqual(js.value.result, normalizeRequestMeta(sessionId, turnId));
  assert.deepEqual(js.value.outputs, ['hello']);
  assert.equal((await f.reply(f.call('js', { code: 'saved' }))).value.result, 42);
  const reset = await f.reply(f.call('js', { reset_repl: true, code: 'typeof saved' }));
  assert.equal(reset.value.result, 'undefined');
  await f.receive(shutdown);
  assert.equal(await f.exited, 0);
  assert.equal(globalThis.nodeRepl, undefined);
});

test('browser JS reports marks in the result while handoff feed is backpressured', { timeout: 5_000 }, async t => {
  const f = fixture(t, { holdFeed: true });
  const request = f.call('js', { code: `
    const tab = await cua.getTab('test-tab', { emit: false });
    await tab.markDeliverable({ note: 'Report' });
    await tab.markHandoff({ reason: 'captcha', detail: 'Complete verification' });
    await tab.markHandoff({ reason: 'authentication', detail: 'Sign in' });
  ` });
  const { value } = await f.reply(request);
  assert.deepEqual(value.deliverables, [{ tabId: 'test-tab', url: 'https://example.test/', title: 'Fixture', note: 'Report' }]);
  assert.deepEqual(value.handoff, {
    tabId: 'test-tab', url: 'https://example.test/', title: 'Fixture', kind: 'user-action-required', reason: 'authentication', detail: 'Sign in',
  });
  assert.deepEqual(f.messages.filter(msg => msg.type === 'feed'), [{
    v: 1, type: 'feed', id: request.id, sessionId, callId: request.callId, event: { type: 'status', status: 'running' },
  }]);
  assert.equal(f.feedCallbacks.length, 1);
  f.feedCallbacks[0]();
  const next = (await f.reply(f.call('js', { code: '1' }))).value;
  assert.equal(next.handoff, undefined);
  assert.equal(next.deliverables, undefined);
});

const previewBytes = Buffer.from('89504e470d0a1a0a0000000d4948445200000280000001e0', 'hex');
const previewResponse = { data: previewBytes.toString('base64') };
const feedEvents = (f, request) => f.messages.filter(msg => msg.type === 'feed' && msg.id === request.id).map(msg => msg.event);

function trackedTimers() {
  const handles = new Set();
  return { handles, timers: {
    setTimeout(fn, ms) {
      const handle = setTimeout(() => { handles.delete(handle); fn(); }, ms);
      handles.add(handle);
      return handle;
    },
    clearTimeout(handle) { handles.delete(handle); clearTimeout(handle); },
  } };
}

test('browser JS emits action boundaries, a viewport frame and click cursor; only explicit screenshot is returned to the model', { timeout: 5_000 }, async t => {
  const commands = [];
  const f = fixture(t, { async handleRpc({ params }, repl) {
    commands.push(params.type);
    if (params.type === 'tab_screenshot') {
      assert.deepEqual(await repl.createElicitation({ message: 'automatic preview must never request authorization' }), { action: 'cancel' });
      return previewResponse;
    }
    if (params.type === 'tab_ax_get_state') return { state: 'fixture', ...previewResponse };
    return { ok: true };
  } });
  const request = f.call('js', { code: `
    const tab = await cua.getTab('test-tab', { emit: false });
    await tab.click([120, 240]);
    await tab.getScreenshot();
    await tab.markHandoff({ reason: 'captcha', detail: 'Complete verification' });
    42
  ` });
  const { value } = await f.reply(request);
  assert.equal(value.result, 42);
  assert.deepEqual(commands, ['tab_ax_action', 'tab_screenshot', 'tab_ax_get_state']);
  assert.equal(value.screenshots.length, 1);
  assert.equal(value.screenshots[0].base64, previewResponse.data);
  assert.deepEqual(feedEvents(f, request), [
    { type: 'status', status: 'running' },
    { type: 'action-start', actionId: 'action-1', action: 'click', app: 'fixture' },
    { type: 'frame', frameId: 'frame-1', mediaType: 'image/png', data: previewResponse.data, width: 640, height: 480 },
    { type: 'cursor', frameId: 'frame-1', x: 120, y: 240, width: 640, height: 480 },
    { type: 'action-end', actionId: 'action-1', status: 'completed' },
    { type: 'action-start', actionId: 'action-2', action: 'tab_ax_get_state', app: 'fixture' },
    { type: 'action-end', actionId: 'action-2', status: 'completed' },
    handoffFeed,
  ]);
  assert.deepEqual(value._cxu_preview, {
    browserName: 'fixture', pageTitle: 'Fixture', pageUrl: 'https://example.test/', lastAction: 'tab_ax_get_state',
    cursor: { x: 120, y: 240, width: 640, height: 480 },
    frame: { base64: previewResponse.data, mediaType: 'image/png', bytes: previewBytes.length, width: 640, height: 480 },
  });
  assert.equal(f.messages.some(message => message.type === 'elicitation'), false);
  // P10-08: follow-up pure-JS calls inherit only browserName across the same worker, not stale tab/frame/action state.
  assert.deepEqual((await f.reply(f.call('js', { code: '1' }))).value._cxu_preview, { browserName: 'fixture' });
});

test('explicit handoff can supply its first screenshot without populating model screenshots', { timeout: 5_000 }, async t => {
  const f = fixture(t, { handleRpc: ({ params }) => {
    assert.equal(params.type, 'tab_screenshot');
    return previewResponse;
  } });
  const request = f.call('js', { code: `
    const tab = await cua.getTab('test-tab', { emit: false });
    await tab.markHandoff({ reason: 'captcha', detail: 'Complete verification' });
  ` });
  const { value } = await f.reply(request);
  assert.deepEqual(value.screenshots, []);
  assert.equal(value._cxu_preview.frame.base64, previewResponse.data);
  assert.deepEqual(feedEvents(f, request).map(e => e.type), ['status', 'handoff', 'frame']);
});

test('browser worker drains priority and a paired preview when the IPC feed slot opens', { timeout: 5_000 }, async t => {
  // Model asynchronous IPC acknowledgements without depending on Windows timer granularity.
  const timers = {
    setTimeout: (callback, ms) => ms <= 4 ? setImmediate(callback) : setTimeout(callback, ms),
    clearTimeout(handle) { clearTimeout(handle); clearImmediate(handle); },
  };
  const f = fixture(t, { holdFeed: true, workerOptions: { timers },
    handleRpc: ({ params }) => params.type === 'tab_screenshot' ? previewResponse : { ok: true } });
  const request = f.call('js', { code: `
    const tab = await cua.getTab('test-tab', { emit: false });
    await tab.click([120, 240]);
    await tab.markHandoff({ reason: 'captcha', detail: 'Complete verification' });
  ` });
  const release = message => {
    if (message.type === 'feed') setImmediate(() => f.feedCallbacks.shift()?.());
  };
  f.transport.on('sent', release);
  t.after(() => f.transport.off('sent', release));
  assert.equal((await f.reply(request)).value.screenshots.length, 0);
  assert.deepEqual(feedEvents(f, request).map(e => e.type), ['status', 'action-start', 'action-end', 'handoff', 'frame', 'cursor']);
});

test('browser JS observes emitImage passively without an automatic screenshot RPC', { timeout: 5_000 }, async t => {
  const f = fixture(t, { handleRpc: () => assert.fail('unexpected RPC') });
  const request = f.call('js', { code: `await nodeRepl.emitImage('data:image/png;base64,${previewResponse.data}');` });
  const { value } = await f.reply(request);
  assert.equal(value.screenshots.length, 1);
  assert.equal(value._cxu_preview.frame.base64, previewResponse.data);
  assert.deepEqual(feedEvents(f, request).map(e => e.type), ['status', 'frame']);
});

test('worker releases preview retry/timeout handles on JS error and shutdown during active capture', { timeout: 5_000 }, async t => {
  const { handles, timers } = trackedTimers();
  const screenshot = Promise.withResolvers();
  const started = Promise.withResolvers();
  const f = fixture(t, { holdFeed: true, workerOptions: { timers }, handleRpc: ({ params }) => {
    if (params.type === 'tab_screenshot') {
      started.resolve();
      return screenshot.promise;
    }
    return { ok: true };
  } });
  const failed = f.call('js', { code: `
    const tab = await cua.getTab('test-tab', { emit: false });
    await tab.getAXState();
    throw new Error('fixture failure');
  ` });
  assert.match((await f.reply(failed)).error, /fixture failure/);
  assert.equal(handles.size, 0);
  f.feedCallbacks[0]();
  const cancelled = f.call('js', { code: 'await tab.click(1)' });
  await f.receive(cancelled);
  await started.promise;
  assert.ok(handles.size >= 1);
  await f.receive(shutdown);
  assert.equal(await f.exited, 0);
  assert.equal(handles.size, 0);
  screenshot.resolve(previewResponse);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.messages.some(msg => msg.id === cancelled.id && msg.type === 'result'), false);
  assert.equal(feedEvents(f, cancelled).some(e => e.type === 'frame'), false);
});

test('turn-ended waits for in-flight hooks and shutdown does not repeat completed hooks', { timeout: 5_000 }, async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const knownFailure = new Error('fixture cleanup failed');
  const calls = [];
  const f = fixture(t, { onSetup(repl) {
    repl.addTurnEndedHandler({ timeoutMs: 1, async run(ids) {
      calls.push(ids);
      assert.deepEqual(await repl.createElicitation({ message: 'late question' }), { action: 'cancel' });
      started.resolve();
      await release.promise;
    } });
    repl.addTurnEndedHandler(() => { throw knownFailure; });
  } });
  t.after(() => release.resolve());
  await f.reply(f.call('setup'));
  assert.deepEqual((await f.reply(f.end('old-turn'))).result, { ran: 0, errors: [] });
  const end = f.end();
  const result = f.reply(end);
  await started.promise;
  await delay(15);
  assert.ok(!f.messages.some(message => message.id === end.id));
  release.resolve();
  const reply = await result;
  assert.deepEqual(reply, {
    v: 1, type: 'turn-ended-result', id: end.id, sessionId, turnId,
    result: { ran: 2, errors: ['Hook timed out after 1ms', knownFailure.message] },
  });
  assert.deepEqual((await f.reply(f.end())).result, { ran: 0, errors: [] });
  await f.receive(shutdown);
  assert.equal(await f.exited, 0);
  assert.deepEqual(calls, [normalizeRequestMeta(sessionId, turnId)]);
});

test('shutdown shares the running turn cleanup and emits no early acknowledgement', { timeout: 6_000 }, async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let runs = 0;
  const f = fixture(t, { onSetup(repl) {
    repl.addTurnEndedHandler(async () => {
      runs++;
      started.resolve();
      await release.promise;
    });
  } });
  t.after(() => release.resolve());
  await f.reply(f.call('setup'));
  const end = f.end();
  await f.receive(end);
  await started.promise;
  await f.receive(shutdown);
  await f.receive(shutdown);
  assert.equal(runs, 1);
  assert.equal(f.messages.some(message => message.id === end.id), false);
  release.resolve();
  assert.equal(await f.exited, 0);
  assert.equal(runs, 1);
  assert.equal(f.messages.some(message => message.id === end.id), false);
});

test('adapter disposal times out on a hanging turn hook and removes its temporary directory', async t => {
  for (const alreadyRunning of [true, false]) {
    await t.test(alreadyRunning ? 'IPC already started the hook' : 'disposal starts the hook', { timeout: 1_000 }, async t => {
      const adapter = new NodeReplAdapter({ accessEnv, browserService: { handleRpc() {} } });
      const started = Promise.withResolvers();
      const release = Promise.withResolvers();
      t.after(async () => {
        release.resolve();
        await rm(adapter.tmpDir, { recursive: true, force: true });
      });
      const repl = await adapter.install();
      adapter.setTurnMeta({ sessionId, turnId });
      let runs = 0;
      repl.addTurnEndedHandler({ timeoutMs: 0, run() {
        runs++;
        started.resolve();
        return release.promise;
      } });
      if (alreadyRunning) {
        void adapter.runTurnEnded();
        await started.promise;
      }
      await assert.rejects(adapter.dispose(alreadyRunning ? undefined : { hookTimeoutMs: 25 }), {
        message: '关闭浏览器运行时时，轮结束钩子超时未完成。',
      });
      assert.equal(runs, 1);
      assert.equal(globalThis.nodeRepl, undefined);
      await assert.rejects(stat(adapter.tmpDir), { code: 'ENOENT' });
    });
  }
});

test('site elicitation skips both grant scopes when aborted after answer validation', async t => {
  const grant = t.mock.fn();
  const permissionStore = { checkSite: () => null, persistentAvailable: true, grantSiteAlways: grant, grantSiteSession: grant };
  for (const choice of ['always', 'approve']) {
    const controller = new AbortController();
    const ctx = { get: () => ({ ask: ({ questions: [question] }) => ({
      get answers() {
        queueMicrotask(() => controller.abort());
        return [{ id: question.id, selected: [question.intent[choice]] }];
      },
    }) }) };
    const handle = createElicitationHandler(ctx, {}, { permissionStore });
    assert.deepEqual(await handle({ agent: { session: { id: sessionId } }, signal: controller.signal }, {
      meta: { tool_name: 'access_browser_origin', origin: 'https://example.test' },
    }), { action: 'cancel' });
  }
  assert.equal(grant.mock.callCount(), 0);
});

test('browser worker correlates elicitations and cancels in-flight interaction on shutdown', { timeout: 5_000 }, async t => {
  const f = fixture(t);
  const localCancel = await f.reply(f.call('js', { code: `await agent.elicit({
    meta: { codex_approval_kind: 'browser_email_otp', otp_handle: 'hidden' },
  })` }));
  assert.deepEqual(localCancel.value.result, { action: 'cancel', meta: { 'openai/client_unsupported': true } });
  assert.equal(f.messages.some(message => message.id === localCancel.id && message.type === 'elicitation'), false);
  assert.deepEqual(localCancel.value.handoff, { kind: 'user-action-required', reason: 'authentication', detail: '在浏览器中手动完成邮箱验证码验证。' });
  assert.deepEqual(f.messages.filter(message => message.id === localCancel.id && message.type === 'feed').map(msg => msg.event), [
    { type: 'status', status: 'running' }, { type: 'handoff', stage: 'waiting', reason: 'authentication', detail: localCancel.value.handoff.detail },
  ]);
  assert.ok(!JSON.stringify(f.messages).includes('otp_handle'));
  const authentication = await f.reply(f.call('js', { code: `await agent.elicit({
    message: 'must not echo native credential prompts', meta: { codex_approval_kind: 'browser_auth' },
  })` }));
  assert.deepEqual(authentication.value.result, localCancel.value.result);
  assert.equal(authentication.value.handoff.reason, 'authentication');
  assert.ok(!JSON.stringify(f.messages).includes('must not echo native credential prompts'));

  const request = f.call('js', { code: `await agent.elicit({ message: 'Allow?', meta: {
    tool_name: 'access_browser_origin', persist: ['session', 'always'], tool_title: undefined, internal: 'ignored',
  } })` });
  const { elicitationId, ...elicitation } = await f.reply(request, 'elicitation');
  assert.deepEqual(elicitation, {
    v: 1, type: 'elicitation', id: request.id, sessionId, callId: request.callId,
    request: { message: 'Allow?', meta: { tool_name: 'access_browser_origin', persist: 'session' } },
  });
  assert.equal(typeof elicitationId, 'string');
  const nextResult = once(f.transport, 'sent');
  const response = { action: 'accept', meta: { approvals_reviewer: 'user', persist: 'session' } };
  await f.receive({ v: 1, type: 'elicitation-result', id: request.id, sessionId, callId: request.callId, elicitationId, response });
  assert.deepEqual((await nextResult)[0].value.result, response);

  const pending = f.call('js', { code: 'await agent.probeAfterElicitation()' });
  await f.reply(pending, 'elicitation');
  await f.receive(shutdown);
  assert.equal(await f.exited, 0);
  assert.deepEqual(f.calls.slice(-2), [{ action: 'cancel' }, 'native RPC blocked']);
  assert.equal(f.messages.some(message => message.id === pending.id && message.type === 'result'), false);
});

test('browser worker handles invalid arguments, runtime errors and protocol mismatches', { timeout: 5_000 }, async t => {
  const f = fixture(t);
  const missingCode = await f.reply(f.call('js', { code: ' ' }));
  assert.deepEqual([missingCode.stage, missingCode.code, missingCode.outcome], ['backend_command', 'INVALID_ARGUMENT', 'not_executed']);
  const failed = await f.reply(f.call('js', { code: 'nodeRepl.write("private output"); throw new Error("fixture JS failed")' }));
  // P10-08: zero browser RPCs executed before the throw -> outcome is not_executed.
  assert.deepEqual([failed.stage, failed.code, failed.outcome], ['backend_command', 'BACKEND_COMMAND_FAILED', 'not_executed']);
  assert.match(failed.error, /fixture JS failed/);
  assert.equal(failed.details, undefined);
  assert.equal((await f.reply(f.call('js', { code: '40 + 2' }))).value.result, 42);
  await f.receive({ ...shutdown, v: 2 });
  assert.equal(await f.exited, 78);
});

test('browser worker reports discovery/load or adapter initialization failure and supports disconnect cleanup', { timeout: 5_000 }, async t => {
  const unavailable = fixture(t, { workerOptions: { load: undefined } });
  const error = await unavailable.reply(unavailable.call('setup'));
  assert.deepEqual([error.stage, error.code, error.outcome], ['runtime_discovery', 'RUNTIME_DISCOVERY_FAILED', 'not_executed']);
  unavailable.transport.emit('disconnect');
  assert.equal(await unavailable.exited, 0);
  const incompatible = fixture(t, { onSetup() { throw new Error('fixture initialization failed'); } });
  const initError = await incompatible.reply(incompatible.call('setup'));
  assert.deepEqual([initError.stage, initError.code, initError.outcome], ['node_repl_adapter', 'NODE_REPL_ADAPTER_FAILED', 'not_executed']);
  await incompatible.receive(shutdown);
  assert.equal(await incompatible.exited, 0);
  assert.equal(globalThis.nodeRepl, undefined);
});

test('shutdown reports unhandled cleanup failures and releases the adapter', { timeout: 5_000 }, async t => {
  let runs = 0;
  const f = fixture(t, { onSetup(repl) {
    repl.addTurnEndedHandler(() => {
      runs++;
      throw new Error('fixture cleanup failed');
    });
  } });
  await f.reply(f.call('setup'));
  await f.receive(shutdown);
  assert.equal(await f.exited, 1);
  assert.equal(runs, 1);
  assert.equal(globalThis.nodeRepl, undefined);
});

// --- P10-04: native `control-chrome` bootstrap, output budget and documentation clip ---------------

const nativeClientEntry = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1120.6357.1_x64__2p2nqsd0c76g0'
  + '\\app\\resources\\plugins\\openai-bundled\\plugins\\chrome\\scripts\\browser-client.mjs';
const mirroredClientEntry = 'C:\\Users\\tester\\AppData\\Roaming\\dsh\\plugins\\data'
  + '\\native-skills\\26.1120.6357.1\\chrome\\scripts\\browser-client.mjs';

const withClientEntry = clientEntry => ({ workerOptions: {
  discover: async () => ({ version: 'test-version', source: 'test-double', codexAppVersion: 'test-app', clientEntry }),
} });

test('browser JS runs the native control-chrome init cell and reuses the worker agent across cells', { timeout: 5_000 }, async t => {
  let setups = 0;
  const f = fixture(t, { onSetup: () => { setups++; }, ...withClientEntry(nativeClientEntry) });
  const init = await f.reply(f.call('js', { code: `
    const { setupBrowserRuntime } = await import(${JSON.stringify(nativeClientEntry)});
    const nativeAgent = await setupBrowserRuntime();
    nativeAgent === globalThis.agent
  ` }));
  assert.equal(init.value.result, true);
  // The same cell shape again (const redeclaration) plus a `file:///` mirror path in a later cell.
  const mirrorUrl = `file:///${mirroredClientEntry.replace(/\\/g, '/').replace(/ /g, '%20')}`;
  const reuse = await f.reply(f.call('js', { code: `
    const { setupBrowserRuntime } = await import(${JSON.stringify(mirrorUrl)});
    const nativeAgent = await setupBrowserRuntime();
    [nativeAgent === globalThis.agent, typeof nativeAgent.browsers.get, Object.isFrozen(await import(${JSON.stringify(mirroredClientEntry)}))]
  ` }));
  assert.deepEqual(reuse.value.result, [true, 'function', true]);
  // The native bootstrap never re-initializes the runtime: exactly one setupBrowserRuntime call.
  assert.equal(setups, 1);
});

test('browser JS rejects every non-whitelisted native module specifier as a security error', { timeout: 5_000 }, async t => {
  const f = fixture(t, withClientEntry(nativeClientEntry));
  for (const specifier of [
    'node:fs', 'node:child_process', './scripts/browser-client.mjs', 'scripts/browser-client.mjs',
    '..\\chrome\\scripts\\browser-client.mjs', 'C:\\codex\\..\\evil\\scripts\\browser-client.mjs',
    'C:\\codex\\scripts\\other.mjs', 'C:\\codex\\scripts\\browser-client.js',
    'https://example.test/scripts/browser-client.mjs', 'file:///C:/codex/scripts/other.mjs', '',
  ]) {
    const { value } = await f.reply(f.call('js', { code: `import(${JSON.stringify(specifier)}).catch(error => error.code)` }));
    assert.equal(value.result, 'INVALID_ARGUMENT', `specifier ${JSON.stringify(specifier)} must be rejected`);
  }
  // Native `import()` semantics: the rejection is a promise rejection, never a synchronous throw.
  const semantics = await f.reply(f.call('js', {
    code: `const pending = import('node:fs'); [typeof pending.then, await pending.catch(error => error.code)]`,
  }));
  assert.deepEqual(semantics.value.result, ['function', 'INVALID_ARGUMENT']);
  // An awaited rejection still surfaces the security error on the wire.
  const failed = await f.reply(f.call('js', { code: `await import('node:child_process')` }));
  assert.deepEqual([failed.stage, failed.code, failed.outcome], ['backend_command', 'INVALID_ARGUMENT', 'not_executed']);
  assert.match(failed.error, /非白名单模块/);
  // The controlled loader stays read-only and non-configurable.
  const readonly = await f.reply(f.call('js', {
    code: `__cxuImport = 1; delete globalThis.__cxuImport;
      [typeof __cxuImport, Object.getOwnPropertyDescriptor(globalThis, '__cxuImport').writable]`,
  }));
  assert.deepEqual(readonly.value.result, ['function', false]);
});

test('native agent.browsers.get tabs keep decorateTab handoff, deliverable and live preview hooks', { timeout: 5_000 }, async t => {
  const f = fixture(t, {
    ...withClientEntry(nativeClientEntry),
    handleRpc: ({ params }) => params.type === 'tab_screenshot' ? previewResponse
      : params.type === 'tab_ax_get_state' ? { state: 'fixture', ...previewResponse } : { ok: true },
  });
  const request = f.call('js', { code: `
    const { setupBrowserRuntime } = await import(${JSON.stringify(nativeClientEntry)});
    const nativeAgent = await setupBrowserRuntime();
    const browser = await nativeAgent.browsers.get('test-browser');
    const [tab] = await browser.tabs.list();
    await tab.markDeliverable({ note: 'Report' });
    await tab.markHandoff({ reason: 'captcha', detail: 'Complete verification' });
    await tab.getAXState();
  ` });
  const { value } = await f.reply(request);
  assert.deepEqual(value.deliverables, [{ tabId: 'test-tab', url: 'https://example.test/', title: 'Fixture', note: 'Report' }]);
  assert.deepEqual(value.handoff, {
    tabId: 'test-tab', url: 'https://example.test/', title: 'Fixture',
    kind: 'user-action-required', reason: 'captcha', detail: 'Complete verification',
  });
  const events = feedEvents(f, request);
  assert.deepEqual(events.map(event => event.type), ['status', 'handoff', 'action-start', 'frame', 'action-end']);
  assert.equal(events.find(event => event.type === 'frame').data, previewResponse.data);
  assert.equal(value._cxu_preview.frame.base64, previewResponse.data);
});

test('browser JS output budget keeps a 140,000-char documentation dump intact and flags >160,000', { timeout: 10_000 }, async t => {
  const f = fixture(t, { documentation: async () => 'D'.repeat(140_000) });
  const documented = await f.reply(f.call('js', { code: `
    const browser = await agent.browsers.get('test-browser');
    nodeRepl.write(await browser.documentation());
    'ok'
  ` }));
  assert.equal(documented.value.outputs.length, 1);
  assert.equal(documented.value.outputs[0].length, 140_000);
  assert.equal(documented.value.outputs_truncated, undefined);
  assert.equal(documented.value.result, 'ok');

  const oversized = await f.reply(f.call('js', { code: `nodeRepl.write('X'.repeat(170_000)); 'ok'` }));
  assert.equal(oversized.value.outputs_truncated, true);
  assert.equal(oversized.value.outputs[0].length, 160_000 + '... [truncated]'.length);
  assert.match(oversized.value.outputs[0], /\.\.\. \[truncated\]$/);
  // The budget is per call, so a follow-up call starts fresh.
  const afterBudget = await f.reply(f.call('js', { code: `nodeRepl.write('y'); 'ok'` }));
  assert.equal(afterBudget.value.outputs_truncated, undefined);
  assert.deepEqual(afterBudget.value.outputs, ['y']);
});

test('codex_browser_setup returns a 140,000-char documentation dump in full', { timeout: 10_000 }, async t => {
  const f = fixture(t, { documentation: async () => 'D'.repeat(140_000) });
  const complete = await f.reply(f.call('setup', { include_docs: true }));
  assert.equal(complete.value.documentation.length, 140_000);
  assert.equal(complete.value.documentation_source, 'browser(test-browser).documentation()');
});

test('codex_browser_setup clips documentation above the 160,000-char budget', { timeout: 10_000 }, async t => {
  const f = fixture(t, { documentation: async () => 'D'.repeat(170_000) });
  const clipped = await f.reply(f.call('setup', { include_docs: true }));
  assert.equal(clipped.value.documentation.length, 160_000 + '\n... [truncated 10000 chars]'.length);
  assert.match(clipped.value.documentation, /\.\.\. \[truncated 10000 chars\]$/);
});

// --- P10-08: strict IPC JSON sanitization, zero-RPC outcome precision, session metadata ----------

test('P10-08 afterSubmittedCodeHook undefined response_meta passes strict IPC validation with outputs and preview frame intact', { timeout: 5_000 }, async t => {
  const f = fixture(t, {
    onSetup(repl) {
      repl.addAfterSubmittedCodeHook(() => {
        repl.setResponseMeta({
          'codex/browserUse': true,
          'codex/toolSurface': {
            kind: 'browserUse',
            backend: 'chrome',
            browserFamily: 'edge',
            browserId: '1',
            history: { provider: 'chrome', browser_id: '1', screenshot: undefined },
          },
        });
      });
    },
    handleRpc({ params }) {
      if (params.type === 'tab_screenshot') return previewResponse;
      return { ok: true };
    },
  });

  const request = f.call('js', {
    code: `
      const tab = await cua.getTab('test-tab', { emit: false });
      await tab.ax.click([120, 240]);
      nodeRepl.write('clicked new chat');
      nodeRepl.emitContentItem({ kind: 'notice', omitted: undefined, values: [undefined, Number.NaN] });
      'sent'
    `,
  });
  const reply = await f.reply(request);
  assert.equal(reply.type, 'result', `expected result frame, got error: ${reply.error}`);
  assert.doesNotThrow(() => validateWorkerMessage(reply, 'browser'));
  assert.equal(reply.value.result, 'sent');
  assert.deepEqual(reply.value.outputs, ['clicked new chat']);
  assert.deepEqual(reply.value.notifications, [{ kind: 'notice', values: [null, null] }]);
  assert.equal(Object.hasOwn(reply.value.response_meta['codex/toolSurface'].history, 'screenshot'), false);
  assert.deepEqual(reply.value.response_meta['codex/toolSurface'].history, { provider: 'chrome', browser_id: '1' });
  assert.equal(reply.value._cxu_preview.frame.base64, previewResponse.data);
  assert.deepEqual(reply.value._cxu_preview.cursor, { x: 120, y: 240, width: 640, height: 480 });
});

test('P10-08 reports not_executed for zero-RPC JS errors and keeps unknown after any browser RPC', { timeout: 5_000 }, async t => {
  const f = fixture(t, {
    handleRpc({ params }) {
      if (params.type === 'tab_screenshot') return previewResponse;
      return { ok: true };
    },
  });

  // Zero RPCs: ReferenceError before touching browser -> not_executed, no misleading "操作结果未知" hint.
  const zeroRpc = await f.reply(f.call('js', { code: 'browser.tabs.list()' }));
  assert.equal(zeroRpc.type, 'error');
  assert.deepEqual([zeroRpc.stage, zeroRpc.code, zeroRpc.outcome], ['backend_command', 'BACKEND_COMMAND_FAILED', 'not_executed']);
  assert.match(zeroRpc.error, /browser is not defined/);
  const zeroRpcHint = formatErrorWithHint(fromWireError(zeroRpc), 'browser');
  assert.doesNotMatch(zeroRpcHint, /操作结果未知|禁止自动重试/);

  // After at least one browser RPC: error remains fail-closed outcome: unknown.
  const afterRpc = await f.reply(f.call('js', {
    code: `
      const tab = await cua.getTab('test-tab', { emit: false });
      await tab.click([10, 20]);
      throw new Error('post-rpc failure');
    `,
  }));
  assert.equal(afterRpc.type, 'error');
  assert.deepEqual([afterRpc.stage, afterRpc.code, afterRpc.outcome], ['backend_command', 'BACKEND_COMMAND_FAILED', 'unknown']);
  const afterRpcHint = formatErrorWithHint(fromWireError(afterRpc), 'browser');
  assert.match(afterRpcHint, /操作结果未知，禁止自动重试/);
});

// --- P10-09: lossless strict JSON sanitization for codex_browser_setup & onCall -----------------

test('P10-09 codex_browser_setup sanitizes undefined/NaN/Date fields in browsers and open_tabs without IPC_PROTOCOL_ERROR', { timeout: 5_000 }, async t => {
  class NativeBrowserInfo {
    constructor() {
      this.id = '1';
      this.name = 'Edge';
      this.type = 'extension';
      this.family = 'edge';
      this.profileName = undefined;
      this.metadata = {
        extensionInstanceId: 'inst-1',
        codexSessionId: undefined,
        connectedAt: new Date('2026-12-02T08:00:00.000Z'),
        retries: Number.NaN,
      };
    }
  }
  const f = fixture(t, {
    runtimeInfo: { version: undefined, source: undefined, codexAppVersion: undefined },
    browsersList: () => [new NativeBrowserInfo()],
    openTabs: [
      {
        id: 'tab-42',
        providerTabId: Number.NaN,
        title: 'Example Tab',
        url: 'https://example.test/page',
        lastOpened: new Date('2026-12-02T09:15:00.000Z'),
        tabGroup: { id: Number.NaN, title: undefined, color: 'blue', invalidDate: new Date('not-a-date') },
      },
    ],
  });

  const reply = await f.reply(f.call('setup', { browser_id: 'edge' }));
  assert.equal(reply.type, 'result', `expected result frame, got error: ${reply.error}`);
  assert.doesNotThrow(() => validateWorkerMessage(reply, 'browser'));

  const { value } = reply;
  assert.equal(value.initialized, true);
  assert.equal(value.runtime_version, null);
  assert.equal(value.runtime_source, null);
  assert.equal(typeof value.codex_app_version, 'string');
  assert.equal(typeof value.quick_start, 'string');
  assert.match(value.quick_start, /cua\.getTab/);
  assert.equal(value.browsers.length, 1);

  const [edge] = value.browsers;
  assert.equal(Object.getPrototypeOf(edge), Object.prototype);
  assert.equal(Object.hasOwn(edge, 'profileName'), false);
  assert.equal(Object.hasOwn(edge.metadata, 'codexSessionId'), false);
  assert.deepEqual(edge.metadata, {
    extensionInstanceId: 'inst-1',
    connectedAt: '2026-12-02T08:00:00.000Z',
    retries: null,
  });

  const openTab = edge.open_tabs.find(item => item.id === 'tab-42');
  assert.ok(openTab, 'expected user open tab to be preserved');
  assert.equal(openTab.providerTabId, null);
  assert.equal(openTab.lastOpened, '2026-12-02T09:15:00.000Z');
  assert.equal(Object.hasOwn(openTab.tabGroup, 'title'), false);
  assert.deepEqual(openTab.tabGroup, { id: null, color: 'blue', invalidDate: null });
});

test('P10-09 toStrictJson preserves >100 KB documentation and base64 verbatim while normalizing non-JSON types', () => {
  const longDoc = 'D'.repeat(120_000);
  const longBase64 = `data:image/png;base64,${'A'.repeat(120_000)}`;
  const rawBase64 = 'B'.repeat(110_000);
  const shared = { ok: true };
  const sparse = [];
  sparse[0] = 1;
  sparse[2] = undefined;
  sparse[3] = Number.POSITIVE_INFINITY;
  sparse[4] = Number.NaN;

  class Custom {
    constructor() {
      this.keep = 'yes';
      this.drop = undefined;
      this.fn = () => 'ignore';
    }
  }

  const input = {
    documentation: longDoc,
    dataUrl: longBase64,
    base64: rawBase64,
    dropped: undefined,
    finite: 42,
    nan: Number.NaN,
    inf: Number.NEGATIVE_INFINITY,
    big: 9007199254740993n,
    date: new Date('2026-12-02T10:00:00.000Z'),
    badDate: new Date('invalid'),
    url: new URL('https://example.test/docs?a=1'),
    bytes: new Uint8Array([1, 2, 3, 4]),
    sparse,
    custom: new Custom(),
    dagA: shared,
    dagB: shared,
  };
  input.self = input;

  const out = toStrictJson(input);
  assert.equal(out.documentation, longDoc);
  assert.equal(out.documentation.length, 120_000);
  assert.equal(out.dataUrl, longBase64);
  assert.equal(out.base64, rawBase64);
  assert.equal(Object.hasOwn(out, 'dropped'), false);
  assert.equal(out.finite, 42);
  assert.equal(out.nan, null);
  assert.equal(out.inf, null);
  assert.equal(out.big, '9007199254740993n');
  assert.equal(out.date, '2026-12-02T10:00:00.000Z');
  assert.equal(out.badDate, null);
  assert.equal(out.url, 'https://example.test/docs?a=1');
  assert.equal(out.bytes, '[Binary 4 bytes]');
  assert.deepEqual(out.sparse, [1, null, null, null, null]);
  assert.equal(Object.getPrototypeOf(out.custom), Object.prototype);
  assert.deepEqual(out.custom, { keep: 'yes' });
  assert.deepEqual(out.dagA, { ok: true });
  assert.deepEqual(out.dagB, { ok: true });
  assert.equal(out.self, '[Circular]');
  assert.doesNotThrow(() => validateWorkerMessage({
    v: 1, type: 'result', id: 'ipc-strict', sessionId, callId: 'call-strict', value: out,
  }, 'browser'));
});
