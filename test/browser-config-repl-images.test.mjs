import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserConfigStore, sanitizeCodexId } from '../src/browser/config-store.mjs';
import { MAX_OUTPUT_CHAR_BUDGET, NodeReplAdapter, sanitizeResponseMeta } from '../src/browser/node-repl-adapter.mjs';
import { ReplEvaluator, rewriteTopLevelDeclarations, unwrapDisplayBridgeArg } from '../src/browser/repl-eval.mjs';
import { createNativeBrowserImportResolver, normalizeModuleSpecifier } from '../src/browser/worker.mjs';
import { detectImageMediaType, normalizeImageInput } from '../src/shared/images.mjs';
import { validateWorkerMessage } from '../src/shared/ipc.mjs';

const MINIMAL_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
const MINIMAL_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
const ACCESS_ENV = {
  BROWSER_USE_ACCESS_EXECUTOR_ID: 'fixture-executor',
  BROWSER_USE_ACCESS_PIPE_PATH: 'fixture-pipe',
  BROWSER_USE_ACCESS_VERIFYING_IDENTITY: 'fixture-identity',
};

test('sanitizeCodexId preserves valid IDs and deterministically hashes invalid/long IDs', () => {
  assert.equal(sanitizeCodexId('session_123-abc'), 'session_123-abc');
  const weird = sanitizeCodexId('dsh:workspace/1:turn@2');
  assert.match(weird, /^[A-Za-z0-9_-]{1,128}$/);
  assert.equal(sanitizeCodexId('dsh:workspace/1:turn@2'), weird);
  const longId = sanitizeCodexId('a'.repeat(200));
  assert.match(longId, /^[A-Za-z0-9_-]{1,128}$/);
});

test('BrowserConfigStore isolates per-session state in memory and blocks path traversal', async () => {
  const store = new BrowserConfigStore();
  await store.writeToml('browser/sessions/sess-a.toml', { 'https://example.com': 'approve' });
  await store.writeToml('browser/sessions/sess-b.toml', { 'https://other.test': 'deny' });

  const readA = await store.readToml('browser/sessions/sess-a.toml');
  assert.deepEqual(readA, { 'https://example.com': 'approve' });
  readA['https://tampered.test'] = 'approve';
  assert.deepEqual(await store.readToml('browser/sessions/sess-a.toml'), { 'https://example.com': 'approve' });
  assert.deepEqual(await store.readToml('browser/sessions/sess-b.toml'), { 'https://other.test': 'deny' });
  assert.deepEqual(await store.readToml('browser/sessions/missing.toml'), {});

  const reqs = await store.readRequirements();
  assert.equal(reqs.requirements.browserUse.disableAutoReview, true);
  assert.equal(reqs.requirements.featureRequirements.browser_use_full_cdp_access, false);

  await assert.rejects(() => store.readToml('../escape.toml'), /Invalid browser config key/);
  await assert.rejects(() => store.writeToml('/etc/passwd', {}), /Invalid browser config key/);
});

test('ReplEvaluator supports persistent bindings, top-level await, trailing comments, errors, and implicit images', async t => {
  const logs = [];
  const emittedImages = [];
  const evaluator = new ReplEvaluator({
    agent: {
      async ping(n) { return n * 2; },
      async fail() { await new Promise(r => setTimeout(r, 15)); throw new Error('async-boom'); },
      async screenshot() { return MINIMAL_JPEG; },
    },
    sandboxNodeRepl: Object.freeze({
      write: v => logs.push(`write:${String(v)}`),
      emitImage: async img => { emittedImages.push(normalizeImageInput(img)); },
      emitContentItem: () => {},
    }),
    onLog: line => logs.push(line),
    onImplicitImage: buf => {
      const normalized = normalizeImageInput(buf);
      emittedImages.push(normalized);
      return { id: `shot-${emittedImages.length}`, mediaType: normalized.mediaType, bytes: normalized.bytes };
    },
  });
  t.after(() => evaluator.close());

  const r1 = await evaluator.evaluate('const value = await agent.ping(21);\nvalue // trailing comment');
  assert.equal(r1.hasValue, true);
  assert.equal(r1.value, 42);

  const r2 = await evaluator.evaluate('console.log("val", value); nodeRepl.write("ok"); value + 1');
  assert.equal(r2.value, 43);
  assert.ok(logs.includes('val 42'));
  assert.ok(logs.includes('write:ok'));

  // Async rejection must not crash or poison the REPL.
  await assert.rejects(() => evaluator.evaluate('await agent.fail()'), /async-boom/);
  const r3 = await evaluator.evaluate('value');
  assert.equal(r3.value, 42);

  // Returning raw JPEG bytes converts into an implicit screenshot attachment.
  const rImg = await evaluator.evaluate('await agent.screenshot()');
  assert.equal(rImg.value.type, 'image');
  assert.equal(rImg.value.mediaType, 'image/jpeg');
  assert.equal(emittedImages.length, 1);

  // Top-level object literal and top-level block statement with await both work.
  const rObj = await evaluator.evaluate('{ a: 1, b: 2 }');
  assert.deepEqual(rObj.value, { a: 1, b: 2 });

  const rBlock = await evaluator.evaluate('{\n  const doubled = await agent.ping(7);\n  nodeRepl.write("block:" + doubled);\n}');
  assert.equal(rBlock.hasValue, false);
  assert.ok(logs.includes('write:block:14'));

  // Sandbox nodeRepl must NOT expose privileged properties.
  const rPriv = await evaluator.evaluate('({ hasEnv: "env" in nodeRepl, hasRpc: "rpc" in nodeRepl })');
  assert.deepEqual(rPriv.value, { hasEnv: false, hasRpc: false });

  // Reset clears previous variable bindings.
  evaluator.reset();
  await assert.rejects(() => evaluator.evaluate('value'), /value is not defined/);
});

test('rewriteTopLevelDeclarations rewrites top-level const/let/class while preserving inner scopes, strings, templates, comments, and regexes', () => {
  assert.equal(rewriteTopLevelDeclarations('const a = 1;\nlet b = 2;'), 'var a = 1;\nvar b = 2;');
  assert.equal(
    rewriteTopLevelDeclarations('const { url, title } = obj\nlet [x, y] = arr'),
    'var { url, title } = obj\nvar [x, y] = arr',
  );
  assert.equal(
    rewriteTopLevelDeclarations('class Helper extends Base {\n  run() { const inner = 1; return inner; }\n}'),
    'var Helper = class Helper extends Base {\n  run() { const inner = 1; return inner; }\n}',
  );

  // Nested scopes, loops, strings, nested templates, comments, regexes, property access, and sloppy `let = 1` stay intact.
  const preserved = [
    'for (const item of list) { const k = item; }',
    'for (let i = 0; i < 3; i++) { let j = i; }',
    'function fn() { const local = 1; let other = 2; return local + other; }',
    'const msg = `const x = ${(() => { const y = 1; return `let z = ${y}`; })()}`;',
    'const re = /const x = 1[/]let y/gi; // const comment\n/* let block */',
    'const ratio = 10 / 2 / 5;',
    'const prop = obj.const + obj?.let;',
    'let = 5;',
  ].join('\n');
  const rewritten = rewriteTopLevelDeclarations(preserved);
  assert.ok(rewritten.includes('for (const item of list) { const k = item; }'));
  assert.ok(rewritten.includes('for (let i = 0; i < 3; i++) { let j = i; }'));
  assert.ok(rewritten.includes('function fn() { const local = 1; let other = 2; return local + other; }'));
  assert.ok(rewritten.includes('var msg = `const x = ${(() => { const y = 1; return `let z = ${y}`; })()}`;'));
  assert.ok(rewritten.includes('var re = /const x = 1[/]let y/gi; // const comment\n/* let block */'));
  assert.ok(rewritten.includes('var ratio = 10 / 2 / 5;'));
  assert.ok(rewritten.includes('var prop = obj.const + obj?.let;'));
  assert.ok(rewritten.includes('\nlet = 5;'));
});

test('ReplEvaluator supports redeclaring top-level const/let/class across calls, exposes cua, and suppresses auto-emitted duplicates', async t => {
  const autoEmitted = new Set();
  const evaluator = new ReplEvaluator({
    agent: { async fetchUrl(n) { return `https://example.com/${n}`; } },
    cua: Object.freeze({
      async getState() {
        const state = { browsers: [{ id: '1' }] };
        autoEmitted.add(state);
        return state;
      },
    }),
    sandboxNodeRepl: Object.freeze({ write: () => {}, emitImage: async () => {}, emitContentItem: () => {} }),
    shouldSuppressResult: value => autoEmitted.has(value),
  });
  t.after(() => evaluator.close());

  // Exact scenario from prior DSH session: redeclaring `const url` across consecutive calls with await.
  const c1 = await evaluator.evaluate('const url = await agent.fetchUrl(1);\nurl');
  assert.equal(c1.value, 'https://example.com/1');
  const c2 = await evaluator.evaluate('const url = await agent.fetchUrl(2);\nurl');
  assert.equal(c2.value, 'https://example.com/2');

  // Redeclaring destructured let & class across calls.
  await evaluator.evaluate('let { a, b } = await Promise.resolve({ a: 1, b: 2 });');
  const c3 = await evaluator.evaluate('let { a, b } = { a: 10, b: 20 }; a + b');
  assert.equal(c3.value, 30);

  await evaluator.evaluate('class Box { value() { return 1; } }');
  const c4 = await evaluator.evaluate('class Box { value() { return 2; } }\nnew Box().value()');
  assert.equal(c4.value, 2);

  // Auto-emitted return value is suppressed (no duplicate result), while cua remains accessible after reset().
  const suppressed = await evaluator.evaluate('await cua.getState()');
  assert.equal(suppressed.hasValue, false);

  evaluator.reset();
  const afterReset = await evaluator.evaluate('typeof cua.getState');
  assert.equal(afterReset.value, 'function');
});

test('unwrapDisplayBridgeArg unwraps browser-client displayBridge envelopes and ignores unrelated objects', () => {
  assert.equal(
    unwrapDisplayBridgeArg({ type: 'value', value: '0 AXWebArea Title\n\t1 button OK' }),
    '0 AXWebArea Title\n\t1 button OK',
  );
  assert.equal(unwrapDisplayBridgeArg({ type: 'value', value: 42 }), '42');
  assert.equal(unwrapDisplayBridgeArg({ type: 'object', value: '{"a":1}' }), '{"a":1}');
  assert.equal(unwrapDisplayBridgeArg({ type: 'error', value: 'boom' }), '[error] boom');
  assert.equal(unwrapDisplayBridgeArg({ type: 'function', value: undefined }), '[Function]');

  // Non-matching shapes must return null so ordinary console.log objects stay intact.
  assert.equal(unwrapDisplayBridgeArg('raw string'), null);
  assert.equal(unwrapDisplayBridgeArg(null), null);
  assert.equal(unwrapDisplayBridgeArg({ type: 'value', value: 'x', extra: true }), null);
  assert.equal(unwrapDisplayBridgeArg({ type: 'custom', value: 'x' }), null);
  assert.equal(unwrapDisplayBridgeArg({ type: 'object', value: { nested: 1 } }), null);
});

test('sanitizeResponseMeta omits inline base64 data URLs while keeping useful metadata', () => {
  const bigBase64 = Buffer.alloc(1024, 0xaa).toString('base64');
  const raw = {
    'codex/browserUse': true,
    'codex/toolSurface': {
      browserId: '1',
      browserFamily: 'edge',
      openTabs: [{ id: 123, title: 'Example', url: 'https://example.com' }],
      screenshot: {
        tabId: '123',
        pageUrl: 'https://example.com',
        url: `data:image/jpeg;base64,${bigBase64}`,
      },
    },
  };
  const sanitized = sanitizeResponseMeta(raw);
  assert.equal(sanitized['codex/browserUse'], true);
  assert.equal(sanitized['codex/toolSurface'].browserFamily, 'edge');
  assert.equal(sanitized['codex/toolSurface'].screenshot.tabId, '123');
  assert.equal(sanitized['codex/toolSurface'].screenshot.pageUrl, 'https://example.com');
  assert.match(sanitized['codex/toolSurface'].screenshot.url, /^\[omitted data:image\/jpeg;base64, ~\d+ bytes\]$/);

  const cyclic = { name: 'root' };
  cyclic.self = cyclic;
  assert.deepEqual(sanitizeResponseMeta(cyclic), { name: 'root', self: '[Circular]' });
});

test('hardened shared evaluator keeps the bridge and native objects out of model code', async t => {
  const requests = [];
  const evaluator = new ReplEvaluator({
    hardened: true,
    bridge: { async dispatch(method, json) { requests.push([method, JSON.parse(json)]); return 'null'; } },
  });
  t.after(() => evaluator.close());
  const isolation = await evaluator.evaluate('[typeof process, typeof require, typeof Buffer, typeof __bridge, typeof nodeRepl.rpc]');
  assert.deepEqual(isolation.value, Array(5).fill('undefined'));
  for (const code of ['Function("return 1")()', 'globalThis.constructor.constructor("return 1")()',
    'nodeRepl.write.constructor("return 1")()', '(0, eval)("1")']) {
    await assert.rejects(evaluator.evaluate(code), /Code generation from strings disallowed/);
  }
  await assert.rejects(evaluator.evaluate('new WebAssembly.Module(Uint8Array.of(0,97,115,109,1,0,0,0))'), /Wasm code generation disallowed/);
  for (const code of ['await import("node:fs")', 'async () => import("@oai/sky")']) {
    await assert.rejects(evaluator.evaluate(code), /Dynamic import is blocked/);
  }
  const result = await evaluator.evaluate('const { nested: { n }, ...rest } = await Promise.resolve({ nested: { n: 21 }, extra: 2 }); n * rest.extra // trailing comment');
  assert.equal(result.value, 42);
  assert.equal((await evaluator.evaluate('let n = 22; n * rest.extra')).value, 44);
  assert.equal((await evaluator.evaluate('n')).value, 22);
  await evaluator.evaluate('await nodeRepl.emitImage(new Uint8Array([137,80,78,71,13,10,26,10]))');
  assert.deepEqual(requests, [['emitImage', { value: { data: MINIMAL_PNG.subarray(0, 8).toString('base64') } }]]);
  evaluator.reset();
  assert.equal((await evaluator.evaluate('typeof n')).value, 'undefined');
});

test('images.mjs detects JPEG/PNG and rejects invalid or oversized payloads', () => {
  assert.equal(detectImageMediaType(MINIMAL_JPEG), 'image/jpeg');
  assert.equal(detectImageMediaType(MINIMAL_PNG), 'image/png');

  const fromDataUrl = normalizeImageInput(`data:image/png;base64,${MINIMAL_PNG.toString('base64')}`);
  assert.equal(fromDataUrl.mediaType, 'image/png');
  assert.equal(fromDataUrl.ext, 'png');

  assert.throws(() => normalizeImageInput(Buffer.from('plain text')), /无法识别截图/);
  assert.throws(() => normalizeImageInput(MINIMAL_JPEG, { maxImageBytes: 4 }), /超过上限/);
});

// --- P10-04: raised output budget, native `browser-client.mjs` whitelist --------------------------

test('NodeReplAdapter output collector enforces the raised 160,000-char per-call budget', () => {
  assert.equal(MAX_OUTPUT_CHAR_BUDGET, 160_000);
  const adapter = new NodeReplAdapter({ accessEnv: ACCESS_ENV, browserService: { handleRpc() {} } });
  const clippedMarker = '... [truncated]';

  // A single native documentation dump below the ceiling is preserved byte for byte.
  const collector = adapter.beginExecution();
  adapter.recordOutput('a'.repeat(140_000));
  assert.deepEqual([collector.outputs.length, collector.outputs[0].length, collector.outputsTruncated], [1, 140_000, false]);
  // The remainder of the budget (20,000 chars) clips the next write and flags truncation.
  adapter.recordOutput('b'.repeat(30_000));
  assert.equal(collector.outputsTruncated, true);
  assert.equal(collector.outputs[1].length, 20_000 + clippedMarker.length);
  assert.ok(collector.outputs[1].endsWith(clippedMarker));
  assert.equal(collector.outputChars, MAX_OUTPUT_CHAR_BUDGET + clippedMarker.length);
  adapter.endExecution();

  // Exactly the budget still fits; the next write is dropped as truncated.
  const exact = adapter.beginExecution();
  adapter.recordOutput('c'.repeat(MAX_OUTPUT_CHAR_BUDGET));
  assert.deepEqual([exact.outputs.length, exact.outputs[0].length, exact.outputsTruncated], [1, MAX_OUTPUT_CHAR_BUDGET, false]);
  adapter.recordOutput('d');
  assert.deepEqual([exact.outputs.length, exact.outputsTruncated], [1, true]);
  adapter.endExecution();

  // A single write above the ceiling is clipped to the budget and flagged.
  const oversized = adapter.beginExecution();
  adapter.recordOutput('e'.repeat(MAX_OUTPUT_CHAR_BUDGET + 1_000));
  assert.deepEqual([oversized.outputs[0].length, oversized.outputsTruncated], [MAX_OUTPUT_CHAR_BUDGET + clippedMarker.length, true]);
  adapter.endExecution();
  assert.equal(adapter.activeCollector, null);
});

test('NodeReplAdapter keeps excluding the IAB backend (D23)', () => {
  const adapter = new NodeReplAdapter({ accessEnv: ACCESS_ENV, browserService: { handleRpc() {} }, availableBackends: ' edge, iab, IAB ,chrome ' });
  assert.equal(adapter.env.BROWSER_USE_AVAILABLE_BACKENDS, 'edge,chrome');
  assert.equal(new NodeReplAdapter({ accessEnv: ACCESS_ENV, browserService: { handleRpc() {} }, availableBackends: 'iab' })
    .env.BROWSER_USE_AVAILABLE_BACKENDS, '');
});

test('normalizeModuleSpecifier accepts only absolute browser-client paths and file URLs', () => {
  assert.equal(
    normalizeModuleSpecifier('C:\\Program Files\\Codex\\plugins\\chrome\\scripts\\browser-client.mjs'),
    'C:/Program Files/Codex/plugins/chrome/scripts/browser-client.mjs',
  );
  assert.equal(normalizeModuleSpecifier('/opt/codex/chrome/scripts/browser-client.mjs'), '/opt/codex/chrome/scripts/browser-client.mjs');
  assert.equal(normalizeModuleSpecifier('file:///C:/codex/chrome/scripts/browser-client.mjs'), 'C:/codex/chrome/scripts/browser-client.mjs');
  for (const rejected of [
    'node:fs', 'node:child_process', 'data:text/javascript,1', 'https://example.test/x.mjs',
    './scripts/browser-client.mjs', 'scripts/browser-client.mjs', '../scripts/browser-client.mjs',
    'C:\\codex\\..\\evil\\scripts\\browser-client.mjs', 'file:///C:/codex/../evil/scripts/browser-client.mjs',
    '', '   ', 42, null, undefined,
  ]) {
    assert.equal(normalizeModuleSpecifier(rejected), null, `expected null for ${String(rejected)}`);
  }
});

test('createNativeBrowserImportResolver freezes the setupBrowserRuntime facade and rejects everything else', async () => {
  const clientEntry = 'C:\\Program Files\\Codex\\plugins\\chrome\\scripts\\browser-client.mjs';
  const agent = { browsers: { get: async id => ({ id }) } };
  const resolve = createNativeBrowserImportResolver({ getAgent: () => agent, clientEntry });

  for (const specifier of [
    clientEntry,
    clientEntry.replace(/\\/g, '/'),
    clientEntry.toUpperCase(),
    'file:///C:/mirror/native-skills/26.1120.6357.1/chrome/scripts/browser-client.mjs',
    '/opt/codex/chrome/scripts/browser-client.mjs',
  ]) {
    const module = resolve(specifier);
    assert.ok(Object.isFrozen(module), `${specifier} must return a frozen module`);
    // Arguments are ignored: the same already-initialized worker agent comes back every time.
    assert.equal(await module.setupBrowserRuntime({ environment: 'codex-app' }), agent);
    assert.equal(await module.setupBrowserRuntime(), agent);
  }
  for (const specifier of ['node:fs', 'node:child_process', './scripts/browser-client.mjs', 'C:\\codex\\..\\x\\scripts\\browser-client.mjs', 'C:\\codex\\scripts\\other.mjs', 'https://example.test/scripts/browser-client.mjs', '']) {
    assert.throws(() => resolve(specifier), { name: 'UnifiedError', code: 'INVALID_ARGUMENT' }, specifier);
  }
});

test('ReplEvaluator importResolver runs the native control-chrome bootstrap across cells', async t => {
  const clientEntry = 'C:\\Program Files\\Codex\\plugins\\chrome\\scripts\\browser-client.mjs';
  const agent = { browsers: { get: async id => ({ id }) } };
  const evaluator = new ReplEvaluator({
    agent,
    sandboxNodeRepl: Object.freeze({ write: () => {}, emitImage: async () => {}, emitContentItem: () => {} }),
    importResolver: createNativeBrowserImportResolver({ getAgent: () => agent, clientEntry }),
  });
  t.after(() => evaluator.close());

  const first = await evaluator.evaluate(
    `const { setupBrowserRuntime } = await import(${JSON.stringify(clientEntry)});\nconst reused = await setupBrowserRuntime();\nreused === agent`,
  );
  assert.equal(first.value, true);
  const second = await evaluator.evaluate(
    `const { setupBrowserRuntime } = await import(${JSON.stringify(clientEntry)});\nconst reused = await setupBrowserRuntime();\n(await reused.browsers.get('1')).id`,
  );
  assert.equal(second.value, '1');
  const blocked = await evaluator.evaluate(`import('node:fs').catch(error => [error.name, error.code])`);
  assert.deepEqual(blocked.value, ['UnifiedError', 'INVALID_ARGUMENT']);
  const readonly = await evaluator.evaluate(`__cxuImport = 1; Object.getOwnPropertyDescriptor(globalThis, '__cxuImport').writable`);
  assert.equal(readonly.value, false);
});

// --- P10-08: strict JSON sanitization for response_meta and notifications ------------------------

test('P10-08 sanitizeResponseMeta and recordNotification produce strict IPC-valid JSON', () => {
  const sparse = [1, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
  sparse[6] = 'tail';
  const raw = {
    'codex/browserUse': true,
    dropped: undefined,
    'codex/toolSurface': {
      kind: 'browserUse',
      backend: 'chrome',
      browserFamily: 'edge',
      browserId: '1',
      history: { provider: 'chrome', browser_id: '1', screenshot: undefined },
    },
    numbers: sparse,
    createdAt: new Date('2026-12-02T07:00:00.000Z'),
    badDate: new Date('not-a-date'),
    pageUrl: new URL('https://example.test/path'),
    big: 123n,
  };

  const sanitized = sanitizeResponseMeta(raw);
  assert.equal(Object.hasOwn(sanitized, 'dropped'), false);
  assert.equal(Object.hasOwn(sanitized['codex/toolSurface'].history, 'screenshot'), false);
  assert.deepEqual(sanitized['codex/toolSurface'].history, { provider: 'chrome', browser_id: '1' });
  assert.deepEqual(sanitized.numbers, [1, null, null, null, null, null, 'tail']);
  assert.equal(sanitized.createdAt, '2026-12-02T07:00:00.000Z');
  assert.equal(sanitized.badDate, null);
  assert.equal(sanitized.pageUrl, 'https://example.test/path');
  assert.equal(sanitized.big, '123n');

  const adapter = new NodeReplAdapter({ accessEnv: ACCESS_ENV, browserService: { handleRpc() {} } });
  const collector = adapter.beginExecution();
  adapter.recordResponseMeta(raw);
  adapter.recordResponseMeta(['ignored-array']);
  adapter.recordResponseMeta(new Date());
  adapter.recordNotification({ kind: 'event', omitted: undefined, list: [undefined, Number.NaN], when: new Date('2026-12-02T07:00:00.000Z') });
  adapter.recordNotification(undefined);
  adapter.recordNotification('{"ok":true,"nested":{"x":1}}');
  adapter.recordNotification('plain text notice');
  adapter.endExecution();

  assert.equal(Object.hasOwn(collector.responseMeta, 'dropped'), false);
  assert.equal(Object.hasOwn(collector.responseMeta['codex/toolSurface'].history, 'screenshot'), false);
  assert.deepEqual(collector.notifications, [
    { kind: 'event', list: [null, null], when: '2026-12-02T07:00:00.000Z' },
    { ok: true, nested: { x: 1 } },
    'plain text notice',
  ]);
  assert.doesNotThrow(() => validateWorkerMessage({
    v: 1,
    type: 'result',
    id: 'ipc-json',
    sessionId: 'sess-1',
    callId: 'call-1',
    value: {
      response_meta: collector.responseMeta,
      notifications: collector.notifications,
    },
  }, 'browser'));
});
