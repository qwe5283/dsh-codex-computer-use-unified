import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { FeedEmitter, LiveCaptureSession } from '../src/browser/live-capture.mjs';
import { getImageDimensions, normalizeImageInput } from '../src/shared/images.mjs';

function png(width = 640, height = 480, size = 24) {
  const buffer = Buffer.alloc(size);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(buffer);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function webp(tag, payload, leadingChunk = Buffer.alloc(0)) {
  const bytes = Buffer.alloc(20 + leadingChunk.length + payload.length + (payload.length & 1));
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WEBP', 8);
  leadingChunk.copy(bytes, 12);
  const chunk = 12 + leadingChunk.length;
  bytes.write(tag, chunk);
  bytes.writeUInt32LE(payload.length, chunk + 4);
  payload.copy(bytes, chunk + 8);
  return bytes;
}

test('parses PNG, JPEG SOF0/SOF2 (including marker fill), WebP VP8/VP8L/VP8X and GIF header dimensions', () => {
  const jpeg = marker => Buffer.from(`ffd8ffe000044142ffffc400040000ffff${marker}000b0801e0028001011100ffd9`, 'hex');
  const lossy = Buffer.from('0000009d012a80c2e041', 'hex');
  const lossless = Buffer.from('2f00000000', 'hex');
  lossless.writeUInt32LE(639 | (479 << 14) | (1 << 28), 1);
  const extended = Buffer.alloc(10);
  extended.writeUIntLE(639, 4, 3);
  extended.writeUIntLE(479, 7, 3);
  const oddChunk = Buffer.from('4a554e4b010000002100', 'hex');
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.from('8002e001', 'hex')]);
  const valid = [png(), jpeg('c0'), jpeg('c2'), webp('VP8 ', lossy, oddChunk), webp('VP8L', lossless), webp('VP8X', extended), gif];
  for (const bytes of valid) {
    assert.deepEqual(getImageDimensions(bytes), { width: 640, height: 480 });
    assert.equal(getImageDimensions(bytes.subarray(0, 8)), null);
  }
  for (const bytes of [undefined, Buffer.from('not an image'), png(0), png().subarray(0, 23),
    jpeg('c2').subarray(0, -3), webp('VP8L', lossless).subarray(0, -1), webp('VP8L', Buffer.alloc(5)), gif.subarray(0, 9)]) {
    assert.equal(getImageDimensions(bytes), null);
  }
  const wrongIhdr = png();
  wrongIhdr.write('IDAT', 12);
  assert.equal(getImageDimensions(wrongIhdr), null);
  assert.deepEqual(normalizeImageInput(png()), { buffer: png(), bytes: 24, mediaType: 'image/png', ext: 'png' });
});

function manualTimers() {
  const queue = new Map();
  let now = 0;
  const timers = {
    setTimeout(callback, ms) {
      const handle = { unref() { handle.unrefed = true; } };
      queue.set(handle, { at: now + ms, callback });
      return handle;
    },
    clearTimeout(handle) { queue.delete(handle); },
  };
  function advance(ms) {
    const until = now + ms;
    for (;;) {
      const next = [...queue].filter(([, entry]) => entry.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [handle, entry] = next;
      queue.delete(handle);
      now = entry.at;
      entry.callback();
    }
    now = until;
  }
  return { timers, queue, advance, now: () => now };
}

test('FeedEmitter drains priority FIFO before the latest preview under one-slot backpressure', async () => {
  const clock = manualTimers();
  const sent = [];
  let blocked = false;
  const emitter = new FeedEmitter(event => {
    if (blocked) return false;
    sent.push(event);
    blocked = true;
    return true;
  }, clock);
  for (const event of [{ type: 'status' }, { type: 'action-start' }, { type: 'cursor', x: 1 }, { type: 'frame', frameId: 'old' },
    { type: 'action-end' }, { type: 'handoff' }, { type: 'cursor', x: 2 }, { type: 'frame', frameId: 'new' }]) emitter.emit(event);
  const flush = emitter.flushPending();
  for (let i = 0; i < 4; i++) {
    assert.ok([...clock.queue.keys()].every(handle => handle.unrefed));
    blocked = false;
    clock.advance(4);
  }
  await flush;
  assert.deepEqual(sent.map(event => event.type), ['status', 'action-start', 'action-end', 'handoff', 'frame']);
  assert.equal(sent.at(-1).frameId, 'new');
  assert.equal(clock.queue.size, 0);
});

test('FeedEmitter caps priority queue, times out a blocked flush, and releases outstanding timers on close', async () => {
  const clock = manualTimers();
  const sent = [];
  let blocked = true;
  const emitter = new FeedEmitter(event => blocked ? false : sent.push(event), clock);
  for (let n = 0; n < 40; n++) emitter.emit({ type: 'handoff', n });
  const flush = emitter.flushPending(12);
  clock.advance(12);
  await flush;
  assert.equal(sent.length, 0);
  blocked = false;
  clock.advance(4);
  assert.deepEqual(sent.map(event => event.n), Array.from({ length: 32 }, (_, i) => i + 8));
  blocked = true;
  emitter.emit({ type: 'cursor', x: 1 });
  emitter.emit({ type: 'cursor', x: 2 });
  blocked = false;
  clock.advance(4);
  assert.deepEqual(sent.at(-1), { type: 'cursor', x: 2 });
  blocked = true;
  emitter.emit({ type: 'status' });
  const closing = emitter.flushPending();
  emitter.close();
  await closing;
  assert.equal(clock.queue.size, 0);
});

function session(t, options = {}) {
  const sent = [];
  const clock = manualTimers();
  const capture = new LiveCaptureSession({ feed: event => sent.push(event), ...clock, ...options });
  t.after(() => capture.close());
  return { capture, sent, ...clock };
}

const command = (type, params = {}) => ({ method: 'execute', params: { type, browser_id: 'b', tab_id: 't', ...params } });
const ax = (kind, args) => command('tab_ax_action', { action: { kind, ...args } });
const rpc = (capture, request, result = {}) => capture.observeRpc(request)?.({ result });
const shot = (bytes = png()) => ({ data: bytes.toString('base64') });

test('throttles active screenshot RPC and passive frame publication at 500ms, while retaining the latest passive preview', async t => {
  const requests = [];
  const { capture, sent, advance } = session(t, { rawBrowserRpc: req => { requests.push(req); return shot(); } });
  await rpc(capture, ax('click', { target: 1 }));
  advance(499);
  await rpc(capture, ax('paste', { target: 1 }));
  assert.equal(requests.length, 1);
  advance(1);
  await rpc(capture, command('navigate_tab_reload'));
  assert.deepEqual(requests, Array(2).fill(command('tab_screenshot', { client_timeout_ms: 1500 })));
  await rpc(capture, command('tab_screenshot'), shot(png(400, 300)));
  assert.equal(capture.preview().frame.width, 400);
  assert.equal(sent.filter(e => e.type === 'frame').length, 2);
  advance(500);
  await rpc(capture, command('tab_ax_get_state'), { state: 'AX info', ...shot(png(320, 240)) });
  assert.equal(sent.filter(e => e.type === 'frame').length, 3);
  assert.equal(capture.preview().frame.width, 320);
  assert.equal(requests.length, 2);
});

test('active screenshot failure and timeout are silent; in-flight RPC stays non-reentrant even after timeout', async t => {
  const hanging = Promise.withResolvers();
  let calls = 0;
  const { capture, sent, queue, advance } = session(t, { rawBrowserRpc() {
    calls++;
    if (calls === 1) return hanging.promise;
    throw new Error('fixture screenshot failure');
  } });
  const first = rpc(capture, ax('click', { target: 1 }));
  await Promise.resolve();
  advance(500);
  await rpc(capture, ax('click', { target: 2 }));
  assert.equal(calls, 1);
  advance(1000);
  await first;
  await rpc(capture, ax('click', { target: 3 }));
  assert.equal(calls, 1);
  hanging.resolve(shot());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(capture.preview().frame, undefined);
  await rpc(capture, ax('click', { target: 4 }));
  assert.equal(calls, 2);
  assert.equal(sent.filter(e => e.type === 'action-end' && e.status === 'completed').length, 4);
  assert.equal(queue.size, 0);
});

test('close and abort drop late captures and release timers and abort listeners', async t => {
  const controller = new AbortController();
  const screenshot = Promise.withResolvers();
  const { capture, sent, queue } = session(t, { signal: controller.signal, rawBrowserRpc: () => screenshot.promise });
  const pending = rpc(capture, ax('click', { target: [2, 3] }));
  await Promise.resolve();
  assert.equal(queue.size, 1);
  controller.abort();
  await pending;
  assert.deepEqual(sent.slice(-2), [{ type: 'status', status: 'cancelled' }, { type: 'action-end', actionId: 'action-1', status: 'cancelled' }]);
  capture.close();
  screenshot.resolve(shot());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(queue.size, 0);
  assert.equal(capture.latestPreview, undefined);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('gates raw frame width and bytes, retains originals, and checks resized bytes independently', async t => {
  const { capture, sent } = session(t);
  await capture.recordImage(normalizeImageInput(png(1281)));
  assert.equal(capture.latestPreview.width, 1281);
  await capture.recordImage(normalizeImageInput(png(1280, 720, 256 * 1024 + 1)));
  assert.equal(capture.latestPreview.bytes, 256 * 1024 + 1);
  assert.equal(capture.droppedOversize, 2);
  assert.equal(sent.length, 0);
  await capture.recordImage(normalizeImageInput(png(1280, 720, 256 * 1024)));
  assert.equal(sent[0].width, 1280);
  assert.equal(Buffer.from(sent[0].data, 'base64').length, 256 * 1024);
  const resized = session(t, { resizeFrame(input, limits) {
    assert.equal(input.width, 1600);
    assert.deepEqual(limits, { maxWidth: 1280, maxBytes: 256 * 1024 });
    return png(800, 400);
  } });
  await resized.capture.recordImage(normalizeImageInput(png(1600, 800)));
  assert.equal(resized.sent[0].width, 800);
  assert.equal(resized.capture.latestPreview.width, 1600);
  assert.equal(resized.capture.droppedOversize, 0);
  const invalid = session(t, { resizeFrame: () => png(1281) });
  await invalid.capture.recordImage(normalizeImageInput(png(1600)));
  assert.equal(invalid.capture.droppedOversize, 1);
  assert.equal(invalid.sent.length, 0);
});

test('captures deferred click, drag, scroll and Playwright points without guessing AX indexes or out-of-bounds positions', async t => {
  const snapshot = Promise.withResolvers();
  const { capture, sent } = session(t, { rawBrowserRpc: () => snapshot.promise });
  const first = rpc(capture, ax('click', { target: [120, 240] }));
  assert.deepEqual(capture.pendingPoint, { x: 120, y: 240 });
  assert.equal(sent.some(e => e.type === 'cursor'), false);
  snapshot.resolve(shot());
  await first;
  for (const action of [ax('drag', { from: [1, 3], to: [4, 5] }), ax('drag', { from: [10, 20], to: 2 }),
    ax('scroll', { target: [640, 480] }), command('playwright_locator_click', { position: { x: 8, y: 10 } }),
    command('playwright_click', { x: 9, y: 11 }), ax('click', { target: [-1, 2] }), ax('click', { target: [641, 1] }),
    ax('click', { target: 3 }), ax('scroll', { target: [1, Infinity] })]) await rpc(capture, action);
  assert.deepEqual(sent.filter(e => e.type === 'cursor').map(({ frameId, x, y, width, height }) => [frameId, x, y, width, height]),
    [[120, 240], [4, 5], [10, 20], [640, 480], [8, 10], [9, 11]].map(([x, y]) => ['frame-1', x, y, 640, 480]));
  assert.deepEqual(capture.latestCursor, { x: 9, y: 11, width: 640, height: 480 });
  assert.equal(capture.pendingPoint, undefined);
});

test('tracks actual browser and tab RPC summaries, sanitizes labels/URLs, and ignores observations from the previous tab', async t => {
  const late = Promise.withResolvers();
  const { capture, sent, advance } = session(t, { rawBrowserRpc: () => late.promise });
  await rpc(capture, command('list_browsers'), [{ id: 'b', family: 'edge' }, { id: 'other', name: 'Chrome' }]);
  await rpc(capture, command('get_browser', { browser_id: undefined, id: 'b' }), { id: 'b', family: 'edge' });
  await rpc(capture, command('get_tab'), { title: 'Page\u0007title', url: 'https://user:pw@example.test/path?token=secret#fragment' });
  assert.deepEqual(capture.preview(), { browserName: 'Microsoft Edge', pageTitle: 'Page title', pageUrl: 'https://example.test/path' });
  const pending = rpc(capture, ax('click', { target: [4, 5] }));
  await rpc(capture, command('get_tab', { browser_id: 'other', tab_id: 'other-tab' }), { title: 'Other', url: 'file:///C:/secret' });
  late.resolve(shot());
  await pending;
  advance(500);
  assert.deepEqual(capture.preview(), { browserName: 'Google Chrome', pageTitle: 'Other', lastAction: 'click' });
  assert.equal(sent.some(e => e.type === 'frame' || e.type === 'cursor'), false);
});

test('marks failed actions without sending a screenshot and rebinds the latest point to each new live frame', async t => {
  let shots = 0;
  const { capture, advance, sent } = session(t, { rawBrowserRpc: () => { shots++; return shot(); } });
  await capture.observeRpc(ax('click', { target: [22, 30] }))({ failed: true, error: new Error('fixture click failed') });
  assert.equal(shots, 0);
  assert.equal(sent.at(-1).status, 'failed');
  await rpc(capture, ax('click', { target: [22, 30] }));
  advance(500);
  await rpc(capture, command('tab_screenshot'), shot());
  assert.deepEqual(sent.filter(e => e.type === 'cursor').map(e => e.frameId), ['frame-1', 'frame-2']);
  assert.equal(shots, 1);
});

test('ties a cursor to the original thumbnail coordinate system and to the resized live frame', async t => {
  const clock = manualTimers();
  const sent = [];
  let blocked = true;
  const { capture } = session(t, { ...clock, feed: event => blocked ? false : sent.push(event),
    rawBrowserRpc: () => shot(png(1600, 800)), resizeFrame: () => png(800, 400) });
  await rpc(capture, ax('click', { target: [600, 400] }));
  blocked = false;
  clock.advance(4);
  assert.deepEqual(sent.map(e => e.type), ['action-start', 'action-end', 'frame', 'cursor']);
  assert.deepEqual(sent.at(-1), { type: 'cursor', frameId: 'frame-1', x: 300, y: 200, width: 800, height: 400 });
  assert.deepEqual(capture.latestCursor, { x: 600, y: 400, width: 1600, height: 800 });
});

test('P10-08 parses tab_ax_get_state header with Chinese, escaped quotes, and sanitized URLs', async t => {
  const { capture } = session(t);
  await rpc(capture, command('tab_ax_get_state'), {
    state: 'Browser tab: t, Title: "元宝 - \\"腾讯AI助手\\"\u0007", URL: "https://user:pass@yuanbao.tencent.com/chat/1?token=secret#frag".\n[1] button "发送"',
    ...shot(),
  });
  assert.equal(capture.preview().pageTitle, '元宝 - "腾讯AI助手"');
  assert.equal(capture.preview().pageUrl, 'https://yuanbao.tencent.com/chat/1');
  assert.equal(capture.preview().lastAction, 'tab_ax_get_state');
  assert.equal(capture.preview().frame.width, 640);

  // Also supports raw string summary and rejects non-http(s) URLs.
  await rpc(
    capture,
    command('tab_ax_get_state', { tab_id: 't2' }),
    'Browser tab: t2, Title: "本地页面", URL: "file:///C:/secret.html".\n[1] text',
  );
  assert.equal(capture.preview().pageTitle, '本地页面');
  assert.equal(capture.preview().pageUrl, undefined);
});

test('P10-08 persists browserName and tab metadata across LiveCaptureSession instances and clears on navigation', async t => {
  const browserNames = new Map();
  const sessionMemory = { browserName: undefined, tabMeta: new Map() };

  const call1 = session(t, { browserNames, sessionMemory });
  await rpc(call1.capture, command('get_browser', { browser_id: '1' }), { id: '1', family: 'edge' });
  await rpc(
    call1.capture,
    command('tab_ax_get_state', { browser_id: '1', tab_id: 'tab-1' }),
    'Browser tab: tab-1, Title: "元宝对话", URL: "https://yuanbao.tencent.com/chat".\n[1] text',
  );
  assert.deepEqual(call1.capture.preview(), {
    browserName: 'Microsoft Edge',
    pageTitle: '元宝对话',
    pageUrl: 'https://yuanbao.tencent.com/chat',
    lastAction: 'tab_ax_get_state',
  });

  // Follow-up pure-JS call (no RPCs) keeps browserName so meta.cxu.app stays stable.
  const call2 = session(t, { browserNames, sessionMemory });
  assert.deepEqual(call2.capture.preview(), { browserName: 'Microsoft Edge' });

  // Follow-up action on the same tab without title/url in response backfills remembered metadata.
  const call3 = session(t, { browserNames, sessionMemory });
  await rpc(call3.capture, command('tab_ax_action', { browser_id: '1', tab_id: 'tab-1', action: { kind: 'click', target: 10 } }), { ok: true });
  assert.deepEqual(call3.capture.preview(), {
    browserName: 'Microsoft Edge',
    pageTitle: '元宝对话',
    pageUrl: 'https://yuanbao.tencent.com/chat',
    lastAction: 'click',
  });

  // Navigation clears stale title and updates URL in sessionMemory.
  const call4 = session(t, { browserNames, sessionMemory });
  await rpc(call4.capture, command('tab_goto', { browser_id: '1', tab_id: 'tab-1', url: 'https://example.test/next?q=1' }), { ok: true });
  assert.deepEqual(call4.capture.preview(), {
    browserName: 'Microsoft Edge',
    pageUrl: 'https://example.test/next',
    lastAction: 'tab_goto',
  });

  const call5 = session(t, { browserNames, sessionMemory });
  await rpc(call5.capture, command('tab_ax_action', { browser_id: '1', tab_id: 'tab-1', action: { kind: 'click', target: 2 } }), { ok: true });
  assert.deepEqual(call5.capture.preview(), {
    browserName: 'Microsoft Edge',
    pageUrl: 'https://example.test/next',
    lastAction: 'click',
  });

  // Reload without url/title clears tabMeta completely.
  await rpc(call5.capture, command('tab_reload', { browser_id: '1', tab_id: 'tab-1' }), { ok: true });
  assert.equal(sessionMemory.tabMeta.size, 0);

  // tabMeta enforces 64-entry FIFO eviction.
  for (let i = 0; i < 70; i++) {
    call5.capture.selectTab({ browserId: '1', tabId: `tab-${i}`, title: `Page ${i}`, url: `https://example.test/${i}` });
  }
  assert.equal(sessionMemory.tabMeta.size, 64);
  assert.equal(sessionMemory.tabMeta.has(JSON.stringify(['1', 'tab-0'])), false);
  assert.equal(sessionMemory.tabMeta.has(JSON.stringify(['1', 'tab-69'])), true);
});
