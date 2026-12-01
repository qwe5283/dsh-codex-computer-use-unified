import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { access, mkdir, mkdtempDisposable, readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startComputerWorker } from '../src/computer/worker.mjs';
import { createAppApprover } from '../src/computer/app-consent.mjs';
import { pluginsDisabled } from '../src/computer/computer-cua.mjs';
import { ComputerController, INPUT_ACTIONS, READ_ACTIONS } from '../src/computer/controller.mjs';
import { ERROR_CODES, UnifiedError } from '../src/shared/errors.mjs';
import { normalizeRequestMeta } from '../src/shared/ids.mjs';
import { validateHostMessage } from '../src/shared/ipc.mjs';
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

function memoryWorker(t, { sky = fixture().sky, loadSky, loadCua, loadOptions, config: wireConfig = config } = {}) {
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
    loadSky: loadSky ?? (async () => ({ sky, runtime })), loadCua, loadOptions, transport: worker,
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
      return request({ v: 1, type: 'call', id: crypto.randomUUID(), sessionId, turnId, callId, action, args, config: wireConfig }, onApproval);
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
    runtime_loaded: false, native_call_verified: false, platform: 'windows',
    runtime_version: runtime.version, runtime_path: runtime.root, codex_cli_path: runtime.codexCliPath,
    connection: 'local-package', app_approval: 'dsh-session',
    note: '已定位本机 Computer Use 运行时与 codex.exe。',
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
  assert.equal((await handle.call('list_windows')).type, 'result');
  const ended = await handle.turnEnded();
  assert.deepEqual(ended.result, { ran: 1, errors: ['无法关闭 Codex 原生 Computer Use 连接。'] });
  assert.equal(globalThis.nodeRepl, undefined);
  assert.equal(await handle.shutdown(), 1);
  assert.equal(closes, 1);
});

test('P9-04/P8-04 IPC 动作表覆盖 js、paste 与全部旧离散动作', () => {
  const wire = { timeoutMs: 5000, approvalTimeoutMs: 5000, allowedApps: [], observationTtlMs: 120000, warmHelper: false };
  for (const action of ['js', 'status', ...READ_ACTIONS, ...INPUT_ACTIONS]) {
    assert.doesNotThrow(() => validateHostMessage({
      v: 1, type: 'call', id: 'call-id', sessionId: 'session-a', turnId: 'turn-a', callId: 'tool-call', action, args: {}, config: wire,
    }, 'computer'), `IPC 必须接受电脑动作 ${action}`);
  }
  assert.ok(INPUT_ACTIONS.includes('paste'), 'P8-04 的 paste 动作必须保留在离散动作表内');
});

test('P9-04 私有 CODEX_HOME 的 plugins=false 按语义校验，容忍原生重写注入的 notify 钩子', () => {
  assert.equal(pluginsDisabled('[features]\nplugins = false\n'), true);
  assert.equal(pluginsDisabled('[features]\r\nplugins = false\r\n'), true);
  // 原生 Codex 运行时会自己前置 notify（驱动 end_turn）并保留 [features] 表。
  assert.equal(pluginsDisabled(`notify = ['C:\\app\\codex-computer-use.exe', "turn-ended"]\n\n[features]\nplugins = false\n`), true);
  assert.equal(pluginsDisabled('[features]\nplugins = false # 必需\n'), true);
  assert.equal(pluginsDisabled('[features]\nplugins = true\n'), false);
  assert.equal(pluginsDisabled('[features]\n# plugins = false\n'), false, '被注释掉的设置不算生效');
  assert.equal(pluginsDisabled('[other]\nplugins = false\n'), false, '只认 [features] 表');
  assert.equal(pluginsDisabled('plugins = false\n'), false, '顶层键不算 [features]');
  assert.equal(pluginsDisabled(''), false);
  assert.equal(pluginsDisabled(undefined), false);
});

function replFixture({ warmHelper = false } = {}) {
  const state = { executed: [], ended: [], closes: 0 };
  const repl = {
    async execute(code, options) {
      state.executed.push({ code, ...options });
      return {
        ok: true, has_result: true, result: code, outputs: [], screenshots: [], action: 'list_apps',
        capabilities: { protocol: 'window2', paste: false, disable_diff: false }, reset_performed: false,
      };
    },
    status: () => ({ runtime_loaded: true, note: 'offline repl fixture' }),
    async runTurnEnded(message) { state.ended.push(message); return { ran: 1, errors: [] }; },
    close() { state.closes += 1; },
  };
  return { repl, state, config: { ...config, warmHelper } };
}

test('P9-04 warmHelper=false：turn-ended 先跑 end_turn 再关闭 REPL，后续调用与关闭都幂等', async t => {
  const f = replFixture();
  const handle = memoryWorker(t, { loadCua: async () => f.repl, config: f.config });
  const ran = await handle.call('js', { code: 'const { sky } = await import("@oai/sky"); await sky.list_apps()' });
  assert.equal(ran.type, 'result');
  assert.equal(ran.value.ok, true);
  assert.equal(ran.value.action, 'list_apps', '最近一次 sky 动作必须透传给 ActivityRow');
  assert.deepEqual(f.state.executed.map(entry => entry.code), ['const { sky } = await import("@oai/sky"); await sky.list_apps()']);

  const ended = await handle.turnEnded();
  assert.equal(ended.type, 'turn-ended-result');
  assert.deepEqual(ended.result, { ran: 1, errors: [] });
  assert.equal(f.state.ended.length, 1);
  assert.deepEqual(
    { sessionId: f.state.ended[0].sessionId, turnId: f.state.ended[0].turnId },
    { sessionId: 'session-a', turnId: 'turn-a' },
  );
  assert.equal(f.state.closes, 1, '冷模式必须在轮结束时关闭 REPL，让 worker 进程干净退出');

  const late = await handle.call('js', { code: '1' });
  assert.equal(late.type, 'error');
  assert.equal(late.code, ERROR_CODES.WORKER_STOPPED);
  assert.equal(await handle.shutdown(), 0);
  assert.equal(f.state.closes, 1);
  assert.deepEqual(handle.exitCodes, [0]);
});

test('P9-04 warmHelper=true：turn-ended 只跑 end_turn，同 owner 下一轮复用同一 REPL，仅在 shutdown 关闭', async t => {
  const f = replFixture({ warmHelper: true });
  const handle = memoryWorker(t, { loadCua: async () => f.repl, config: f.config });
  assert.equal((await handle.call('js', { code: '1' })).type, 'result');

  assert.deepEqual((await handle.turnEnded('session-a', 'turn-a')).result, { ran: 1, errors: [] });
  assert.equal(f.state.closes, 0, '暖模式不得在轮结束时关闭 REPL');

  const next = await handle.call('js', { code: '2' }, { turnId: 'turn-b' });
  assert.equal(next.type, 'result');
  assert.equal(next.value.result, '2');
  assert.deepEqual((await handle.turnEnded('session-a', 'turn-b')).result, { ran: 1, errors: [] });
  assert.equal(f.state.closes, 0);
  assert.deepEqual(f.state.ended.map(entry => entry.turnId), ['turn-a', 'turn-b']);

  assert.equal(await handle.shutdown(), 0);
  assert.equal(f.state.closes, 1, '最终清理由 worker 进程退出触发一次 REPL 关闭');
  assert.deepEqual(handle.exitCodes, [0]);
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
  assert.equal(status.runtime_loaded, false);
  assert.equal(status.runtime_version, '0.7.26-fork');
  assert.equal(status.runtime_path, f.skyDir);
  assert.equal(status.codex_cli_path, f.codexPath);
  await assert.rejects(access(join(f.skyDir, 'imported.json')), { code: 'ENOENT' });
  const firstChild = pool.owner.channel.child;

  const listed = await pool.call(sessionId, 'list_windows', {}, callOptions(f, turnId, 'list'));
  assert.equal(await readFile(join(f.skyDir, 'imported.json'), 'utf8'), '[features]\nplugins = false\n');
  const loadedStatus = await pool.call(sessionId, 'status', {}, callOptions(f, turnId, 'status-loaded'));
  assert.equal(loadedStatus.runtime_loaded, true);
  assert.equal(loadedStatus.native_call_verified, true);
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
  assert.equal((await pool.call(sessionId, 'status', {}, callOptions(f, nextTurn, 'status-2'))).runtime_loaded, false);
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
