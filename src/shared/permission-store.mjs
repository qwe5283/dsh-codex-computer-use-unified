import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, realpath, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { isForbiddenCodexHome } from '../computer/overlay-config.mjs';
import { ERROR_CODES, UnifiedError } from './errors.mjs';

const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype']);
const nonBlank = value => typeof value === 'string' && Boolean(value.trim()) && !value.includes('\0');
const counter = value => Number.isSafeInteger(value) && value >= 0;
const invalid = message => new UnifiedError(message, { code: ERROR_CODES.INVALID_ARGUMENT });
const unavailable = message => new UnifiedError(message, { code: ERROR_CODES.APPROVAL_UNAVAILABLE });
const initialState = () => ({ version: 1, apps: {}, sites: {}, browserAccess: { revoked: 0, always: null } });
const digest = value => createHash('sha256').update(value).digest('hex');

export function canonicalAppKey(value) {
  if (!nonBlank(value)) return null;
  const key = value.trim().toLowerCase();
  return key === 'computer-audio' || unsafeKeys.has(key) ? null : key;
}

export function canonicalOrigin(value) {
  if (!nonBlank(value)) return null;
  const url = URL.parse(value);
  return url && (url.protocol === 'http:' || url.protocol === 'https:') ? url.origin : null;
}

function record(value, fields) {
  if (value === null || typeof value !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) {
    throw invalid('授权存储需要普通对象。');
  }
  const keys = Reflect.ownKeys(value);
  const unsafe = keys.some(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return typeof key !== 'string' || unsafeKeys.has(key) || !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value');
  });
  if (unsafe || (fields && (keys.length !== fields.length || fields.some(key => !Object.hasOwn(value, key))))) {
    throw invalid('授权存储包含无效字段。');
  }
  return value;
}

const app = {
  collection: 'apps', id: 'id', name: 'name', keyOf: canonicalAppKey, label: '应用', kind: 'app',
};
const site = {
  collection: 'sites', id: 'origin', name: 'label', keyOf: canonicalOrigin, label: '站点', kind: 'site',
};

function identity(kind, value, key) {
  const id = value?.[kind.id];
  const name = value?.[kind.name];
  if (!key || kind.keyOf(id) !== key || !nonBlank(name)) throw invalid(`${kind.label}授权的标识或名称无效。`);
  return { [kind.id]: kind === site ? key : id, [kind.name]: name };
}

function parseAlways(value, parseIdentity) {
  if (value === null) return null;
  const fields = parseIdentity(value);
  if (!counter(value.grantedAt)) throw invalid('授权时间无效。');
  return { ...fields, grantedAt: value.grantedAt };
}

function parseCollection(raw, kind) {
  return Object.fromEntries(Object.entries(record(raw)).map(([key, entry]) => {
    record(entry, [kind.id, kind.name, 'revoked', 'always']);
    if (!counter(entry.revoked)) throw invalid('撤销代际无效。');
    const always = parseAlways(entry.always, grant => identity(kind, record(grant, [kind.id, kind.name, 'grantedAt']), key));
    return [key, { ...identity(kind, entry, key), revoked: entry.revoked, always }];
  }));
}

export function validatePermissionState(raw) {
  record(raw, ['version', 'apps', 'sites', 'browserAccess']);
  const { browserAccess } = raw;
  record(browserAccess, ['revoked', 'always']);
  if (raw.version !== 1 || !counter(browserAccess.revoked)) throw invalid('授权存储版本或撤销代际无效。');
  return {
    version: 1, apps: parseCollection(raw.apps, app), sites: parseCollection(raw.sites, site),
    browserAccess: { revoked: browserAccess.revoked, always: parseAlways(browserAccess.always, grant => {
      record(grant, ['grantedAt']);
      return {};
    }) },
  };
}

const schema = {
  parse: validatePermissionState,
  safeParse(raw) {
    try { return { success: true, data: validatePermissionState(raw) }; }
    catch (error) { return { success: false, error }; }
  },
};

async function absentOnMissing(operation) {
  try { return await operation(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function holderIsAlive(contents) {
  const match = /^(\d+) [\da-f-]+\n$/.exec(contents);
  const pid = Number(match?.[1]);
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) return false;
  if (pid === process.pid) return true;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

async function reclaimStaleLock(path) {
  const stat = () => absentOnMissing(() => lstat(path, { bigint: true }));
  const previous = await stat();
  if (!previous?.isFile() || previous.nlink !== 1n || Date.now() - Number(previous.mtimeMs) <= 30_000 || previous.size > 128n) return;
  const sameLock = candidate => candidate?.isFile() && candidate.nlink === 1n && candidate.ino === previous.ino
    && candidate.dev === previous.dev && candidate.mtimeNs === previous.mtimeNs && candidate.size === previous.size;
  const read = async () => {
    const handle = await absentOnMissing(() => open(path, 'r'));
    if (!handle) return;
    try {
      if (sameLock(await handle.stat({ bigint: true }))) return await handle.readFile('utf8');
    } finally { await handle.close(); }
  };
  const contents = await read();
  if (contents === undefined || holderIsAlive(contents)) return;
  // A claim keyed to this inode prevents two contenders from unlinking different generations.
  const claimPath = `${path}.reclaim-${digest(`${previous.dev}:${previous.ino}:${previous.mtimeNs}:${contents}`).slice(0, 32)}`;
  let claim;
  try { claim = await open(claimPath, 'wx', 0o600); }
  catch (error) { if (error.code === 'EEXIST') return; throw error; }
  try {
    const current = await stat();
    if (sameLock(current) && await read() === contents && !holderIsAlive(contents)) {
      await absentOnMissing(() => unlink(path));
    }
  } finally {
    try { await claim.close(); }
    finally { await absentOnMissing(() => unlink(claimPath)); }
  }
}

async function withLock(path, timeoutMs, operation) {
  const deadline = performance.now() + timeoutMs;
  let delay = 10;
  let lock;
  for (;;) {
    try { lock = await open(path, 'wx', 0o600); break; }
    catch (error) {
      if (error.code !== 'EEXIST' && !(error.code === 'EPERM' && await absentOnMissing(() => lstat(path)))) throw error;
    }
    if (performance.now() >= deadline) throw unavailable('等待授权存储锁超时。');
    await reclaimStaleLock(path);
    await wait(Math.min(delay, Math.max(0, deadline - performance.now())));
    delay = Math.min(delay * 2, 100);
  }
  try {
    await lock.writeFile(`${process.pid} ${randomUUID()}\n`);
    return await operation();
  } finally {
    try { await lock.close(); }
    finally { await absentOnMissing(() => unlink(path)); }
  }
}

function service(ctx, key) {
  try { return ctx?.get?.(key); } catch { return undefined; }
}

export function createPermissionStore(ctx, options = {}) {
  const { storageDomain, profileDir, lockDir, onRevoke, maxSessions = 256, lockTimeoutMs = 5000, now = Date.now } = options;
  if (!Number.isSafeInteger(maxSessions) || maxSessions < 1) throw new RangeError('maxSessions must be positive');
  if (!Number.isFinite(lockTimeoutMs) || lockTimeoutMs < 0) throw new RangeError('lockTimeoutMs must be nonnegative');
  const getStorageDomain = 'storageDomain' in options ? () => storageDomain : () => service(ctx, 'storageDomain');
  const getProfileDir = 'profileDir' in options ? () => profileDir : () => service(ctx, 'profileContext')?.dir;
  const canPersist = (storageDomain, profileDir) => nonBlank(profileDir) && typeof storageDomain?.open === 'function';
  const sessions = new Map();
  let memory = initialState();
  let tail = Promise.resolve();
  let revision = 0;

  function enqueue(operation) {
    const pending = tail.then(operation);
    tail = pending.then(() => {}, () => {});
    return pending;
  }

  async function withState(operation) {
    const storageDomain = getStorageDomain();
    const profileDir = getProfileDir();
    if (!canPersist(storageDomain, profileDir)) {
      return operation(validatePermissionState(memory), next => { memory = validatePermissionState(next); }, false);
    }
    if (isForbiddenCodexHome(profileDir) || isForbiddenCodexHome(lockDir)) throw unavailable('授权存储目录无效。');
    const realProfileDir = await realpath(profileDir);
    const directory = lockDir === undefined ? realProfileDir : await realpath(lockDir);
    if (isForbiddenCodexHome(realProfileDir) || isForbiddenCodexHome(directory)) throw unavailable('授权存储目录无效。');
    return withLock(join(directory, '.cxu-permissions.lock'), lockTimeoutMs, async () => {
      const domain = await storageDomain.open({
        name: `cxu_permissions_${digest(realProfileDir)}`, version: 1, tables: {}, global: { schema, initial: initialState() },
      });
      try { return await operation(validatePermissionState(domain.global.get()), next => domain.global.set(validatePermissionState(next)), true); }
      finally { await domain.close(); }
    });
  }

  const operate = operation => enqueue(() => withState(operation));
  function requirePersistent(persistentAvailable) {
    if (!persistentAvailable) throw unavailable('当前 profile 无法保存始终允许的授权。');
  }
  function requireSubject(kind, id) {
    const key = kind.keyOf(id);
    if (!key) throw invalid(`${kind.label}授权需要有效标识。`);
    return key;
  }
  function requireSession(sessionId, turnId) {
    if (!nonBlank(sessionId) || (turnId !== undefined && !nonBlank(turnId))) throw invalid('授权需要有效的会话与可选轮次标识。');
  }
  function ensureSession(sessionId) {
    if (!sessions.has(sessionId)) {
      if (sessions.size >= maxSessions) sessions.delete(sessions.keys().next().value);
      sessions.set(sessionId, { apps: new Map(), sites: new Map(), browserAccess: { turns: new Map() } });
    }
    return sessions.get(sessionId);
  }
  function pruneSession(id, session) {
    if (!session.apps.size && !session.sites.size && !session.browserAccess.session && !session.browserAccess.turns.size) sessions.delete(id);
  }
  const generation = (state, kind, key) => state[kind.collection][key]?.revoked ?? 0;
  const fresh = (entry, revoked) => entry?.revoked === revoked;
  const decide = (revoked, fields = {}) => ({ ...fields, revoked, revision: ++revision });

  const check = (kind, sessionId, id) => operate(state => {
    const key = requireSubject(kind, id);
    const session = sessions.get(sessionId);
    const entry = session?.[kind.collection].get(key);
    const current = state[kind.collection][key];
    if (entry && !fresh(entry, current?.revoked ?? 0)) {
      session[kind.collection].delete(key);
      pruneSession(sessionId, session);
    }
    if (current?.always) return 'always';
    return fresh(entry, current?.revoked ?? 0) ? 'session' : null;
  });
  function checkAbort(signal) {
    if (signal?.aborted) throw new UnifiedError('本次授权已取消。', { code: ERROR_CODES.CALL_ABORTED });
  }
  const grantSession = (kind, sessionId, subject, { signal } = {}) => operate(state => {
    checkAbort(signal);
    requireSession(sessionId);
    const key = requireSubject(kind, subject?.[kind.id]);
    const fields = identity(kind, subject, key);
    ensureSession(sessionId)[kind.collection].set(key, decide(generation(state, kind, key), fields));
  });
  const grantAlways = (kind, subject, { signal } = {}) => operate(async (state, save, persistentAvailable) => {
    checkAbort(signal);
    requirePersistent(persistentAvailable);
    const key = requireSubject(kind, subject?.[kind.id]);
    const fields = identity(kind, subject, key);
    state[kind.collection][key] = { ...fields, revoked: generation(state, kind, key), always: { ...fields, grantedAt: now() } };
    await save(state);
  });
  async function revokeState(event, update, invalidate) {
    try {
      await withState((state, save) => {
        update(state);
        return save(state);
      });
    } finally {
      // A failed storage close can follow a committed write. Still stop workers with cached grants.
      for (const [id, session] of sessions) {
        invalidate(session);
        pruneSession(id, session);
      }
      await onRevoke?.(event);
    }
  }
  const revoke = (kind, id) => enqueue(() => {
    const key = requireSubject(kind, id);
    return revokeState({ kind: kind.kind, key, [kind.id]: id }, state => {
      const current = state[kind.collection][key];
      const fields = identity(kind, current ?? { [kind.id]: id, [kind.name]: id }, key);
      state[kind.collection][key] = { ...fields, revoked: (current?.revoked ?? 0) + 1, always: null };
    }, session => session[kind.collection].delete(key));
  });

  function browserScopes(session, revoked) {
    const access = session.browserAccess;
    if (!fresh(access.session, revoked)) delete access.session;
    for (const [turnId, entry] of access.turns) if (!fresh(entry, revoked)) access.turns.delete(turnId);
    return access;
  }

  function snapshotCollection(state, kind) {
    const always = Object.values(state[kind.collection]).flatMap(entry => entry.always
      ? [{ ...entry.always, scope: 'always', revoked: entry.revoked }] : []);
    const active = new Map();
    for (const [sessionId, session] of sessions) {
      for (const [key, entry] of session[kind.collection]) {
        if (!fresh(entry, generation(state, kind, key))) session[kind.collection].delete(key);
        else if (active.has(key)) active.get(key).sessionCount += 1;
        else active.set(key, { ...identity(kind, entry, key), scope: 'session', sessionCount: 1 });
      }
      pruneSession(sessionId, session);
    }
    return [always, [...active.values()]];
  }

  return {
    get persistentAvailable() { return canPersist(getStorageDomain(), getProfileDir()); },
    checkApp: (sessionId, id) => check(app, sessionId, id),
    grantAppSession: (sessionId, value, options) => grantSession(app, sessionId, value, options),
    grantAppAlways: (value, options) => grantAlways(app, value, options),
    revokeApp: id => revoke(app, id),
    checkSite: (sessionId, origin) => check(site, sessionId, origin),
    grantSiteSession: (sessionId, value, options) => grantSession(site, sessionId, value, options),
    grantSiteAlways: (value, options) => grantAlways(site, value, options),
    revokeSite: origin => revoke(site, origin),
    checkBrowserAccess: (sessionId, turnId) => operate(({ browserAccess }) => {
      const session = sessions.get(sessionId);
      const access = session && browserScopes(session, browserAccess.revoked);
      if (session) pruneSession(sessionId, session);
      if (browserAccess.always) return 'always';
      if (access?.session) return 'session';
      return access?.turns.has(turnId) ? 'turn' : null;
    }),
    grantBrowserAccessSession: (sessionId, turnId, { signal } = {}) => operate(({ browserAccess }) => {
      checkAbort(signal);
      requireSession(sessionId, turnId);
      const access = ensureSession(sessionId).browserAccess;
      const decision = decide(browserAccess.revoked);
      if (turnId === undefined) access.session = decision;
      else access.turns.set(turnId, decision);
    }),
    grantBrowserAccessAlways: ({ signal } = {}) => operate(async (state, save, persistentAvailable) => {
      checkAbort(signal);
      requirePersistent(persistentAvailable);
      state.browserAccess.always = { grantedAt: now() };
      await save(state);
    }),
    revokeBrowserAccess: () => enqueue(() => revokeState({ kind: 'browserAccess', key: 'browser-access' }, state => {
      state.browserAccess = { revoked: state.browserAccess.revoked + 1, always: null };
    }, session => { session.browserAccess = { turns: new Map() }; })),
    clearTurn: (sessionId, turnId) => enqueue(() => {
      const session = sessions.get(sessionId);
      if (!session) return;
      if (turnId === undefined) session.browserAccess.turns.clear();
      else session.browserAccess.turns.delete(turnId);
      pruneSession(sessionId, session);
    }),
    clearBrowserAccessSession: sessionId => enqueue(() => {
      const session = sessions.get(sessionId);
      if (!session) return;
      session.browserAccess = { turns: new Map() };
      pruneSession(sessionId, session);
    }),
    clearSession: sessionId => enqueue(() => sessions.delete(sessionId)),
    clear: () => enqueue(() => sessions.clear()),
    async drain() {
      let current;
      do { current = tail; await current; } while (current !== tail);
    },
    snapshot: () => operate((state, _save, persistentAvailable) => {
      const [apps, sessionApps] = snapshotCollection(state, app);
      const [sites, sessionSites] = snapshotCollection(state, site);
      const { revoked, always } = state.browserAccess;
      let activeSessions = 0;
      for (const [id, session] of sessions) {
        const access = browserScopes(session, revoked);
        if (access.session || access.turns.size) activeSessions += 1;
        pruneSession(id, session);
      }
      return { persistentAvailable, apps, sessionApps, sites, sessionSites,
        browserAccess: { always: always !== null, grantedAt: always?.grantedAt ?? null, activeSessions, revoked } };
    }),
  };
}
