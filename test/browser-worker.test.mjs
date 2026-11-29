import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { startBrowserWorker } from '../src/browser/worker.mjs';
import { normalizeRequestMeta } from '../src/shared/ids.mjs';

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

function fixture(t, { onSetup, holdFeed = false, workerOptions } = {}) {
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
  const tab = { id: 'test-tab', title: 'Fixture', url: 'https://example.test/' };
  const browser = { tabs: { list: async () => [tab], get: async () => tab }, documentation: async () => 'Browser docs' };
  const calls = [];
  const agent = {
    tab,
    browsers: { list: async () => [{ id: 'test-browser', family: 'fixture' }], get: async () => browser },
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
    discover: async () => ({ version: 'test-version', source: 'test-double', codexAppVersion: 'test-app' }),
    load: async () => ({
      browserService: { handleRpc() {} },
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
    v: 1, type: 'feed', id: request.id, sessionId, callId: request.callId, event: handoffFeed,
  }]);
  assert.equal(f.feedCallbacks.length, 1);
  f.feedCallbacks[0]();
  const next = (await f.reply(f.call('js', { code: '1' }))).value;
  assert.equal(next.handoff, undefined);
  assert.equal(next.deliverables, undefined);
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

test('browser worker correlates elicitations and cancels in-flight interaction on shutdown', { timeout: 5_000 }, async t => {
  const f = fixture(t);
  const localCancel = await f.reply(f.call('js', { code: `await agent.elicit({
    meta: { codex_approval_kind: 'browser_email_otp', otp_handle: 'hidden' },
  })` }));
  assert.deepEqual(localCancel.value.result, { action: 'cancel', meta: { 'openai/client_unsupported': true } });
  assert.equal(f.messages.some(message => message.id === localCancel.id && message.type === 'elicitation'), false);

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
  assert.deepEqual([failed.stage, failed.code, failed.outcome], ['backend_command', 'BACKEND_COMMAND_FAILED', 'unknown']);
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
