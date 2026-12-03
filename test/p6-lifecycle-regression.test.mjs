import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { verify } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { BrowserAccessBroker } from '../src/browser/access-broker.mjs';
import { isForbiddenCodexHome } from '../src/computer/overlay-config.mjs';
import { buildComputerWireConfig } from '../src/config.mjs';
import { createLiveFeedHub } from '../src/host/livefeed.mjs';
import { apply } from '../src/index.mjs';
import { discoverBrowserDesktop, discoverCodexCli, discoverSky } from '../src/shared/discovery.mjs';
import { normalizeRequestMeta } from '../src/shared/ids.mjs';
import { PerSessionPool, SingleOwnerPool } from '../src/shared/pools.mjs';
import { requestAccess } from './fixtures/p6-lifecycle-browser-worker.mjs';

const A = 'session-A';
const B = 'session-B';
const app = { id: 'permission-fixture.exe', name: 'Fixture App' };
const site = { origin: 'https://fixture.invalid', label: 'Fixture Site' };
const windows = process.platform === 'win32';
const execFileAsync = promisify(execFile);
const quiet = { info() {}, warn() {}, error() {} };
const timeout = 40_000;

const workerPath = (surface, native) => fileURLToPath(new URL(native
  ? `../src/${surface}/worker.mjs` : `./fixtures/p6-lifecycle-${surface}-worker.mjs`, import.meta.url));

function dead(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0, `Invalid child PID ${pid}`);
  try { process.kill(pid, 0); return false; }
  catch (error) { if (error.code === 'ESRCH') return true; throw error; }
}

const assertDead = pid => assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, `PID ${pid} must have exited`);

async function until(check, label, ms = 3500) {
  const end = performance.now() + ms;
  do {
    const value = await check();
    if (value) return value;
    await delay(15);
  } while (performance.now() < end);
  assert.fail(`Timed out waiting for ${label}`);
}

async function absentFile(path) {
  await assert.rejects(stat(path), { code: 'ENOENT' });
}

async function withSocket(pipePath, action) {
  const socket = net.createConnection(pipePath);
  // Wait on close without events.once() rejecting on the expected connection error.
  const closed = new Promise(resolve => socket.once('close', resolve));
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(2000) });
    return await action(socket);
  } finally {
    socket.destroy();
    await closed;
  }
}

async function assertPipeClosed(broker) {
  await assert.rejects(withSocket(broker.pipePath, () => {}), error =>
    ['ENOENT', 'ECONNREFUSED'].includes(error.code), `Browser Access pipe is still reachable: ${broker.pipePath}`);
  assert.equal(broker.sockets.size, 0);
  assert.equal(broker.grants.size, 0);
}

async function assertPipeApproved(broker, sessionId, turn = 1) {
  const response = await withSocket(broker.pipePath, socket => requestAccess(socket, broker.executorId, sessionId, `turn-${turn}`));
  assert.equal(response.id, 1);
  const { payload, signature } = response.result ?? {};
  assert.ok(payload && signature, response.error?.message);
  assert.ok(verify(null, Buffer.from(payload), broker.publicKey, Buffer.from(signature, 'base64')));
  const ids = normalizeRequestMeta(sessionId, `turn-${turn}`);
  assert.deepEqual(JSON.parse(payload).request.sessionId, ids.session_id);
  assert.deepEqual(JSON.parse(payload).request.turnId, ids.turn_id);
}

async function journal(root, pid) {
  const text = await readFile(join(root, `${pid}.jsonl`), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  // The last write may still be in flight when reading during a call.
  return text.split('\n').slice(0, -1).map(line => JSON.parse(line));
}

async function killFixture(pid) {
  if (dead(pid)) return;
  if (windows) {
    const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    await execFileAsync(taskkill, ['/T', '/F', '/PID', String(pid)], { windowsHide: true, timeout: 3000 }).catch(error => {
      if (!dead(pid)) throw error;
    });
  } else {
    process.kill(pid, 'SIGKILL');
  }
  await until(() => dead(pid), `emergency shutdown of PID ${pid}`);
}

async function snapshotWindowsProcesses() {
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await execFileAsync(executable, ['-NoProfile', '-NonInteractive', '-Command',
    'Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId,CreationDate | Select-Object Name,ProcessId,ParentProcessId,@{n="Started";e={if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString("o") } else { "" }}} | ConvertTo-Json -Compress',
  ], { windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 });
  return JSON.parse(stdout).map(process => ({
    pid: process.ProcessId, parent: process.ParentProcessId, name: process.Name, started: process.Started,
  }));
}

async function tracedGitStarts(path) {
  const trace = await readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const starts = new Map();
  for (const line of trace.split('\n').slice(0, -1)) {
    const { sid, event, time } = JSON.parse(line);
    const pid = sid?.match(/-P([\da-f]{8})$/i)?.[1];
    if (event === 'start' && pid) starts.set(Number.parseInt(pid, 16), Date.parse(time));
  }
  return starts;
}

function nativeDescendantTracker(workerPids, gitTracePath) {
  const seen = new Map();
  return async () => {
    const [processes, gitStarts] = await Promise.all([snapshotWindowsProcesses(), tracedGitStarts(gitTracePath)]);
    const current = new Map(processes.map(process => [process.pid, process]));
    // A vendor CLI can exit before its Git children appear in the parent snapshot.
    for (const process of processes) {
      const start = gitStarts.get(process.pid);
      if (process.name === 'git.exe' && Math.abs(start - Date.parse(process.started)) < 2000) seen.set(process.pid, process);
    }
    const matches = process => {
      const existing = seen.get(process.pid);
      return existing && existing.started === process.started && existing.name === process.name;
    };
    const ancestors = new Set([...workerPids(), ...[...seen.keys()].filter(pid => !current.has(pid) || matches(current.get(pid)))]);
    for (let size = -1; size !== ancestors.size;) {
      size = ancestors.size;
      for (const process of processes) {
        if (ancestors.has(process.parent) && !ancestors.has(process.pid)) {
          const parent = current.get(process.parent) ?? seen.get(process.parent);
          if (parent && process.started < parent.started) continue;
          ancestors.add(process.pid);
          seen.set(process.pid, process);
        }
      }
    }
    return processes.filter(matches);
  };
}

async function withPlugin(action, {
  native = false, computerMode, browserMode, approvalMs = 5000, executionMs = 10_000,
  autoApproveBrowser = true, config = {}, warmIdleMs,
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'cxu-p6-'));
  const pluginDataDir = join(root, 'plugin-data');
  const children = [];
  const brokers = [];
  const requested = [];
  const forkChecks = [];
  const gitTracePath = join(root, 'native-git-trace.jsonl');
  const nativeDescendants = native ? nativeDescendantTracker(() => children.map(({ pid }) => pid), gitTracePath) : null;
  let dispose;
  let failure;
  try {
    const handlers = new Map();
    const tools = new Map();
    const baseEnv = { ...process.env, HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root,
      DSH_CXU_COMPUTER_DATA_ROOT: pluginDataDir, P6_FIXTURE_ROOT: root, ...(native && { GIT_TRACE2_EVENT: gitTracePath }) };
    const channel = (surface, fixtureMode) => ({
      baseEnv, workerPath: workerPath(surface, native), logger: quiet,
      forkImpl(path, args, options) {
        for (const check of forkChecks) check(surface);
        const child = fork(path, args, { ...options, env: { ...options.env, P6_FIXTURE_MODE: fixtureMode ?? '' } });
        const closed = new Promise(resolve => child.once('close', resolve));
        children.push({ surface, pid: child.pid, child, closed });
        return child;
      },
    });
    const computerPool = new SingleOwnerPool({ ...channel('computer', computerMode), ...(warmIdleMs ? { warmIdleMs } : {}) });
    const browserPool = new PerSessionPool({ ...channel('browser', browserMode), createBroker(sessionId) {
      const broker = new BrowserAccessBroker();
      brokers.push({ sessionId, broker });
      return broker;
    } });
    const ctx = {
      tools: { get: name => tools.get(name), register: tool => tools.set(tool.name, tool) },
      on: (event, callback) => handlers.set(event, callback),
      effect: callback => { dispose = callback(); },
      sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
      attachments: { saveImages: async () => [] },
      get: key => key === 'userQuestions' ? { ask(request) {
        const answer = Promise.withResolvers();
        requested.push({ ...request, answer });
        return answer.promise;
      } } : undefined,
    };
    const runtime = apply(ctx, {
      __dataDir: pluginDataDir, autoApprove: { browserAccess: autoApproveBrowser },
      computer: { timeoutMs: executionMs, approvalTimeoutMs: approvalMs, legacyTools: true, ...config.computer },
      browser: { timeoutMs: executionMs, approvalTimeoutMs: approvalMs, ...config.browser, availableBackends: '' },
      __test: { computerPool, browserPool, liveFeed: createLiveFeedHub({ pollTimeoutMs: 20_000 }), logger: quiet },
    });
    const call = (name, args, { session = A, turn = 1, callId = crypto.randomUUID(), signal } = {}) =>
      tools.get(name).execute(args, { agent: { session: { id: session, turn } }, callId, signal, name });
    const emit = (event, ...args) => handlers.get(event)(...args);
    const transition = (type, turn = 1, session = A) => emit('session/event', { id: session }, { type, data: { turn } });
    runtime.uiState.update({ locale: 'zh-CN', hostAccentColor: '#123abc' });
    const event = (pid, type) => until(async () => (await journal(root, pid)).find(entry => entry.event === type), `${type} in PID ${pid}`);
    await action({
      ...runtime, root, children, requested, forkChecks, call, emit, transition, dispose, event, nativeDescendants,
      child: surface => children.findLast(entry => entry.surface === surface),
      browserPid: session => browserPool.slots.get(session)?.channel.child.pid,
      broker: (session = A) => brokers.findLast(entry => entry.sessionId === session)?.broker,
      read: (action, args, options) => call('codex_computer_read', { action, ...args }, options),
      js: (code, options, args) => call('codex_browser_js', { code, ...args }, options),
    });
  } catch (error) {
    failure = error;
  } finally {
    const cleanupErrors = [];
    const clean = async operation => {
      try { await operation(); } catch (error) { cleanupErrors.push(error); }
    };
    if (nativeDescendants && children.some(({ pid }) => pid && !dead(pid))) await clean(nativeDescendants);
    await clean(() => dispose?.());
    await Promise.all([
      ...brokers.map(({ broker }) => clean(async () => { await broker.close(); await assertPipeClosed(broker); })),
      ...children.map(({ pid, closed }) => clean(async () => {
        if (pid) {
          await killFixture(pid);
          for (const entry of await journal(root, pid)) {
            if (entry.event === 'descendant') {
              await killFixture(entry.pid);
              assertDead(entry.pid);
            }
          }
          assertDead(pid);
        }
        await closed;
      })),
    ]);
    if (nativeDescendants) await clean(async () => {
      for (const { pid } of await nativeDescendants()) {
        await killFixture(pid);
        assertDead(pid);
      }
    });
    await clean(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    if (cleanupErrors.length) throw new AggregateError(failure ? [failure, ...cleanupErrors] : cleanupErrors, 'P6 fixture cleanup failed');
  }
  await absentFile(root);
  if (failure) throw failure;
}

async function assertComputerClean(f, pid, trigger = 'shutdown') {
  assertDead(pid);
  const events = await journal(f.root, pid);
  assert.equal(events.filter(entry => entry.event === 'sky-close').length, 1);
  assert.ok(events.findIndex(entry => entry.event === trigger) < events.findIndex(entry => entry.event === 'sky-close'), trigger);
  assert.ok(events.some(entry => entry.event === trigger), `Missing ${trigger} for PID ${pid}`);
  assert.deepEqual(events.at(-1), { event: 'exit', code: 0, observation: null, nodeReplRemoved: true, overlayRemoved: true });
  const { codexHome } = events.find(entry => entry.event === 'sky-open');
  await absentFile(join(codexHome, `${pid}.overlay-active`));
}

async function assertBrowserClean(f, pid, broker) {
  assertDead(pid);
  await assertPipeClosed(broker);
  const events = await journal(f.root, pid);
  assert.equal(events.filter(entry => entry.event === 'turn-hook-finish').length, 1);
  assert.deepEqual(events.at(-1), { event: 'exit', code: 0, nodeReplRemoved: true, socketDestroyed: true, adapterTempRemoved: true });
  await absentFile(events.find(entry => entry.event === 'adapter-open').adapterTemp);
}

async function assertOverlay(f, pid, locale, accentColor) {
  const { codexHome, overlay } = await f.event(pid, 'sky-open');
  assert.ok(codexHome.startsWith(`${f.pluginDataDir}${sep}`));
  assert.equal(isForbiddenCodexHome(codexHome), false);
  assert.deepEqual(overlay, JSON.parse(await readFile(join(codexHome, 'computer-use', 'config.json'), 'utf8')));
  assert.deepEqual({ locale: overlay.locale, accentColor: overlay.accentColor }, { locale, accentColor });
  assert.equal(overlay.strings.usingComputer, locale === 'zh-CN' ? 'DeepSeek Harness 正在使用你的电脑' : 'Codex is using your computer');
  return codexHome;
}

async function expectLiveFeed(f, callId, sessionId = A) {
  const cursor = await until(async () => {
    const result = await f.liveFeed.poll({ sessionId, callId, signal: AbortSignal.abort() });
    return result.events.find(event => event.type === 'status' && event.status === 'running')?.seq;
  }, `LiveFeed status for ${callId}`);
  const done = f.liveFeed.poll({ sessionId, callId, after: cursor });
  return { done };
}

async function beginBusyPair(f, options = {}) {
  await Promise.all([f.read('list_windows'), f.js('1')]);
  const computer = f.child('computer').pid;
  const browser = f.child('browser').pid;
  const calls = [f.read('list_apps', {}, options), f.js('await agent.hold()', { ...options, callId: 'busy-browser' })];
  for (const call of calls) void call.catch(() => {});
  await Promise.all([f.event(computer, 'busy'), f.event(browser, 'busy')]);
  const { done } = await expectLiveFeed(f, 'busy-browser');
  assert.equal(f.liveFeed.getStats().activeWaiters, 1);
  return { computer, browser, broker: f.broker(), calls, done };
}

async function assertFeedDone(f, done) {
  assert.equal((await done).state, 'done');
  assert.equal(f.liveFeed.getStats().activeWaiters, 0);
  assert.equal(f.liveFeed.getStats().activeCalls, 0);
}

async function setGrants(f, session) {
  await Promise.all([
    f.permissionStore.grantAppSession(session, app), f.permissionStore.grantSiteSession(session, site),
    f.permissionStore.grantBrowserAccessSession(session),
  ]);
}

const grantScopes = (f, session) => Promise.all([
  f.permissionStore.checkApp(session, app.id), f.permissionStore.checkSite(session, site.origin),
  f.permissionStore.checkBrowserAccess(session, 'turn-1'),
]);

test('P6 queued cancellation returns CALL_ABORTED and never dispatches or forks for either surface', { timeout }, () => withPlugin(async f => {
  const activeAbort = new AbortController();
  const active = await beginBusyPair(f, { signal: activeAbort.signal });
  await assertPipeApproved(active.broker, A);
  const queued = new AbortController();
  const options = { callId: 'cancelled-in-queue', signal: queued.signal };
  const checks = Promise.all([
    assert.rejects(f.computerPool.call(B, 'status', {}, { ...options, turnId: 'turn-1' }), { code: 'CALL_ABORTED' }),
    assert.rejects(f.browserPool.call(A, 'js', { code: '1' }, { ...options, turnId: 'turn-1' }), { code: 'CALL_ABORTED' }),
  ]);
  queued.abort();
  await checks;
  assert.equal(f.children.length, 2);
  for (const pid of [active.computer, active.browser]) {
    assert.equal(dead(pid), false);
    assert.ok(!(await journal(f.root, pid)).some(entry => entry.callId === options.callId));
  }
  activeAbort.abort();
  await Promise.all(active.calls.map(call => assert.rejects(call, { code: 'CALL_ABORTED' })));
  await Promise.all([assertComputerClean(f, active.computer), assertBrowserClean(f, active.browser, active.broker), assertFeedDone(f, active.done)]);
  assert.equal(f.children.length, 2);
}));

test('P6 dispatched cancellation closes sky, adapter, Browser Access and active LiveFeed polls', { timeout }, () => withPlugin(async f => {
  const controller = new AbortController();
  const active = await beginBusyPair(f, { signal: controller.signal });
  await assertPipeApproved(active.broker, A);
  controller.abort();
  await Promise.all(active.calls.map(call => assert.rejects(call, { code: 'CALL_ABORTED' })));
  await Promise.all([assertComputerClean(f, active.computer), assertBrowserClean(f, active.browser, active.broker), assertFeedDone(f, active.done)]);
  assert.equal(f.computerPool.getStatus().owner, null);
  assert.equal(f.browserPool.getSessionStatus(A).activeSessions, 0);
}));

for (const trigger of ['abort', 'deadline']) {
  test(`P6 ${trigger} during a dispatched app approval and browser elicitation stops both workers`, { timeout }, () => withPlugin(async f => {
    await Promise.all([f.read('list_windows'), f.js('1')]);
    const controller = new AbortController();
    const pending = [
      f.call('codex_computer_action', { action: 'launch_app', app: 'p6-fixture.exe' }, { signal: controller.signal }),
      f.js('await agent.elicit()', { signal: controller.signal, callId: 'pending-elicitation' }),
    ];
    for (const call of pending) void call.catch(() => {});
    await until(() => f.requested.length === 2, 'both DSH question cards');
    const [pc, pb] = [f.child('computer').pid, f.child('browser').pid];
    const { done } = await expectLiveFeed(f, 'pending-elicitation');
    await assertPipeApproved(f.broker(), A);
    if (trigger === 'abort') {
      await delay(1100);
      assert.ok(f.requested.every(request => !request.signal.aborted), 'execution deadline must pause during interaction');
      assert.equal(dead(pc), false);
      assert.equal(dead(pb), false);
      controller.abort();
    }
    await Promise.all(pending.map(call => assert.rejects(call, { code: trigger === 'abort' ? 'CALL_ABORTED' : 'APPROVAL_TIMEOUT' })));
    assert.ok(f.requested.every(request => request.signal.aborted), 'both DSH question cards must be cancelled');
    assert.equal((await f.event(pc, 'approval-decision')).action, 'decline');
    assert.equal((await f.event(pb, 'elicitation-decision')).action, 'cancel');
    await Promise.all([assertComputerClean(f, pc), assertBrowserClean(f, pb, f.broker()), assertFeedDone(f, done)]);
    assert.deepEqual(await grantScopes(f, A), [null, null, null]);
  }, { approvalMs: trigger === 'deadline' ? 1500 : 6000, executionMs: 1000 }));
}

test('P6 execution timeouts attempt shutdown then taskkill both real worker trees and allow a fresh call', {
  timeout, skip: !windows && 'taskkill regression requires Windows',
}, () => withPlugin(async f => {
  const active = await beginBusyPair(f);
  await assertPipeApproved(active.broker, A);
  const trees = await Promise.all([f.event(active.computer, 'descendant'), f.event(active.browser, 'descendant')]);
  for (const { pid } of trees) assert.equal(dead(pid), false);
  await Promise.all(active.calls.map(call => assert.rejects(call, { code: 'CALL_TIMEOUT' })));
  for (const pid of [active.computer, active.browser, ...trees.map(tree => tree.pid)]) assertDead(pid);
  for (const pid of [active.computer, active.browser]) {
    const events = await journal(f.root, pid);
    assert.ok(events.some(entry => entry.event === 'shutdown'), 'worker must receive graceful shutdown before taskkill');
    assert.ok(!events.some(entry => entry.event === 'exit'), 'ignoring shutdown must require an OS tree kill');
  }
  await Promise.all([assertPipeClosed(active.broker), assertFeedDone(f, active.done)]);
  assert.equal((await f.read('list_windows')).windows[0].id, 7);
  assert.equal((await f.js('40 + 2')).result, 42);
  assert.notEqual(f.child('computer').pid, active.computer);
  assert.notEqual(f.child('browser').pid, active.browser);
  assert.notEqual(f.broker().pipePath, active.broker.pipePath);
  await assertPipeApproved(f.broker(), A);
}, { computerMode: 'ignore-shutdown', browserMode: 'ignore-shutdown', executionMs: 1500 }));

test('P6 idle turn/end closes computer, runs browser hook before revocation, and permits the next turn', { timeout }, () => withPlugin(async f => {
  f.transition('turn/start');
  const [observed, delivered] = await Promise.all([
    f.read('get_window_state', { window_id: 7, include_screenshot: false }), f.js('await agent.deliver()'),
  ]);
  assert.ok(observed.observation_id);
  assert.equal(delivered.deliverables[0].tabId, 'deliverable');
  const pc = f.child('computer').pid;
  const pb = f.child('browser').pid;
  const broker = f.broker();
  await f.permissionStore.grantBrowserAccessSession(A, 'turn-1');
  await assertPipeApproved(broker, A);
  f.transition('turn/end');
  await f.lifecycle.flush();
  await assertComputerClean(f, pc, 'turn-ended');
  assert.equal(dead(pb), false);
  const entries = await journal(f.root, pb);
  assert.deepEqual(entries.filter(entry => entry.event === 'tab-closed'), [{ event: 'tab-closed', id: 'temporary' }]);
  assert.ok(entries.some(entry => entry.event === 'turn-hook-finish'));
  const reply = await withSocket(broker.pipePath, socket => requestAccess(socket, broker.executorId, A, 'turn-1'));
  assert.equal(reply.error?.code, -32001);
  assert.equal(await f.permissionStore.checkBrowserAccess(A, 'turn-1'), null);
  await assert.rejects(f.read('list_windows'), { code: 'WORKER_STOPPED' });
  await assert.rejects(f.js('1'), { code: 'WORKER_STOPPED' });
  f.transition('turn/start', 2);
  assert.equal((await f.read('list_windows', {}, { turn: 2 })).windows[0].id, 7);
  assert.notEqual(f.child('computer').pid, pc);
  assert.deepEqual((await f.js('agent.tabs()', { turn: 2 })).result, ['deliverable']);
  assert.equal(f.child('browser').pid, pb);
  await assertPipeApproved(broker, A, 2);
}));

test('P6 agent/status idle releases the observing computer through sky.close', { timeout }, () => withPlugin(async f => {
  f.transition('turn/start');
  assert.ok((await f.read('get_window_state', { window_id: 7, include_screenshot: false })).observation_id);
  await f.js('1');
  const pc = f.child('computer').pid;
  f.emit('agent/status', { agent: { session: { id: A } }, status: 'idle' });
  await f.lifecycle.flush();
  await assertComputerClean(f, pc, 'turn-ended');
  assert.equal(f.computerPool.getStatus().owner, null);
  await assertPipeApproved(f.broker(), A);
}));

test('P6 busy turn/end stops both workers, invalidates the observation, and ends LiveFeed', { timeout }, () => withPlugin(async f => {
  f.transition('turn/start');
  const oldObservation = await f.read('get_window_state', { window_id: 7, include_screenshot: false });
  const active = await beginBusyPair(f);
  await assertPipeApproved(active.broker, A);
  f.transition('turn/end');
  await f.lifecycle.flush();
  await Promise.all(active.calls.map(call => assert.rejects(call, { code: 'WORKER_STOPPED' })));
  await Promise.all([assertComputerClean(f, active.computer), assertBrowserClean(f, active.browser, active.broker), assertFeedDone(f, active.done)]);
  assert.equal(f.computerPool.getStatus().owner, null);
  f.transition('turn/start', 2);
  await assert.rejects(f.call('codex_computer_action', {
    action: 'click', observation_id: oldObservation.observation_id, element_index: 1,
  }, { turn: 2 }), { code: 'INVALID_ARGUMENT' });
  assert.ok(!(await journal(f.root, f.child('computer').pid)).some(entry => entry.event === 'unexpected-input'));
}));

test('P6 timed-out browser turn hook closes the pipe and leaves no adapter directory', { timeout }, () => withPlugin(async f => {
  f.transition('turn/start');
  await f.js('1');
  const p = f.child('browser').pid;
  const broker = f.broker();
  const { adapterTemp } = await f.event(p, 'adapter-open');
  f.transition('turn/end');
  await f.event(p, 'turn-hook-start');
  await f.lifecycle.flush();
  assertDead(p);
  await assertPipeClosed(broker);
  const cleanup = f.browserPool.getSessionStatus(A);
  const adapterRemoved = await stat(adapterTemp).then(() => false, error => {
    if (error.code === 'ENOENT') return true;
    throw error;
  });
  assert.deepEqual({ activeSessions: cleanup.activeSessions, adapterRemoved }, { activeSessions: 0, adapterRemoved: true });
}, { browserMode: 'hang-turn-hook' }));

test('P6 computer session and overlay fingerprint switches close the old worker before the next fork', { timeout }, () => withPlugin(async f => {
  const previous = await f.read('get_window_state', { window_id: 7, include_screenshot: false });
  const pa = f.child('computer').pid;
  const home = await assertOverlay(f, pa, 'zh-CN', '#339cff');
  await f.js('1');
  let mustExit = pa;
  f.forkChecks.push(surface => { if (surface === 'computer' && mustExit) assertDead(mustExit); });
  await assert.rejects(f.call('codex_computer_action', {
    action: 'click', observation_id: previous.observation_id, element_index: 1,
  }, { session: B }), { code: 'INVALID_ARGUMENT' });
  const pb = f.child('computer').pid;
  assert.notEqual(pb, pa);
  await assertComputerClean(f, pa);
  assert.equal(await assertOverlay(f, pb, 'zh-CN', '#339cff'), home);
  assert.ok(!(await journal(f.root, pb)).some(entry => entry.event === 'unexpected-input'));
  assert.equal(f.computerPool.getStatus().owner, B);
  mustExit = pb;
  f.uiState.update({ locale: 'en-US', hostAccentColor: '#ac43fa' });
  const next = await f.read('get_window_state', { window_id: 7, include_screenshot: false }, { session: B });
  const pc = f.child('computer').pid;
  assert.notEqual(pc, pb);
  await assertComputerClean(f, pb);
  assert.notEqual(await assertOverlay(f, pc, 'en-US', '#339cff'), home);
  assert.notEqual(next.observation_id, previous.observation_id);
  await assertPipeApproved(f.broker(), A);
}));

for (const trigger of ['session/disposed', 'agent/disposed', 'codex_browser_stop']) {
  test(`P6 ${trigger} isolates browser workers, pipes, LiveFeed and session grants`, { timeout }, () => withPlugin(async f => {
    for (const session of [A, B]) {
      f.transition('turn/start', 1, session);
      await setGrants(f, session);
    }
    await f.read('list_windows', {}, { session: A });
    const pc = f.child('computer').pid;
    const first = f.js('await agent.hold()', { session: A, callId: 'live' });
    const second = f.js('await agent.hold()', { session: B, callId: 'live' });
    void first.catch(() => {});
    void second.catch(() => {});
    const [pollA, pollB] = await Promise.all([expectLiveFeed(f, 'live', A), expectLiveFeed(f, 'live', B)]);
    const [pa, pb] = [f.browserPid(A), f.browserPid(B)];
    const [pipeA, pipeB] = [f.broker(A), f.broker(B)];
    assert.notEqual(pipeA.pipePath, pipeB.pipePath);
    await Promise.all([assertPipeApproved(pipeA, A), assertPipeApproved(pipeB, B)]);
    assert.equal(f.liveFeed.getStats().activeWaiters, 2);
    if (trigger === 'codex_browser_stop') {
      const stopped = await f.call(trigger, {}, { session: A });
      assert.equal(stopped.had_active_worker, true);
      assert.equal(f.lifecycle.activeTurns.get(A), 'turn-1');
      assert.equal(dead(pc), false);
    } else {
      f.emit(trigger, trigger === 'session/disposed' ? { id: A } : { agent: { session: { id: A } } });
      await f.lifecycle.flush();
      await assertComputerClean(f, pc);
      assert.equal(f.lifecycle.activeTurns.has(A), false);
    }
    await assert.rejects(first, { code: 'WORKER_STOPPED' });
    await assertBrowserClean(f, pa, pipeA);
    assert.equal((await pollA.done).state, 'done');
    assert.equal((await f.liveFeed.poll({ sessionId: A, callId: 'live' })).state, 'absent');
    assert.equal(f.liveFeed.getStats().activeWaiters, 1);
    assert.equal(f.liveFeed.getStats().activeCalls, 1);
    assert.equal(dead(pb), false);
    await assertPipeApproved(pipeB, B);
    assert.deepEqual(await grantScopes(f, A), trigger === 'codex_browser_stop' ? ['session', 'session', null] : [null, null, null]);
    assert.deepEqual(await grantScopes(f, B), ['session', 'session', 'session']);
    await f.dispose();
    await assert.rejects(second, { code: 'CALL_ABORTED' });
    await assertBrowserClean(f, pb, pipeB);
    await assertFeedDone(f, pollB.done);
  }));
}

test('P6 session disposal cancels pending Browser Access consent and prevents worker resurrection', { timeout }, () => withPlugin(async f => {
  for (const session of [A, B]) {
    f.transition('turn/start', 1, session);
    await setGrants(f, session);
    await f.js('1', { session });
  }
  const oldPid = f.browserPid(A);
  const oldBroker = f.broker(A);
  await f.permissionStore.clearBrowserAccessSession(A);
  const pending = f.js('1', { session: A, callId: 'late-consent' });
  const outcome = pending.then(() => 'fulfilled', error => error.code ?? error.name);
  const request = await until(() => f.requested[0], 'pre-dispatch Browser Access consent');
  const question = request.questions[0];
  assert.match(question.id, /^cxu-browser-access-/);
  f.emit('session/disposed', { id: A });
  await f.lifecycle.flush();
  await assertBrowserClean(f, oldPid, oldBroker);
  const questionAborted = request.signal.aborted;
  request.answer.resolve({ answers: [{ id: question.id, selected: [question.intent.approve] }] });
  const result = await outcome;
  await assertPipeApproved(f.broker(B), B);
  assert.deepEqual(await grantScopes(f, B), ['session', 'session', 'session']);
  assert.deepEqual({
    questionAborted, rejected: result !== 'fulfilled', browserChildren: f.children.length,
    scope: await f.permissionStore.checkBrowserAccess(A, 'turn-1'),
  }, { questionAborted: true, rejected: true, browserChildren: 2, scope: null });
}, { autoApproveBrowser: false }));

test('P6 ctx.effect unload drains three workers, both pipes, long polls and permissions and blocks all tools', { timeout }, t => withPlugin(async f => {
  const drain = t.mock.method(f.permissionStore, 'drain');
  for (const session of [A, B]) await setGrants(f, session);
  await f.read('get_window_state', { window_id: 7, include_screenshot: false });
  const first = f.js('await agent.hold()', { session: A, callId: 'live' });
  const second = f.js('await agent.hold()', { session: B, callId: 'live' });
  void first.catch(() => {});
  void second.catch(() => {});
  const [pa, pb] = [await expectLiveFeed(f, 'live', A), await expectLiveFeed(f, 'live', B)];
  assert.equal(f.children.length, 3);
  assert.equal(f.liveFeed.getStats().activeWaiters, 2);
  assert.equal(f.lifecycle.disposal.signal.aborted, false);
  const browserPids = [f.browserPid(A), f.browserPid(B)];
  await f.dispose();
  assert.equal(f.lifecycle.disposal.signal.aborted, true);
  await Promise.all([first, second].map(call => assert.rejects(call, { code: 'CALL_ABORTED' })));
  await Promise.all([
    assertComputerClean(f, f.child('computer').pid),
    assertBrowserClean(f, browserPids[0], f.broker(A)), assertBrowserClean(f, browserPids[1], f.broker(B)),
  ]);
  await Promise.all([assertFeedDone(f, pa.done), assertFeedDone(f, pb.done)]);
  assert.equal(f.liveFeed.getStats().retainedCalls, 0);
  assert.equal(drain.mock.callCount(), 1);
  for (const session of [A, B]) assert.deepEqual(await grantScopes(f, session), [null, null, null]);
  await f.dispose();
  assert.equal(drain.mock.callCount(), 1);
  const options = { callId: 'after-disposal', turnId: 'turn-2' };
  await assert.rejects(f.computerPool.call(A, 'status', {}, options), { code: 'WORKER_STOPPED' });
  await assert.rejects(f.browserPool.call(A, 'setup', {}, options), { code: 'WORKER_STOPPED' });
  const toolbox = [
    ['codex_computer_read', { action: 'status' }], ['codex_computer_read', { action: 'stop' }],
    ['codex_computer_action', { action: 'press_key' }], ['codex_browser_status', {}],
    ['codex_browser_setup', {}], ['codex_browser_js', { code: '1' }], ['codex_browser_stop', {}],
  ];
  await Promise.all(toolbox.map(([name, args]) => assert.rejects(f.call(name, args), { name: 'AbortError' }, name)));
  assert.equal(f.children.length, 3);
}));

test('P6 native workers clean up after readonly status/list_windows and empty-backend browser setup', {
  timeout, skip: !windows && 'native Codex Desktop runtime requires Windows',
}, async t => {
  const [runtime, browserRuntime] = await Promise.all([discoverSky(), discoverBrowserDesktop()]).catch(error => {
    if (error.code !== 'RUNTIME_DISCOVERY_FAILED') throw error;
    t.skip(error.message);
    return [];
  });
  if (!runtime) return;
  const codexPath = await discoverCodexCli({ packageCodexPath: runtime.packageCodexPath });
  let evidence;
  await withPlugin(async f => {
    f.transition('turn/start');
    const { windows: observed } = await f.read('list_windows');
    assert.ok(Array.isArray(observed));
    const homes = (await readdir(f.pluginDataDir)).filter(name => name.startsWith('computer-home-'));
    assert.equal(homes.length, 1);
    const codexHome = join(f.pluginDataDir, homes[0]);
    assert.equal(isForbiddenCodexHome(codexHome), false);
    const overlay = JSON.parse(await readFile(join(codexHome, 'computer-use', 'config.json'), 'utf8'));
    assert.deepEqual({ locale: overlay.locale, accentColor: overlay.accentColor }, { locale: 'zh-CN', accentColor: '#339cff' });
    const cliHintKey = Object.keys(process.env).find(key => key.toLowerCase() === 'codex_cli_path');
    const status = await f.computerPool.call(A, 'status', {}, {
      turnId: 'turn-1', callId: 'native-status', config: buildComputerWireConfig(f.config, {
        codexHome, codexCliPathHint: process.env[cliHintKey],
      }),
    });
    assert.equal(status.runtime_loaded, true);
    assert.equal(status.runtime_version, runtime.version);
    const browser = await f.call('codex_browser_setup', {});
    assert.equal(browser.initialized, true);
    assert.equal(browser.available_backends, '');
    assert.deepEqual(browser.browsers, []);
    const pc = f.child('computer').pid;
    const pb = f.child('browser').pid;
    const broker = f.broker();
    assert.ok(broker.stats.approvedCount >= 1, 'native browser service must connect to the real Browser Access pipe');
    await assertPipeApproved(broker, A);
    await f.nativeDescendants();
    f.transition('turn/end');
    await f.lifecycle.flush();
    assertDead(pc);
    assert.equal(f.child('computer').child.exitCode, 0);
    assert.equal((await withSocket(broker.pipePath, socket => requestAccess(socket, broker.executorId, A, 'turn-1'))).error?.code, -32001);
    await f.dispose();
    assertDead(pb);
    assert.equal(f.child('browser').child.exitCode, 0);
    await assertPipeClosed(broker);
    evidence = `Sky ${runtime.version} PID ${pc}, Browser Desktop ${browser.runtime_version} PID ${pb}, ${observed.length} windows (count only), pipe ${broker.pipePath}`;
    t.diagnostic(`${evidence}. Both worker PIDs are ESRCH and Browser Access is closed.`);
    const removal = await rm(f.pluginDataDir, { recursive: true }).then(() => 'removed', error => error.code);
    const survivors = await f.nativeDescendants();
    assert.deepEqual({ survivors: survivors.map(({ name, pid }) => `${name} (${pid})`), removal }, {
      survivors: [], removal: 'removed',
    }, 'Native close must release the full process tree and private CODEX_HOME');
  }, { native: true, executionMs: 25_000, config: { computer: { skyDir: runtime.root, codexPath }, browser: { browserDesktopDir: browserRuntime.root } } });
  t.diagnostic('Isolated pluginDataDir removed.');
});

// --- P9-04：原生只读 codex_computer_js 端到端零残留（PID + 创建时间基线差分，不误伤用户已有进程） ---

const NATIVE_HELPER_PROCESS = /^(?:codex-computer-use[^\\/]*\.exe|codex\.exe|git\.exe)$/i;

async function freshNativeResidue(baseline) {
  const known = new Set(baseline.map(process => `${process.pid}@${process.started}`));
  return (await snapshotWindowsProcesses())
    .filter(process => NATIVE_HELPER_PROCESS.test(process.name) && !known.has(`${process.pid}@${process.started}`))
    .map(({ name, pid, started }) => `${name} (${pid}, ${started})`);
}

async function assertNoFreshResidue(baseline, label) {
  let residue = [];
  const end = performance.now() + 5000;
  do {
    residue = await freshNativeResidue(baseline);
    if (!residue.length) return;
    await delay(100);
  } while (performance.now() < end);
  assert.deepEqual(residue, [], label);
}

async function nativeComputerRuntime(t) {
  const runtime = await discoverSky().catch(error => {
    if (error.code !== 'RUNTIME_DISCOVERY_FAILED') throw error;
    t.skip(error.message);
    return null;
  });
  if (!runtime) return null;
  const codexPath = await discoverCodexCli({ packageCodexPath: runtime.packageCodexPath });
  return { runtime, codexPath, config: { computer: { skyDir: runtime.root, codexPath } } };
}

// D23/P10-03: the computer REPL only exposes the controlled `import("@oai/sky")` → `sky` facade.
const READONLY_STATE_CODE = 'const { sky } = await import("@oai/sky"); const apps = await sky.list_apps(); apps.length';

test('P9-04 原生 codex_computer_js 冷模式：turn/end 后 worker 干净退出，下一轮重新 fork，零新增残留', {
  timeout: 180_000, skip: !windows && 'native Codex Desktop runtime requires Windows',
}, async t => {
  const native = await nativeComputerRuntime(t);
  if (!native) return;
  const baseline = await snapshotWindowsProcesses();
  let evidence;
  await withPlugin(async f => {
    f.transition('turn/start');
    // 冷 status 契约：Host 只读查询不得启动 worker 或访问桌面。
    const cold = await f.call('codex_computer_status', {});
    assert.equal(cold.runtime_loaded, false);
    assert.equal(cold.runtime_found, true);
    assert.equal(cold.worker.running, false);

    const first = await f.call('codex_computer_js', { title: '只读检查桌面状态', code: READONLY_STATE_CODE });
    assert.equal(first.ok, true);
    assert.equal(typeof first.result, 'number');
    assert.ok(['window2', 'window3'].includes(first.capabilities.protocol));
    const pc = f.child('computer').pid;
    assert.equal(f.child('computer').child.exitCode, null);

    f.transition('turn/end');
    await f.lifecycle.flush();
    assertDead(pc);
    assert.equal(f.child('computer').child.exitCode, 0);
    assert.equal(f.computerPool.getStatus().owner, null);

    f.transition('turn/start', 2);
    const second = await f.call('codex_computer_js', { title: '第二轮只读检查', code: READONLY_STATE_CODE }, { turn: 2 });
    assert.equal(second.ok, true);
    assert.notEqual(f.child('computer').pid, pc, '冷模式下一轮必须重新 fork worker');
    await f.dispose();
    assertDead(f.child('computer').pid);
    evidence = `cold codex_computer_js: first worker PID ${pc} exited with code 0 after turn/end; second turn forked PID ${f.child('computer').pid}`;
    t.diagnostic(evidence);
  }, { native: true, executionMs: 60_000, config: native.config });
  await assertNoFreshResidue(baseline, '冷模式 codex_computer_js 不得留下新增 helper 进程');
});

test('P9-04 原生 codex_computer_js 暖模式：同 owner 跨轮复用同一 PID，切换/停止/卸载立即退出且零残留', {
  timeout: 240_000, skip: !windows && 'native Codex Desktop runtime requires Windows',
}, async t => {
  const native = await nativeComputerRuntime(t);
  if (!native) return;
  const baseline = await snapshotWindowsProcesses();
  let evidence;
  await withPlugin(async f => {
    f.transition('turn/start');
    assert.equal((await f.call('codex_computer_js', { title: '只读检查桌面状态', code: READONLY_STATE_CODE })).ok, true);
    const pc = f.child('computer').pid;
    f.transition('turn/end');
    await f.lifecycle.flush();
    assert.equal(dead(pc), false, '暖模式 turn/end 后 worker 必须继续存活');
    assert.equal(f.computerPool.getStatus().owner, A);
    assert.equal(f.computerPool.owner.turnId, null);

    f.transition('turn/start', 2);
    assert.equal((await f.call('codex_computer_js', { title: '第二轮只读检查', code: READONLY_STATE_CODE }, { turn: 2 })).ok, true);
    assert.equal(f.child('computer').pid, pc, '同 owner 跨两轮必须复用同一 worker PID');
    assert.equal(f.children.filter(entry => entry.surface === 'computer').length, 1);
    f.transition('turn/end');
    await f.lifecycle.flush();
    assert.equal(dead(pc), false);

    // 跨会话切换 owner：旧暖 worker 必须先退出，再 fork 新 worker。
    let mustExit = pc;
    f.forkChecks.push(surface => { if (surface === 'computer' && mustExit) assertDead(mustExit); });
    f.transition('turn/start', 2, B);
    assert.equal((await f.call('codex_computer_js', { title: '切换会话后的只读检查', code: READONLY_STATE_CODE }, { session: B, turn: 2 })).ok, true);
    const pb = f.child('computer').pid;
    assert.notEqual(pb, pc);
    assert.equal(f.computerPool.getStatus().owner, B);
    mustExit = pb;

    // codex_computer_stop：立即退出暖 worker。
    assert.equal((await f.call('codex_computer_stop', {}, { session: B, turn: 2 })).stopped, true);
    await until(() => dead(pb), 'codex_computer_stop 回收暖 worker');
    assert.equal(f.computerPool.getStatus().owner, null);

    f.transition('turn/start', 3, B);
    assert.equal((await f.call('codex_computer_js', { title: '停止后重新开始', code: READONLY_STATE_CODE }, { session: B, turn: 3 })).ok, true);
    const pd = f.child('computer').pid;
    assert.notEqual(pd, pb);
    await f.dispose();
    assertDead(pd);
    evidence = `warm codex_computer_js: PID ${pc} served turns 1-2; cross-session switch forked PID ${pb}; codex_computer_stop exited it; unload exited PID ${pd}`;
    t.diagnostic(evidence);
  }, { native: true, executionMs: 60_000, config: { ...native.config, computer: { ...native.config.computer, warmHelper: true } } });
  await assertNoFreshResidue(baseline, '暖模式 codex_computer_js 不得留下新增 helper 进程');
});
