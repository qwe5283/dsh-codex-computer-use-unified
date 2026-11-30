import assert from 'node:assert/strict';
import test from 'node:test';
import { askUserChoice, authorizeToolCall, createSessionGrantStore, requestConsent, requestSandboxEscalation } from '../src/shared/approval.mjs';

const prompt = { question: 'Proceed?', allow: 'Allow', reject: 'Reject' };
const exec = (signal = new AbortController().signal) => ({ agent: { session: { id: 'session-a' } }, signal, name: 'tool', callId: 'tool-1' });
const answer = (request, selected) => ({ answers: [{ id: request.questions[0].id, selected }] });
const makeCtx = (ask, mode = 'danger-full-access', request) => ({
  get: name => ({ userQuestions: ask && { ask }, approval: { config: { policy: 'never' }, request } })[name],
  sandboxPolicy: { resolve: () => ({ mode }) },
});

for (const mode of ['workspace-write', 'danger-full-access']) {
  test(`confirm remains blocking and independent of approval policy in ${mode}`, async () => {
    const opened = Promise.withResolvers();
    const response = Promise.withResolvers();
    const order = [];
    const ctx = makeCtx(request => { order.push('ask'); opened.resolve(request); return response.promise; }, mode,
      async () => { order.push('escalation'); return 'allowed-once'; });
    let authorized = false;
    const run = authorizeToolCall(ctx, exec(), { surface: 'computer', action: 'click', confirm: true }, { autoApprove: { apps: true } })
      .then(() => { authorized = true; });
    const request = await opened.promise;
    assert.deepEqual(order, mode === 'workspace-write' ? ['escalation', 'ask'] : ['ask']);
    assert.equal(authorized, false);
    assert.equal(Object.hasOwn(request, 'wait'), false);
    assert.match(request.questions[0].id, /^cxu-confirm-/);
    const { intent } = request.questions[0];
    assert.equal(intent.kind, 'approval');
    assert.equal(intent.approve, '确认执行');
    assert.equal(intent.reject, '取消');
    assert.equal(intent.always, undefined);
    assert.equal(intent.display.approve.en, 'Confirm action');
    assert.equal(intent.subject.name, 'Codex Computer Use');
    response.resolve(answer(request, ['确认执行']));
    await run;
    assert.equal(authorized, true);
  });
}

test('approval intent forwards matching labels, subject and localized display', async () => {
  const subject = { name: 'App', detail: 'must be discarded' };
  const display = { approve: { en: 'Allow', zh: '允许' } };
  const chosen = await askUserChoice(makeCtx(request => {
    const question = request.questions[0];
    assert.match(question.id, /^cxu-test-/);
    assert.equal(question.multiSelect, false);
    assert.deepEqual(question.intent, { kind: 'approval', approve: 'Allow', reject: 'Reject', always: 'Always', subject: { name: 'App' }, display });
    return answer(request, ['Always']);
  }), exec(), { question: 'Proceed?', approve: 'Allow', reject: 'Reject', always: 'Always', subject, display, idPrefix: 'test' });
  assert.equal(chosen, 'Always');
});

test('skip, reject, forged id, multi-select, custom and malformed answers fail closed', async () => {
  for (const makeAnswer of [
    request => answer(request, []), request => answer(request, ['Reject']), request => answer(request, ['allow']),
    request => answer(request, ['Allow', 'Reject']), request => answer(request, 'Allow'),
    request => ({ answers: [{ ...answer(request, ['Allow']).answers[0], custom: '' }] }),
    () => ({ answers: [{ id: 'other', selected: ['Allow'] }] }),
    () => ({ answers: { 0: null, length: 1 } }), () => undefined,
  ]) assert.equal(await requestConsent(makeCtx(makeAnswer), exec(), prompt), false);
  await assert.rejects(authorizeToolCall(makeCtx(request => answer(request, ['取消'])), exec(), {
    surface: 'browser', action: 'js', confirm: true,
  }), { code: 'USER_DENIED' });
});

test('missing or refusing question service, timeout and external abort fail closed', async () => {
  await assert.rejects(requestConsent(makeCtx(undefined), exec(), prompt), { code: 'APPROVAL_UNAVAILABLE' });
  await assert.rejects(requestConsent(makeCtx(() => { throw new Error('NO_PROVIDER'); }), exec(), prompt), { code: 'APPROVAL_UNAVAILABLE' });
  await assert.rejects(requestConsent(makeCtx(() => new Promise(() => {})), exec(), prompt, { approvalTimeoutMs: 5 }), { code: 'APPROVAL_TIMEOUT' });
  const opened = Promise.withResolvers();
  const late = Promise.withResolvers();
  const controller = new AbortController();
  const pending = requestConsent(makeCtx(request => { opened.resolve(request); return late.promise; }), exec(controller.signal), prompt);
  const request = await opened.promise;
  const rejection = assert.rejects(pending, { code: 'CALL_ABORTED' });
  controller.abort();
  assert.equal(request.signal.aborted, true);
  late.resolve(answer(request, ['Allow']));
  await rejection;
});

test('sandbox escalation maps the four legacy errors and approves only allowed-once', async () => {
  const args = { effectiveMode: 'workspace-write', justification: 'test' };
  const context = { agent: exec().agent, toolName: 'tool', callId: 'tool-1' };
  assert.equal(await requestSandboxEscalation({ ...args, effectiveMode: 'danger-full-access' }, context), 'danger-full-access');
  await assert.rejects(requestSandboxEscalation({ ...args, requestedMode: 'read-only' }, context), { code: 'SANDBOX_ESCALATION_INVALID_ARGUMENT' });
  await assert.rejects(requestSandboxEscalation(args, context), { code: 'SANDBOX_ESCALATION_UNAVAILABLE' });
  for (const [decision, code] of [['cancelled', 'SANDBOX_ESCALATION_CANCELLED'], ['rejected', 'SANDBOX_ESCALATION_REJECTED'], ['allowed-always', 'SANDBOX_ESCALATION_UNAVAILABLE']]) {
    await assert.rejects(requestSandboxEscalation(args, { ...context, approver: { request: async () => decision } }), { code });
  }
  assert.equal(await requestSandboxEscalation(args, { ...context, approver: { request: async request => {
    assert.equal(request.callId, 'tool-1');
    assert.match(request.reason, /danger-full-access/);
    return 'allowed-once';
  } } }), 'danger-full-access');
});

test('session and turn authorization are scoped, revocable and bounded', () => {
  const store = createSessionGrantStore({ maxSessions: 2 });
  store.grant('a', 'site');
  store.grant('a', 'app', 'one');
  assert.equal(store.has('a', 'site', 'two'), true);
  assert.equal(store.has('a', 'app', 'two'), false);
  assert.equal(store.has('a', 'app', 'one'), true);
  store.clearTurn('a', 'one');
  assert.equal(store.has('a', 'app', 'one'), false);
  store.grant('b', 'site', 'one');
  store.grant('c', 'site');
  assert.equal(store.has('a', 'site'), false);
  store.clearSession('b');
  assert.equal(store.has('b', 'site', 'one'), false);
  store.clear();
  assert.equal(store.has('c', 'site'), false);
});
