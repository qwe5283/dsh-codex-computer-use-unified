import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { access, mkdir, mkdtempDisposable, readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startComputerWorker } from '../src/computer/worker.mjs';
import { createAppApprover } from '../src/computer/app-consent.mjs';
import { ComputerController } from '../src/computer/controller.mjs';
import { ERROR_CODES, UnifiedError } from '../src/shared/errors.mjs';
import { normalizeRequestMeta } from '../src/shared/ids.mjs';
import { SingleOwnerPool } from '../src/shared/pools.mjs';

const workerPath = fileURLToPath(new URL('../src/computer/worker.mjs', import.meta.url));
const runtime = { version: '0.7.26-fixture', root: 'D:\\fixture\\sky', codexCliPath: 'D:\\fixture\\codex.exe' };
const config = { timeoutMs: 5000, approvalTimeoutMs: 5000, allowedApps: [], observationTtlMs: 120000 };

function fixture(overrides = {}) {
  const window = { id: 7, app: 'fixture.exe', title: 'Offline fixture' };
  const sky = {
    async close() {},
    async list_windows() { return [window]; },
    async list_apps() { return [{ id: window.app, windows: [window] }]; },
    async get_window_state() {
      return {
        window,
        accessibility: { tree: '1: edit\n2: button', focused_element: '1: edit' },
        screenshots: [{ id: 'shot-1', width: 300, height: 200 }],
      };
    },
    async click() {},
    ...overrides,
  };
  return { sky, window };
}

function memoryWorker(t, { sky = fixture().sky, loadSky, loadOptions } = {}) {
  const host = new EventEmitter();
  const worker = new EventEmitter();
  const connect = (from, to) => {
    from.send = (message, callback) => {
      queueMicrotask(() => {
        to.emit('message', structuredClone(message));
        callback?.();
      });
      return true;
    };
  };
  connect(host, worker);
  connect(worker, host);
  const exitCodes = [];
  const protocol = startComputerWorker({
    loadSky: loadSky ?? (async () => ({ sky, runtime })), loadOptions, transport: worker,
    exit(code) { exitCodes.push(code); },
  });
  t.after(async () => {
    await protocol.shutdown();
    delete globalThis.nodeRepl;
  });

  function request(message, onApproval) {
    const response = Promise.withResolvers();
    const receive = async reply => {
      if (reply.id !== message.id) return;
      if (reply.type === 'approval') {
        let accepted = false;
        try { accepted = await onApproval?.(reply.request) === true; } catch {}
        host.send({
          v: 1, type: 'approval-result', id: message.id, sessionId: message.sessionId,
          callId: message.callId, approvalId: reply.approvalId, accepted,
        });
        return;
      }
      if (!['result', 'error', 'turn-ended-result'].includes(reply.type)) return;
      host.off('message', receive);
      response.resolve(reply);
    };
    host.on('message', receive);
    host.send(message);
    return response.promise;
  }

  return {
    sky, exitCodes,
    call(action, args = {}, { sessionId = 'session-a', turnId = 'turn-a', callId = crypto.randomUUID(), onApproval } = {}) {
      return request({ v: 1, type: 'call', id: crypto.randomUUID(), sessionId, turnId, callId, action, args, config }, onApproval);
    },
    turnEnded(sessionId = 'session-a', turnId = 'turn-a') {
      return request({ v: 1, type: 'turn-ended', id: crypto.randomUUID(), sessionId, turnId });
    },
    async shutdown() { return protocol.shutdown(); },
  };
}

async function observe(handle, options) {
  const reply = await handle.call('get_window_state', { window_id: 7 }, options);
  assert.equal(reply.type, 'result');
  return reply.value;
}

test('status 返回结构化信息，且每次原生调用前更新规范化 requestMeta', async t => {
  const native = [];
  const record = method => {
    native.push({ method, meta: { ...globalThis.nodeRepl.requestMeta } });
  };
  const base = fixture();
  const f = fixture({
    async list_windows() { record('list_windows'); return [base.window]; },
    async get_window_state() { record('get_window_state'); return base.sky.get_window_state(); },
    async click() { record('click'); },
  });
  const handle = memoryWorker(t, { sky: f.sky });
  const sessionId = 'session / one';
  const status = await handle.call('status', {}, { sessionId, turnId: 'turn:0' });
  assert.equal(status.type, 'result');
  assert.deepEqual(status.value, {
    runtime_loaded: true, native_call_verified: false, platform: 'windows',
    runtime_version: runtime.version, runtime_path: runtime.root, codex_cli_path: runtime.codexCliPath,
    connection: 'local-package', app_approval: 'dsh-session', next_action: 'list_windows',
    note: '接口已加载且已定位 codex.exe。请调用 list_windows 验证原生连接，成功后再继续操作。',
  });

  const listed = await handle.call('list_windows', {}, { sessionId, turnId: 'turn:1' });
  assert.deepEqual(listed.value, { windows: [base.window] });
  const state = await observe(handle, { sessionId, turnId: 'turn:2' });
  const clicked = await handle.call('click', { observation_id: state.observation_id, element_index: 2 }, { sessionId, turnId: 'turn:3' });
  assert.equal(clicked.type, 'result');
  assert.equal(clicked.value.action, 'click');
  assert.deepEqual(native, [
    { method: 'list_windows', meta: normalizeRequestMeta(sessionId, 'turn:1') },
    { method: 'list_windows', meta: normalizeRequestMeta(sessionId, 'turn:2') },
    { method: 'get_window_state', meta: normalizeRequestMeta(sessionId, 'turn:2') },
    { method: 'list_windows', meta: normalizeRequestMeta(sessionId, 'turn:3') },
    { method: 'click', meta: normalizeRequestMeta(sessionId, 'turn:3') },
    { method: 'get_window_state', meta: normalizeRequestMeta(sessionId, 'turn:3') },
  ]);
  assert.equal(await handle.shutdown(), 0);
});

test('应用授权 true、false 与非字面 true 均按原生 accept/decline 往返', async t => {
  const decisions = [];
  const requests = [];
  const f = fixture({
    async click() {
      const result = await globalThis.nodeRepl.createElicitation({ meta: {
        connector_id: 'computer-use', tool_params: { app: 'fixture.exe' },
        tool_params_display: [{ name: 'app', value: 'Fixture App' }],
      } });
      decisions.push(result.action);
      if (result.action !== 'accept') throw new Error('offline application approval declined');
    },
  });
  const handle = memoryWorker(t, { sky: f.sky });
  for (const decision of [true, false, 'yes']) {
    const state = await observe(handle);
    const reply = await handle.call('click', { observation_id: state.observation_id, element_index: 2 }, {
      onApproval(request) { requests.push(request); return decision; },
    });
    assert.equal(reply.type, decision === true ? 'result' : 'error');
  }
  assert.deepEqual(decisions, ['accept', 'decline', 'decline']);
  assert.deepEqual(requests, Array.from({ length: 3 }, () => ({ app: 'fixture.exe', displayName: 'Fixture App' })));
  assert.equal(await handle.shutdown(), 0);
});

test('审批回答已解析但调用随即取消时，不写入永久或会话授权', async t => {
  const permissionStore = {
    persistentAvailable: true,
    checkApp: async () => null,
    grantAppAlways: t.mock.fn(),
    grantAppSession: t.mock.fn(),
  };
  for (const choice of ['始终允许', '允许本次会话']) {
    const cancellation = new AbortController();
    const ctx = { get: () => ({ async ask({ questions: [prompt] }) {
      return {
        get answers() {
          // Resolve the approval, but cancel before the caller can persist it.
          queueMicrotask(() => cancellation.abort());
          return [{ id: prompt.id, selected: [choice] }];
        },
      };
    } }) };
    const approve = createAppApprover(ctx, {}, { permissionStore });
    await assert.rejects(approve({ agent: { session: { id: 'session-a' } }, signal: cancellation.signal },
      { app: 'fixture.exe' }), { code: ERROR_CODES.CALL_ABORTED });
  }
  assert.equal(permissionStore.grantAppAlways.mock.callCount(), 0);
  assert.equal(permissionStore.grantAppSession.mock.callCount(), 0);
});

for (const [name, mode, code, outcome] of [
  ['ACTION_OUTCOME_UNKNOWN', 'unknown', ERROR_CODES.ACTION_OUTCOME_UNKNOWN, 'unknown'],
  ['ACTION_REFRESH_FAILED', 'refresh', ERROR_CODES.ACTION_REFRESH_FAILED, 'executed'],
  ['CODEX_COMPUTER_USE_STOPPED', 'stopped', ERROR_CODES.CODEX_COMPUTER_USE_STOPPED, 'not_executed'],
]) {
  test(`worker 透传 ${name} 的结构化错误映射`, async t => {
    const f = fixture();
    const handle = memoryWorker(t, { sky: f.sky });
    const state = await observe(handle);
    if (mode === 'unknown') f.sky.click = async () => { throw new Error('offline dispatch failure'); };
    if (mode === 'refresh') f.sky.get_window_state = async () => { throw new Error('offline refresh failure'); };
    if (mode === 'stopped') {
      f.sky.click = async () => { throw Object.assign(new Error('Computer Use has been stopped for this turn'), { code }); };
    }
    const reply = await handle.call('click', { observation_id: state.observation_id, element_index: 2 });
    assert.equal(reply.type, 'error');
    assert.equal(reply.code, code);
    assert.equal(reply.stage, 'backend_command');
    assert.equal(reply.outcome, outcome);
    assert.equal(await handle.shutdown(), 0);
  });
}

test('turn-ended 关闭原生连接、清观察和 nodeRepl，后续 status 与 shutdown 不重复关闭', async t => {
  let controller;
  let closes = 0;
  const execute = ComputerController.prototype.execute;
  t.mock.method(ComputerController.prototype, 'execute', function (...args) {
    controller = this;
    return execute.apply(this, args);
  });
  const f = fixture({ async close() { closes++; } });
  const handle = memoryWorker(t, { sky: f.sky });
  await observe(handle);
  assert(controller.observation);
  assert(globalThis.nodeRepl);
  const ended = await handle.turnEnded();
  assert.equal(ended.type, 'turn-ended-result');
  assert.deepEqual(ended.result, { ran: 1, errors: [] });
  assert.equal(closes, 1);
  assert.equal(controller.observation, null);
  assert.equal(globalThis.nodeRepl, undefined);

  const status = await handle.call('status');
  assert.equal(status.type, 'error');
  assert.equal(status.code, ERROR_CODES.WORKER_STOPPED);
  assert.equal(await handle.shutdown(), 0);
  assert.equal(closes, 1);
  assert.deepEqual(handle.exitCodes, [0]);
});

test('未初始化时 turn-ended 是空收尾，sky.close 失败返回错误且清理仍幂等', async t => {
  let loads = 0;
  const empty = memoryWorker(t, { loadSky: async () => { loads++; return { sky: fixture().sky, runtime }; } });
  assert.deepEqual((await empty.turnEnded()).result, { ran: 0, errors: [] });
  assert.equal(loads, 0);
  assert.equal(await empty.shutdown(), 0);

  let closes = 0;
  const f = fixture({ async close() { closes++; throw new Error('offline close failure'); } });
  const handle = memoryWorker(t, { sky: f.sky });
  assert.equal((await handle.call('status')).type, 'result');
  const ended = await handle.turnEnded();
  assert.deepEqual(ended.result, { ran: 1, errors: ['无法关闭 Codex 原生 Computer Use 连接。'] });
  assert.equal(globalThis.nodeRepl, undefined);
  assert.equal(await handle.shutdown(), 1);
  assert.equal(closes, 1);
});

test('shutdown 将挂起的应用授权取消为 decline，清理后退出码为 0', async t => {
  const approvalSeen = Promise.withResolvers();
  const decisions = [];
  let closes = 0;
  const f = fixture({
    async close() { closes++; },
    async click() {
      const result = await globalThis.nodeRepl.createElicitation({ meta: {
        connector_id: 'computer-use', tool_params: { app: 'fixture.exe' },
      } });
      decisions.push(result.action);
      if (result.action !== 'accept') throw new Error('offline approval cancelled');
    },
  });
  const handle = memoryWorker(t, { sky: f.sky });
  const state = await observe(handle);
  void handle.call('click', { observation_id: state.observation_id, element_index: 2 }, {
    onApproval(request) { approvalSeen.resolve(request); return new Promise(() => {}); },
  });
  assert.deepEqual(await approvalSeen.promise, { app: 'fixture.exe', displayName: 'fixture.exe' });
  assert.equal(await handle.shutdown(), 0);
  assert.deepEqual(decisions, ['decline']);
  assert.equal(closes, 1);
  assert.equal(globalThis.nodeRepl, undefined);
  assert.deepEqual(handle.exitCodes, [0]);
});

test('status 初始化失败返回 runtime_discovery 错误而不是访问未安装 nodeRepl', async t => {
  const handle = memoryWorker(t, {
    loadSky: async () => { throw new UnifiedError('offline discovery failure', { code: ERROR_CODES.RUNTIME_DISCOVERY_FAILED }); },
  });
  const reply = await handle.call('status');
  assert.equal(reply.type, 'error');
  assert.equal(reply.code, ERROR_CODES.RUNTIME_DISCOVERY_FAILED);
  assert.equal(reply.stage, 'runtime_discovery');
  assert.equal(reply.outcome, 'not_executed');
  assert.equal(globalThis.nodeRepl, undefined);
  assert.equal(await handle.shutdown(), 0);
});

const mockSkySource = `
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const config = await readFile(join(process.env.CODEX_HOME, 'config.toml'), 'utf8');
await writeFile(new URL('./imported.json', import.meta.url), config);
const target = { id: 7, app: 'fixture.exe', title: 'Offline fork fixture' };
let actionRequestMeta = null;
const meta = () => ({ ...globalThis.nodeRepl?.requestMeta });
const state = () => ({
  window: target,
  accessibility: { tree: '1: edit\\n2: button', focused_element: '1: edit' },
  screenshots: [],
  request_meta: meta(),
  action_request_meta: actionRequestMeta,
});
const unused = async () => { throw new Error('offline fixture action is disabled'); };
export const sky = {
  target: 'windows',
  async close() {
    await writeFile(join(process.env.CODEX_HOME, 'close.json'), JSON.stringify({ request_meta: meta() }));
  },
  async list_windows() {
    return [{ ...target, request_meta: meta(), codex_cli_path: process.env.CODEX_CLI_PATH }];
  },
  async list_apps() { return [{ id: target.app, windows: [target] }]; },
  async get_window_state() { return state(); },
  async click() {
    actionRequestMeta = meta();
    const result = await globalThis.nodeRepl.createElicitation({ meta: {
      connector_id: 'computer-use', tool_params: { app: target.app },
      tool_params_display: [{ name: 'app', value: 'Fork Fixture' }],
    } });
    if (result.action !== 'accept') throw new Error('offline fork approval declined');
  },
  launch_app: unused,
  press_key: unused,
  type_text: unused,
  scroll: unused,
  set_value: unused,
  drag: unused,
  perform_secondary_action: unused,
  activate_window: unused,
};
`;

async function forkFixture() {
  const temporary = await mkdtempDisposable(join(tmpdir(), 'cxu-computer-worker-'));
  const root = temporary.path;
  const dataRoot = join(root, 'data');
  const codexHome = join(dataRoot, 'private', 'codex-home');
  const skyDir = join(root, 'sky');
  const codexPath = join(root, 'codex.exe');
  await mkdir(codexHome, { recursive: true });
  await mkdir(skyDir, { recursive: true });
  await writeFile(join(skyDir, 'package.json'), JSON.stringify({
    name: '@oai/sky', version: '0.7.26-fork', main: 'index.mjs', exports: './index.mjs',
  }));
  await writeFile(join(skyDir, 'index.mjs'), mockSkySource);
  await writeFile(codexPath, 'offline fixture; never executed');
  return {
    temporary, root, dataRoot, codexHome, skyDir, codexPath,
    config: { ...config, skyDir, codexPath, codexHome },
    baseEnv: { ...process.env, DSH_CXU_COMPUTER_DATA_ROOT: dataRoot },
  };
}

function forkPool(t, f) {
  const pool = new SingleOwnerPool({ workerPath, baseEnv: f.baseEnv });
  t.after(async () => {
    try { await pool.dispose(); } finally { await f.temporary.remove(); }
  });
  return pool;
}

const callOptions = (f, turnId, callId, onApproval) => ({ turnId, callId, config: f.config, onApproval });

test('真实 fork 经 SingleOwnerPool 完成离线原生调用、授权、轮结束和停止', async t => {
  const f = await forkFixture();
  const pool = forkPool(t, f);
  const sessionId = 'fork / session';
  const turnId = 'fork:turn-1';
  const status = await pool.call(sessionId, 'status', {}, callOptions(f, turnId, 'status'));
  assert.equal(status.runtime_loaded, true);
  assert.equal(status.runtime_version, '0.7.26-fork');
  assert.equal(status.runtime_path, f.skyDir);
  assert.equal(status.codex_cli_path, f.codexPath);
  assert.equal(await readFile(join(f.skyDir, 'imported.json'), 'utf8'), '[features]\nplugins = false\n');
  const firstChild = pool.owner.channel.child;

  const listed = await pool.call(sessionId, 'list_windows', {}, callOptions(f, turnId, 'list'));
  assert.equal(listed.windows[0].id, 7);
  assert.equal(listed.windows[0].codex_cli_path, f.codexPath);
  assert.deepEqual(listed.windows[0].request_meta, normalizeRequestMeta(sessionId, turnId));
  const state = await pool.call(sessionId, 'get_window_state', { window_id: 7 }, callOptions(f, turnId, 'observe'));
  assert.deepEqual(state.request_meta, normalizeRequestMeta(sessionId, turnId));
  let approvals = 0;
  const clicked = await pool.call(sessionId, 'click', {
    observation_id: state.observation_id, element_index: 2,
  }, callOptions(f, turnId, 'click', async request => {
    approvals++;
    assert.deepEqual(request, { app: 'fixture.exe', displayName: 'Fork Fixture' });
    return true;
  }));
  assert.equal(clicked.action, 'click');
  assert.equal(approvals, 1);
  assert.deepEqual(clicked.action_request_meta, normalizeRequestMeta(sessionId, turnId));

  assert.deepEqual(await pool.endTurn(sessionId, turnId), { ran: 1, errors: [] });
  assert.equal(firstChild.exitCode, 0);
  assert.deepEqual(JSON.parse(await readFile(join(f.codexHome, 'close.json'), 'utf8')), {
    request_meta: normalizeRequestMeta(sessionId, turnId),
  });
  assert.equal(pool.getStatus().owner, null);

  const nextTurn = 'fork:turn-2';
  assert.equal((await pool.call(sessionId, 'status', {}, callOptions(f, nextTurn, 'status-2'))).runtime_loaded, true);
  const secondChild = pool.owner.channel.child;
  assert.notEqual(secondChild, firstChild);
  assert.equal(await pool.stopSession(sessionId), true);
  assert.equal(secondChild.exitCode, 0);
  assert.equal(pool.getStatus().owner, null);
});

test('真实 fork 在发现或导入前拒绝默认及越界 CODEX_HOME', async t => {
  for (const [index, codexHome] of [join(homedir(), '.codex'), join(tmpdir(), 'cxu-outside-codex-home')].entries()) {
    const f = await forkFixture();
    f.config.codexHome = codexHome;
    const pool = forkPool(t, f);
    await assert.rejects(
      pool.call('invalid-home', 'status', {}, callOptions(f, `invalid-turn-${index}`, `invalid-${index}`)),
      { code: ERROR_CODES.INVALID_ARGUMENT, stage: 'backend_command', outcome: 'not_executed' },
    );
    await assert.rejects(access(join(f.skyDir, 'imported.json')), { code: 'ENOENT' });
    await pool.stopSession('invalid-home');
  }
});
