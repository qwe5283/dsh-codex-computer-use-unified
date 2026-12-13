import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { BrowserAccessBroker } from '../src/browser/access-broker.mjs';
import { createUnifiedPlugin, name } from '../src/index.mjs';
import { PerSessionPool, SingleOwnerPool } from '../src/shared/pools.mjs';

const paths = ['computer', 'browser', 'config', 'grants/revoke'];
const workerPath = resolve('test/fixtures/ipc-worker-fixture.mjs');
const options = callId => ({ turnId: 'turn-1', callId });
const rootConfig = {
  computer: { allowedApps: ['Notes.exe'] }, browser: { availableBackends: 'edge', timeoutMs: 2000 },
};

async function fixture(t, { editor, entry, pools, connection } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'cxu-settings-'));
  const rawConfig = { ...rootConfig, computer: { ...rootConfig.computer, skyDir: join(dir, 'missing-runtime') } };
  const routes = new Map();
  const effects = [];
  let probes = 0;
  const child = {
    connection: connection ?? { requestRejection: req => req.headers.rejected },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path); } },
    effect: install => effects.push(install()),
  };
  const tools = new Map();
  const ctx = {
    fiber: { entry }, get: key => key === 'configEditor' ? editor : undefined,
    tools: { get: key => tools.get(key), register: tool => tools.set(tool.name, tool) },
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) }, attachments: {},
    on() {}, effect: install => effects.push(install()),
    inject: (deps, callback) => { if (deps.includes('webServer')) callback(child); },
  };
  const runtime = createUnifiedPlugin(ctx, { ...rawConfig, __dataDir: dir }, {
    ...pools, probeWin32Permissions: async () => { probes++; return { platform: 'win32', captureAvailable: true, sessionLocked: false, elevated: false, checkedAt: 42 }; },
    inspectBrowserEnvironment: async () => ({ runtimeFound: true, runtime: { version: '1.2.3', root: 'private' },
      codexAppVersion: '3.2.1', readyBrowsers: ['edge'], activeExtensionPipes: ['extension-pipe'], browsers: {
        edge: { installed: true, ready: true, diagnostic: 'Ready', userDataDir: 'private',
          nativeHost: { registered: true, valid: true, manifestPath: 'private' },
          extensions: [{ id: 'extension', label: 'Fixture', profileName: 'Default', version: '1', enabled: true, profileId: 'private' }] },
      } }),
  });
  t.after(async () => {
    for (const cleanup of effects) await cleanup();
    await rm(dir, { recursive: true, force: true });
    assert.equal(routes.size, 0);
  });
  async function send(path, method, { body, chunks, headers = {}, peer } = {}) {
    const route = routes.get(`/cxu/settings/${path}/v1`);
    assert.equal(route?.kind, 'exact');
    const req = Object.assign(Readable.from(chunks ?? (body === undefined ? [] : [JSON.stringify(body)])), { method, headers });
    const res = {
      headers: {}, setHeader(key, value) { this.headers[key] = value; },
      writeHead(status, additional) { this.status = status; Object.assign(this.headers, additional); return this; },
      end(data) { this.body = data === undefined ? undefined : JSON.parse(data); },
    };
    await route.handler(req, res, peer);
    assert.equal(res.headers['cache-control'], 'no-store');
    return res;
  }
  return { runtime, send, rawConfig, get probes() { return probes; } };
}

test('all settings routes reject unauthenticated, forbidden and wrong-method requests before doing work', async t => {
  const f = await fixture(t);
  for (const [index, path] of paths.entries()) {
    const accepted = index < 2 ? 'GET' : 'POST';
    const wrong = accepted === 'GET' ? 'POST' : 'GET';
    for (const rejected of [401, 403]) assert.equal((await f.send(path, wrong, { headers: { rejected } })).status, rejected);
    const response = await f.send(path, wrong);
    assert.equal(response.status, 405);
    assert.equal(response.headers.allow, accepted);
  }
  assert.equal(f.probes, 0);
});

test('settings routes work on DSH 0.3 connection without requestRejection using WebServer peer or admit', async t => {
  let admits = 0;
  const f = await fixture(t, {
    connection: {
      admit(req) {
        admits++;
        if (req.headers.rejected) return { rejection: req.headers.rejected };
        return { peer: { principal: { kind: req.headers.role ?? 'owner' } } };
      },
    },
  });
  const okWithPeer = await f.send('computer', 'GET', { peer: { principal: { kind: 'owner' } } });
  assert.equal(okWithPeer.status, 200);
  assert.equal(admits, 0);
  const deniedPeer = await f.send('computer', 'GET', { peer: { principal: { kind: 'guest' } } });
  assert.equal(deniedPeer.status, 403);
  const rejectedAdmit = await f.send('browser', 'GET', { headers: { rejected: 401 } });
  assert.equal(rejectedAdmit.status, 401);
  const deniedAdmit = await f.send('browser', 'GET', { headers: { role: 'guest' } });
  assert.equal(deniedAdmit.status, 403);
  const okAdmit = await f.send('browser', 'GET');
  assert.equal(okAdmit.status, 200);
  assert.equal(admits, 3);
});

test('settings snapshots project probe, effective overlay, diagnostics and grants', async t => {
  const f = await fixture(t);
  f.runtime.uiState.update({ locale: 'ar', hostAccentColor: '#B98AC1' });
  const { permissionStore } = f.runtime;
  await permissionStore.grantAppSession('s', { id: 'Notes.exe', name: 'Notes' });
  await permissionStore.grantSiteSession('s', { origin: 'https://example.test', label: 'Example' });
  await permissionStore.grantBrowserAccessSession('s');
  const computer = await f.send('computer', 'GET');
  const browser = await f.send('browser', 'GET');
  assert.equal(computer.status, 200);
  assert.deepEqual(computer.body.config, { allowedAppsFilter: ['Notes.exe'],
    overlay: { enabled: true, accentColor: null, effectiveAccentColor: '#339cff', locale: null, effectiveLocale: 'ar', direction: 'rtl' } });
  assert.equal('appearance' in computer.body.config, false);
  assert.equal('useLocalCodexAssets' in computer.body.config, false);
  assert.equal(computer.body.version, 1);
  assert.equal(computer.body.configWritable, false);
  assert.deepEqual(computer.body.permissions, { platform: 'win32', captureAvailable: true, sessionLocked: false, elevated: false, checkedAt: 42, error: null });
  assert.equal(computer.body.runtime.workerRunning, false);
  assert.deepEqual(computer.body.grants, { persistentAvailable: false, apps: [], sessionApps: [{ id: 'Notes.exe', name: 'Notes', scope: 'session', sessionCount: 1 }] });
  assert.equal(browser.status, 200);
  assert.equal(browser.body.version, 1);
  assert.equal(browser.body.configWritable, false);
  assert.deepEqual(browser.body.config, { availableBackends: 'edge', timeoutMs: 2000, approvalTimeoutMs: 120000 });
  assert.equal(browser.body.diagnostics.runtimeVersion, '1.2.3');
  assert.equal(browser.body.diagnostics.codexAppVersion, '3.2.1');
  assert.deepEqual(browser.body.diagnostics.readyBrowsers, ['edge']);
  assert.deepEqual(browser.body.diagnostics.activeExtensionPipes, ['extension-pipe']);
  assert.equal(browser.body.diagnostics.workerActiveSessions, 0);
  assert.equal(browser.body.diagnostics.browsers.edge.nativeHost.valid, true);
  assert.equal(browser.body.diagnostics.browsers.edge.extensions[0].enabled, true);
  assert(!JSON.stringify(browser.body).includes('private'));
  assert.deepEqual(browser.body.grants, { persistentAvailable: false, sites: [],
    sessionSites: [{ origin: 'https://example.test', label: 'Example', scope: 'session', sessionCount: 1 }],
    browserAccess: { always: false, grantedAt: null, activeSessions: 1, revoked: 0 } });
});

test('both mutation routes reject oversized, malformed and non-JSON-object bodies', async t => {
  const f = await fixture(t);
  for (const path of ['config', 'grants/revoke']) {
    for (const input of [
      { headers: { 'content-length': '4097' } },
      { chunks: [' '.repeat(3000), ' '.repeat(1097)] },
      { chunks: ['{broken'] }, { chunks: [Buffer.from([0xc3, 0x28])] }, { body: null }, { body: [] },
    ]) {
      const result = await f.send(path, 'POST', input);
      assert.equal(result.status, 400);
      assert.equal(result.body.code, 'INVALID_ARGUMENT');
    }
  }
  for (const patch of [{ other: true }, { appearance: 'codex' }, { appearance: 'host' },
    { assets: { useLocalCodexAssets: false } }, { assets: { useLocalCodexAssets: true } },
    { computer: { overlay: { enabled: null } } }, { computer: { overlay: { accentColor: '#abc' } } },
    { computer: { timeoutMs: 5000 } }, { browser: { availableBackends: [] } },
    { browser: JSON.parse('{"__proto__":{"polluted":true}}') },
  ]) {
    const res = await f.send('config', 'POST', { body: patch });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'INVALID_ARGUMENT');
  }
  for (const body of [{ kind: 'app', id: 'computer-audio' }, { kind: 'site', origin: 'file:///example' },
    { kind: 'browserAccess', id: 'extra' }, { kind: 'site' }, { kind: 'unsupported' },
  ]) assert.equal((await f.send('grants/revoke', 'POST', { body })).status, 400);
});

test('configuration edits require an addressable row, preserve unrelated values, clean deprecated keys and propagate override rejection', async t => {
  const absent = await fixture(t, { editor: { entries: () => [], edit: () => assert.fail('unaddressable entry') } });
  const readonly = await absent.send('config', 'POST', { body: { computer: { overlay: { enabled: false } } } });
  assert.equal(readonly.status, 503);
  assert.equal(readonly.body.code, 'CONFIG_READ_ONLY');
  const entry = { options: { id: name } };
  const denied = await fixture(t, { editor: { entries: () => [entry], edit: async () => { throw new Error('higher layer override'); } } });
  const rejected = await denied.send('config', 'POST', { body: { computer: { overlay: { enabled: false } } } });
  assert.equal(rejected.status, 409);
  assert.deepEqual(rejected.body, { ok: false, code: 'CONFIG_REJECTED', error: 'higher layer override' });

  const preferred = { options: { id: 'profile-alias' } };
  let saved;
  const f = await fixture(t, { entry: preferred, editor: { entries: () => [entry, preferred], async edit(chosen, mutate) {
    assert.equal(chosen, preferred);
    saved = mutate({
      ...rootConfig,
      appearance: 'host',
      assets: { useLocalCodexAssets: true },
      computer: { ...rootConfig.computer, overlay: { locale: 'fr' } },
      autoApproveApps: false,
    });
  } } });
  assert.equal((await f.send('browser', 'GET')).body.configWritable, true);
  const patch = { computer: { overlay: { accentColor: '#ab12cd', enabled: false } },
    browser: { availableBackends: ' edge , IAB, chrome, ' } };
  const success = await f.send('config', 'POST', { body: patch });
  assert.equal(success.status, 200);
  assert.deepEqual(saved, { autoApproveApps: false,
    computer: { allowedApps: ['Notes.exe'], overlay: { locale: 'fr', accentColor: '#ab12cd', enabled: false } },
    browser: { availableBackends: 'edge,chrome', timeoutMs: 2000 },
  });
  assert.deepEqual(success.body, { ok: true, config: { computer: { overlay: { enabled: false, accentColor: '#ab12cd' } }, browser: { availableBackends: 'edge,chrome' } } });
});

test('revoking settings grants waits for the correct worker pools and leaves the pools reusable', async t => {
  function workerOptions(surface) {
    return { workerPath, forkImpl: (path, _args, opts) => fork(path, [surface], opts) };
  }
  const computerPool = new SingleOwnerPool(workerOptions('computer'));
  const browserPool = new PerSessionPool({ ...workerOptions('browser'), createBroker: () => new BrowserAccessBroker() });
  const f = await fixture(t, { pools: { computerPool, browserPool } });
  const store = f.runtime.permissionStore;
  await store.grantAppSession('a', { id: 'Notes.EXE', name: 'Notes' });
  await store.grantSiteSession('b', { origin: 'https://example.test', label: 'Example' });
  await store.grantBrowserAccessSession('b', 'turn-1');
  const computerReady = Promise.withResolvers();
  const computerCall = computerPool.call('a', 'status', { wait: true }, { ...options('active'), onFeed: () => computerReady.resolve() });
  const computerStopped = assert.rejects(computerCall, { code: 'WORKER_STOPPED' });
  await computerReady.promise;
  const queued = assert.rejects(computerPool.call('queued', 'status', {}, options('queued')), { code: 'WORKER_STOPPED' });
  await Promise.all(['b', 'c'].map(id => browserPool.call(id, 'js', {}, { ...options(id), grantAccess: true })));

  const app = await f.send('grants/revoke', 'POST', { body: { kind: 'app', id: 'notes.exe' } });
  assert.equal(app.status, 200);
  assert.deepEqual(app.body.grants.sessionApps, []);
  assert.equal(computerPool.getStatus().owner, null);
  assert.equal(browserPool.getSessionStatus('b').activeSessions, 2);
  await Promise.all([computerStopped, queued]);
  await computerPool.call('a', 'status', {}, options('after-app-revoked'));
  assert.equal(computerPool.getStatus().running, true);

  const site = await f.send('grants/revoke', 'POST', { body: { kind: 'site', origin: 'https://EXAMPLE.test/path' } });
  assert.equal(site.status, 200);
  assert.deepEqual(site.body.grants.sessionSites, []);
  assert.equal(browserPool.getSessionStatus('b').activeSessions, 0);
  assert.equal(computerPool.getStatus().running, true);
  await browserPool.call('b', 'js', {}, { ...options('after-site-revoked'), grantAccess: true });
  assert.equal(browserPool.getSessionStatus('b').brokerActive, true);

  const access = await f.send('grants/revoke', 'POST', { body: { kind: 'browserAccess' } });
  assert.equal(access.status, 200);
  assert.deepEqual(access.body.grants.browserAccess, { activeSessions: 0, always: false, grantedAt: null, revoked: 1 });
  assert.equal(browserPool.getSessionStatus('b').activeSessions, 0);
  assert.equal(browserPool.getSessionStatus('b').brokerActive, false);
  assert.equal(computerPool.getStatus().running, true);
});
