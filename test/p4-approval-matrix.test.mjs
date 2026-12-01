import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { BrowserAccessBroker } from '../src/browser/access-broker.mjs';
import { createUnifiedPlugin } from '../src/index.mjs';
import { authorizeToolCall, SUBJECT_ICONS } from '../src/shared/approval.mjs';

const app = { app: 'Case.exe', displayName: 'Case' };
const site = { message: 'Allow access to example.test?', meta: { tool_name: 'access_browser_origin', origin: 'https://example.test', persist: 'always' } };
const highRisk = { message: 'Allow the WebMCP call?', meta: { tool_name: 'webmcp_call', persist: 'always', connector_name: 'Browser' } };
const unsupported = [
  { ...site, meta: { ...site.meta, codex_approval_kind: 'browser_auth' } },
  { ...site, meta: { ...site.meta, codex_approval_kind: 'browser_email_otp' } },
  { ...site, requestedSchema: { type: 'object', properties: { value: { type: 'string' } } } },
];
const run = id => ({ agent: { session: { id } }, callId: 'call', name: 'tool', signal: new AbortController().signal });
const browserIdentity = id => ({ sessionId: id, turnId: 'turn-1', backends: 'edge' });
const reviewedSession = { action: 'accept', meta: { approvals_reviewer: 'user', persist: 'session' } };

async function fixture(t, mode, policy) {
  const dir = await mkdtemp(join(tmpdir(), 'cxu-approval-matrix-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let state;
  const storageDomain = { async open({ global }) { return {
    global: { get: () => global.schema.parse(state ?? global.initial), async set(next) { state = global.schema.parse(next); } },
    async close() {},
  }; } };
  const prompts = [];
  const execution = [];
  const workerStops = [];
  let choice = 'approve';
  let computerRunning = false;
  let browserRunning = false;
  const services = {
    storageDomain, profileContext: { dir }, approval: { config: { policy }, async request() { execution.push('escalate'); return 'allowed-once'; } },
    userQuestions: { async ask({ questions: [q] }) {
      prompts.push(q);
      execution.push(q.id);
      return { answers: [{ id: q.id, selected: [q.intent[choice]] }] };
    } },
  };
  const tools = new Map();
  const ctx = {
    get: key => services[key], sandboxPolicy: { resolve: () => ({ mode }) },
    tools: { get: key => tools.get(key), register: tool => tools.set(tool.name, tool) },
    attachments: {}, on() {}, effect() {},
  };
  const load = () => createUnifiedPlugin(ctx, { __dataDir: dir }, {
    computerPool: { async stopAll() { computerRunning = false; workerStops.push('computer'); return true; } },
    browserPool: { async stopAll() { browserRunning = false; workerStops.push('browser'); return 1; } },
  });
  return { ctx, load, prompts, execution, workerStops, choose(value) { choice = value; },
    activate() { computerRunning = true; browserRunning = true; },
    get workers() { return [computerRunning, browserRunning]; }, get state() { return state; },
  };
}

function checkCard(question, id, icon, persistent) {
  assert.match(question.id, new RegExp(`^${id}-`));
  assert.deepEqual(Object.keys(question.intent.subject), ['name', 'icon']);
  assert.equal(question.intent.subject.icon, icon);
  assert.equal(question.intent.always, persistent ? '始终允许' : undefined);
  assert.equal(question.options.length, persistent ? 3 : 2);
  for (const field of ['question', 'detail', 'approve']) {
    assert(question.intent.display[field].zh.trim());
    assert(question.intent.display[field].en.trim());
  }
}

for (const mode of ['workspace-write', 'danger-full-access']) {
  // danger-full-access + never auto-approves ordinary consent (D22) and has a dedicated test below.
  for (const policy of mode === 'danger-full-access' ? ['ask'] : ['ask', 'never']) {
    test(`P4 approval matrix: ${mode}, ${policy}`, async t => {
      const f = await fixture(t, mode, policy);
      const runtime = f.load();
      const exec = run('one');
      const broker = new BrowserAccessBroker();
      assert.equal(broker.hasValidGrant('one', 'turn-1'), false);

      for (const surface of ['computer', 'browser']) {
        const start = f.execution.length;
        await authorizeToolCall(f.ctx, exec, { surface, action: 'apply', confirm: true, reason: 'Confirm this operation' });
        checkCard(f.prompts.at(-1), 'cxu-confirm', SUBJECT_ICONS.confirm, false);
        assert.equal(f.prompts.at(-1).intent.display.approve.en, 'Confirm action');
        assert.deepEqual(f.execution.slice(start), [...(mode === 'workspace-write' ? ['escalate'] : []), f.prompts.at(-1).id]);
      }
      const confirmations = f.prompts.length;
      for (const request of unsupported) assert.deepEqual(await runtime.handleElicitation(exec, request), {
        action: 'cancel', meta: { 'openai/client_unsupported': true },
      });
      assert.equal(f.prompts.length, confirmations);
      assert.deepEqual(await runtime.handleElicitation(exec, highRisk), { action: 'accept', meta: { approvals_reviewer: 'user' } });
      checkCard(f.prompts.at(-1), 'cxu-browser-confirm', SUBJECT_ICONS.confirm, false);

      const { approveApp, handleElicitation, approveBrowserAccess, permissionStore } = runtime;
      assert.equal(approveApp.store, permissionStore);
      assert.equal(approveBrowserAccess.store, permissionStore);
      const riskPrompts = f.prompts.length;
      f.choose('always');
      assert.equal(await approveApp(exec, app), true);
      checkCard(f.prompts.at(-1), 'cxu-app', SUBJECT_ICONS.app, true);
      assert.deepEqual(await handleElicitation(exec, site), reviewedSession);
      checkCard(f.prompts.at(-1), 'cxu-site', SUBJECT_ICONS.site, true);
      assert.deepEqual(await approveBrowserAccess(exec, browserIdentity('one')), { allowed: true, scope: 'always' });
      checkCard(f.prompts.at(-1), 'cxu-browser-access', SUBJECT_ICONS.browser, true);
      assert.equal(f.prompts.length, riskPrompts + 3);
      assert.equal(broker.hasValidGrant('one', 'turn-1'), false);

      const beforeReload = f.prompts.length;
      const reload = f.load();
      const other = run('two');
      assert.equal(await reload.approveApp(other, { ...app, app: 'case.EXE' }), true);
      assert.deepEqual(await reload.handleElicitation(other, site), { action: 'accept' });
      assert.deepEqual(await reload.approveBrowserAccess(other, browserIdentity('two')), { allowed: true, scope: 'always' });
      assert.equal(f.prompts.length, beforeReload);

      f.choose('approve');
      f.activate();
      await reload.permissionStore.revokeApp('case.exe');
      assert.deepEqual(f.workers, [false, true]);
      assert.equal(await reload.approveApp(other, app), true);
      checkCard(f.prompts.at(-1), 'cxu-app', SUBJECT_ICONS.app, true);

      f.activate();
      await reload.permissionStore.revokeSite(site.meta.origin);
      assert.deepEqual(f.workers, [true, false]);
      assert.deepEqual(await reload.handleElicitation(other, { ...site, meta: { ...site.meta, persist: 'session' } }), reviewedSession);
      checkCard(f.prompts.at(-1), 'cxu-site', SUBJECT_ICONS.site, false);

      f.activate();
      await reload.permissionStore.revokeBrowserAccess();
      assert.deepEqual(f.workers, [true, false]);
      assert.deepEqual(await reload.approveBrowserAccess(other, browserIdentity('two')), { allowed: true, scope: 'session' });
      checkCard(f.prompts.at(-1), 'cxu-browser-access', SUBJECT_ICONS.browser, true);
      assert.deepEqual(f.workerStops, ['computer', 'browser', 'browser']);
      const grants = await reload.permissionStore.snapshot();
      assert.equal(grants.apps.length + grants.sites.length, 0);
      assert.equal(grants.browserAccess.always, false);
      assert.equal(f.prompts.length, beforeReload + 3);
    });
  }
}

test('P4 approval matrix: danger-full-access + never auto-approves ordinary consent and keeps hard blocks', async t => {
  const f = await fixture(t, 'danger-full-access', 'never');
  const runtime = f.load();
  const exec = run('one');
  const { approveApp, handleElicitation, approveBrowserAccess, permissionStore } = runtime;
  assert.equal(approveApp.store, permissionStore);

  for (const surface of ['computer', 'browser']) {
    const start = f.execution.length;
    await authorizeToolCall(f.ctx, exec, { surface, action: 'apply', confirm: true, reason: 'Confirm this operation' });
    checkCard(f.prompts.at(-1), 'cxu-confirm', SUBJECT_ICONS.confirm, false);
    assert.equal(f.prompts.at(-1).intent.display.approve.en, 'Confirm action');
    assert.deepEqual(f.execution.slice(start), [f.prompts.at(-1).id]);
  }
  const confirmations = f.prompts.length;
  for (const request of unsupported) assert.deepEqual(await handleElicitation(exec, request), {
    action: 'cancel', meta: { 'openai/client_unsupported': true },
  });
  assert.equal(f.prompts.length, confirmations);

  assert.equal(await approveApp(exec, app), true);
  assert.deepEqual(await handleElicitation(exec, site), { action: 'accept' });
  assert.deepEqual(await approveBrowserAccess(exec, browserIdentity('one')), { allowed: true, scope: 'policy' });
  assert.equal(f.prompts.length, confirmations);
  for (const sensitive of [{ app: '1Password.exe', displayName: '1Password' }, { app: 'LockApp.exe', displayName: 'Lock screen' }]) {
    await assert.rejects(approveApp(exec, sensitive), { code: 'INVALID_ARGUMENT' });
  }
  assert.equal(f.prompts.length, confirmations);

  assert.deepEqual(await handleElicitation(exec, highRisk), { action: 'accept', meta: { approvals_reviewer: 'user' } });
  checkCard(f.prompts.at(-1), 'cxu-browser-confirm', SUBJECT_ICONS.confirm, false);
  assert.equal(f.prompts.length, confirmations + 1);

  const grants = await permissionStore.snapshot();
  assert.equal(grants.apps.length + grants.sites.length, 0);
  assert.equal(grants.browserAccess.always, false);

  const reload = f.load();
  const other = run('two');
  assert.equal(await reload.approveApp(other, { ...app, app: 'case.EXE' }), true);
  assert.deepEqual(await reload.handleElicitation(other, site), { action: 'accept' });
  assert.deepEqual(await reload.approveBrowserAccess(other, browserIdentity('two')), { allowed: true, scope: 'policy' });
  assert.equal(f.prompts.length, confirmations + 1);
});
