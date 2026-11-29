import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { buildBrowserWireConfig, buildComputerWireConfig, resolveConfig } from '../src/config.mjs';
import { authorizeToolCall } from '../src/shared/approval.mjs';
import { describeNativeError, formatModelHint, isNativeStop, toWireError, UnifiedError } from '../src/shared/errors.mjs';
import { normalizeRequestMeta } from '../src/shared/ids.mjs';
import { createWorkerProtocol, sanitizeWorkerEnv, validateHostMessage, validateWorkerMessage, WorkerChannel } from '../src/shared/ipc.mjs';
import { PerSessionPool, SingleOwnerPool } from '../src/shared/pools.mjs';

const workerPath = resolve('test/fixtures/ipc-worker-fixture.mjs');
const flush = () => new Promise(resolve => setImmediate(resolve));
const baseConfig = resolveConfig();
const browserWire = buildBrowserWireConfig(baseConfig);
const computerWire = buildComputerWireConfig(baseConfig);
const access = id => ({ BROWSER_USE_ACCESS_EXECUTOR_ID: id, BROWSER_USE_ACCESS_PIPE_PATH: `pipe-${id}`, BROWSER_USE_ACCESS_VERIFYING_IDENTITY: `key-${id}` });
const options = (callId, extra = {}) => ({ turnId: 'turn-1', callId, ...extra });
const msg = (type, body = {}) => ({ v: 1, type, ...body });
const identity = ({ id, sessionId, callId }) => ({ id, sessionId, callId });
const callEnvelope = (surface, extra = {}) => msg('call', {
  id: 'ipc-1', sessionId: 'session', turnId: 'turn-1', callId: 'tool-call', args: {},
  config: surface === 'browser' ? browserWire : computerWire,
  action: surface === 'browser' ? 'js' : 'click',
  ...(surface === 'browser' ? { accessEnv: access('id') } : {}), ...extra,
});
const denied = code => error => error instanceof UnifiedError && error.code === code;

function fakeClock() {
  let time = 0;
  let id = 0;
  const tasks = new Map();
  const timers = {
    setTimeout(fn, delay) { tasks.set(++id, { fn, at: time + delay }); return id; },
    clearTimeout(timer) { tasks.delete(timer); },
  };
  return {
    now: () => time, timers,
    async advance(delta) {
      const target = time + delta;
      for (;;) {
        const next = [...tasks.entries()].filter(([, task]) => task.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        const [key, task] = next;
        time = task.at;
        tasks.delete(key);
        task.fn();
        await flush();
      }
      time = target;
      await flush();
    },
  };
}

class Child extends EventEmitter {
  constructor(pid, autoStop) {
    super();
    Object.assign(this, { pid, autoStop, connected: true, sent: [], callbacks: [], stderr: new PassThrough() });
  }
  send(message, done) {
    this.sent.push(message);
    this.callbacks.push(done);
    if (this.failSend?.(message)) queueMicrotask(() => done(new Error('send failed')));
    if (message.type === 'shutdown' && this.autoStop) queueMicrotask(() => this.exit(0));
    return this.backpressure ? false : true;
  }
  deliver(type, data = {}, original = this.sent.findLast(message => message.type === 'call' || message.type === 'turn-ended')) {
    const ids = original.type === 'turn-ended' ? { id: original.id, sessionId: original.sessionId, turnId: original.turnId } : identity(original);
    this.emit('message', msg(type, { ...ids, ...data }));
  }
  exit(code, signal = null) {
    this.connected = false;
    this.stderr.end();
    this.emit('exit', code, signal);
  }
  disconnect() {
    this.connected = false;
    this.emit('disconnect');
  }
  get calls() { return this.sent.filter(message => message.type === 'call'); }
}

function rig({ clock = fakeClock(), autoStop = true, kill, brokerStart, brokerClose } = {}) {
  const children = [];
  const forkCalls = [];
  const brokers = [];
  const forced = [];
  const logs = [];
  const channelOptions = {
    workerPath, now: clock.now, timers: clock.timers,
    logger: { warn: line => logs.push(line) },
    forkImpl(...args) {
      forkCalls.push(args);
      const child = new Child(100 + children.length, autoStop);
      children.push(child);
      return child;
    },
    async killTreeImpl(pid) {
      forced.push(pid);
      const child = children.find(candidate => candidate.pid === pid);
      if (kill) return kill(child, forced.length);
      child.exit(null, 'SIGTERM');
      return true;
    },
  };
  const createBroker = id => {
    const broker = {
      started: false, closed: false, grants: [], history: [],
      async start() { await brokerStart?.(id); if (!this.closed) this.started = true; },
      getEnv() { return access(id); },
      grantTurn(value) {
        this.grants.push(value);
        this.history.push('grant');
        return () => this.revokeTurn(value.sessionId, value.turnId);
      },
      revokeTurn(sessionId, turnId) { this.grants = this.grants.filter(value => value.sessionId !== sessionId || value.turnId !== turnId); },
      revokeAll() { this.history.push('revoke'); this.grants = []; },
      async close() { this.history.push('close'); await brokerClose?.(id); this.closed = true; },
    };
    brokers.push(broker);
    return broker;
  };
  return { clock, children, forkCalls, brokers, forced, logs, channelOptions, createBroker,
    channel: (surface, overrides) => new WorkerChannel({ ...channelOptions, surface, ...overrides }),
    browser: overrides => new PerSessionPool({ ...channelOptions, createBroker, ...overrides }),
    computer: overrides => new SingleOwnerPool({ ...channelOptions, ...overrides }),
  };
}

function run(channel, surface = 'browser', { config, signal, ...hooks } = {}) {
  return channel.call(surface === 'browser' ? 'js' : 'click', {}, {
    sessionId: 'session', turnId: 'turn', callId: 'tool-call', config: config ?? (surface === 'browser' ? browserWire : computerWire),
    ...(surface === 'browser' ? { accessEnv: access('test') } : {}), signal, ...hooks,
  });
}

test('IPC §9.1 fork arguments and case-insensitive environment isolation', async () => {
  const h = rig();
  const env = { CodEX_Cli_Path: 'hidden-cli', codex_HOME: 'hidden-home', browser_use_pipe: 'pipe', Browser_Use_OTP: 'secret',
    Node_Repl_Trusted_Services: 'browser', CuA_REPL_ENABLED_SURFACES: 'computer', electron_run_as_node: '0', Path: 'safe' };
  const original = { ...env };
  const host = { ...process.env };
  for (const surface of ['browser', 'computer']) {
    const channel = h.channel(surface, { baseEnv: env });
    channel.start();
    assert.equal(channel.state, 'idle');
    await channel.stop();
  }
  assert.deepEqual(env, original);
  assert.deepEqual({ ...process.env }, host);
  assert.deepEqual(sanitizeWorkerEnv(env), { Path: 'safe', ELECTRON_RUN_AS_NODE: '1' });
  for (const [path, args, opts] of h.forkCalls) assert.deepEqual([path, args, opts], [workerPath, [], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true, execArgv: [], serialization: 'json', env: { Path: 'safe', ELECTRON_RUN_AS_NODE: '1' },
  }]);
});

test('IPC §9.2 browser slots reserve starting and stopping workers, enforce eight, and isolate FIFO lanes', async () => {
  const blockedStart = Promise.withResolvers();
  const blockedClose = Promise.withResolvers();
  const h = rig({ brokerStart: id => id === 's0' && blockedStart.promise, brokerClose: id => id === 's1' && blockedClose.promise });
  const pool = h.browser();
  const active = Array.from({ length: 8 }, (_, index) => pool.call(`s${index}`, 'js', {}, options(`first-${index}`, { grantAccess: true })));
  const queued = pool.call('s1', 'setup', {}, options('queued'));
  await flush();
  assert.equal(pool.getSessionStatus('s0').state, 'starting');
  assert.equal(h.children.length, 7);
  assert.equal(h.children[0].calls.length, 1);
  assert.equal(h.children[1].calls.length, 1);
  await assert.rejects(pool.call('s8', 'js', {}, options('over-limit')), denied('IPC_POOL_LIMIT'));
  for (const [index, child] of h.children.entries()) child.deliver('result', { value: child.calls[0].sessionId });
  await flush();
  assert.equal(h.children[0].calls[1].callId, 'queued');
  h.children[0].deliver('result', { value: 'queued' });
  assert.equal(await queued, 'queued');
  blockedStart.resolve();
  await flush();
  h.children[7].deliver('result', { value: 's0' });
  assert.deepEqual(await Promise.all(active), Array.from({ length: 8 }, (_, index) => `s${index}`));
  assert.equal(new Set(h.brokers.map(broker => broker.getEnv().BROWSER_USE_ACCESS_PIPE_PATH)).size, 8);
  const stopping = pool.stopSession('s1');
  await flush();
  assert.equal(pool.getSessionStatus('s1').state, 'stopping');
  await assert.rejects(pool.call('s8', 'js', {}, options('still-full')), denied('IPC_POOL_LIMIT'));
  blockedClose.resolve();
  assert.equal(await stopping, true);
  const admitted = pool.call('s8', 'js', {}, options('admitted'));
  await flush();
  h.children.at(-1).deliver('result', { value: 'new' });
  assert.equal(await admitted, 'new');
  await pool.dispose();
  assert.equal(pool.getSessionStatus('s8').activeSessions, 0);
});

test('IPC §9.3 single owner FIFO, switching only after exit, observations, explicit and concurrent stop, and disposal', async () => {
  const h = rig({ autoStop: false });
  const pool = h.computer();
  assert.equal(pool.getStatus().owner, null);
  const first = pool.call('alice', 'get_window_state', {}, options('observe'));
  const second = pool.call('alice', 'click', { observation_id: 'test' }, options('use'));
  const other = pool.call('bob', 'click', { observation_id: 'test' }, options('other'));
  await flush();
  assert.equal(h.children.length, 1);
  const [old] = h.children;
  assert.deepEqual(old.calls.map(call => call.callId), ['observe']);
  old.deliver('result', { value: { observation_id: 'test' } });
  assert.deepEqual(await first, { observation_id: 'test' });
  await flush();
  assert.deepEqual(old.calls.map(call => call.callId), ['observe', 'use']);
  old.deliver('result', { value: 'done' });
  assert.equal(await second, 'done');
  await flush();
  assert.equal(old.sent.at(-1).type, 'shutdown');
  assert.equal(h.children.length, 1);
  old.emit('error', new Error('alone does not prove exit'));
  await flush();
  assert.equal(h.children.length, 1);
  old.exit(0);
  await flush();
  const fresh = h.children[1];
  assert.equal(fresh.calls[0].sessionId, 'bob');
  const invalid = new UnifiedError('observation belonged to old process', { code: 'INVALID_ARGUMENT' });
  const otherRejects = assert.rejects(other, denied('INVALID_ARGUMENT'));
  fresh.deliver('error', toWireError(invalid));
  await otherRejects;
  const active = pool.call('bob', 'click', {}, options('active'));
  const rejected = assert.rejects(active, denied('WORKER_STOPPED'));
  await flush();
  const stopping = [pool.stopSession('bob'), pool.stopSession('bob')];
  assert.equal(fresh.sent.filter(message => message.type === 'shutdown').length, 1);
  fresh.exit(0);
  assert.deepEqual(await Promise.all(stopping), [true, true]);
  await rejected;
  const pending = pool.call('alice', 'click', {}, options('during-dispose'));
  const queued = pool.call('bob', 'status', {}, options('queued-dispose'));
  const stoppingPending = assert.rejects(pending, denied('WORKER_STOPPED'));
  const stoppingQueued = assert.rejects(queued, denied('WORKER_STOPPED'));
  await flush();
  const disposed = pool.dispose();
  h.children.at(-1).exit(0);
  await Promise.all([disposed, stoppingPending, stoppingQueued]);
  await assert.rejects(pool.call('alice', 'status', {}, options('after-dispose')), denied('WORKER_STOPPED'));
  assert.equal(h.children.length, 3);
});

test('IPC §9.4 validates every envelope, terminal values, version, direction and identity', async () => {
  const common = { id: 'ipc-1', sessionId: 'session', callId: 'tool', turnId: 'turn' };
  for (const surface of ['browser', 'computer']) {
    assert.equal(validateHostMessage(callEnvelope(surface), surface).type, 'call');
    assert.equal(validateHostMessage(msg('shutdown'), surface).type, 'shutdown');
    assert.equal(validateHostMessage(msg('turn-ended', common), surface).type, 'turn-ended');
    for (const value of [null, { error: 'business' }]) assert.deepEqual(validateWorkerMessage(msg('result', { ...common, value }), surface).value, value);
    assert.equal(validateWorkerMessage(msg('error', { ...common, ...toWireError(new UnifiedError('bad')) }), surface).type, 'error');
    assert.equal(validateWorkerMessage(msg('turn-ended-result', { ...common, result: { ran: 1, errors: [] } }), surface).type, 'turn-ended-result');
    assert.equal(validateWorkerMessage(msg('feed', { ...common, event: {} }), surface).type, 'feed');
  }
  assert.equal(validateWorkerMessage(msg('approval', { ...common, approvalId: 'app', request: { app: 'id', displayName: 'App' } }), 'computer').type, 'approval');
  assert.equal(validateWorkerMessage(msg('elicitation', { ...common, elicitationId: 'site', request: { meta: { origin: 'https://example.invalid' } } }), 'browser').type, 'elicitation');
  assert.equal(validateHostMessage(msg('approval-result', { ...common, approvalId: 'app', accepted: true }), 'computer').accepted, true);
  const response = { action: 'accept', meta: { persist: 'session', approvals_reviewer: 'user' } };
  assert.deepEqual(validateHostMessage(msg('elicitation-result', { ...common, elicitationId: 'site', response }), 'browser').response, response);
  for (const invalid of [
    callEnvelope('browser', { accessEnv: { ...access('id'), injected: 'bad' } }), callEnvelope('browser', { accessEnv: { ...access('id'), BROWSER_USE_ACCESS_PIPE_PATH: '' } }),
    callEnvelope('computer', { accessEnv: undefined }), callEnvelope('browser', { args: [] }),
    callEnvelope('browser', { config: { ...browserWire, autoApprove: true } }),
    msg('elicitation-result', { ...common, elicitationId: 'e', response: { action: 'decline', meta: { persist: 'session' } } }),
    msg('elicitation-result', { ...common, elicitationId: 'e', response: { action: 'allow' } }),
    msg('elicitation-result', { ...common, elicitationId: 'e', response: { action: 'cancel', meta: { invented: true } } }),
    msg('result', { ...common, value: 1 }),
  ]) assert.throws(() => validateHostMessage(invalid, invalid.action === 'click' ? 'computer' : 'browser'), denied('IPC_PROTOCOL_ERROR'));
  assert.throws(() => validateWorkerMessage(msg('result', common), 'computer'), denied('IPC_PROTOCOL_ERROR'));
  assert.throws(() => validateWorkerMessage(msg('result', { ...common, value: undefined }), 'computer'), denied('IPC_PROTOCOL_ERROR'));
  assert.throws(() => validateWorkerMessage({ type: 'result' }, 'computer'), denied('IPC_VERSION_MISMATCH'));
  for (const [raw, error] of [[{ sessionId: 'wrong', value: null }, 'IPC_PROTOCOL_ERROR'], [{ v: 2, value: null }, 'IPC_VERSION_MISMATCH']]) {
    const h = rig();
    const channel = h.channel('browser');
    const rejected = assert.rejects(run(channel), denied(error));
    h.children[0].deliver('result', raw);
    await rejected;
    assert.equal(channel.state, 'stopped');
  }
});

test('IPC §9.4 fixture process results and reserved exit codes for worker-side violations', { timeout: 15_000 }, async () => {
  const channel = new WorkerChannel({ surface: 'browser', workerPath });
  const invoke = (args, callId) => channel.call('js', args, { ...options(callId), sessionId: 'fixture', config: browserWire, accessEnv: access('fixture') });
  try {
    assert.equal(await invoke({ terminal: null }, 'null'), null);
    assert.deepEqual(await invoke({ terminal: { error: 'business' } }, 'business'), { error: 'business' });
  } finally { await channel.stop(); }
  for (const [bad, expected] of [[{ v: 2, type: 'shutdown' }, 78], [{ v: 1, type: 'result' }, 76]]) {
    const child = fork(workerPath, [], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'json' });
    try {
      const exited = once(child, 'exit');
      child.send(bad);
      assert.deepEqual(await exited, [expected, null]);
    } finally { if (child.exitCode === null) child.kill(); }
    const h = rig();
    const fakeChannel = h.channel('browser');
    const result = run(fakeChannel);
    const rejected = assert.rejects(result, denied(expected === 78 ? 'IPC_VERSION_MISMATCH' : 'IPC_PROTOCOL_ERROR'));
    h.children[0].exit(expected);
    await rejected;
  }
});

test('IPC §9.5 feed uses original DSH ids, grants use shared normalization, blocked/late feeds are dropped', async () => {
  const h = rig();
  const pool = h.browser();
  const blocked = Promise.withResolvers();
  const seen = [];
  const sessionId = 'session / 你好';
  const turnId = 'turn: 🚀';
  const callId = 'tool / raw';
  const pending = pool.call(sessionId, 'js', {}, options(callId, { turnId, grantAccess: true, onFeed(event, ids) {
    seen.push([event, ids]); return blocked.promise;
  } }));
  await flush();
  const child = h.children[0];
  const safe = normalizeRequestMeta(sessionId, turnId);
  assert.deepEqual(h.brokers[0].grants, [{ sessionId: safe.session_id, turnId: safe.turn_id, ttlMs: 1_800_000 }]);
  assert.notEqual(child.calls[0].id, callId);
  child.deliver('feed', { callId: 'mismatch', event: { frame: 0 } });
  child.deliver('feed', { event: { frame: 1 } });
  child.deliver('feed', { event: { frame: 2 } });
  await flush();
  child.deliver('result', { value: 'unblocked' });
  assert.equal(await pending, 'unblocked');
  child.deliver('feed', { event: { frame: 3 } });
  assert.deepEqual(seen, [[{ frame: 1 }, { sessionId, callId, turnId }]]);
  blocked.resolve();
  await pool.dispose();

  const transport = new Child(1, false);
  transport.backpressure = true;
  let pushFrame;
  const work = Promise.withResolvers();
  const protocol = createWorkerProtocol('browser', { transport, exit: () => {}, onCall: (_message, hooks) => { pushFrame = hooks.feed; return work.promise; } });
  transport.emit('message', callEnvelope('browser'));
  await flush();
  assert.equal(pushFrame({ first: 1 }), true);
  assert.equal(pushFrame({ dropped: 1 }), false);
  transport.callbacks[0]();
  assert.equal(pushFrame({ next: 1 }), true);
  work.resolve(null);
  await flush();
  assert.deepEqual(transport.sent.map(message => message.type), ['feed', 'feed', 'result']);
  await protocol.shutdown();
});

test('IPC §9.6 one or overlapping interactions pause and resume remaining budget, including its minimum', async () => {
  const h = rig();
  const channel = h.channel('computer');
  const answers = [Promise.withResolvers(), Promise.withResolvers()];
  let asked = 0;
  const pending = run(channel, 'computer', { config: { ...computerWire, timeoutMs: 20_000, approvalTimeoutMs: 5000 }, onApproval: () => answers[asked++].promise });
  const rejection = assert.rejects(pending, denied('CALL_TIMEOUT'));
  const child = h.children[0];
  const request = { app: 'app', displayName: 'App' };
  await h.clock.advance(4000);
  child.deliver('approval', { approvalId: 'a', request });
  await h.clock.advance(3000);
  child.deliver('approval', { approvalId: 'b', request });
  child.deliver('approval', { approvalId: 'a', request });
  await flush();
  assert.equal(asked, 2);
  answers[0].resolve(true);
  await h.clock.advance(1000);
  assert.equal(child.sent.at(-1).approvalId, 'a');
  answers[1].resolve(false);
  await flush();
  await h.clock.advance(15_999);
  assert.equal(channel.state, 'busy');
  await h.clock.advance(1);
  await rejection;
  assert.equal(channel.state, 'stopped');

  const next = h.channel('computer');
  const second = run(next, 'computer', { config: { ...computerWire, timeoutMs: 1000 }, onApproval: async () => false });
  const timeout = assert.rejects(second, denied('CALL_TIMEOUT'));
  await h.clock.advance(999);
  h.children[1].deliver('approval', { approvalId: 'floor', request });
  await flush();
  await h.clock.advance(9999);
  assert.equal(next.state, 'busy');
  await h.clock.advance(1);
  await timeout;
});

test('IPC §9.6 queue and pre-dispatch confirmation spend no execution budget', async () => {
  const h = rig();
  const pool = h.computer();
  const asked = Promise.withResolvers();
  const allowed = Promise.withResolvers();
  const exec = { agent: { session: { id: 'session' } }, signal: new AbortController().signal };
  const ctx = { sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) }, get: name => name === 'userQuestions'
    ? { ask: request => { asked.resolve(request); return allowed.promise; } } : { config: { policy: 'never' } } };
  const config = { ...computerWire, timeoutMs: 1000 };
  const invoke = authorizeToolCall(ctx, exec, { surface: 'computer', action: 'status', confirm: true }).then(() => pool.call('session', 'status', {}, options('confirmed', { config })));
  const request = await asked.promise;
  await h.clock.advance(20_000);
  assert.equal(h.children.length, 0);
  const first = pool.call('session', 'status', {}, options('first'));
  await flush();
  allowed.resolve({ answers: [{ id: request.questions[0].id, selected: ['确认执行'] }] });
  await h.clock.advance(20_000);
  assert.equal(h.children[0].calls.length, 1);
  h.children[0].deliver('result', { value: 'first' });
  assert.equal(await first, 'first');
  await flush();
  await h.clock.advance(999);
  h.children[0].deliver('result', { value: 'second' });
  assert.equal(await invoke, 'second');
  await pool.dispose();
});

test('IPC §9.7 B approval, A elicitation, missing UI and unsupported credential/forms fail closed', async () => {
  const h = rig();
  const computer = h.channel('computer');
  const approval = run(computer, 'computer', { onApproval: async () => 'true' });
  const app = h.children[0];
  app.deliver('approval', { approvalId: 'app', request: { app: 'app', displayName: 'App' } });
  await flush();
  assert.equal(app.sent.at(-1).accepted, false);
  app.deliver('result', { value: null });
  await approval;
  await computer.stop();

  const browser = h.channel('browser');
  let opened = 0;
  const running = run(browser, 'browser', { onElicitation: async request => { opened++; return request.meta?.mock ? { action: 'accept', meta: { approvals_reviewer: 'user' } } : { action: 'decline' }; } });
  for (const [index, request] of [
    { meta: { codex_approval_kind: 'browser_auth' } }, { meta: { codex_approval_kind: 'browser_email_otp' } },
    { requestedSchema: { properties: { code: { type: 'string' } } } }, { meta: { mock: true } },
  ].entries()) {
    h.children[1].deliver('elicitation', { elicitationId: `e${index}`, request });
    await flush();
    assert.deepEqual(h.children[1].sent.at(-1).response, index < 3 ? { action: 'cancel', meta: { 'openai/client_unsupported': true } }
      : { action: 'accept', meta: { approvals_reviewer: 'user' } });
  }
  assert.equal(opened, 1);
  h.children[1].deliver('result', { value: true });
  await running;
  const noUi = assert.rejects(run(browser), denied('APPROVAL_UNAVAILABLE'));
  h.children[1].deliver('elicitation', { elicitationId: 'no-ui', request: {} });
  await noUi;
});

test('IPC §9.8 pre-dispatch abort affects only its request, post-dispatch abort closes cards/grants and invalidates queue', async () => {
  const preparing = Promise.withResolvers();
  const h = rig({ brokerStart: id => id === 'preparing' ? preparing.promise : undefined });
  const pool = h.browser();
  const controller = new AbortController();
  const prep = assert.rejects(pool.call('preparing', 'js', {}, options('prep', { signal: controller.signal })), denied('CALL_ABORTED'));
  await flush();
  controller.abort();
  await prep;
  assert.equal(pool.getSessionStatus('preparing').activeSessions, 0);
  preparing.resolve();
  await flush();
  assert.equal(h.children.length, 0);

  const activeController = new AbortController();
  const queuedController = new AbortController();
  const lateAnswer = Promise.withResolvers();
  const asked = Promise.withResolvers();
  const active = assert.rejects(pool.call('x', 'js', {}, options('active', { grantAccess: true, signal: activeController.signal,
    onElicitation: (_request, signal) => { asked.resolve(signal); return lateAnswer.promise; },
  })), denied('CALL_ABORTED'));
  const queued = assert.rejects(pool.call('x', 'js', {}, options('queued', { signal: queuedController.signal })), denied('CALL_ABORTED'));
  const invalidated = assert.rejects(pool.call('x', 'js', {}, options('same-generation')), denied('CALL_ABORTED'));
  await flush();
  queuedController.abort();
  await queued;
  const [child] = h.children;
  assert.equal(child.calls.length, 1);
  child.deliver('elicitation', { elicitationId: 'app', request: {} });
  const signal = await asked.promise;
  activeController.abort();
  assert.equal(signal.aborted, true);
  assert.deepEqual(h.brokers[1].grants, []);
  lateAnswer.resolve({ action: 'accept' });
  await Promise.all([active, invalidated]);
  assert.deepEqual(child.sent.map(message => message.type), ['call', 'shutdown']);
  await pool.dispose();
});

test('IPC §9.8 approval deadline, write failure and disconnect each cause fail-closed shutdown', async () => {
  for (const mode of ['approval', 'send', 'disconnect']) {
    const h = rig();
    const channel = h.channel('browser');
    channel.start();
    const child = h.children[0];
    if (mode === 'send') child.failSend = value => value.type === 'call';
    const late = Promise.withResolvers();
    const expected = { approval: 'APPROVAL_TIMEOUT', send: 'IPC_SEND_FAILED', disconnect: 'IPC_WORKER_EXITED' }[mode];
    const pending = assert.rejects(run(channel, 'browser', { config: { ...browserWire, approvalTimeoutMs: 10 }, onElicitation: () => late.promise }), denied(expected));
    if (mode === 'approval') {
      child.deliver('elicitation', { elicitationId: 'one', request: {} });
      await h.clock.advance(5);
      child.deliver('elicitation', { elicitationId: 'two', request: {} });
      child.deliver('elicitation', { elicitationId: 'one', request: {} });
      await h.clock.advance(5);
      late.resolve({ action: 'accept' });
      assert.equal(child.sent.some(message => message.type === 'elicitation-result'), false);
    }
    if (mode === 'disconnect') { child.disconnect(); await h.clock.advance(0); }
    await pending;
    assert.equal(channel.state, 'stopped');
  }
});

test('IPC §9.9 browser hook barrier revokes grants after cleanup and keeps REPL, computer ends by closing', async () => {
  const h = rig();
  const browser = h.browser();
  const first = browser.call('session', 'js', {}, options('a', { grantAccess: true }));
  await flush();
  const child = h.children[0];
  child.deliver('result', { value: 'a' });
  await first;
  const ended = browser.endTurn('session', 'turn-1');
  assert.equal(browser.endTurn('session', 'turn-1'), ended);
  const next = browser.call('session', 'js', {}, options('b', { turnId: 'turn-2', grantAccess: true }));
  await flush();
  assert.equal(child.calls.length, 1);
  assert.equal(h.brokers[0].grants[0].turnId, 'turn-1');
  child.deliver('turn-ended-result', { result: { ran: 1, errors: ['hook rejected but finished'] } });
  assert.deepEqual(await ended, { ran: 1, errors: ['hook rejected but finished'] });
  await flush();
  assert.equal(h.children.length, 1);
  assert.equal(h.brokers[0].grants.length, 1);
  assert.equal(h.brokers[0].grants[0].turnId, 'turn-2');
  await assert.rejects(browser.call('session', 'js', {}, options('late')), denied('WORKER_STOPPED'));
  assert.deepEqual(await browser.endTurn('session', 'turn-1'), { ran: 0, errors: [] });
  child.deliver('result', { value: 'b' });
  await next;
  await browser.dispose();

  const computer = h.computer();
  assert.deepEqual(await computer.endTurn('none', 'previous'), { ran: 0, errors: [] });
  const computerCall = computer.call('session', 'status', {}, options('read'));
  await flush();
  h.children[1].deliver('result', { value: null });
  await computerCall;
  const computerEnd = computer.endTurn('session', 'turn-1');
  h.children[1].deliver('turn-ended-result', { result: { ran: 0, errors: [] } });
  await computerEnd;
  assert.equal(h.children[1].sent.at(-1).type, 'shutdown');
  assert.equal(computer.getStatus().owner, null);
  await computer.dispose();
});

test('IPC §9.9 turn-end timeout, send failure or active interaction stops only the old channel', async () => {
  for (const mode of ['timeout', 'send', 'in-flight']) {
    const h = rig();
    const pool = h.browser();
    const call = pool.call('s', 'js', {}, options('initial', { grantAccess: true, onElicitation: () => new Promise(() => {}) }));
    await flush();
    const [child] = h.children;
    if (mode === 'in-flight') {
      const stopped = assert.rejects(call, denied('WORKER_STOPPED'));
      child.deliver('elicitation', { elicitationId: 'wait', request: {} });
      await flush();
      await pool.endTurn('s', 'turn-1');
      await stopped;
    } else {
      child.deliver('result', { value: null });
      await call;
      if (mode === 'send') child.failSend = message => message.type === 'turn-ended';
      const ending = assert.rejects(pool.endTurn('s', 'turn-1'), denied(mode === 'send' ? 'IPC_SEND_FAILED' : 'CALL_TIMEOUT'));
      if (mode === 'timeout') await h.clock.advance(5000);
      await ending;
    }
    assert.equal(h.brokers[0].closed, true);
    assert.equal(h.brokers[0].grants.length, 0);
    const next = pool.call('s', 'js', {}, options('next', { turnId: 'turn-2' }));
    await flush();
    assert.equal(h.children.length, 2);
    child.deliver('approval', { approvalId: 'old', request: { app: 'old', displayName: 'Old' } });
    child.deliver('feed', { event: {} });
    child.deliver('result', { value: 'old' });
    child.callbacks[0](new Error('late old child callback'));
    h.children[1].deliver('result', { value: 'next' });
    assert.equal(await next, 'next');
    await pool.dispose();
  }
});

test('IPC §9.10 shutdown tree proof, retry quarantine, and stderr decoding/redaction', async () => {
  const h = rig({ autoStop: false, kill: (child, attempt) => {
    if (attempt === 1) return false;
    child.exit(null, 'SIGTERM');
    return true;
  } });
  const pool = h.computer();
  const pending = pool.call('s', 'click', {}, options('initial'));
  const rejected = assert.rejects(pending, error => error.code === 'IPC_STOP_FAILED' && error.details.native_cleanup_unproven && error.outcome === 'unknown');
  await flush();
  const [child] = h.children;
  const diag = Buffer.from(`old ${'x'.repeat(2100)} 尾🚀 token=VERY_PRIVATE https://example.invalid/private?token=hidden`);
  const split = diag.indexOf(Buffer.from('尾')) + 1;
  child.stderr.write(diag.subarray(0, split));
  child.stderr.write(diag.subarray(split));
  const stopping = assert.rejects(pool.stopSession('s'), denied('IPC_STOP_FAILED'));
  await h.clock.advance(4999);
  assert.deepEqual(h.forced, []);
  await h.clock.advance(1001);
  await Promise.all([stopping, rejected]);
  const { diagnostic, quarantined } = pool.getStatus();
  assert.equal(quarantined, true);
  assert.ok(diagnostic.stderr.length <= 2048);
  assert.match(diagnostic.stderr, /尾🚀/);
  assert.doesNotMatch(diagnostic.stderr, /VERY_PRIVATE|example\.invalid|�/);
  assert.doesNotMatch(formatModelHint(new UnifiedError('stderr VERY_PRIVATE', { code: 'IPC_WORKER_EXITED' }), 'computer'), /PRIVATE/);
  await assert.rejects(pool.call('other', 'status', {}, options('blocked')), denied('IPC_STOP_FAILED'));
  assert.equal(h.children.length, 1);
  assert.equal(await pool.stopSession('s'), true);
  assert.deepEqual(h.forced, [child.pid, child.pid]);
  assert.equal(pool.getStatus().quarantined, false);
  await pool.dispose();
});

test('IPC §9.10 successful tree command alone cannot release absent child exit', async () => {
  const h = rig({ autoStop: false, kill: () => true });
  const channel = h.channel('computer');
  channel.start();
  const pending = assert.rejects(channel.stop(), denied('IPC_STOP_FAILED'));
  await h.clock.advance(6000);
  await pending;
  assert.equal(channel.state, 'stopping');
  h.children[0].exit(null, 'SIGTERM');
  await channel.stop();
  assert.equal(channel.state, 'stopped');
  assert.equal(h.forced.length, 1);
});

test('IPC §9.10 worker handles disconnect, cancels waiting UI and exits exactly once on cleanup timeout', async () => {
  const clock = fakeClock();
  const transport = new Child(1, false);
  const cleanup = Promise.withResolvers();
  const exits = [];
  let fallback;
  const protocol = createWorkerProtocol('computer', { transport, timers: clock.timers, exit: code => exits.push(code),
    async onCall(_message, hooks) { fallback = await hooks.approveApp({ app: 'fixture', displayName: 'Fixture' }); return fallback; },
    onShutdown: () => cleanup.promise,
  });
  transport.emit('message', callEnvelope('computer'));
  await flush();
  transport.disconnect();
  await flush();
  assert.equal(fallback, false);
  await clock.advance(4499);
  assert.deepEqual(exits, []);
  await clock.advance(1);
  assert.equal(await protocol.shutdown(), 1);
  cleanup.resolve();
  await flush();
  assert.deepEqual(exits, [1]);
});

test('IPC §9.10 worker rejects replay, ignores old answers and never reruns a finished turn hook on stop', async () => {
  const transport = new Child(1, false);
  const exits = [];
  let calls = 0;
  let hookRuns = 0;
  let cleanup = 0;
  const protocol = createWorkerProtocol('computer', { transport, exit: code => exits.push(code),
    async onCall(_message, hooks) { calls++; return hooks.approveApp({ app: 'app', displayName: 'App' }); },
    onTurnEnded() { hookRuns++; return { ran: 1, errors: [] }; }, onShutdown() { cleanup++; },
  });
  const call = callEnvelope('computer');
  transport.emit('message', call);
  await flush();
  const approval = transport.sent[0];
  transport.emit('message', msg('approval-result', { ...identity(approval), approvalId: approval.approvalId, accepted: true }));
  await flush();
  transport.emit('message', msg('approval-result', { ...identity(approval), approvalId: approval.approvalId, accepted: false }));
  transport.emit('message', msg('turn-ended', { id: 'unique-turn', turnId: call.turnId, sessionId: call.sessionId }));
  await flush();
  assert.equal(hookRuns, 1);
  transport.emit('message', call);
  assert.equal(await protocol.shutdown(), 76);
  assert.deepEqual([calls, hookRuns, cleanup, ...exits], [1, 1, 1, 76]);
});

test('IPC §9.11 native stop locks only the affected turn, and effect outcome hints prevent replay', async () => {
  const h = rig();
  const pool = h.computer();
  const affected = pool.call('s', 'click', {}, options('a'));
  const queued = assert.rejects(pool.call('s', 'status', {}, options('same-turn')), denied('CODEX_COMPUTER_USE_STOPPED'));
  const rejects = assert.rejects(affected, denied('CODEX_COMPUTER_USE_STOPPED'));
  await flush();
  const error = describeNativeError(new Error('browser URL policy enforcement is not yet supported'));
  assert.ok(isNativeStop(error));
  assert.ok(isNativeStop({ code: 'CODEX_COMPUTER_USE_STOPPED' }));
  assert.match(formatModelHint(error, 'computer'), /URL 策略.*勿在本轮重新观察/);
  h.children[0].deliver('error', toWireError(error));
  await Promise.all([rejects, queued]);
  await assert.rejects(pool.call('s', 'status', {}, options('old-turn')), denied('CODEX_COMPUTER_USE_STOPPED'));
  const newCall = pool.call('s', 'status', {}, options('new-turn', { turnId: 'turn-2' }));
  await flush();
  h.children[0].deliver('error', toWireError(error));
  await pool.endTurn('s', 'turn-1');
  h.children[1].deliver('result', { value: 'fresh' });
  assert.equal(await newCall, 'fresh');
  for (const action of ['click', 'launch_app']) {
    const pending = pool.call('s', action, {}, options(action, { turnId: 'turn-2' }));
    const bad = assert.rejects(pending, error => error.outcome === 'unknown' && /禁止自动重试/.test(formatModelHint(error, 'computer')));
    await flush();
    h.children[1].deliver('error', toWireError(new UnifiedError('uncertain', { code: 'ACTION_OUTCOME_UNKNOWN' })));
    await bad;
  }
  assert.match(formatModelHint(new UnifiedError('attachment', { code: 'ACTION_REFRESH_FAILED' }), 'computer'), /已执行.*禁止重复输入/);
  await pool.dispose();
});

test('IPC §9.12 wire config precedence and fixed changes restart only after shutdown', async () => {
  const h = rig({ autoStop: false });
  const pool = h.browser();
  const effective = resolveConfig({ timeoutMs: 800_000, availableBackends: 'iab', autoApproveApps: true, autoApprove: { apps: false } });
  assert.equal(effective.computer.timeoutMs, 120_000);
  assert.equal(effective.browser.timeoutMs, 300_000);
  assert.equal(effective.autoApprove.apps, false);
  const config = buildBrowserWireConfig(effective, { timeoutMsOverride: 3000 });
  assert.deepEqual(config, { timeoutMs: 3000, approvalTimeoutMs: 120_000, availableBackends: '' });
  const pending = pool.call('s', 'js', {}, options('one', { config }));
  await flush();
  const [child] = h.children;
  assert.deepEqual(child.calls[0].config, config);
  child.deliver('result', { value: null });
  await pending;
  const faster = pool.call('s', 'js', {}, options('fast', { config: { ...config, timeoutMs: 2000 } }));
  await flush();
  assert.equal(h.children.length, 1);
  child.deliver('result', { value: null });
  await faster;
  const restart = pool.call('s', 'js', {}, options('replacement', { config: { ...config, availableBackends: 'chrome' } }));
  await flush();
  assert.equal(h.children.length, 1);
  assert.equal(child.sent.at(-1).type, 'shutdown');
  child.exit(0);
  await flush();
  assert.equal(h.children.length, 2);
  h.children[1].deliver('result', { value: 'updated' });
  assert.equal(await restart, 'updated');
  const disposed = pool.dispose();
  h.children[1].exit(0);
  await disposed;
});
