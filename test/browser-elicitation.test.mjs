import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserAccessApprover, createElicitationHandler, isFullAccessNoApproval } from '../src/browser/elicitation.mjs';
import { authorizeToolCall, requestSandboxEscalation } from '../src/shared/approval.mjs';

const exec = (id = 'session-a', signal = new AbortController().signal) => ({
  agent: { session: { id } }, signal, callId: 'call-a', name: 'codex_browser_js',
});
const originRequest = {
  message: 'Allow Microsoft Edge to access https://example.test?',
  meta: { tool_name: 'access_browser_origin', origin: 'https://example.test', connector_name: 'Microsoft Edge', persist: 'always' },
};
const riskyRequest = { message: 'Allow the WebMCP call?', meta: { tool_name: 'webmcp_call', origin: 'https://example.test' } };
const unsupported = { action: 'cancel', meta: { 'openai/client_unsupported': true } };

function questions(t, select, approval, sandboxMode = 'danger-full-access') {
  const ask = t.mock.fn(async ({ questions: [question] }) => ({ answers: [select(question)] }));
  return {
    ask,
    ctx: { sandboxPolicy: { resolve: () => ({ mode: sandboxMode }) }, get: key => ({ approval, userQuestions: { ask } })[key] },
  };
}

function answer(question, selected, extra) {
  return { id: question.id, selected, ...extra };
}

test('Browser Access respects explicit denial, session scopes and turn cleanup', async t => {
  let choice = 'reject';
  const { ctx, ask } = questions(t, question => {
    assert.match(question.id, /^cxu-browser-access-/);
    assert.equal(question.intent.kind, 'approval');
    return answer(question, [question.intent[choice]]);
  });
  const approve = createBrowserAccessApprover(ctx);
  const request = (sessionId, turnId) => approve(exec(sessionId), { sessionId, turnId });
  await assert.rejects(request('a', 't1'), { code: 'USER_DENIED' });
  choice = 'approve';
  assert.deepEqual(await request('a', 't1'), { allowed: true, scope: 'session' });
  await approve.clearTurn('a', 't1');
  assert.deepEqual(await request('a', 't2'), { allowed: true, scope: 'session' });
  assert.equal(ask.mock.callCount(), 2);
  assert.equal(ask.mock.calls.at(-1).arguments[0].questions[0].intent.always, undefined);
  choice = 'reject';
  await approve.store.grantBrowserAccessSession('b', 't1');
  assert.deepEqual(await request('b', 't1'), { allowed: true, scope: 'turn' });
  await approve.clearTurn('b', 't1');
  await assert.rejects(request('b', 't1'), { code: 'USER_DENIED' });
  await approve.clearSession('a');
  await assert.rejects(request('a', 't2'), { code: 'USER_DENIED' });
  assert.equal(ask.mock.callCount(), 4);
});

test('Browser Access accepts current and legacy config with explicit false taking priority', async t => {
  const { ctx, ask } = questions(t, q => answer(q, [q.intent.reject]));
  const identity = { sessionId: 'session-a', turnId: 'turn-a' };
  for (const config of [{ autoApprove: { browserAccess: true } }, { autoApproveBrowserAccess: true }]) {
    const approve = createBrowserAccessApprover(ctx, config);
    assert.deepEqual(await approve(exec(), identity), { allowed: true, scope: 'config' });
    await assert.rejects(approve(exec('other'), identity), { code: 'BROWSER_ACCESS_DENIED' });
    await assert.rejects(approve(exec(), { ...identity, turnId: ' ' }), { code: 'BROWSER_ACCESS_DENIED' });
    await assert.rejects(approve(exec('session-a', AbortSignal.abort()), identity), { name: 'AbortError' });
  }
  assert.equal(ask.mock.callCount(), 0);
  await assert.rejects(createBrowserAccessApprover(ctx, {
    autoApprove: { browserAccess: false }, autoApproveBrowserAccess: true,
  })(exec(), identity), { code: 'USER_DENIED' });
  assert.equal(ask.mock.callCount(), 1);
});

test('elicitation uses cxu approval cards and marks only verified decisions as reviewed by the user', async t => {
  let choose = q => answer(q, [q.intent.approve]);
  const { ctx, ask } = questions(t, q => choose(q));
  const handle = createElicitationHandler(ctx);
  assert.deepEqual(await handle(exec(), originRequest), {
    action: 'accept', meta: { approvals_reviewer: 'user', persist: 'session' },
  });
  const askArgs = ask.mock.calls[0].arguments[0];
  const [site] = askArgs.questions;
  assert.match(site.id, /^cxu-site-/);
  assert.equal(site.intent.kind, 'approval');
  assert.ok(site.detail.includes('https://example.test'));
  assert.ok(!Object.hasOwn(askArgs, 'wait'));
  assert.equal(site.intent.always, undefined);
  assert.deepEqual(await handle(exec(), originRequest), { action: 'accept' });
  assert.equal(ask.mock.callCount(), 1);
  const invalidOrigin = { ...originRequest, meta: { ...originRequest.meta, origin: 'file:///example' } };
  assert.deepEqual(await handle(exec(), invalidOrigin), { action: 'accept', meta: { approvals_reviewer: 'user' } });
  choose = q => answer(q, [q.intent.reject]);
  assert.deepEqual(await handle(exec(), riskyRequest), { action: 'decline', meta: { approvals_reviewer: 'user' } });
  const risky = ask.mock.calls.at(-1).arguments[0].questions[0];
  assert.match(risky.id, /^cxu-browser-confirm-/);
  assert.equal(risky.intent.kind, 'approval');
  assert.equal(risky.options.length, 2);
  for (const invalid of [
    q => answer(q, []),
    q => answer(q, [q.intent.approve], { id: 'other' }),
    q => answer(q, [q.intent.approve], { custom: 'yes' }),
    q => answer(q, ['允许本次会话']),
  ]) {
    choose = invalid;
    assert.deepEqual(await handle(exec(), riskyRequest), { action: 'cancel' });
  }
  const count = ask.mock.callCount();
  assert.deepEqual(await handle(exec('session-a', AbortSignal.abort()), originRequest), { action: 'cancel' });
  assert.equal(ask.mock.callCount(), count);
  assert.deepEqual(await createElicitationHandler({})(exec(), riskyRequest), { action: 'cancel' });
});

test('browser_auth, email OTP and form schemas return unsupported without asking', async t => {
  const { ctx, ask } = questions(t, () => assert.fail('credential request reached UI'), { config: { policy: 'never' } });
  const handle = createElicitationHandler(ctx, { autoApprove: { browserAccess: true } });
  for (const request of [
    { meta: { ...originRequest.meta, codex_approval_kind: 'browser_auth' } },
    { meta: { ...originRequest.meta, codex_approval_kind: 'browser_email_otp' } },
    { ...originRequest, requestedSchema: { type: 'object', properties: { code: { type: 'string' } } } },
    { requestedSchema: { anyOf: [{ type: 'object', required: ['code'] }] } },
  ]) {
    assert.deepEqual(await handle(exec(), request), unsupported);
  }
  assert.equal(ask.mock.callCount(), 0);
});

test('full access with approval=never auto-allows browser access and sites but keeps confirm and non-site prompts', async t => {
  let override = 'never';
  const policy = { config: { policy: 'never' }, overrideOf: () => override };
  const { ctx, ask } = questions(t, q => answer(q, [q.intent.reject]), policy);
  const identity = { sessionId: 'session-a', turnId: 'turn-a' };
  const approve = createBrowserAccessApprover(ctx);
  const handle = createElicitationHandler(ctx);
  assert.equal(isFullAccessNoApproval(ctx, exec()), true);
  assert.equal(isFullAccessNoApproval(ctx, {}), false);
  assert.deepEqual(await approve(exec(), identity), { allowed: true, scope: 'policy' });
  assert.deepEqual(await handle(exec(), originRequest), { action: 'accept' });
  assert.equal(ask.mock.callCount(), 0);
  for (const request of [
    { meta: { ...originRequest.meta, codex_approval_kind: 'browser_auth' } },
    { meta: { ...originRequest.meta, codex_approval_kind: 'browser_email_otp' } },
    { ...originRequest, requestedSchema: { type: 'object', properties: { code: { type: 'string' } } } },
  ]) assert.deepEqual(await handle(exec(), request), unsupported);
  await assert.rejects(authorizeToolCall(ctx, exec(), {
    surface: 'browser', action: 'js', confirm: true, reason: '确认提交',
  }), { code: 'USER_DENIED' });
  assert.match(ask.mock.calls.at(-1).arguments[0].questions[0].id, /^cxu-confirm-/);
  assert.deepEqual(await handle(exec(), riskyRequest), { action: 'decline', meta: { approvals_reviewer: 'user' } });
  assert.equal(ask.mock.callCount(), 2);
  override = 'ask';
  assert.equal(isFullAccessNoApproval(ctx, exec()), false);
  await assert.rejects(approve(exec(), identity), { code: 'USER_DENIED' });
  assert.deepEqual(await handle(exec(), originRequest), { action: 'decline', meta: { approvals_reviewer: 'user' } });
  assert.equal(ask.mock.callCount(), 4);
  override = undefined;
  assert.equal(isFullAccessNoApproval(ctx, exec()), true);
  const restricted = questions(t, q => answer(q, [q.intent.reject]), policy, 'workspace-write');
  assert.equal(isFullAccessNoApproval(restricted.ctx, exec()), false);
  await assert.rejects(createBrowserAccessApprover(restricted.ctx)(exec(), identity), { code: 'USER_DENIED' });
  assert.deepEqual(await createElicitationHandler(restricted.ctx)(exec(), originRequest),
    { action: 'decline', meta: { approvals_reviewer: 'user' } });
  assert.equal(restricted.ask.mock.callCount(), 2);
  for (const config of [{ autoApprove: { sites: true } }, { autoApproveSites: true }]) {
    assert.deepEqual(await createElicitationHandler(restricted.ctx, config)(exec(), originRequest), { action: 'accept' });
  }
  assert.equal(restricted.ask.mock.callCount(), 2);
});

test('shared sandbox escalation preserves browser tool identity and rejects unavailable or denied approval', async () => {
  const args = { effectiveMode: 'workspace-write', justification: 'connect Edge' };
  const current = exec();
  const context = { agent: current.agent, toolName: current.name, callId: current.callId };
  assert.equal(await requestSandboxEscalation({ ...args, effectiveMode: 'danger-full-access' }, context), 'danger-full-access');
  assert.equal(await requestSandboxEscalation(args, { ...context, approver: { async request(request) {
    assert.equal(request.toolName, current.name);
    assert.equal(request.callId, current.callId);
    assert.match(request.reason, /connect Edge/);
    return 'allowed-once';
  } } }), 'danger-full-access');
  await assert.rejects(requestSandboxEscalation(args, { ...context, approver: { request: async () => 'rejected' } }), {
    code: 'SANDBOX_ESCALATION_REJECTED',
  });
  await assert.rejects(requestSandboxEscalation(args, context), { code: 'SANDBOX_ESCALATION_UNAVAILABLE' });
});
