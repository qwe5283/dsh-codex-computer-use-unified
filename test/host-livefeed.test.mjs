import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer, get } from 'node:http';
import { createLiveFeedHub, registerLiveFeedRoutes } from '../src/host/livefeed.mjs';

const keys = { sessionId: 'session', callId: 'call' };
const status = { type: 'status', status: 'running' };
const KiB = 1024;
const frame = (frameId, bytes = 3) => ({ type: 'frame', frameId, mediaType: 'image/jpeg', width: 800, height: 600,
  data: Buffer.alloc(bytes, 129).toString('base64') });
const cursor = (x, frameId) => ({ type: 'cursor', x, y: 10, width: 800, height: 600, ...(frameId && { frameId }) });
const bytes = value => Buffer.byteLength(JSON.stringify(value));

function fixture(options = {}) {
  let time = 0;
  let nextId = 0;
  const scheduled = new Map();
  const timers = {
    setTimeout(fn, delay) {
      const timer = { id: ++nextId, unref() {} };
      scheduled.set(timer, { fn, at: time + delay });
      return timer;
    },
    clearTimeout(timer) { scheduled.delete(timer); },
  };
  function tick(ms) {
    const target = time + ms;
    for (;;) {
      const [timer, task] = [...scheduled].sort((a, b) => a[1].at - b[1].at)[0] ?? [];
      if (!task || task.at > target) break;
      time = task.at;
      scheduled.delete(timer);
      task.fn();
    }
    time = target;
  }
  const hub = createLiveFeedHub({ now: () => time, timers, ...options });
  return {
    hub, tick, scheduled, poll: (after = 0, signal) => hub.poll({ ...keys, after, signal }),
    begin: () => hub.beginCall(keys.sessionId, keys.callId), end: () => hub.endCall(keys.sessionId, keys.callId),
    push: event => hub.push(keys.sessionId, keys.callId, event),
  };
}

test('absent → active → done, immediate wake, refresh replay, 2 s heartbeat and 15 s retention', async () => {
  const { hub, poll, begin, end, push, tick, scheduled } = fixture();
  assert.deepEqual(await poll(), { version: 1, state: 'absent', events: [] });
  begin();
  const pending = [poll(), poll()];
  assert.equal(hub.getStats().activeWaiters, 2);
  push({ ...status, sentAt: 100, seq: 999, version: 5, sessionId: 'another', secret: 'ignore' });
  const expected = { version: 1, state: 'active', events: [{ version: 1, ...keys, seq: 1, sentAt: 0, ...status }] };
  assert.deepEqual(await Promise.all(pending), [expected, expected]);
  assert.deepEqual(await poll(), expected);
  assert.equal(scheduled.size, 0);

  const heartbeat = poll(1);
  tick(1999);
  assert.equal(hub.getStats().activeWaiters, 1);
  tick(1);
  assert.deepEqual(await heartbeat, { version: 1, state: 'active', events: [] });
  const finishing = poll(1);
  end();
  assert.deepEqual(await finishing, { version: 1, state: 'done', events: [] });
  push(status);
  assert.deepEqual(await poll(), { ...expected, state: 'done' });
  tick(14_999);
  assert.equal(hub.getStats().retainedCalls, 1);
  tick(1);
  assert.equal((await poll()).state, 'absent');
  assert.equal(scheduled.size, 0);
  assert.deepEqual(hub.getStats(), { activeCalls: 0, retainedCalls: 0, activeWaiters: 0, droppedFrames: 0,
    coalescedFrames: 0, droppedEvents: 0, maxBatchBytes: bytes(expected), totalPushes: 2, totalPolls: 8 });
});

test('invalid events are dropped and optional event fields are projected', async () => {
  const { hub, poll, begin, push } = fixture();
  begin();
  for (const event of [
    null, { type: 'unknown' }, { type: 'action-start', action: 'click' }, { type: 'action-end', actionId: 'x', status: 'ok' },
    { type: 'handoff', stage: 'unknown' }, { type: 'status', status: 'completed' }, cursor(-1), cursor(Infinity),
    { ...cursor(0), width: 0 }, cursor(801), { ...frame('x'), mediaType: 'image/svg+xml' }, { ...frame('x'), width: 0 },
    ...['', '_-==', 'AB==', 'AQ===', 'AQ==\n', 'AQ=', 'A'].map(data => ({ ...frame('x'), data })), frame('too-big', 256 * KiB + 1),
  ]) push(event);
  push({ type: 'action-start', actionId: 'a', action: ' click ', app: ' Chrome\n', raw: 'do not copy' });
  push({ type: 'handoff', stage: 'waiting', reason: 'captcha', detail: 'token=secret', raw: 'do not copy' });
  push({ type: 'action-end', actionId: 'a', status: 'failed', raw: 'do not copy' });
  push(frame('allowed', 256 * KiB));
  push(cursor(0, 'allowed'));
  const { events } = await poll();
  assert.deepEqual(events.map(({ version, sessionId, callId, seq, sentAt, ...event }) => event), [
    { type: 'action-start', actionId: 'a', action: 'click', app: 'Chrome' },
    { type: 'handoff', stage: 'waiting', reason: 'captcha', detail: 'token=[redacted]' },
    { type: 'action-end', actionId: 'a', status: 'failed' }, frame('allowed', 256 * KiB), cursor(0, 'allowed'),
  ]);
  assert.deepEqual(events.map(event => event.seq), [1, 2, 3, 4, 5]);
  assert.equal(hub.getStats().droppedFrames, 10);
  assert.equal(hub.getStats().droppedEvents, 20);
});

test('frame bursts are merged to latest and sustained publications enforce the nominal rate', async () => {
  const { hub, begin, push, poll, tick, end, scheduled } = fixture();
  begin();
  push(frame('first'));
  const waiting = poll(1);
  tick(10);
  push(frame('second'));
  tick(230);
  push(frame('latest'));
  assert.equal(hub.getStats().activeWaiters, 1);
  tick(10);
  const second = (await waiting).events[0];
  assert.equal(second.frameId, 'latest');
  assert.equal(second.sentAt, 250);
  const thirdWaiter = poll(2);
  tick(1);
  push(frame('third'));
  tick(248);
  assert.equal(hub.getStats().activeWaiters, 1);
  tick(1);
  assert.equal((await thirdWaiter).events[0].sentAt, 500);
  const fourthWaiter = poll(3);
  push(frame('fourth'));
  tick(499);
  assert.equal(hub.getStats().activeWaiters, 1);
  tick(1);
  assert.equal((await fourthWaiter).events[0].sentAt, 1000);
  assert.deepEqual((await poll()).events.map(event => event.frameId), ['fourth']);
  assert.equal(hub.getStats().coalescedFrames, 4);
  push(frame('queued'));
  end();
  assert.equal(scheduled.size, 1); // only retention, not a delayed frame publication
  assert.equal((await poll()).events.at(-1).frameId, 'fourth');
});

test('64-event bound coalesces previews, evicts transient items first and advances replay prefix', async () => {
  const { hub, begin, push, poll } = fixture();
  begin();
  push(frame('frame'));
  push(cursor(10));
  push(cursor(20));
  const boundaries = [
    { type: 'action-start', actionId: 'a', action: 'click' },
    { type: 'action-end', actionId: 'a', status: 'completed' },
    { type: 'handoff', stage: 'waiting', reason: 'authentication' },
  ];
  for (const boundary of boundaries) push(boundary);
  for (let i = 0; i < 61; i++) push(status);
  const replay = await poll();
  assert.equal(replay.firstAvailableSeq, 4);
  assert.equal(replay.events.length, 64);
  assert.deepEqual(replay.events.slice(0, 3).map(event => event.type), ['action-start', 'action-end', 'handoff']);
  assert.equal(hub.getStats().droppedFrames, 1);
  push(status);
  assert.equal((await poll()).firstAvailableSeq, 5);
  assert.equal(hub.getStats().droppedEvents, 4);
});

test('JSON byte bounds and pagination include UTF-8, envelope and separators', async () => {
  const largeId = '\\'.repeat(256);
  const { hub } = fixture({ maxEventsPerCall: 3000 }); // isolate the default 2 MiB byte bound
  const query = { sessionId: largeId, callId: largeId };
  hub.beginCall(largeId, largeId);
  for (let i = 0; i < 1500; i++) hub.push(largeId, largeId, { type: 'action-start', actionId: largeId, action: '动'.repeat(160) });
  const first = await hub.poll(query);
  assert(first.firstAvailableSeq > 1);
  let total = 0;
  let last = first.firstAvailableSeq - 1;
  let pages = 0;
  while (last < 1500) {
    const page = await hub.poll({ ...query, after: last });
    assert(bytes(page) <= 512 * KiB);
    assert(page.events.length > 0);
    for (const event of page.events) {
      assert.equal(event.seq, ++last);
      total += bytes(event);
    }
    pages += 1;
  }
  assert(pages > 1);
  assert(total <= 2 * 1024 * KiB && total > 2 * 1024 * KiB - bytes(first.events[0]));
  assert(hub.getStats().maxBatchBytes > 510 * KiB && hub.getStats().maxBatchBytes <= 512 * KiB);

  const limited = fixture({ maxResponseBytes: 256 });
  limited.begin();
  limited.push(frame('oversized-response', 100));
  limited.push(status);
  assert.deepEqual((await limited.poll()).events.map(event => event.type), ['status']);
  assert.equal(limited.hub.getStats().droppedFrames, 1);
});

test('abort, reset, session clear and disposal release every waiter and timer', async () => {
  const { hub, begin, end, poll, push, scheduled } = fixture();
  begin();
  const controller = new AbortController();
  const aborted = poll(0, controller.signal);
  controller.abort();
  assert.equal(hub.getStats().activeWaiters, 0);
  assert.equal((await aborted).state, 'active');
  assert.equal(scheduled.size, 0);
  assert.equal((await poll(0, controller.signal)).state, 'active');
  assert.equal(scheduled.size, 0);

  const reset = poll();
  begin();
  assert.equal((await reset).state, 'done');
  push(status);
  assert.equal((await poll()).events[0].seq, 1);
  end();
  hub.beginCall(keys.sessionId, 'another');
  hub.beginCall('another', 'call');
  const sameSession = hub.poll({ ...keys, callId: 'another' });
  const otherSession = hub.poll({ ...keys, sessionId: 'another' });
  hub.clearSession(keys.sessionId);
  assert.equal((await sameSession).state, 'done');
  assert.equal((await poll()).state, 'absent');
  assert.equal(scheduled.size, 1);
  hub.dispose();
  assert.equal((await otherSession).state, 'done');
  assert.equal(scheduled.size, 0);
  begin();
  assert.equal((await poll()).state, 'absent');
  assert.equal(hub.getStats().activeCalls, 0);
  assert.equal(hub.getStats().retainedCalls, 0);
  assert.equal(hub.getStats().activeWaiters, 0);
});

function routeFixture(hub, connection = { requestRejection: () => undefined }) {
  let route;
  let cleanup;
  const ctx = { connection, webServer: { register(value) {
    route = value;
    return () => { route = undefined; };
  } }, effect: install => { cleanup = install(); } };
  registerLiveFeedRoutes(ctx, { liveFeed: hub });
  assert.equal(route.path, '/cxu/livefeed/v1');
  assert.equal(route.kind, 'exact');
  return { get route() { return route; }, cleanup };
}

const request = (query = '?sessionId=session&callId=call', method = 'GET', headers = {}) => {
  const req = Object.assign(new EventEmitter(), { url: `/cxu/livefeed/v1${query}`, method, headers });
  const res = Object.assign(new EventEmitter(), {
    headers: {}, setHeader(name, value) { this.headers[name] = value; },
    writeHead(statusCode, headers) { this.statusCode = statusCode; Object.assign(this.headers, headers); return this; },
    end(body) { this.body = body; this.writableEnded = true; }, destroy() { this.destroyed = true; },
  });
  return { req, res };
};

test('route authenticates before method/query, enforces owner, validates query, and unregisters', async () => {
  const { hub } = fixture();
  let checks = 0;
  let admissions = 0;
  const registered = routeFixture(hub, {
    requestRejection(req) { checks++; return req.headers.rejected; },
    admit(req) { admissions++; return { peer: { principal: { kind: req.headers.role ?? 'owner' } } }; },
  });
  async function send(expected, query, method, headers) {
    const { req, res } = request(query, method, headers);
    await registered.route.handler(req, res);
    assert.equal(res.statusCode, expected, query);
    assert.equal(res.headers['cache-control'], 'no-store');
    return res;
  }
  await send(401, '?bad', 'POST', { rejected: 401 });
  await send(403, '?bad', 'POST', { rejected: 403 });
  assert.equal(admissions, 0);
  await send(403, undefined, 'GET', { role: 'guest' });
  const badMethod = await send(405, undefined, 'POST');
  assert.equal(badMethod.headers.allow, 'GET');
  const invalid = [
    '', '?sessionId=session', '?sessionId=&callId=call', '?sessionId=%20%20&callId=call',
    `?sessionId=${'x'.repeat(257)}&callId=call`, '?sessionId=a&sessionId=b&callId=c',
    '?sessionId=a&callId=b&callId=c', '?sessionId=a&callId=b&extra=1', '?sessionId=%FE&callId=b',
    ...['', '1&after=2', '-1', '+1', '1.5', '1e1', 'NaN', '9007199254740992', '1%0A'].map(value => `?sessionId=a&callId=b&after=${value}`),
  ];
  for (const query of invalid) await send(400, query);
  assert.equal(checks, 4 + invalid.length);
  assert.equal(hub.getStats().totalPolls, 0);
  const result = await send(200, '?sessionId=%20session%20&callId=call&after=9007199254740991');
  assert.deepEqual(JSON.parse(result.body), { version: 1, state: 'absent', events: [] });
  assert.equal(result.headers['content-type'], 'application/json');
  registered.cleanup();
  assert.equal(registered.route, undefined);
});

test('route works on DSH 0.3 connection without requestRejection using WebServer peer or admit', async () => {
  const { hub } = fixture();
  let admissions = 0;
  const registered = routeFixture(hub, {
    admit(req) {
      admissions++;
      if (req.headers.rejected) return { rejection: req.headers.rejected };
      return { peer: { principal: { kind: req.headers.role ?? 'owner' } } };
    },
  });
  assert.equal(registered.route.auth, 'required');
  const withPeer = request();
  await registered.route.handler(withPeer.req, withPeer.res, { principal: { kind: 'owner' } });
  assert.equal(withPeer.res.statusCode, 200);
  assert.equal(admissions, 0);
  const deniedPeer = request();
  await registered.route.handler(deniedPeer.req, deniedPeer.res, { principal: { kind: 'guest' } });
  assert.equal(deniedPeer.res.statusCode, 403);
  const rejectedAdmit = request('?sessionId=session&callId=call', 'GET', { rejected: 401 });
  await registered.route.handler(rejectedAdmit.req, rejectedAdmit.res);
  assert.equal(rejectedAdmit.res.statusCode, 401);
  const okAdmit = request();
  await registered.route.handler(okAdmit.req, okAdmit.res);
  assert.equal(okAdmit.res.statusCode, 200);
  assert.equal(admissions, 2);
  registered.cleanup();
});

test('HTTP waiters enforce per-call and global limits, then detach on request close or abort', async () => {
  const { hub, begin, scheduled } = fixture({ maxWaitersPerCall: 1, maxTotalWaiters: 2 });
  const { route } = routeFixture(hub);
  begin();
  hub.beginCall(keys.sessionId, 'other');
  hub.beginCall(keys.sessionId, 'third');
  const requests = [request(), request('?sessionId=session&callId=other')];
  const pending = requests.map(({ req, res }) => route.handler(req, res));
  for (const callId of ['call', 'third']) {
    const { req, res } = request(`?sessionId=session&callId=${callId}`);
    await route.handler(req, res);
    assert.equal(res.statusCode, 429);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(req.listenerCount('close'), 0);
  }
  requests[0].req.emit('close');
  requests[1].req.emit('aborted');
  assert.equal(hub.getStats().activeWaiters, 0);
  assert.equal(scheduled.size, 0);
  await Promise.all(pending);
  for (const { req, res } of requests) {
    assert.equal(req.listenerCount('close'), 0);
    assert.equal(req.listenerCount('aborted'), 0);
    assert.equal(res.listenerCount('close'), 0);
    assert.equal(res.statusCode, undefined);
  }
});

test('an admitted owner losing its Peer cancels its parked HTTP poll', async () => {
  const { hub, begin, scheduled } = fixture();
  const peer = new AbortController();
  const { route } = routeFixture(hub, {
    requestRejection: () => undefined,
    admit: () => ({ peer: { principal: { kind: 'owner' }, signal: peer.signal } }),
  });
  begin();
  const { req, res } = request();
  const pending = route.handler(req, res);
  assert.equal(hub.getStats().activeWaiters, 1);
  peer.abort();
  await pending;
  assert.equal(res.statusCode, undefined);
  assert.equal(res.destroyed, true);
  assert.equal(hub.getStats().activeWaiters, 0);
  assert.equal(scheduled.size, 0);
});

test('real node:http GET survives request consumption and disconnect clears the waiter', async t => {
  const { hub, begin, push, scheduled } = fixture();
  const { route } = routeFixture(hub);
  const waiting = new EventEmitter();
  const server = createServer((req, res) => {
    req.resume();
    req.once('close', () => waiting.emit('consumed'));
    void route.handler(req, res).then(() => waiting.emit('settled'));
  });
  server.listen(0, '127.0.0.1');
  t.after(() => { hub.dispose(); server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}${route.path}?sessionId=session&callId=call`;
  begin();
  const consumed = once(waiting, 'consumed');
  const response = fetch(url);
  await consumed;
  assert.equal(hub.getStats().activeWaiters, 1);
  push(status);
  const received = await response;
  assert.equal(received.headers.get('cache-control'), 'no-store');
  assert.equal((await received.json()).events[0].seq, 1);

  const consumedNext = once(waiting, 'consumed');
  const client = get(`${url}&after=1`);
  client.on('error', () => {});
  await consumedNext;
  assert.equal(hub.getStats().activeWaiters, 1);
  const settled = once(waiting, 'settled');
  client.destroy();
  await settled;
  assert.equal(hub.getStats().activeWaiters, 0);
  assert.equal(scheduled.size, 0);
});
