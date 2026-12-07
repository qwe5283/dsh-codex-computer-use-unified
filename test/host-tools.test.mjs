import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { apply, inject, storeScreenshots } from '../src/index.mjs';
import { getFixedConfigFingerprint } from '../src/config.mjs';
import { discoverOaiPackages } from '../src/shared/discovery.mjs';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const makeExec = (sessionId = 'session-1', extra = {}) => ({
  agent: { session: { id: sessionId, turn: 1 } }, signal: new AbortController().signal,
  callId: `call-${Math.random()}`, name: 'codex_browser_js', ...extra,
});

function mockPools() {
  const calls = [];
  const computerPool = {
    calls: [], stops: [], releases: [], ended: [], disposed: 0,
    async call(sessionId, action, args, options) {
      this.calls.push({ sessionId, action, args, options }); calls.push(['computer', action]);
      if (action === 'launch_app') return {
        action, window: { app: 'notepad.exe' },
        screenshots: [{ id: 'desk-1', width: 800, height: 600, url: `data:image/png;base64,${PNG.toString('base64')}` }],
      };
      if (action === 'js') return {
        ok: true, has_result: true, result: { value: 2 }, outputs: ['computer done'],
        screenshots: [
          { id: 'desk-js', width: 800, height: 600, zIndex: 0, base64: PNG.toString('base64'), mediaType: 'image/png' },
          { id: 'desk-popup', width: 100, height: 80, zIndex: 1, base64: PNG.toString('base64'), mediaType: 'image/png' },
        ],
        window: { id: 7, app: 'notepad.exe', displayName: 'Notepad', title: null },
        capabilities: { protocol: 'window3', paste: true, disable_diff: true }, reset_performed: args.reset_repl === true,
      };
      return { windows: [] };
    },
    getStatus: () => ({ state: 'stopped', running: false, owner: null, turnId: null }),
    async stopSession(sessionId) { this.stops.push(sessionId); return true; },
    async release(sessionId, turnId) { this.releases.push([sessionId, turnId]); return true; },
    async endTurn(sessionId, turnId) { this.ended.push([sessionId, turnId]); return { ran: 0, errors: [] }; },
    async dispose() { this.disposed += 1; },
  };
  const browserPool = {
    calls: [], stops: [], ended: [], disposed: 0,
    async call(sessionId, action, args, options) {
      this.calls.push({ sessionId, action, args, options }); calls.push(['browser', action]);
      if (action === 'setup') return {
        initialized: true, runtime_version: '0.1.1', runtime_source: 'fixture', codex_app_version: null,
        available_backends: 'chrome', ax_enabled: true, live_browser_verified: true,
        browsers: [{ id: '1', name: 'Chrome', open_tabs: [{ id: '7', providerTabId: 7, claimed: false }] }],
        documentation_source: null, documentation: null, quick_start: 'Use AX', note: 'ready',
      };
      return {
        ok: true, has_result: true, result: 2, outputs: ['done'], notifications: [],
        screenshots: [{ id: 'web-1', mediaType: 'image/jpeg', base64: JPEG.toString('base64') }],
      };
    },
    getSessionStatus: sessionId => ({ state: 'stopped', running: false, sessionId }),
    async stopSession(sessionId) { this.stops.push(sessionId); return true; },
    async endTurn(sessionId, turnId) { this.ended.push([sessionId, turnId]); return { ran: 0, errors: [] }; },
    async dispose() { this.disposed += 1; },
  };
  return { calls, computerPool, browserPool };
}

async function fixture(t, config = {}, overrides = {}, host = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'cxu-host-tools-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const skyDir = join(dataDir, 'sky');
  const cuaDir = join(dataDir, 'cua');
  const codexPath = join(dataDir, 'codex.exe');
  await mkdir(skyDir);
  await writeFile(join(skyDir, 'package.json'), JSON.stringify({
    name: '@oai/sky', version: '0.7.26',
    exports: { '.': './index.js', './service': './service.js' },
  }));
  await writeFile(join(skyDir, 'index.js'), 'export {};\n');
  await writeFile(join(skyDir, 'service.js'), 'export {};\n');
  await mkdir(cuaDir);
  await writeFile(join(cuaDir, 'package.json'), JSON.stringify({
    name: '@oai/cua', version: '0.2.8',
    exports: { '.': './index.js', './tinyskyAlt': './tinysky-alt.js' },
  }));
  await writeFile(join(cuaDir, 'index.js'), 'export {};\n');
  await writeFile(join(cuaDir, 'tinysky-alt.js'), 'export {};\n');
  await writeFile(codexPath, 'fixture');
  const pools = mockPools();
  const tools = new Map(host.skills ? [['skill', { name: 'skill' }]] : []);
  const registrationOptions = new Map();
  const commands = new Map();
  const injectedDeps = [];
  const agents = new Map();
  const events = new Map();
  const effects = [];
  const guards = [];
  const guardDisposers = [];
  const skillProviderDisposers = [];
  const state = { mode: 'danger-full-access', policy: 'never', confirm: '确认执行', browser: '允许本次会话', asks: 0, failSave: false };
  const ctx = {
    baseDir: dataDir,
    tools: {
      get: name => tools.get(name),
      register: (tool, options) => { tools.set(tool.name, tool); registrationOptions.set(tool.name, options); },
      guard: callback => { guards.push(callback); return () => guardDisposers.push(callback); },
    },
    on: (name, callback) => {
      const listeners = events.get(name) ?? [];
      listeners.push(callback);
      events.set(name, listeners);
      return () => events.set(name, (events.get(name) ?? []).filter(listener => listener !== callback));
    },
    effect: callback => effects.push(callback),
    sandboxPolicy: { resolve: () => ({ mode: state.mode }) },
    get: key => {
      if (key === 'skills') return host.skills ? {} : undefined;
      if (key === 'agents') return agents;
      if (key === 'approval') return {
        config: { policy: state.policy }, overrideOf: () => state.policy,
        request: async () => 'allowed-once',
      };
      if (key === 'userQuestions') return {
        ask: async request => {
          state.asks += 1;
          const question = request.questions[0];
          const selected = question.id.startsWith('cxu-confirm') ? state.confirm : state.browser;
          return { answers: [{ id: question.id, selected: [selected] }] };
        },
      };
      return undefined;
    },
    attachments: {
      saveImages: async images => {
        if (state.failSave) throw new Error('disk full');
        return images.map((image, index) => ({
          attachmentId: `att-${index}`, mediaType: image.mediaType, bytes: image.data.length,
          width: 800, height: 600, name: image.name,
        }));
      },
    },
    inject: (deps, callback) => {
      injectedDeps.push([...deps]);
      if (deps.includes('commands')) callback({ commands: { register: command => commands.set(command.name, command) } });
    },
  };
  if (host.skills) {
    ctx.plugin = ({ apply: register }) => {
      register({ skills: { registerProvider: () => () => skillProviderDisposers.push('provider') } });
      return () => skillProviderDisposers.push('fiber');
    };
  }
  const runtime = apply(ctx, {
    ...config,
    __dataDir: dataDir,
    computer: { skyDir, codexPath, ...config.computer },
    __test: {
      ...pools,
      discoverOaiPackages: opts => discoverOaiPackages({ ...opts, cuaDir }),
      inspectBrowserEnvironment: async () => ({
        platform: 'win32', runtimeFound: true, runtime: { version: '0.1.1', source: 'fixture' }, runtimeError: null,
        codexAppVersion: null, browsers: { edge: {}, chrome: {} }, readyBrowsers: ['edge'], activeExtensionPipes: [],
        liveBrowserVerified: false, note: 'ready',
      }),
      ...overrides,
    },
  });
  t.after(async () => { for (const effect of effects) await effect()(); });
  const emit = (name, ...args) => { for (const listener of [...(events.get(name) ?? [])]) listener(...args); };
  return {
    ctx, runtime, tools, registrationOptions, commands, injectedDeps, agents, events, emit, effects, guards, guardDisposers,
    skillProviderDisposers, state, ...pools,
  };
}

function matchesJsonSchema(value, schema) {
  if (!schema || Object.keys(schema).length === 0) return true;
  if (schema.oneOf) return schema.oneOf.filter(candidate => matchesJsonSchema(value, candidate)).length === 1;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (Object.hasOwn(schema, 'const') && schema.const !== value) return false;
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    if ((schema.required ?? []).some(key => !Object.hasOwn(value, key))) return false;
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (Object.hasOwn(value, key) && !matchesJsonSchema(value[key], child)) return false;
    }
    if (schema.additionalProperties === false
      && Object.keys(value).some(key => !Object.hasOwn(schema.properties ?? {}, key))) return false;
    return true;
  }
  if (schema.type === 'array') return Array.isArray(value)
    && (!schema.items || value.every(item => matchesJsonSchema(item, schema.items)));
  if (schema.type === 'string') return typeof value === 'string';
  if (schema.type === 'boolean') return typeof value === 'boolean';
  if (schema.type === 'integer') return Number.isInteger(value);
  if (schema.type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (schema.type === 'null') return value === null;
  return true;
}

function assertCanonicalOutput(tool, value) {
  assert.equal(tool.output.schema.type, 'object', tool.name);
  assert.equal(tool.output.schema.additionalProperties, true, tool.name);
  assert.equal(matchesJsonSchema(value, tool.output.schema), true,
    `${tool.name} canonical output violates output.schema: ${JSON.stringify(value)}`);
}

test('plugin registers seven primary tools and no commands with structured output and validation', async t => {
  const { tools, commands, injectedDeps } = await fixture(t);
  assert.deepEqual([...tools.keys()].sort(), [
    'codex_browser_js', 'codex_browser_setup', 'codex_browser_status', 'codex_browser_stop',
    'codex_computer_js', 'codex_computer_status', 'codex_computer_stop',
  ]);
  assert.equal(commands.size, 0);
  assert.equal(injectedDeps.some(deps => deps.includes('commands')), false);
  for (const tool of tools.values()) {
    assert.notDeepEqual(tool.output.schema, {});
    assert.equal(typeof tool.output.render, 'function');
    assert.equal(typeof tool.output.presentationMeta, 'function');
  }
  assert.equal(tools.get('codex_browser_status').isConcurrencySafe(), true);
  assert.equal(tools.get('codex_computer_status').isConcurrencySafe(), true);
  assert.equal(tools.get('codex_browser_js').isConcurrencySafe(), false);
  await assert.rejects(() => tools.get('codex_browser_js').execute({}, makeExec()), /missing required parameter "code"/);
  await assert.rejects(() => tools.get('codex_browser_js').execute({ code: ' ' }, makeExec()), /非空/);
  await assert.rejects(() => tools.get('codex_browser_js').execute({ code: '1', title: ' ' }, makeExec()), /title/);
  await assert.rejects(() => tools.get('codex_browser_js').execute({ code: '1', timeout_ms: 12.5 }, makeExec()), /must be an integer/);
  await assert.rejects(() => tools.get('codex_browser_js').execute({ code: '1', timeout_ms: 500 }, makeExec()), /must be >= 1000/);
  await assert.rejects(() => tools.get('codex_computer_js').execute({ code: '1' }, makeExec()), /missing required parameter "title"/);
  await assert.rejects(() => tools.get('codex_computer_js').execute({ title: ' ', code: '1' }, makeExec()), /非空的 title/);
  await assert.rejects(() => tools.get('codex_computer_js').execute({ title: 'Run', code: ' ' }, makeExec()), /非空的 code/);
  await assert.rejects(() => tools.get('codex_computer_js').execute({ title: '', code: '1' }, makeExec()), /非空的 title/);
  await assert.rejects(() => tools.get('codex_computer_js').execute({ title: 'Run', code: '1', timeout_ms: 120001 }, makeExec()), /must be <= 120000/);
});

test('screenshots are validated, stripped, rendered and projected to CardMetaV1', async t => {
  const { tools } = await fixture(t, { computer: { legacyTools: true } });
  const exec = makeExec();
  const browser = await tools.get('codex_browser_js').execute({ code: '1+1' }, exec);
  assert.equal(browser.screenshots[0].base64, undefined);
  assert.equal(browser.screenshots[0].attachment.attachmentId, 'att-0');
  const browserMeta = tools.get('codex_browser_js').output.presentationMeta({ code: '1+1' }, browser);
  assert.deepEqual(browserMeta.cxu.frameRef, {
    attachmentId: 'att-0', mediaType: 'image/jpeg', bytes: JPEG.length, width: 800, height: 600, name: 'codex-browser-web-1.jpg',
  });
  assert(!JSON.stringify(browserMeta).includes(JPEG.toString('base64')));
  const browserRender = tools.get('codex_browser_js').output.render({}, browser);
  assert(browserRender.some(block => block.type === 'image' && block.attachment.attachmentId === 'att-0'));
  assert(browserRender.some(block => block.type === 'text' && block.text === 'done'));

  const computer = await tools.get('codex_computer_action').execute({ action: 'launch_app', app: 'notepad.exe' }, makeExec());
  assert.equal(computer.screenshots[0].url, undefined);
  const computerMeta = tools.get('codex_computer_action').output.presentationMeta({ action: 'launch_app', app: 'notepad.exe' }, computer);
  assert.equal(computerMeta.cxu.surface, 'computer');
  assert.equal(computerMeta.cxu.app, 'Notepad');
  assert.equal(computerMeta.cxu.frameRef.mediaType, 'image/png');
  const computerRender = tools.get('codex_computer_action').output.render({}, computer);
  assert(computerRender[0].text.includes('coordinate_note'));
  assert(computerRender[0].text.includes('displayed_width'));
  assert(computerRender.some(block => block.type === 'text' && block.text === 'screenshot_id=desk-1'));

  const handoff = tools.get('codex_browser_js').output.presentationMeta({ code: 'login' }, {
    handoff: { reason: 'authentication', detail: 'Sign in required' }, screenshots: [],
  });
  assert.equal(handoff.cxu.status, 'handoff');
  assert.deepEqual(handoff.cxu.handoff, { kind: 'user-action-required', reason: 'authentication', detail: 'Sign in required' });
  assert(!/base64|token|cookie|password|secret|credential/i.test(JSON.stringify(handoff)));
  const sanitized = tools.get('codex_browser_js').output.presentationMeta({ code: 'login' }, {
    handoff: { reason: 'other', detail: 'token=abc123 data:image/png;base64,AAAA' }, screenshots: [],
  });
  assert(!sanitized.cxu.handoff.detail.includes('abc123'));
  assert(!sanitized.cxu.handoff.detail.includes('data:image'));

  const direct = await storeScreenshots({ screenshots: [{ id: 'x', url: `data:image/png;base64,${PNG.toString('base64')}` }] }, {
    saveImages: async images => images.map(image => ({ attachmentId: 'direct', mediaType: image.mediaType, bytes: image.data.length, width: 1, height: 1 })),
  });
  assert.equal(direct.screenshots[0].url, undefined);
});

test('browser completion card uses the last valid screenshot attachment', async t => {
  const { tools } = await fixture(t);
  const output = tools.get('codex_browser_js').output;
  const first = { attachmentId: 'blue', mediaType: 'image/jpeg', bytes: JPEG.length, width: 800, height: 600 };
  const last = { ...first, attachmentId: 'green' };
  const screenshots = [first, last, { ...last, attachmentId: 'invalid', width: 0 }].map(attachment => ({ attachment }));
  assert.deepEqual(output.presentationMeta({ code: 'capture()' }, { screenshots }).cxu.frameRef, last);
});

test('browser feed begins before dispatch, forwards worker events and ends on every outcome', async t => {
  const seen = [];
  const feed = {
    beginCall: (...keys) => seen.push(['begin', ...keys]),
    push: (...params) => seen.push(['push', ...params]),
    endCall: (...keys) => seen.push(['end', ...keys]),
    dispose() {},
  };
  const { tools, browserPool, runtime } = await fixture(t, {}, { liveFeed: feed });
  const tool = tools.get('codex_browser_js');
  assert.equal(runtime.liveFeed, feed);
  const event = { type: 'status', status: 'running' };
  for (const outcome of ['success', 'failure', 'timeout', 'cancelled']) {
    const controller = new AbortController();
    const exec = makeExec('s', { callId: outcome, signal: controller.signal });
    seen.length = 0;
    browserPool.call = async (session, action, _args, options) => {
      assert.equal(session, 's');
      assert.equal(action, 'js');
      assert.deepEqual(seen, [['begin', 's', outcome]]);
      options.onFeed(event);
      if (outcome === 'failure') throw new Error('worker failed');
      if (outcome === 'timeout') throw Object.assign(new Error('timed out'), { code: 'CALL_TIMEOUT' });
      if (outcome === 'cancelled') controller.abort();
      return { result: 1 };
    };
    const result = tool.execute({ code: '1' }, exec);
    if (outcome === 'success') assert.deepEqual(await result, { result: 1 });
    else await assert.rejects(result);
    assert.deepEqual(seen, [['begin', 's', outcome], ['push', 's', outcome, event], ['end', 's', outcome]]);
  }
  seen.length = 0;
  browserPool.call = async (_session, _action, _args, options) => {
    assert.equal(options.onFeed, undefined);
    return { result: 1 };
  };
  await tool.execute({ code: '1' }, makeExec('s', { callId: ' ' }));
  assert.deepEqual(seen, []);
});

test('private browser preview is UI-only, survives DSH cloning, and reuses canonical screenshots', async t => {
  const { tools, browserPool, ctx } = await fixture(t);
  const tool = tools.get('codex_browser_js');
  const saved = [];
  const save = ctx.attachments.saveImages;
  ctx.attachments.saveImages = images => { saved.push(...images); return save(images); };
  const previewBytes = PNG.toString('base64');
  const preview = {
    frame: { base64: previewBytes, mediaType: 'image/png' },
    cursor: { x: 80, y: 60, width: 800, height: 600, frameId: 'ignored' },
    browserName: '  Microsoft\n Edge  ', pageTitle: 'Documentation token=private', pageUrl: 'https://example.test/private?token=private',
    lastAction: 'click', diagnostics: { token: 'do-not-expose' },
  };
  const canonical = { ok: true, has_result: true, result: 42, outputs: ['console'] };
  browserPool.call = async () => ({ ...canonical, _cxu_preview: preview });
  const args = Object.freeze({ code: '42' });
  const result = await tool.execute(args, makeExec('s', { arguments: args }));
  assert.deepEqual(result, canonical);
  const detached = Object.freeze(structuredClone(result));
  assert.deepEqual(tool.output.render(args, detached), tool.output.render(args, canonical));
  const projected = tool.output.presentationMeta(args, detached);
  assert.deepEqual(projected, tool.output.presentationMeta({}, result));
  assert.deepEqual(projected.cxu, {
    version: 1, surface: 'browser', action: 'js', status: 'completed', app: 'Microsoft Edge', detail: 'Documentation token=[redacted]',
    frameRef: { attachmentId: 'att-0', mediaType: 'image/png', bytes: PNG.length, width: 800, height: 600, name: 'codex-browser-preview.png' },
    cursor: { x: 80, y: 60, width: 800, height: 600 },
  });
  assert(!JSON.stringify(projected).includes(previewBytes));
  assert(!JSON.stringify(projected).includes('do-not-expose'));
  assert.equal(tool.output.presentationMeta({ ...args }, detached).cxu.frameRef, undefined);
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].data, PNG);

  browserPool.call = async () => ({ ...canonical, _cxu_preview: { ...preview, pageTitle: undefined },
    screenshots: [{ id: 'web-1', mediaType: 'image/jpeg', base64: JPEG.toString('base64') }] });
  const withScreenshot = await tool.execute(args, makeExec());
  const reused = tool.output.presentationMeta(args, withScreenshot).cxu;
  assert.equal(reused.frameRef.name, 'codex-browser-web-1.jpg');
  assert.equal(reused.detail, 'https://example.test');
  assert.equal(saved.length, 2);
});

test('preview attachment failure does not alter the model result or leak errors', async t => {
  const warnings = [];
  const logger = { info() {}, warn: message => warnings.push(message), error() {} };
  const { tools, browserPool, state } = await fixture(t, {}, { logger });
  state.failSave = true;
  const canonical = { result: 7, browser: { name: ' Google Chrome ' } };
  browserPool.call = async () => ({ ...canonical, _cxu_preview: {
    frame: { base64: PNG.toString('base64'), mediaType: 'image/png' },
    cursor: { x: -1, y: 1, width: 1, height: 1 }, lastAction: 'navigate',
  } });
  const tool = tools.get('codex_browser_js');
  const result = await tool.execute({ code: '7' }, makeExec());
  assert.deepEqual(result, canonical);
  assert.deepEqual(tool.output.presentationMeta({}, result).cxu, {
    version: 1, surface: 'browser', action: 'js', status: 'completed', app: 'Google Chrome', detail: 'navigate',
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /UI/);
  assert(!warnings[0].includes('disk full'));
});

test('P10-08 filters internal browser RPC names from card detail while keeping readable verbs', async t => {
  const { tools, browserPool } = await fixture(t);
  const tool = tools.get('codex_browser_js');
  for (const internalAction of ['tab_ax_get_state', 'tab_screenshot', 'browser_get', 'browsers_list', 'playwright_click']) {
    browserPool.call = async () => ({
      ok: true, has_result: false, outputs: [], notifications: [], screenshots: [],
      _cxu_preview: { browserName: 'Microsoft Edge', lastAction: internalAction },
    });
    const result = await tool.execute({ code: '1' }, makeExec());
    const meta = tool.output.presentationMeta({}, result).cxu;
    assert.equal(meta.app, 'Microsoft Edge');
    assert.equal(meta.detail, undefined, `${internalAction} must not leak into meta.cxu.detail`);
  }

  browserPool.call = async () => ({
    ok: true, has_result: false, outputs: [], notifications: [], screenshots: [],
    _cxu_preview: { browserName: 'Microsoft Edge', lastAction: 'click' },
  });
  const clickResult = await tool.execute({ code: '1' }, makeExec());
  assert.equal(tool.output.presentationMeta({}, clickResult).cxu.detail, 'click');
});

test('status tools are read-only and worker configuration is namespaced and private', async t => {
  const { tools, computerPool, browserPool } = await fixture(t, { computer: { legacyTools: true } });
  const computer = await tools.get('codex_computer_status').execute({}, makeExec());
  assert.equal(computer.runtime_found, true);
  assert.equal(computer.runtime_version, '0.7.26');
  assert.equal(computer.worker.running, false);
  const browser = await tools.get('codex_browser_status').execute({}, makeExec());
  assert.equal(browser.runtimeFound, true);
  assert.deepEqual(browser.readyBrowsers, ['edge']);
  assert.equal(computerPool.calls.length, 0);
  assert.equal(browserPool.calls.length, 0);

  await tools.get('codex_computer_action').execute({ action: 'launch_app', app: 'notepad.exe', reason: 'test' }, makeExec());
  const computerCall = computerPool.calls.at(-1);
  assert.equal('reason' in computerCall.args, false);
  assert(computerCall.options.config.codexHome.includes('computer-home-'));
  assert(!/[\\/]\.codex(?:[\\/]|$)/i.test(computerCall.options.config.codexHome));
  await tools.get('codex_browser_js').execute({ code: '1', timeout_ms: 15000, reason: 'test' }, makeExec());
  const browserCall = browserPool.calls.at(-1);
  assert.equal(browserCall.options.config.timeoutMs, 15000);
  assert.equal('timeout_ms' in browserCall.args, false);
  assert.equal('reason' in browserCall.args, false);
  assert.equal(browserCall.options.grantAccess, true);
});

test('computer calls keep the default Codex blue across host accent changes and rotate the worker fingerprint on locale changes', async t => {
  const { tools, computerPool, runtime } = await fixture(t, { computer: { legacyTools: true } });
  const exec = makeExec();
  const call = async () => {
    await tools.get('codex_computer_read').execute({ action: 'list_windows' }, exec);
    const wire = computerPool.calls.at(-1).options.config;
    const overlay = JSON.parse(await readFile(join(wire.codexHome, 'computer-use', 'config.json'), 'utf8'));
    return { overlay, fingerprint: getFixedConfigFingerprint('computer', wire) };
  };
  runtime.uiState.update({ locale: 'en-US', hostAccentColor: '#F1A2B3' });
  const first = await call();
  assert.deepEqual(first.overlay, { locale: 'en-US', direction: 'ltr', accentColor: '#339cff',
    strings: { usingComputer: 'Codex is using your computer', escToCancel: 'Esc to cancel' } });
  runtime.uiState.update({ colorScheme: 'dark' });
  assert.deepEqual(await call(), first);
  runtime.uiState.update({ hostAccentColor: '#A1B2C3' });
  assert.deepEqual(await call(), first);
  runtime.uiState.update({ locale: 'ar-SA' });
  const second = await call();
  assert.notEqual(first.fingerprint, second.fingerprint);
  assert.deepEqual(second.overlay, { ...first.overlay, locale: 'ar-SA', direction: 'rtl' });
});

test('Host activation applies explicit overlay settings and skips writing disabled native configs', async t => {
  const configured = await fixture(t, { computer: { legacyTools: true, overlay: {
    locale: 'en-US', direction: 'rtl', accentColor: ' #AB12CD ',
  } } });
  const disabled = await fixture(t, { computer: { legacyTools: true, overlay: { enabled: false } } });
  configured.runtime.uiState.update({ locale: 'zh-CN', hostAccentColor: '#aabbcc' });
  for (const instance of [configured, disabled]) {
    await instance.tools.get('codex_computer_read').execute({ action: 'list_windows' }, makeExec());
  }
  const pathFor = instance => join(instance.computerPool.calls.at(-1).options.config.codexHome, 'computer-use', 'config.json');
  const config = JSON.parse(await readFile(pathFor(configured), 'utf8'));
  assert.equal(config.locale, 'en-US');
  assert.equal(config.direction, 'rtl');
  assert.equal(config.accentColor, '#ab12cd');
  await assert.rejects(readFile(pathFor(disabled)), { code: 'ENOENT' });
});

test('scroll card detail uses a valid explicit direction or a single dominant axis', async t => {
  const { tools } = await fixture(t, { computer: { legacyTools: true } });
  const output = tools.get('codex_computer_action').output;
  for (const [args, expected] of [
    [{ scroll_x: -4, scroll_y: -4 }, 'up'], [{ scroll_x: -6, scroll_y: 2 }, 'left'],
    [{ scroll_x: 2, scroll_y: 1 }, 'right'], [{ scroll_x: 1, scroll_y: 2 }, 'down'],
    [{ scroll_y: -3, direction: ' RIGHT ' }, 'right'], [{ scroll_y: 2, direction: 'left up' }, 'down'],
    [{ scroll_x: 0, scroll_y: 0, direction: 'diagonal', text: 'ignored' }, undefined],
  ]) {
    assert.equal(output.presentationMeta({ action: 'scroll', ...args }, {}).cxu.detail, expected);
  }
});

test('browser status honors an already aborted call before environment inspection', async t => {
  const { tools, runtime, browserPool } = await fixture(t);
  let inspections = 0;
  runtime.inspectBrowserEnvironment = async () => { inspections += 1; return {}; };
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => tools.get('codex_browser_status').execute({}, makeExec('s', { signal: controller.signal })), error => error.name === 'AbortError');
  assert.equal(inspections, 0);
  assert.equal(browserPool.calls.length, 0);
});

test('confirm=true requires a person in workspace-write and danger-full-access + never; denial never spawns workers', async t => {
  const { tools, state, computerPool, browserPool } = await fixture(t, { computer: { legacyTools: true } });
  for (const mode of ['workspace-write', 'danger-full-access']) {
    state.mode = mode;
    state.policy = 'never';
    state.confirm = '取消';
    const before = computerPool.calls.length;
    await assert.rejects(() => tools.get('codex_computer_action').execute({
      action: 'launch_app', app: 'notepad.exe', confirm: true, reason: 'sensitive',
    }, makeExec()), error => error.code === 'USER_DENIED');
    await assert.rejects(() => tools.get('codex_computer_js').execute({
      title: 'Update notes', code: '1', confirm: true, reason: 'sensitive',
    }, makeExec()), error => error.code === 'USER_DENIED');
    assert.equal(computerPool.calls.length, before);
    const browserBefore = browserPool.calls.length;
    await assert.rejects(() => tools.get('codex_browser_js').execute({
      code: 'submit()', confirm: true, reason: 'sensitive',
    }, makeExec()), error => error.code === 'USER_DENIED');
    assert.equal(browserPool.calls.length, browserBefore);
  }
  state.confirm = '确认执行';
  await tools.get('codex_computer_action').execute({ action: 'launch_app', app: 'notepad.exe', confirm: true }, makeExec());

  state.mode = 'workspace-write';
  state.browser = '拒绝';
  const before = browserPool.calls.length;
  await assert.rejects(() => tools.get('codex_browser_setup').execute({}, makeExec()), /用户拒绝/);
  assert.equal(browserPool.calls.length, before);
});

test('screenshot persistence failures use executed outcome', async t => {
  const { tools, state } = await fixture(t);
  state.failSave = true;
  await assert.rejects(() => tools.get('codex_browser_js').execute({ code: '1' }, makeExec()), error => {
    assert.equal(error.code, 'ACTION_REFRESH_FAILED');
    assert.equal(error.outcome, 'executed');
    return true;
  });
  state.failSave = false;
});

test('computer and browser REPL tools put title first, preserve metadata and validate canonical output', async t => {
  const { tools, computerPool, browserPool } = await fixture(t);
  const computerTool = tools.get('codex_computer_js');
  assert.deepEqual(Object.keys(computerTool.parameters.properties).slice(0, 2), ['title', 'code']);
  const args = { title: 'Editing Notepad', code: 'const { sky } = await import("@oai/sky"); await sky.list_apps()', reset_repl: true, timeout_ms: 5000 };
  const computer = await computerTool.execute(args, makeExec());
  assertCanonicalOutput(computerTool, computer);
  const computerCall = computerPool.calls.at(-1);
  assert.equal(computerCall.action, 'js');
  assert.deepEqual(computerCall.args, { title: args.title, code: args.code, reset_repl: true });
  assert.equal(computerCall.options.config.timeoutMs, 5000);
  assert.equal(computer.screenshots[0].base64, undefined);
  const computerMeta = computerTool.output.presentationMeta(args, computer).cxu;
  assert.equal(computerMeta.app, 'Notepad');
  assert.equal(computerMeta.title, args.title);
  assert.equal(computerMeta.frameRef.name, 'computer-use-desk-js.png');
  const computerRender = computerTool.output.render(args, computer);
  assert.deepEqual(computerRender[0], { type: 'text', text: 'computer done' });
  assert(computerRender.some(block => block.type === 'image' && block.attachment.attachmentId === 'att-0'));
  assert(computerRender.some(block => block.type === 'image' && block.attachment.attachmentId === 'att-1'));
  const computerText = computerRender.filter(block => block.type === 'text').map(block => block.text).join('\n');
  assert(!/capabilities|coordinate_note|screenshot_id=|has_result/.test(computerText));

  const browserTool = tools.get('codex_browser_js');
  assert.deepEqual(Object.keys(browserTool.parameters.properties).slice(0, 2), ['title', 'code']);
  const browserArgs = { title: 'Review documentation', code: '1 + 1' };
  const browser = await browserTool.execute(browserArgs, makeExec());
  assertCanonicalOutput(browserTool, browser);
  assert.equal('title' in browserPool.calls.at(-1).args, false);
  assert.equal(browserTool.output.presentationMeta(browserArgs, browser).cxu.title, browserArgs.title);
});

test('codex_computer_js description and renderComputerJsResult match native node_repl parity (D24)', async t => {
  const { tools } = await fixture(t, { computer: { legacyTools: true } });
  const jsTool = tools.get('codex_computer_js');

  // 1. Description removes AX bias and documents native node_repl contract.
  assert(!jsTool.description.includes('优先用 AX'));
  assert(!jsTool.description.includes('优先使用 AX'));
  assert(jsTool.description.includes('nodeRepl.write'));
  assert(jsTool.description.includes('@oai/sky'));
  assert(jsTool.description.includes('codex-computer-use'));

  const attPrimary = {
    attachmentId: 'att-primary', mediaType: 'image/png', bytes: PNG.length, width: 1280, height: 720,
    name: 'computer-use-shot-1.png',
  };
  const attPopup = {
    attachmentId: 'att-popup', mediaType: 'image/png', bytes: PNG.length, width: 320, height: 240,
    name: 'computer-use-shot-2.png',
  };

  // 2a. Pure screenshot with has_result + WindowState result (trailing assignment) -> image blocks only, 0 text blocks.
  const pureShotValue = {
    ok: true,
    has_result: true,
    result: { window: { id: 42, title: 'Untitled - Paint' }, controls: [{ index: 1, name: 'Canvas' }] },
    outputs: [],
    screenshots: [
      { id: 'shot-popup', width: 320, height: 240, zIndex: 1, mediaType: 'image/png', bytes: PNG.length, attachment: attPopup },
      { id: 'shot-1', width: 1280, height: 720, zIndex: 0, mediaType: 'image/png', bytes: PNG.length, attachment: attPrimary },
    ],
    window: { id: 42, app: 'mspaint.exe', displayName: 'Paint', title: 'Untitled - Paint' },
    action: 'get_window_state',
    capabilities: { protocol: 'window3', paste: true, disable_diff: true },
    reset_performed: false,
  };
  const pureShotRendered = jsTool.output.render({ title: 'Inspect Paint', code: 's = await sky.get_window_state({ window })' }, pureShotValue);
  assert.deepEqual(pureShotRendered, [
    { type: 'image', attachment: attPopup },
    { type: 'image', attachment: attPrimary },
  ]);
  assert.equal(pureShotRendered.filter(block => block.type === 'text').length, 0);
  const serializedPure = JSON.stringify(pureShotRendered);
  for (const noise of ['capabilities', 'reset_performed', 'coordinate_note', 'screenshot_id=', 'Canvas']) {
    assert(!serializedPure.includes(noise), `unexpected noise "${noise}" in pure screenshot output`);
  }

  // presentationMeta still extracts app, title, and zIndex: 0 primary window frameRef from untouched value.
  const pureMeta = jsTool.output.presentationMeta({ title: 'Inspect Paint', code: 's = await sky.get_window_state({ window })' }, pureShotValue).cxu;
  assert.equal(pureMeta.app, 'Paint');
  assert.equal(pureMeta.title, 'Inspect Paint');
  assert.deepEqual(pureMeta.frameRef, attPrimary);

  // 2b. Explicit outputs + multiple 1:1 screenshots -> 1 pure text block + N pure image blocks.
  const outputsAndShots = jsTool.output.render({}, {
    ok: true,
    has_result: true,
    result: { ignored: true },
    outputs: ['line 1', '', null, 'line 2'],
    screenshots: [
      { id: 'shot-1', width: 1280, height: 720, attachment: attPrimary },
      { id: 'shot-2', width: 320, height: 240, attachment: attPopup },
    ],
    capabilities: { protocol: 'window3', paste: true, disable_diff: true },
    reset_performed: false,
  });
  assert.deepEqual(outputsAndShots, [
    { type: 'text', text: 'line 1\nline 2' },
    { type: 'image', attachment: attPrimary },
    { type: 'image', attachment: attPopup },
  ]);

  // 2c. Explicit outputs only, no screenshots -> 1 pure text block.
  const outputsOnly = jsTool.output.render({}, {
    ok: true,
    has_result: false,
    outputs: ['only text'],
    screenshots: [],
    capabilities: { protocol: 'window3', paste: true, disable_diff: true },
    reset_performed: false,
  });
  assert.deepEqual(outputsOnly, [{ type: 'text', text: 'only text' }]);

  // 2d. No outputs and no screenshots (e.g. launch_app) -> '(no output)' fallback.
  const emptyResult = jsTool.output.render({}, {
    ok: true,
    has_result: true,
    result: { launched: true },
    outputs: ['', '   '],
    screenshots: [],
    capabilities: { protocol: 'window3', paste: true, disable_diff: true },
    reset_performed: false,
  });
  assert.deepEqual(emptyResult, [{ type: 'text', text: '(no output)' }]);

  // 2e. Boundary conditions: reset_performed, outputs_truncated, screenshots_dropped, and scaled screenshot.
  const attScaled = {
    attachmentId: 'att-scaled', mediaType: 'image/png', bytes: PNG.length, width: 1280, height: 720,
    name: 'computer-use-shot-scaled.png',
  };
  const boundaryRendered = jsTool.output.render({}, {
    ok: true,
    has_result: false,
    outputs: ['partial'],
    outputs_truncated: true,
    reset_performed: true,
    screenshots_dropped: 2,
    screenshots: [
      { id: 'shot-scaled', width: 1920, height: 1080, attachment: attScaled },
      { id: 'shot-missing-attachment', width: 100, height: 100 },
    ],
    capabilities: { protocol: 'window3', paste: true, disable_diff: true },
  });
  assert.equal(boundaryRendered.length, 3);
  assert.deepEqual(boundaryRendered[0], { type: 'text', text: 'partial' });
  assert.equal(boundaryRendered[1].type, 'text');
  assert.match(boundaryRendered[1].text, /REPL 已重置/);
  assert.match(boundaryRendered[1].text, /输出已按上限截断/);
  assert.match(boundaryRendered[1].text, /2/);
  assert.match(boundaryRendered[1].text, /shot-scaled/);
  assert.match(boundaryRendered[1].text, /1920x1080/);
  assert.match(boundaryRendered[1].text, /1280x720/);
  assert.deepEqual(boundaryRendered[2], { type: 'image', attachment: attScaled });

  // 2f. Legacy codex_computer_action keeps renderComputerResult JSON envelope & screenshot_id text block unchanged.
  const legacyAction = tools.get('codex_computer_action');
  const legacyRendered = legacyAction.output.render({ action: 'launch_app' }, {
    action: 'launch_app',
    window: { app: 'notepad.exe' },
    screenshots: [{ id: 'legacy-1', width: 1280, height: 720, attachment: attPrimary }],
  });
  assert.equal(legacyRendered.length, 3);
  assert.equal(legacyRendered[0].type, 'text');
  assert(legacyRendered[0].text.includes('coordinate_note'));
  assert(legacyRendered[0].text.includes('displayed_width'));
  assert.deepEqual(legacyRendered[1], { type: 'text', text: 'screenshot_id=legacy-1' });
  assert.deepEqual(legacyRendered[2], { type: 'image', attachment: attPrimary });
});

test('all primary canonical return values satisfy their structured output schemas', async t => {
  const { tools } = await fixture(t);
  for (const [name, args] of [
    ['codex_computer_status', {}], ['codex_computer_js', { title: 'Inspect windows', code: '1' }],
    ['codex_browser_status', {}], ['codex_browser_setup', {}], ['codex_browser_js', { code: '1' }],
    ['codex_computer_stop', {}], ['codex_browser_stop', {}],
  ]) {
    const tool = tools.get(name);
    assertCanonicalOutput(tool, await tool.execute(args, makeExec()));
  }
});

test('legacyTools false hides discrete tools and true exposes their P8 parameters and schemas', async t => {
  const hidden = await fixture(t, { computer: { legacyTools: false } });
  assert.equal(hidden.tools.has('codex_computer_read'), false);
  assert.equal(hidden.tools.has('codex_computer_action'), false);

  const { tools, computerPool, registrationOptions, runtime } = await fixture(t, { computer: { legacyTools: true } });
  const read = tools.get('codex_computer_read');
  const action = tools.get('codex_computer_action');
  for (const tool of [read, action]) {
    assert.equal(registrationOptions.get(tool.name).when, runtime.skillGates.computer.when);
    assert.equal(Object.keys(tool.parameters.properties)[0], 'title');
    assert.deepEqual(tool.parameters.properties.text_mode.enum, ['none', 'focus', 'tree']);
    assert.equal(tool.parameters.properties.disable_diff.type, 'boolean');
  }
  assert.equal(read.parameters.properties.query.type, 'string');
  assert(action.parameters.properties.action.enum.includes('paste'));
  const pasteArgs = { title: 'Paste notes', text: 'hello', query: 'edit', text_mode: 'focus', disable_diff: true, observation_id: 'observation' };
  await action.execute({ action: 'paste', ...pasteArgs }, makeExec());
  assert.deepEqual(computerPool.calls.at(-1).args, pasteArgs);
  await assert.rejects(() => read.execute({ action: 'unknown' }, makeExec()), /invalid value/);
  for (const [tool, args] of [
    [read, { action: 'status' }], [read, { action: 'list_windows', query: 'Notepad', text_mode: 'focus' }],
    [action, { action: 'launch_app', app: 'notepad.exe', title: 'Launch Notepad' }], [read, { action: 'stop' }],
  ]) assertCanonicalOutput(tool, await tool.execute(args, makeExec()));
});

test('skill activation gates unlock independently via skill tool and skill-invocation events, and minimal hosts fall back', async t => {
  const active = await fixture(t, {}, {}, { skills: true });
  assert.equal(Object.hasOwn(active.runtime.skillGates.computer, 'activate'), false);
  assert.equal(active.runtime.skillGates.computer.activate, undefined);
  assert.equal(Object.hasOwn(active.runtime.skillGates.browser, 'activate'), false);
  assert.equal(active.runtime.skillGates.browser.activate, undefined);
  const agent = {
    session: { id: 'session-1', turn: 1, requestHeader: () => ({ tools: [] }) },
  };
  const computerWhen = active.registrationOptions.get('codex_computer_js').when;
  const browserWhen = active.registrationOptions.get('codex_browser_js').when;
  assert.equal(computerWhen({ agent }), false);
  assert.equal(browserWhen({ agent }), false);
  active.emit('tools/result', { name: 'skill', arguments: { name: 'codex-computer-use' }, agent }, { isError: false });
  assert.equal(computerWhen({ agent }), true);
  assert.equal(browserWhen({ agent }), false);
  const other = { session: { id: 'other', requestHeader: () => ({ tools: [] }) } };
  active.agents.set(other.session.id, other);
  active.emit('session/event', other.session, {
    type: 'user/message', data: { source: { kind: 'skill-invocation', name: 'codex-browser-use' } },
  });
  assert.equal(browserWhen({ agent: other }), true);
  assert.equal(computerWhen({ agent: other }), false);
  assert.equal(browserWhen({ agent }), false);

  const always = await fixture(t, { toolActivation: 'always' }, {}, { skills: true });
  assert.equal(always.registrationOptions.get('codex_computer_js').when({ agent: {} }), true);
  const fallback = await fixture(t);
  assert.equal(fallback.registrationOptions.get('codex_computer_js').when({ agent: {} }), true);
  assert.equal(fallback.registrationOptions.get('codex_browser_js').when({ agent: {} }), true);
});

test('tool guard, skill provider and activation gates dispose with the plugin lifecycle', async t => {
  const current = await fixture(t, {}, {}, { skills: true });
  assert.equal(current.guards.length, 1);
  assert.match(current.guards[0]({
    name: 'codex_computer_action', arguments: { action: 'launch_app', app: '1Password.exe' },
  }).reason, /密码管理器/);
  const agent = { session: { id: 's', requestHeader: () => ({ tools: [] }) } };
  current.emit('tools/result', { name: 'skill', arguments: { name: 'codex-computer-use' }, agent }, { isError: false });
  assert.equal(current.runtime.skillGates.computer.when({ agent }), true);
  for (const effect of current.effects) await effect()();
  assert.equal(current.guardDisposers.length, 1);
  assert.deepEqual(current.skillProviderDisposers.sort(), ['fiber', 'provider']);
  assert.equal(current.runtime.skillGates.computer.when({ agent }), false);
});

test('computer worker errors include a sanitized cause without duplicating retry prohibitions', async t => {
  const { tools, computerPool } = await fixture(t);
  computerPool.call = async () => {
    throw Object.assign(new Error('操作结果未知，禁止自动重试。'), {
      code: 'ACTION_OUTCOME_UNKNOWN', outcome: 'unknown', details: { cause: { message: 'native root token=abc123' } },
    });
  };
  await assert.rejects(() => tools.get('codex_computer_js').execute({ title: 'Edit Notepad', code: 'input()' }, makeExec()), error => {
    assert.equal(error.code, 'ACTION_OUTCOME_UNKNOWN');
    assert.equal(error.message.split('禁止自动重试').length - 1, 1);
    assert.match(error.message, /native root/);
    assert(!error.message.includes('abc123'));
    return true;
  });
});

test('strict Cordis proxy activates seven tools and executes both read-only status tools', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'cxu-strict-cordis-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const tools = new Map();
  const commands = new Map();
  const effects = [];
  const routes = new Map();
  const pools = mockPools();
  let mountUiRoutes;
  const allowed = new Set(['tools', 'sandboxPolicy', 'attachments', 'logger', 'on', 'effect', 'get', 'inject', 'plugin']);
  const target = {
    tools: { get: name => tools.get(name), register: tool => tools.set(tool.name, tool) },
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    attachments: { saveImages: async () => [] },
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    on: () => {}, effect: callback => effects.push(callback),
    get: key => key === 'dataDir' ? dataDir : undefined,
    inject: (deps, callback) => {
      if (deps.includes('commands')) throw new Error('plugin must not inject commands');
      else if (deps.includes('skills')) return;
      else {
        assert.deepEqual(deps, ['webServer', 'connection']);
        mountUiRoutes = callback;
      }
    },
  };
  const strictCtx = new Proxy(target, {
    get(object, prop, receiver) {
      if (!allowed.has(prop)) throw new Error(`cannot get property "${String(prop)}" without inject`);
      return Reflect.get(object, prop, receiver);
    },
  });
  assert.throws(() => strictCtx.baseDir, /cannot get property "baseDir" without inject/);
  assert.deepEqual(inject, ['tools', 'sandboxPolicy', 'attachments']);
  const runtime = apply(strictCtx, { __test: {
    ...pools,
    inspectBrowserEnvironment: async () => ({ runtimeFound: true, runtime: {}, runtimeError: null }),
  } });
  t.after(async () => { for (const effect of effects) await effect()(); });
  assert.equal(runtime.pluginDataDir, dataDir);
  assert.equal(tools.size, 7);
  assert.equal(commands.size, 0);
  const computer = await tools.get('codex_computer_status').execute({}, makeExec('strict-session'));
  const browser = await tools.get('codex_browser_status').execute({}, makeExec('strict-session'));
  assert.equal(typeof computer.runtime_found, 'boolean');
  assert.equal(computer.worker.running, false);
  assert.equal(browser.runtimeFound, true);
  assert.equal(browser.worker.running, false);
  assert.equal(routes.size, 0);
  const childEffects = [];
  const uiServices = {
    connection: { requestRejection: () => undefined },
    webServer: { register(route) {
      routes.set(route.path, route.handler);
      return () => routes.delete(route.path);
    } },
    effect: callback => childEffects.push(callback()),
  };
  mountUiRoutes(new Proxy(uiServices, { get(object, key) {
    if (!Object.hasOwn(object, key)) throw new Error(`unexpected child service ${String(key)}`);
    return object[key];
  } }));
  assert.deepEqual([...routes.keys()], [
    '/cxu/ui-config/v1', '/cxu/ui-state/v1', '/cxu/livefeed/v1',
    '/cxu/settings/computer/v1', '/cxu/settings/browser/v1', '/cxu/settings/config/v1', '/cxu/settings/grants/revoke/v1',
  ]);
  for (const dispose of childEffects) dispose();
  assert.equal(routes.size, 0);
  const toolsOnly = new Map();
  const noInject = { ...target, tools: { get: name => toolsOnly.get(name), register: tool => toolsOnly.set(tool.name, tool) } };
  delete noInject.inject;
  assert.equal(apply(noInject, {}).tools.length, 7);
});

test('doctor --no-probe returns exit 1 when required runtimes are missing', async t => {
  const root = await mkdtemp(join(tmpdir(), 'cxu-doctor-missing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [
    'bin/cli.mjs', 'doctor', '--no-probe',
    '--sky-dir', join(root, 'missing-sky'),
    '--browser-desktop-dir', join(root, 'missing-browser'),
  ], { cwd: process.cwd(), encoding: 'utf8', windowsHide: true, timeout: 30000 });
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.browser.runtimeFound, false);
  assert.equal(report.computer.runtimeFound, false);
  assert.equal(report.probed, false);
  assert.deepEqual(report.probes, { browser: null, computer: null });
});

test('codex_computer_status verifies @oai/sky serviceEntry and @oai/cua tinySkyEntry readiness', async t => {
  const ready = await fixture(t);
  const okStatus = await ready.tools.get('codex_computer_status').execute({}, makeExec());
  assert.equal(okStatus.runtime_found, true);
  assert.equal(okStatus.cua_version, '0.2.8');
  assert.equal(okStatus.runtime_error, undefined);

  const missingCua = await fixture(t, {}, {
    discoverOaiPackages: async () => ({
      codexPackage: null,
      packages: {
        sky: { root: 'C:\\sky', entry: 'C:\\sky\\index.js', serviceEntry: 'C:\\sky\\service.js', version: '0.8.1', source: 'package' },
        cua: null,
      },
      errors: { cua: '未找到可用的 @oai/cua。' },
    }),
  });
  const missingCuaStatus = await missingCua.tools.get('codex_computer_status').execute({}, makeExec());
  assert.equal(missingCuaStatus.runtime_found, false);
  assert.equal(missingCuaStatus.runtime_version, '0.8.1');
  assert.match(missingCuaStatus.runtime_error, /@oai\/cua/);

  const missingService = await fixture(t, {}, {
    discoverOaiPackages: async () => ({
      codexPackage: null,
      packages: {
        sky: { root: 'C:\\sky', entry: 'C:\\sky\\index.js', version: '0.8.1', source: 'package' },
        cua: { root: 'C:\\cua', entry: 'C:\\cua\\index.js', tinySkyEntry: 'C:\\cua\\globals.js', version: '0.2.8', source: 'package' },
      },
      errors: {},
    }),
  });
  const missingServiceStatus = await missingService.tools.get('codex_computer_status').execute({}, makeExec());
  assert.equal(missingServiceStatus.runtime_found, false);
  assert.match(missingServiceStatus.runtime_error, /@oai\/sky/);
});
