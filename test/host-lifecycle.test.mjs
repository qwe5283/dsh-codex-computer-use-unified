import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../src/index.mjs';
import { ERROR_CODES, UnifiedError } from '../src/shared/errors.mjs';
import { PerSessionPool, SingleOwnerPool } from '../src/shared/pools.mjs';

const makeExec = (id = 'session-a') => ({
  agent: { session: { id, turn: 1 } }, signal: new AbortController().signal, callId: 'call-1', name: 'codex_computer_read',
});

function fixture({
  computerCall, userQuestions, approveBrowserAccess = async () => ({ allowed: true }),
  computerPool: injectedComputerPool, browserPool: injectedBrowserPool,
} = {}) {
  const tools = new Map();
  const events = new Map();
  const effects = [];
  const computerPool = injectedComputerPool ?? {
    calls: 0, stops: [], releases: [], ended: [], disposed: 0,
    async call(...args) { this.calls += 1; if (computerCall) return computerCall(...args); return { windows: [] }; },
    getStatus: () => ({ running: false, owner: null }),
    async stopSession(id) { this.stops.push(id); return true; },
    async endTurn(id, turn) { this.ended.push([id, turn]); return { ran: 0, errors: [] }; },
    async release(id, turn) { this.releases.push([id, turn]); return true; },
    async dispose() { this.disposed += 1; },
  };
  const browserPool = injectedBrowserPool ?? {
    calls: [], stops: [], ended: [], disposed: 0,
    async call(...args) { this.calls.push(args); return { ok: true, screenshots: [] }; },
    getSessionStatus: id => ({ running: false, sessionId: id }),
    async stopSession(id) { this.stops.push(id); return true; },
    async endTurn(id, turn) { this.ended.push([id, turn]); return { ran: 0, errors: [] }; },
    async dispose() { this.disposed += 1; },
  };
  const approveApp = async () => true;
  approveApp.clear = () => {};
  const ctx = {
    baseDir: 'D:\\cxu-lifecycle-test', tools: { get: name => tools.get(name), register: tool => tools.set(tool.name, tool) },
    on: (event, callback) => events.set(event, callback), effect: callback => effects.push(callback),
    get: name => name === 'userQuestions' ? userQuestions : undefined,
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    attachments: { saveImages: async () => [] },
  };
  const runtime = apply(ctx, { __test: { computerPool, browserPool, approveApp, approveBrowserAccess, handleElicitation: async () => ({ action: 'cancel' }) } });
  return { runtime, tools, events, effects, computerPool, browserPool };
}

const turn = (events, id, type, number) => events.get('session/event')({ id }, { type, data: { turn: number } });

test('native stop locks every computer call including status until the next turn, while stop stays available', async () => {
  const nativeStop = () => { throw new UnifiedError('Computer Use has been stopped for this turn.', { code: ERROR_CODES.CODEX_COMPUTER_USE_STOPPED }); };
  const { tools, events, runtime, computerPool } = fixture({ computerCall: nativeStop });
  turn(events, 'session-a', 'turn/start', 1);
  const read = tools.get('codex_computer_read');
  await assert.rejects(() => read.execute({ action: 'list_windows' }, makeExec()), error => {
    assert.equal(error.code, ERROR_CODES.CODEX_COMPUTER_USE_STOPPED);
    assert.match(error.message, /勿在本轮重新观察/);
    return true;
  });
  assert.equal(computerPool.calls, 1);
  assert(computerPool.stops.includes('session-a'));
  await assert.rejects(() => read.execute({ action: 'status' }, makeExec()), error => error.code === ERROR_CODES.CODEX_COMPUTER_USE_STOPPED);
  await assert.rejects(() => read.execute({ action: 'list_windows' }, makeExec()), error => error.code === ERROR_CODES.CODEX_COMPUTER_USE_STOPPED);
  assert.equal(computerPool.calls, 1);
  assert.equal((await read.execute({ action: 'stop' }, makeExec())).stopped, true);

  turn(events, 'session-a', 'turn/end', 1);
  turn(events, 'session-a', 'turn/start', 2);
  assert.equal(runtime.lifecycle.isComputerStopped('session-a', 'turn-1'), false);
  await assert.rejects(() => read.execute({ action: 'list_windows' }, makeExec()), error => error.code === ERROR_CODES.CODEX_COMPUTER_USE_STOPPED);
  assert.equal(computerPool.calls, 2);
});

test('late native stop from an old turn cannot lock the new turn', () => {
  const { runtime, events } = fixture();
  turn(events, 's', 'turn/start', 1);
  turn(events, 's', 'turn/start', 2);
  assert.equal(runtime.lifecycle.lockComputerTurn('s', 'turn-1'), false);
  assert.equal(runtime.lifecycle.isComputerStopped('s', 'turn-2'), false);
  assert.equal(runtime.lifecycle.lockComputerTurn('s', 'turn-2'), true);
});

test('turn/end cleans both pools and agent idle releases only the current session and turn', async () => {
  const { events, runtime, computerPool, browserPool } = fixture();
  turn(events, 'a', 'turn/start', 3);
  turn(events, 'b', 'turn/start', 4);
  events.get('agent/status')({ agent: { session: { id: 'missing' } }, status: 'idle' });
  events.get('agent/status')({ agent: { session: { id: 'a' } }, status: 'idle' });
  await runtime.lifecycle.flush();
  assert.deepEqual(computerPool.releases, [['a', 'turn-3']]);

  turn(events, 'a', 'turn/start', 5);
  events.get('agent/status')({ agent: { session: { id: 'a' } }, status: 'idle' });
  await runtime.lifecycle.flush();
  assert.deepEqual(computerPool.releases.at(-1), ['a', 'turn-5']);
  assert(!computerPool.releases.some(([id]) => id === 'b'));

  turn(events, 'a', 'turn/end', 5);
  await runtime.lifecycle.flush();
  assert(computerPool.ended.some(entry => entry[0] === 'a' && entry[1] === 'turn-5'));
  assert(browserPool.ended.some(entry => entry[0] === 'a' && entry[1] === 'turn-5'));
  assert(!browserPool.ended.some(entry => entry[0] === 'b'));
});

test('late turn/end cannot release a newer announced turn; fallback turn still uses its tracked id', async () => {
  const { events, runtime, computerPool, browserPool } = fixture();
  turn(events, 'a', 'turn/start', 1);
  turn(events, 'a', 'turn/start', 2);
  turn(events, 'a', 'turn/end', 1);
  await runtime.lifecycle.flush();
  assert.equal(runtime.lifecycle.activeTurns.get('a'), 'turn-2');
  assert(!computerPool.ended.some(entry => entry[0] === 'a' && entry[1] === 'turn-2'));
  assert(browserPool.ended.some(entry => entry[0] === 'a' && entry[1] === 'turn-1'));

  runtime.lifecycle.resolveTurnId('fallback', {});
  turn(events, 'fallback', 'turn/end', 99);
  await runtime.lifecycle.flush();
  assert(browserPool.ended.some(entry => entry[0] === 'fallback' && entry[1] === 'turn-0'));
});

test('browser stop preserves the shared turn, permits same-turn setup, and leaves computer idle release intact', async () => {
  const { runtime, tools, events, computerPool, browserPool } = fixture();
  turn(events, 'a', 'turn/start', 4);
  await runtime.lifecycle.stopBrowserSession('a', 'explicit stop');
  assert.equal(runtime.lifecycle.activeTurns.get('a'), 'turn-4');
  assert.equal(browserPool.ended.length, 0);
  assert.deepEqual(browserPool.stops, ['a']);

  await tools.get('codex_browser_setup').execute({}, makeExec('a'));
  assert.equal(browserPool.calls.length, 1);
  assert.equal(browserPool.calls[0][0], 'a');
  assert.equal(browserPool.calls[0][1], 'setup');
  assert.equal(browserPool.calls[0][3].turnId, 'turn-4');
  events.get('agent/status')({ agent: { session: { id: 'a' } }, status: 'idle' });
  await runtime.lifecycle.flush();
  assert.deepEqual(computerPool.releases, [['a', 'turn-4']]);
});

test('agent and session disposal stop both runtimes without touching other sessions', async () => {
  const { events, runtime, computerPool, browserPool } = fixture();
  events.get('agent/disposed')({ agent: { session: { id: 'agent-gone' } } });
  events.get('session/disposed')({ id: 'session-gone' });
  await runtime.lifecycle.flush();
  assert(computerPool.stops.includes('agent-gone') && computerPool.stops.includes('session-gone'));
  assert(browserPool.stops.includes('agent-gone') && browserPool.stops.includes('session-gone'));
  assert(!computerPool.stops.includes('other'));
});

test('session disposal forgets pool turn records only after both workers stop', async () => {
  const computerPool = new SingleOwnerPool();
  const browserPool = new PerSessionPool();
  const { events, runtime } = fixture({ computerPool, browserPool });
  for (const id of ['closed', 'open']) {
    await computerPool.endTurn(id, 'turn-1');
    await browserPool.endTurn(id, 'turn-1');
    computerPool.nativeLocks.set(id, new Set(['turn-2']));
  }

  const computerStopped = Promise.withResolvers();
  const browserStopped = Promise.withResolvers();
  computerPool.owner = { sessionId: 'closed', channel: { stop: () => computerStopped.promise } };
  browserPool.slots.set('closed', {
    sessionId: 'closed', queue: { invalidate() {} }, channel: { stop: () => browserStopped.promise },
  });
  const records = [computerPool.endedTurns, computerPool.nativeLocks, browserPool.endedTurns];
  computerPool.forgetSession('closed');
  browserPool.forgetSession('closed');
  assert(records.every(record => record.has('closed')));

  events.get('session/disposed')({ id: 'closed' });
  browserStopped.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(browserPool.slots.has('closed'), false);
  assert(records.every(record => record.has('closed')));

  computerStopped.resolve();
  await runtime.lifecycle.flush();
  assert.equal(computerPool.owner, null);
  for (const record of records) assert.deepEqual([...record.keys()], ['open']);
});

test('session disposal cancels Browser Access even when its approver resolves late', async () => {
  const approvalStarted = Promise.withResolvers();
  const approval = Promise.withResolvers();
  const { events, tools, browserPool, runtime } = fixture({
    approveBrowserAccess: ({ signal }) => {
      approvalStarted.resolve(signal);
      return approval.promise;
    },
  });
  const exec = makeExec();
  const id = exec.agent.session.id;
  const sessionSignal = runtime.lifecycle.getSessionSignal(id);
  const otherSignal = runtime.lifecycle.getSessionSignal('other');
  const pending = tools.get('codex_browser_setup').execute({}, exec);
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  const approvalSignal = await approvalStarted.promise;
  assert.equal(approvalSignal.aborted, false);

  events.get('session/disposed')({ id });
  assert.equal(approvalSignal.aborted, true);
  assert.equal(sessionSignal.aborted, true);
  assert.equal(otherSignal.aborted, false);
  assert.equal(exec.signal.aborted, false);
  await runtime.lifecycle.flush();
  approval.resolve({ allowed: true });
  await rejected;
  assert.equal(browserPool.calls.length, 0);
  assert.notEqual(runtime.lifecycle.getSessionSignal(id), sessionSignal);
});

test('agent disposal cancels a pending computer confirmation before pool dispatch', async () => {
  const questionAsked = Promise.withResolvers();
  const response = Promise.withResolvers();
  const { events, tools, computerPool, runtime } = fixture({
    userQuestions: { ask(request) { questionAsked.resolve(request); return response.promise; } },
  });
  const exec = makeExec();
  const pending = tools.get('codex_computer_action').execute({ action: 'press_key', confirm: true }, exec);
  const rejected = assert.rejects(pending, { code: ERROR_CODES.CALL_ABORTED });
  const { signal, questions: [question] } = await questionAsked.promise;
  assert.equal(signal.aborted, false);

  events.get('agent/disposed')({ agent: exec.agent });
  assert.equal(signal.aborted, true);
  response.resolve({ answers: [{ id: question.id, selected: [question.intent.approve] }] });
  await rejected;
  await runtime.lifecycle.flush();
  assert.equal(computerPool.calls, 0);
});

test('a late native stop cannot recreate a disposed session turn lock', async () => {
  const started = Promise.withResolvers();
  const worker = Promise.withResolvers();
  const { events, tools, computerPool, runtime } = fixture({
    computerCall: (_sessionId, _action, _args, { signal }) => {
      started.resolve(signal);
      return worker.promise;
    },
  });
  const exec = makeExec();
  const id = exec.agent.session.id;
  const pending = tools.get('codex_computer_read').execute({ action: 'list_windows' }, exec);
  const rejected = assert.rejects(pending, { code: ERROR_CODES.CODEX_COMPUTER_USE_STOPPED });
  const workerSignal = await started.promise;

  events.get('session/disposed')({ id });
  assert.equal(workerSignal.aborted, true);
  await runtime.lifecycle.flush();
  worker.reject(new UnifiedError('Computer Use has been stopped for this turn.', { code: ERROR_CODES.CODEX_COMPUTER_USE_STOPPED }));
  await rejected;
  assert.equal(runtime.lifecycle.isComputerStopped(id, 'turn-1'), false);
  assert.deepEqual(computerPool.stops, [id]);
});

test('browser stop and session disposal prune live channels; plugin unload releases the rest', async () => {
  const { runtime: { liveFeed, lifecycle }, events, effects } = fixture();
  for (const sessionId of ['stopped', 'disposed', 'other']) liveFeed.beginCall(sessionId, 'call');
  liveFeed.beginCall('disposed', 'retained');
  liveFeed.endCall('disposed', 'retained');
  const waiting = sessionId => liveFeed.poll({ sessionId, callId: 'call' });
  const [stopped, disposed, other] = [waiting('stopped'), waiting('disposed'), waiting('other')];
  assert.equal(liveFeed.getStats().activeWaiters, 3);
  await lifecycle.stopBrowserSession('stopped');
  assert.equal((await stopped).state, 'done');
  assert.equal((await waiting('stopped')).state, 'absent');
  events.get('session/disposed')({ id: 'disposed' });
  assert.equal((await disposed).state, 'done');
  assert.equal((await liveFeed.poll({ sessionId: 'disposed', callId: 'retained' })).state, 'absent');
  assert.equal(liveFeed.getStats().activeWaiters, 1);
  await lifecycle.flush();
  await effects[0]()();
  assert.equal((await other).state, 'done');
  assert.equal(liveFeed.getStats().activeWaiters, 0);
  assert.equal(liveFeed.getStats().activeCalls, 0);
  assert.equal(liveFeed.getStats().retainedCalls, 0);
});

test('session disposal clears shared permissions and plugin unload drains remaining grants', async () => {
  const { events, effects, runtime } = fixture();
  const { permissionStore } = runtime;
  const app = { id: 'notes.exe', name: 'Notes' };
  const site = { origin: 'https://example.test', label: 'Example' };
  await permissionStore.grantAppSession('closed', app);
  await permissionStore.grantSiteSession('closed', site);
  await permissionStore.grantBrowserAccessSession('closed');
  await permissionStore.grantAppSession('open', app);
  events.get('session/disposed')({ id: 'closed' });
  await runtime.lifecycle.flush();
  assert.equal(await permissionStore.checkApp('closed', app.id), null);
  assert.equal(await permissionStore.checkSite('closed', site.origin), null);
  assert.equal(await permissionStore.checkBrowserAccess('closed'), null);
  assert.equal(await permissionStore.checkApp('open', app.id), 'session');
  await effects[0]()();
  assert.equal(await permissionStore.checkApp('open', app.id), null);
});

test('ctx.effect aborts execution and disposes both pools exactly once', async () => {
  const { effects, runtime, computerPool, browserPool } = fixture();
  const signals = ['a', 'b'].map(id => runtime.lifecycle.getSessionSignal(id));
  assert.equal(effects.length, 1);
  await effects[0]()();
  await effects[0]()();
  assert.equal(runtime.lifecycle.disposal.signal.aborted, true);
  assert(signals.every(signal => signal.aborted));
  assert.equal(runtime.lifecycle.getSessionSignal('a'), runtime.lifecycle.disposal.signal);
  assert.equal(computerPool.disposed, 1);
  assert.equal(browserPool.disposed, 1);
});

test('browser stop rejects cancelled calls and calls after unload', async t => {
  const { tools, events, effects, browserPool, runtime, computerPool } = fixture();
  const stop = tools.get('codex_browser_stop');
  const exec = makeExec();
  const id = exec.agent.session.id;
  await assert.rejects(stop.execute({}, { ...exec, signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.deepEqual(browserPool.stops, []);

  const sessionSignal = runtime.lifecycle.getSessionSignal(id);
  const getSessionSignal = t.mock.method(runtime.lifecycle, 'getSessionSignal');
  events.get('session/disposed')({ id });
  await runtime.lifecycle.flush();
  assert.equal(sessionSignal.aborted, true);
  assert.equal((await stop.execute({}, exec)).stopped, true);
  const read = tools.get('codex_computer_read');
  assert.equal((await read.execute({ action: 'stop' }, exec)).stopped, true);
  assert.equal(getSessionSignal.mock.callCount(), 0);

  await effects[0]()();
  await assert.rejects(stop.execute({}, exec), { name: 'AbortError' });
  assert.deepEqual(browserPool.stops, [id, id]);
  assert.deepEqual(computerPool.stops, [id, id]);
});
