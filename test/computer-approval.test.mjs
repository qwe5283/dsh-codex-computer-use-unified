import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppApprover, installAppApprovalHook } from '../src/computer/app-consent.mjs';
import { authorizeToolCall } from '../src/shared/approval.mjs';
import { ERROR_CODES } from '../src/shared/errors.mjs';

const allow = '允许本次会话';
const app = { app: 'test.exe', displayName: 'Test' };
const exec = id => ({ agent: { session: { id } }, signal: new AbortController().signal, callId: 'call', name: 'codex_computer_read' });
const questions = ask => ({ get: key => key === 'userQuestions' ? { ask } : undefined });
const response = (id, selected) => ({ answers: [{ id, selected }] });

test('人工许可按会话与应用缓存，支持清理，审批卡带结构化主体', async () => {
  let requests = 0;
  let decision = '拒绝';
  const ids = new Set();
  const approve = createAppApprover(questions(async ({ questions: [prompt] }) => {
    requests++;
    assert.match(prompt.id, /^cxu-app-/);
    ids.add(prompt.id);
    assert.match(prompt.question, /本次 DSH 会话/);
    assert.equal(prompt.intent.kind, 'approval');
    assert.equal(prompt.intent.approve, allow);
    assert.equal(prompt.intent.reject, '拒绝');
    assert.equal(prompt.intent.always, undefined);
    assert.deepEqual(Object.keys(prompt.intent.subject), ['name', 'icon']);
    assert.equal(prompt.intent.subject.name, 'Test');
    assert.match(prompt.intent.subject.icon, /^data:image\/svg\+xml,/);
    assert.equal(prompt.intent.display.approve.en, 'Allow for conversation');
    assert.ok(prompt.intent.display.detail.en.includes(requests === 4 ? 'other.exe' : 'test.exe'));
    return response(prompt.id, [decision]);
  }));
  assert.equal(await approve(exec('a'), app), false);
  decision = allow;
  assert.equal(await approve(exec('a'), app), true);
  assert.equal(await approve(exec('a'), app), true);
  assert.equal(requests, 2);
  assert.equal(await approve(exec('b'), app), true);
  assert.equal(await approve(exec('a'), { ...app, app: 'other.exe' }), true);
  assert.equal(requests, 4);
  approve.clear('a');
  assert.equal(await approve(exec('a'), app), true);
  assert.equal(await approve(exec('b'), app), true);
  assert.equal(requests, 5);
  assert.equal(ids.size, requests);
});

test('跳过、自由文本、错误标识和重复回答均不构成批准', async () => {
  for (const answer of [
    id => response(id, []),
    id => ({ answers: [{ id, selected: [allow], custom: '拒绝' }] }),
    id => ({ answers: [{ id, selected: [allow], custom: '' }] }),
    () => response('wrong', [allow]),
    id => ({ answers: [{ id, selected: [allow] }, { id, selected: [allow] }] }),
    id => response(id, [allow, '拒绝']),
    id => response(id, ['允许']),
  ]) {
    const approve = createAppApprover(questions(async ({ questions: [prompt] }) => answer(prompt.id)));
    assert.equal(await approve(exec('a'), app), false);
  }
});

test('取消后到达的回答不缓存，已有许可也不能放行已取消请求', async () => {
  let count = 0;
  const cancel = new AbortController();
  const approve = createAppApprover(questions(async ({ questions: [prompt] }) => {
    count++;
    if (count === 1) cancel.abort();
    return response(prompt.id, [allow]);
  }));
  const aborted = { ...exec('a'), signal: cancel.signal };
  await assert.rejects(approve(aborted, app), { code: ERROR_CODES.CALL_ABORTED });
  assert.equal(await approve(exec('a'), app), true);
  await assert.rejects(approve(aborted, app), { code: ERROR_CODES.CALL_ABORTED });
  assert.equal(count, 2);
});

test('审批等待优先采用 computer.approvalTimeoutMs，并独立于工具超时', async () => {
  let questionSignal;
  const ctx = questions(({ signal }) => {
    questionSignal = signal;
    return new Promise(() => {});
  });
  const start = performance.now();
  const approve = createAppApprover(ctx, { timeoutMs: 5, approvalTimeoutMs: 0, computer: { approvalTimeoutMs: 50 } });
  await assert.rejects(approve(exec('a'), app), { code: ERROR_CODES.APPROVAL_TIMEOUT });
  assert(questionSignal.aborted);
  assert(performance.now() - start >= 30);
  const legacy = createAppApprover(ctx, { timeoutMs: 10000, approvalTimeoutMs: 10 });
  await assert.rejects(legacy(exec('a'), app), { code: ERROR_CODES.APPROVAL_TIMEOUT });
});

test('缺少审批入口或会话时报错，应用授权失败关闭', async () => {
  const approve = createAppApprover({ get: () => undefined });
  await assert.rejects(approve(exec('a'), app), { code: ERROR_CODES.APPROVAL_UNAVAILABLE });
  const automatic = createAppApprover(undefined, { autoApprove: { apps: true } });
  await assert.rejects(automatic({}, app), { code: ERROR_CODES.APPROVAL_UNAVAILABLE });
  await assert.rejects(automatic(exec('a'), { ...app, app: 'computer-audio' }), { code: ERROR_CODES.INVALID_ARGUMENT });
});

test('完全权限的 never 自动放行常规应用，敏感应用硬拦截且其他模式仍需人工授权', async () => {
  let mode = 'danger-full-access';
  let policy = 'never';
  let requests = 0;
  const ctx = {
    sandboxPolicy: { resolve: () => ({ mode }) },
    get: key => key === 'approval' ? { overrideOf: () => policy, config: { policy: 'never' } }
      : { ask: async ({ questions: [prompt] }) => { requests++; return response(prompt.id, ['拒绝']); } },
  };
  const approve = createAppApprover(ctx);
  assert.equal(await approve(exec('a'), app), true);
  assert.equal(requests, 0);
  for (const sensitive of ['1Password.exe', 'LockApp.exe', 'consent.exe']) {
    await assert.rejects(approve(exec('a'), { app: sensitive, displayName: sensitive }), { code: ERROR_CODES.INVALID_ARGUMENT });
  }
  assert.equal(requests, 0);
  policy = 'ask';
  assert.equal(await approve(exec('a'), app), false);
  mode = 'workspace-write';
  policy = 'never';
  assert.equal(await approve(exec('a'), app), false);
  mode = 'read-only';
  assert.equal(await approve(exec('a'), app), false);
  assert.equal(requests, 3);
  for (const config of [{ autoApproveApps: true }, { autoApprove: { apps: true } }]) {
    assert.equal(await createAppApprover(ctx, config)(exec('a'), app), true);
  }
  assert.equal(requests, 3);
});

test('敏感应用优先于持久授权与自动批准，普通应用不误杀', async () => {
  const permissionStore = {
    persistentAvailable: true,
    async checkApp() { return 'always'; },
  };
  const approve = createAppApprover(undefined, { autoApprove: { apps: true } }, { permissionStore });
  for (const sensitive of ['1Password.exe', 'KeePassXC.exe', 'CredentialUIBroker.exe', 'LockApp.exe', 'consent.exe']) {
    await assert.rejects(approve(exec('a'), { app: sensitive, displayName: sensitive }), { code: ERROR_CODES.INVALID_ARGUMENT });
  }
  await assert.rejects(approve(exec('a'), { app: 'safe.exe', displayName: 'Microsoft Authenticator' }), { code: ERROR_CODES.INVALID_ARGUMENT });
  for (const ordinary of ['mspaint.exe', 'notepad.exe', 'Code.exe']) {
    assert.equal(await approve(exec('a'), { app: ordinary, displayName: ordinary }), true);
  }
});

test('原生 hook 只转发应用请求，且只接受字面值 true', async () => {
  const received = [];
  let decision = false;
  const uninstall = installAppApprovalHook(async request => { received.push(request); return decision; });
  const request = { meta: { connector_id: 'computer-use', tool_params: { app: 'test.exe' } } };
  try {
    assert.deepEqual(globalThis.nodeRepl.config, {});
    assert.deepEqual(globalThis.nodeRepl.requestMeta, {});
    assert.deepEqual(await globalThis.nodeRepl.createElicitation(request), { action: 'decline' });
    decision = 'yes';
    assert.deepEqual(await globalThis.nodeRepl.createElicitation(request), { action: 'decline' });
    decision = true;
    assert.deepEqual(await globalThis.nodeRepl.createElicitation({ meta: { ...request.meta,
      tool_params_display: [null, { name: 'app', value: 'Test' }] } }), { action: 'accept' });
    assert.deepEqual(received, [{ ...app, displayName: app.app }, { ...app, displayName: app.app }, app]);
  } finally { uninstall(); }
  assert.equal(globalThis.nodeRepl, undefined);
});

test('原生 hook 拒绝非应用、空 ID、音频与已有 nodeRepl', async () => {
  globalThis.nodeRepl = null;
  try {
    assert.throws(() => installAppApprovalHook(() => true), { code: ERROR_CODES.NODE_REPL_ADAPTER_FAILED });
    assert.equal(globalThis.nodeRepl, null);
  } finally { delete globalThis.nodeRepl; }
  const uninstall = installAppApprovalHook(() => assert.fail('无效授权请求不能转发'));
  try {
    for (const meta of [undefined, { connector_id: 'other', tool_params: { app: 'test.exe' } },
      ...['', ' ', 'computer-audio', 1, undefined].map(appId => ({ connector_id: 'computer-use', tool_params: { app: appId } }))]) {
      await assert.rejects(globalThis.nodeRepl.createElicitation({ meta }), { code: ERROR_CODES.USER_DENIED });
    }
    assert.throws(() => installAppApprovalHook(() => true), { code: ERROR_CODES.NODE_REPL_ADAPTER_FAILED });
  } finally { uninstall(); }
});

test('完全权限下应用自动批准也无法绕过当次确认', async () => {
  let count = 0;
  const ctx = {
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    get: key => {
      assert.equal(key, 'userQuestions');
      return { ask: async ({ questions: [prompt] }) => { count++; return response(prompt.id, ['取消']); } };
    },
  };
  await assert.rejects(authorizeToolCall(ctx, exec('a'), {
    surface: 'computer', action: 'click', confirm: true, reason: '确认操作',
  }, { autoApproveApps: true }), { code: ERROR_CODES.USER_DENIED });
  assert.equal(count, 1);
});

test('受限沙箱缺少提权入口时不会继续请求确认或执行动作', async () => {
  const ctx = { sandboxPolicy: { resolve: () => ({ mode: 'read-only' }) }, get: key => {
    assert.equal(key, 'approval');
    return undefined;
  } };
  await assert.rejects(authorizeToolCall(ctx, exec('a'), { surface: 'computer', action: 'list_windows' }),
    { code: ERROR_CODES.SANDBOX_ESCALATION_UNAVAILABLE });
});
