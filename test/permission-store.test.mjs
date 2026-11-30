import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { createPermissionStore, validatePermissionState } from '../src/shared/permission-store.mjs';

const app = { id: '  Notes.EXE ', name: 'Notes' };
const site = { origin: 'https://EXAMPLE.test:443/path?key=value', label: 'Example' };
const empty = () => ({ version: 1, apps: {}, sites: {}, browserAccess: { revoked: 0, always: null } });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'cxu-permission-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profileDir = join(root, 'profile');
  const otherProfile = join(root, 'other');
  await Promise.all([mkdir(profileDir), mkdir(otherProfile)]);
  const states = new Map();
  const openNames = new Set();
  const closed = [];
  const storageDomain = { async open(spec) {
    assert.match(spec.name, /^cxu_permissions_[a-f0-9]{64}$/);
    assert.equal(spec.version, 1);
    assert.deepEqual(spec.tables, {});
    assert.deepEqual(spec.global.initial, empty());
    assert.equal(spec.global.schema.safeParse(null).success, false);
    assert(!openNames.has(spec.name), 'duplicate concurrent domain open');
    openNames.add(spec.name);
    await wait(3);
    const value = spec.global.schema.parse(structuredClone(states.get(spec.name) ?? spec.global.initial));
    return {
      global: { get: () => value, async set(next) { states.set(spec.name, spec.global.schema.parse(next)); } },
      async close() { await wait(2); openNames.delete(spec.name); closed.push(spec.name); },
    };
  } };
  const ctx = { get: key => ({ storageDomain, profileContext: { dir: profileDir } })[key] };
  const name = `cxu_permissions_${createHash('sha256').update(await realpath(profileDir)).digest('hex')}`;
  return { ctx, root, profileDir, otherProfile, storageDomain, states, closed, name };
}

test('profile domains reopen fresh, isolate permissions and persist only always grants', async t => {
  const { ctx, storageDomain, otherProfile, states, closed, name } = await fixture(t);
  const store = createPermissionStore(ctx, { now: () => 42 });
  assert.equal(store.persistentAvailable, true);
  await Promise.all([
    store.grantAppSession('old', app), store.grantSiteSession('old', site), store.grantBrowserAccessSession('old', 'turn'),
  ]);
  assert.equal(states.size, 0);
  assert.equal((await store.snapshot()).browserAccess.activeSessions, 1);
  await Promise.all([store.grantAppAlways(app), store.grantSiteAlways(site), store.grantBrowserAccessAlways()]);
  const reload = createPermissionStore(ctx);
  assert.equal(await reload.checkApp('new', 'notes.exe'), 'always');
  assert.equal(await reload.checkSite('new', site.origin), 'always');
  assert.equal(await reload.checkBrowserAccess('new', 'turn'), 'always');
  assert.deepEqual(await reload.snapshot(), {
    persistentAvailable: true, apps: [{ ...app, scope: 'always', grantedAt: 42, revoked: 0 }], sessionApps: [],
    sites: [{ origin: 'https://example.test', label: 'Example', scope: 'always', grantedAt: 42, revoked: 0 }], sessionSites: [],
    browserAccess: { always: true, grantedAt: 42, activeSessions: 0, revoked: 0 },
  });
  const other = createPermissionStore(undefined, { storageDomain, profileDir: otherProfile });
  assert.equal(await other.checkApp('new', app.id), null);
  assert.deepEqual([...states.keys()], [name]);
  assert(closed.filter(key => key === name).length >= 10);
});

test('discovers late profile services and respects explicit disabled overrides', async t => {
  const { ctx, profileDir, storageDomain, states, name } = await fixture(t);
  const services = {};
  const store = createPermissionStore({ get: key => services[key] }, { now: () => 42 });
  services.profileContext = { dir: profileDir };
  assert.equal(store.persistentAvailable, false);
  assert.equal((await store.snapshot()).persistentAvailable, false);
  await assert.rejects(store.grantBrowserAccessAlways(), { code: 'APPROVAL_UNAVAILABLE' });

  services.storageDomain = storageDomain;
  assert.equal(store.persistentAvailable, true);
  assert.equal((await store.snapshot()).persistentAvailable, true);
  await store.grantBrowserAccessAlways();
  assert.deepEqual(states.get(name).browserAccess.always, { grantedAt: 42 });
  const reopened = createPermissionStore(ctx);
  assert.equal(await reopened.checkBrowserAccess('another-session'), 'always');
  await store.revokeBrowserAccess();
  assert.deepEqual(states.get(name).browserAccess, { revoked: 1, always: null });
  assert.equal(await reopened.checkBrowserAccess('another-session'), null);

  for (const override of [null, undefined]) {
    for (const options of [{ storageDomain: override }, { profileDir: override }]) {
      const disabled = createPermissionStore(ctx, options);
      assert.equal(disabled.persistentAvailable, false);
      await assert.rejects(disabled.grantBrowserAccessAlways(), { code: 'APPROVAL_UNAVAILABLE' });
    }
  }
});

test('serializes simultaneous stores and invalidates stale session grants across store instances', async t => {
  const { ctx, states, name } = await fixture(t);
  const workerStops = [];
  const reader = createPermissionStore(ctx);
  const writer = createPermissionStore(ctx, { async onRevoke(event) { workerStops.push(event); } });
  await Promise.all([
    reader.grantAppSession('a', app), reader.grantAppSession('b', app),
    reader.grantSiteSession('a', site), reader.grantBrowserAccessSession('a'), reader.grantBrowserAccessSession('b', 't1'),
    writer.grantAppAlways(app), writer.grantSiteAlways(site), writer.grantBrowserAccessAlways(),
  ]);
  assert.equal((await reader.snapshot()).sessionApps[0].sessionCount, 2);
  await Promise.all([writer.revokeApp('NOTES.exe'), writer.revokeSite(site.origin), writer.revokeBrowserAccess()]);
  assert.deepEqual(workerStops, [
    { kind: 'app', key: 'notes.exe', id: 'NOTES.exe' },
    { kind: 'site', key: 'https://example.test', origin: site.origin },
    { kind: 'browserAccess', key: 'browser-access' },
  ]);
  assert.equal(await reader.checkApp('a', app.id), null);
  assert.equal(await reader.checkSite('a', site.origin), null);
  assert.equal(await reader.checkBrowserAccess('a'), null);
  assert.equal(await reader.checkBrowserAccess('b', 't1'), null);
  assert.deepEqual(await reader.snapshot(), { persistentAvailable: true, apps: [], sessionApps: [], sites: [], sessionSites: [],
    browserAccess: { always: false, grantedAt: null, activeSessions: 0, revoked: 1 } });
  assert.equal(states.get(name).apps['notes.exe'].revoked, 1);
  assert.equal(states.get(name).sites['https://example.test'].revoked, 1);
  await reader.grantAppSession('a', app);
  assert.equal(await reader.checkApp('a', app.id), 'session');
  await Promise.all([writer.revokeApp('NOTES.exe'), reader.revokeApp(app.id)]);
  assert.equal(states.get(name).apps['notes.exe'].revoked, 3);
  assert.equal(await reader.checkApp('a', app.id), null);
});

test('reclaims a stale lock, times out on a fresh lock and releases a failed transaction', async t => {
  const { ctx, profileDir } = await fixture(t);
  const lock = join(profileDir, '.cxu-permissions.lock');
  await writeFile(lock, 'abandoned');
  const store = createPermissionStore(ctx, { lockTimeoutMs: 20 });
  await assert.rejects(store.snapshot(), { code: 'APPROVAL_UNAVAILABLE' });
  assert.equal(await readFile(lock, 'utf8'), 'abandoned');
  const past = new Date(Date.now() - 31_000);
  await utimes(lock, past, past);
  await Promise.all([createPermissionStore(ctx).snapshot(), createPermissionStore(ctx).snapshot()]);
  await assert.rejects(access(lock), { code: 'ENOENT' });
  await assert.rejects(store.grantAppAlways({ id: 'computer-audio', name: 'Audio' }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(access(lock), { code: 'ENOENT' });
  assert.equal((await store.snapshot()).persistentAvailable, true);
});

test('revocation stops workers even when closing a committed storage write fails', async t => {
  const { storageDomain, profileDir } = await fixture(t);
  let failClose = false;
  const domainWithCloseError = { async open(spec) {
    const domain = await storageDomain.open(spec);
    return { global: domain.global, async close() {
      await domain.close();
      if (failClose) throw new Error('close failed');
    } };
  } };
  const events = [];
  const store = createPermissionStore(undefined, { storageDomain: domainWithCloseError, profileDir, onRevoke: event => events.push(event) });
  await store.grantBrowserAccessAlways();
  failClose = true;
  await assert.rejects(store.revokeBrowserAccess(), /close failed/);
  assert.deepEqual(events, [{ kind: 'browserAccess', key: 'browser-access' }]);
  failClose = false;
  assert.equal(await store.checkBrowserAccess('s', 't'), null);
});

test('schema returns a detached copy and rejects polluted, inconsistent and malformed records', () => {
  const raw = { ...empty(), apps: { 'notes.exe': { ...app, revoked: 2, always: { ...app, grantedAt: 40 } } } };
  const copy = validatePermissionState(raw);
  copy.apps['notes.exe'].always.name = 'changed';
  assert.equal(raw.apps['notes.exe'].always.name, 'Notes');
  for (const value of [null, [], { ...empty(), version: 2 }, { ...empty(), extra: true }, Object.create({ version: 1 }),
    { ...empty(), apps: JSON.parse('{"__proto__":{}}') }, { ...empty(), sites: { constructor: {} } },
    { ...raw, apps: { 'wrong.exe': raw.apps['notes.exe'] } }, { ...empty(), browserAccess: { revoked: -1, always: null } },
    { ...empty(), browserAccess: { revoked: 0, always: { grantedAt: NaN } } },
    { ...empty(), browserAccess: { revoked: 0, always: { grantedAt: 10, prototype: {} } } },
  ]) assert.throws(() => validatePermissionState(value), { code: 'INVALID_ARGUMENT' });
});

test('memory-only mode uses FIFO session limits and refuses unsupported grants', async () => {
  const revokeEvents = [];
  const store = createPermissionStore(undefined, { maxSessions: 2, onRevoke: event => revokeEvents.push(event) });
  assert.equal(store.persistentAvailable, false);
  for (const id of ['', ' ', 'Computer-Audio', '__proto__', 'prototype', 'constructor']) {
    await assert.rejects(store.grantAppSession('a', { id, name: 'invalid' }), { code: 'INVALID_ARGUMENT' });
  }
  for (const origin of ['', 'file:///example', 'https:', 'javascript:alert(1)', 'ftp://example.test']) {
    await assert.rejects(store.grantSiteSession('a', { origin, label: 'invalid' }), { code: 'INVALID_ARGUMENT' });
  }
  await assert.rejects(store.grantAppAlways(app), { code: 'APPROVAL_UNAVAILABLE' });
  await assert.rejects(store.grantSiteAlways(site), { code: 'APPROVAL_UNAVAILABLE' });
  await assert.rejects(store.grantBrowserAccessAlways(), { code: 'APPROVAL_UNAVAILABLE' });
  await store.grantAppSession('first', app);
  await store.grantSiteSession('second', site);
  await store.grantBrowserAccessSession('first', 'turn');
  await store.grantAppSession('third', app);
  assert.equal(await store.checkApp('first', app.id), null);
  assert.equal(await store.checkBrowserAccess('first', 'turn'), null);
  assert.equal(await store.checkSite('second', site.origin), 'session');
  await store.revokeApp('notes.exe');
  assert.equal(await store.checkApp('third', app.id), null);
  assert.deepEqual(revokeEvents, [{ kind: 'app', key: 'notes.exe', id: 'notes.exe' }]);
  await store.clear();
  await store.drain();
  assert.equal(await store.checkSite('second', site.origin), null);
});

test('revocation blocks queued grants until worker stop completes and cancelled grants do not survive', async () => {
  const workerStopping = Promise.withResolvers();
  const workerStopped = Promise.withResolvers();
  const controller = new AbortController();
  const store = createPermissionStore(undefined, { async onRevoke() {
    workerStopping.resolve();
    await workerStopped.promise;
    controller.abort();
  } });
  await store.grantAppSession('a', app);
  const revoked = store.revokeApp(app.id);
  await workerStopping.promise;
  const queued = assert.rejects(store.grantAppSession('a', app, { signal: controller.signal }), { code: 'CALL_ABORTED' });
  workerStopped.resolve();
  await Promise.all([revoked, queued, store.drain()]);
  assert.equal(await store.checkApp('a', app.id), null);
});
