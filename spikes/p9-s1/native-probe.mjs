import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { discoverCodexCli, discoverOaiPackages } from '../../src/shared/discovery.mjs';
import { ReplEvaluator } from '../../src/browser/repl-eval.mjs';

const execFileAsync = promisify(execFile);
const outputPath = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), 'native-evidence.json'));
const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const processScript = String.raw`
@(
  Get-CimInstance Win32_Process |
    Where-Object { $_.Name -match '^(codex|codex-computer-use|codex-computer-use-swift|git)\.exe$' } |
    ForEach-Object {
      [pscustomobject]@{
        pid = [int]$_.ProcessId
        name = [string]$_.Name
        parentPid = [int]$_.ParentProcessId
        created = $_.CreationDate.ToUniversalTime().ToString('o')
        path = [string]$_.ExecutablePath
      }
    }
) | ConvertTo-Json -Compress
`;

async function processes() {
  const { stdout } = await execFileAsync(powershell, ['-NoProfile', '-NonInteractive', '-Command', processScript], {
    windowsHide: true, timeout: 15_000, maxBuffer: 1024 * 1024,
  });
  const parsed = JSON.parse(stdout.trim() || '[]');
  return Array.isArray(parsed) ? parsed : [parsed];
}

const identity = item => `${item.pid}:${item.created}`;
const publicProcess = item => ({ pid: item.pid, name: item.name, parentPid: item.parentPid, created: item.created });

function freshProcesses(snapshot, baseline) {
  const before = new Set(baseline.map(identity));
  return snapshot.filter(item => !before.has(identity(item)));
}

function ownedProcesses(snapshot, baseline) {
  const fresh = freshProcesses(snapshot, baseline);
  const freshByPid = new Map(fresh.map(item => [item.pid, item]));
  const owned = new Set();
  const isOwned = item => {
    if (owned.has(item.pid)) return true;
    if (item.parentPid === process.pid) {
      owned.add(item.pid);
      return true;
    }
    const parent = freshByPid.get(item.parentPid);
    if (parent && isOwned(parent)) {
      owned.add(item.pid);
      return true;
    }
    return false;
  };
  for (const item of fresh) isOwned(item);
  return fresh.filter(item => owned.has(item.pid));
}

function summarizeState(state) {
  const apps = Array.isArray(state?.apps) ? state.apps : [];
  const windows = apps.flatMap(app => Array.isArray(app?.windows) ? app.windows : []);
  return {
    keys: Object.keys(state ?? {}).sort(),
    apps: apps.length,
    windowsField: Array.isArray(state?.windows) ? state.windows.length : null,
    windowsFromApps: windows.length,
    browsers: Array.isArray(state?.browsers) ? state.browsers.length : null,
    errors: Array.isArray(state?.errors) ? state.errors.length : 0,
    appKeys: apps[0] ? Object.keys(apps[0]).sort() : [],
    windowKeys: windows[0] ? Object.keys(windows[0]).sort() : [],
  };
}

const evidence = {
  schema: 1,
  startedAt: new Date().toISOString(),
  probePid: process.pid,
  desktopActionsExecuted: [],
  safeguards: {
    allowedNativeMethods: ['list_apps', 'close'],
    getAppCalled: false,
    pasteCalled: false,
    elicitationPolicy: 'always-decline-without-ui',
  },
};
let temporaryRoot;
let rawCua;
let baseline = [];
let turnHandlers = new Set();
let installedNodeRepl;
let evaluator;

try {
  assert.equal(process.platform, 'win32');
  baseline = await processes();
  evidence.baselineProcesses = baseline.map(publicProcess);

  const discovered = await discoverOaiPackages();
  const cuaRuntime = discovered.packages.cua;
  const skyRuntime = discovered.packages.sky;
  assert(cuaRuntime?.entry && skyRuntime?.entry, 'Codex @oai/cua and @oai/sky must be discoverable');
  const codexCliPath = await discoverCodexCli({ packageCodexPath: discovered.codexPackage?.packageCodexPath });
  const cuaManifest = JSON.parse(await readFile(join(cuaRuntime.root, 'package.json'), 'utf8'));
  const skyManifest = JSON.parse(await readFile(join(skyRuntime.root, 'package.json'), 'utf8'));
  const serviceEntry = resolve(skyRuntime.root, skyManifest.exports['./service']);
  const replEntry = resolve(skyRuntime.root, skyManifest.exports['./repl']);
  const tinySkyEntry = resolve(cuaRuntime.root, cuaManifest.exports['./tinyskyAlt']);
  evidence.discovery = {
    codexVersion: discovered.codexPackage?.packageVersion,
    cua: { version: cuaRuntime.version, root: cuaRuntime.root, mainEntry: cuaRuntime.entry, tinySkyEntry },
    sky: { version: skyRuntime.version, root: skyRuntime.root, mainEntry: skyRuntime.entry, serviceEntry, replEntry },
    codexCliPath,
  };

  // Import export surfaces before installing nodeRepl: sky.js captures it at module evaluation.
  const [skyMain, skyService, skyRepl, cuaMain] = await Promise.all([
    import(pathToFileURL(skyRuntime.entry).href),
    import(pathToFileURL(serviceEntry).href),
    import(pathToFileURL(replEntry).href),
    import(pathToFileURL(cuaRuntime.entry).href),
  ]);
  evidence.exports = {
    skyMain: Object.keys(skyMain).sort(),
    skyService: Object.keys(skyService).sort(),
    skyRepl: Object.keys(skyRepl).sort(),
    cuaMain: Object.keys(cuaMain).sort(),
    handleRpc: { type: typeof skyService.handleRpc, arity: skyService.handleRpc.length },
    getComputer: { type: typeof skyRepl.get_computer, arity: skyRepl.get_computer.length },
  };
  assert.equal(typeof skyService.handleRpc, 'function');
  assert.equal(typeof skyRepl.get_computer, 'function');

  const helperTransportEntry = join(skyRuntime.root,
    'dist/project/cua/sky_js/src/targets/windows/internal/helper_transport.js');
  const { WindowsHelperTransport } = await import(pathToFileURL(helperTransportEntry).href);
  const transportDiagnostics = { serviceInfo: [], closeCalls: 0 };
  const originalTransportRequest = WindowsHelperTransport.prototype.request;
  const originalTransportClose = WindowsHelperTransport.prototype.close;
  WindowsHelperTransport.prototype.request = async function (method, ...args) {
    try {
      const result = await originalTransportRequest.call(this, method, ...args);
      if (method === 'service_info') {
        transportDiagnostics.serviceInfo.push({ capabilities: [...(result?.capabilities ?? [])].sort() });
      }
      return result;
    } catch (error) {
      if (method === 'service_info') transportDiagnostics.serviceInfo.push({ error: error?.message ?? String(error) });
      throw error;
    }
  };
  WindowsHelperTransport.prototype.close = function (...args) {
    transportDiagnostics.closeCalls += 1;
    return originalTransportClose.apply(this, args);
  };

  temporaryRoot = await mkdtemp(join(tmpdir(), 'p9-s1-cua-computer-'));
  const codexHome = join(temporaryRoot, 'codex-home');
  await mkdir(codexHome, { recursive: true });
  await writeFile(join(codexHome, 'config.toml'), '[features]\nplugins = false\n', { flag: 'wx' });
  process.env.CODEX_HOME = codexHome;
  process.env.CODEX_CLI_PATH = codexCliPath;
  process.env.CUA_REPL_ENABLED_SURFACES = 'computer';
  process.env.NODE_REPL_TRUSTED_SERVICES = JSON.stringify({ sky: '@oai/sky/service' });
  delete process.env.SKY_CUA_NATIVE_PIPE;
  delete process.env.SKY_CUA_NATIVE_PIPE_DIRECTORY;
  for (const key of Object.keys(process.env)) {
    if (/^BROWSER_USE_/i.test(key)) delete process.env[key];
  }
  evidence.isolation = {
    temporaryRoot,
    codexHome,
    defaultCodexHomeUsed: false,
    configToml: await readFile(join(codexHome, 'config.toml'), 'utf8'),
    surfaces: process.env.CUA_REPL_ENABLED_SURFACES,
    trustedServices: process.env.NODE_REPL_TRUSTED_SERVICES,
    nativePipeSet: Boolean(process.env.SKY_CUA_NATIVE_PIPE || process.env.SKY_CUA_NATIVE_PIPE_DIRECTORY),
    browserEnvKeys: Object.keys(process.env).filter(key => /^BROWSER_USE_/i.test(key)),
  };

  const rpcLog = [];
  const activeRpcLog = [];
  const outputs = [];
  const turnResults = [];
  const suspendedMethods = [];
  let suspendedDepth = 0;
  let suspendedCalls = 0;
  let maxSuspendedDepth = 0;
  let elicitationAttempts = 0;
  let requestMeta = {
    'x-codex-turn-metadata': JSON.stringify({ session_id: 'p9s1s', turn_id: 'p9s1turn1' }),
  };
  const declineElicitation = async () => {
    elicitationAttempts += 1;
    return { action: 'decline' };
  };
  const nodeRepl = {
    env: Object.freeze({
      CUA_REPL_ENABLED_SURFACES: 'computer',
      NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ sky: '@oai/sky/service' }),
    }),
    cwd: temporaryRoot,
    tmpDir: temporaryRoot,
    config: {
      async read() { return { config: {} }; },
      async readRequirements() { return { requirements: {} }; },
      async readToml() { return {}; },
      async writeToml() { throw new Error('Probe config is read-only'); },
      createElicitation: declineElicitation,
    },
    get requestMeta() { return requestMeta; },
    async rpc(service, request) {
      const method = request?.method ?? request?.type;
      const entry = { service, type: request?.type, method, suspended: false,
        windowProtocolVersion: request?.window_protocol_version ?? null };
      rpcLog.push(entry);
      activeRpcLog.push(entry);
      try {
        assert.equal(service, 'sky', 'Browser or unknown trusted service was invoked');
        if (request?.type === 'execute') {
          assert(['list_apps', 'close'].includes(request.method), `Native method blocked by read-only probe: ${request.method}`);
        } else assert.equal(request?.type, 'setup', 'Only setup and read-only execute RPCs are allowed');
        const result = await skyService.handleRpc(request);
        if (request?.type === 'setup') entry.responseMethods = [...(result?.methods ?? [])].sort();
        return result;
      } finally {
        activeRpcLog.pop();
      }
    },
    async createElicitation() {
      return declineElicitation();
    },
    addTurnEndedHandler(handler) {
      const entry = typeof handler === 'function' ? { run: handler, timeoutMs: 4000 } : handler;
      assert.equal(typeof entry?.run, 'function');
      turnHandlers.add(entry);
      return () => turnHandlers.delete(entry);
    },
    withSuspendedTimeout(callback) {
      assert.equal(typeof callback, 'function');
      suspendedCalls += 1;
      suspendedDepth += 1;
      maxSuspendedDepth = Math.max(maxSuspendedDepth, suspendedDepth);
      const active = activeRpcLog.at(-1);
      if (active) active.suspended = true;
      suspendedMethods.push(active?.method ?? null);
      return Promise.resolve().then(callback).finally(() => { suspendedDepth -= 1; });
    },
    write(value, itemId) {
      outputs.push({ kind: 'write', itemId: itemId ?? null, chars: String(value ?? '').length });
    },
    async emitImage() {
      outputs.push({ kind: 'image' });
    },
    emitContentItem() {},
    telemetry: { startSpan() { return { end() {} }; }, recordMetric() {} },
  };
  globalThis.nodeRepl = nodeRepl;
  installedNodeRepl = nodeRepl;

  await import(pathToFileURL(tinySkyEntry).href);
  rawCua = globalThis.cua;
  assert(rawCua && rawCua.computer, 'tinyskyAlt did not install computer-only cua');
  evidence.computerOnlyImport = {
    success: true,
    cuaKeys: Object.keys(rawCua).sort(),
    computerKeys: Object.keys(rawCua.computer).sort(),
    browserApiKeys: ['getBrowser', 'createBrowserTab', 'getTab', 'listBrowsers', 'listTabs'].filter(key => key in rawCua),
    agentInstalled: typeof globalThis.agent !== 'undefined',
    rpcServices: [...new Set(rpcLog.map(item => item.service))],
    turnHandlerCount: turnHandlers.size,
    transportDiagnostics: {
      serviceInfo: transportDiagnostics.serviceInfo.map(item => ({ ...item })),
      closeCalls: transportDiagnostics.closeCalls,
    },
  };
  assert.equal(evidence.computerOnlyImport.browserApiKeys.length, 0);
  assert.equal(evidence.computerOnlyImport.agentInstalled, false);
  assert(turnHandlers.size > 0, 'Window3 transport did not register turnEnded handler');

  const windowClientEntry = join(skyRuntime.root, 'dist/project/cua/sky_js/src/targets/windows/window_client.js');
  const { create_window_client: createWindowClient } = await import(pathToFileURL(windowClientEntry).href);
  const syntheticFactoryRequests = [];
  let syntheticFactoryCloseCalls = 0;
  const syntheticFactoryClient = await createWindowClient({
    host: nodeRepl,
    transport: {
      async request(method) {
        syntheticFactoryRequests.push(method);
        if (method === 'service_info') return { capabilities: ['window3_v1'] };
        return {};
      },
      async close() { syntheticFactoryCloseCalls += 1; },
    },
  });
  evidence.window3FactorySynthetic = {
    success: Boolean(syntheticFactoryClient),
    keys: Object.keys(syntheticFactoryClient ?? {}).sort(),
    methods: Object.fromEntries(['get_window', 'paste', 'select_text', 'get_window_state', 'close']
      .map(key => [key, typeof syntheticFactoryClient?.[key]])),
    serviceInfoRequests: syntheticFactoryRequests,
    closeCalls: syntheticFactoryCloseCalls,
  };

  const firstState = await rawCua.getState();
  evidence.firstState = summarizeState(firstState);
  evidence.window3 = {
    target: rawCua.computer.target,
    methods: Object.fromEntries(['get_window', 'paste', 'disable_diff', 'disableDiffing', 'get_window_state', 'close']
      .map(key => [key, typeof rawCua.computer[key]])),
    rpcLog: [...rpcLog],
    withSuspendedTimeout: { suspendedCallsAtFirstState: suspendedCalls, suspendedMethodsAtFirstState: [...suspendedMethods], maxSuspendedDepth, elicitationAttempts },
    outputSummary: { writes: outputs.filter(item => item.kind === 'write').length, images: outputs.filter(item => item.kind === 'image').length },
    transportDiagnostics: {
      serviceInfo: transportDiagnostics.serviceInfo.map(item => ({ ...item })),
      closeCalls: transportDiagnostics.closeCalls,
    },
  };
  assert.equal(rawCua.computer.target, 'windows');
  assert.equal(typeof rawCua.computer.get_window, 'function');
  assert.equal(typeof rawCua.computer.disable_diff, 'undefined');
  assert.equal(typeof rawCua.computer.disableDiffing, 'undefined');
  assert(rpcLog.some(item => item.method === 'list_apps' && item.suspended), 'Window3 list_apps was not wrapped by withSuspendedTimeout');

  // Synthetic binding verifies the CUA option mapping without reading a real window.
  const bindEntry = resolve(cuaRuntime.root,
    'dist/lib/js/oai_js_cua/src/tinysky_alt/bind_windows_app.js');
  const { bind_windows_app: bindWindowsApp } = await import(pathToFileURL(bindEntry).href);
  const syntheticWindow = { id: 'synthetic-window', app: 'SyntheticApp.exe', owner: 'synthetic-owner' };
  const observations = new Map([[syntheticWindow.id, { app: syntheticWindow.app, owner: syntheticWindow.owner, sequence: 0, screenshot_ids: [] }]]);
  let syntheticArgs;
  const syntheticComputer = {
    select_text() {},
    async get_window_state(args) {
      syntheticArgs = args;
      return { window: syntheticWindow, screenshots: [], accessibility: { tree: 'synthetic AX' } };
    },
  };
  const syntheticApp = bindWindowsApp(syntheticComputer, { window: syntheticWindow, observations });
  await syntheticApp.getAXState({ disableDiffing: true });
  const pasteTypesPath = join(skyRuntime.root, 'dist/project/cua/sky_js/src/types/window/Paste.d.ts');
  const pasteTypes = await readFile(pasteTypesPath, 'utf8');
  evidence.diffingAndPaste = {
    syntheticOnly: true,
    boundAppKeys: Object.keys(syntheticApp).sort(),
    getAXStateArity: syntheticApp.getAXState.length,
    mappedDisableDiff: syntheticArgs?.disable_diff,
    mappedWindowIdentity: syntheticArgs?.window?.id,
    standaloneBoundDisableDiffing: typeof syntheticApp.disableDiffing,
    pasteContractPath: pasteTypesPath,
    pasteContractSaysRestoreClipboard: /Paste content into an app window, then restore the previous clipboard contents\./.test(pasteTypes),
    nativePasteExecuted: false,
    qualification: 'The public Window3 type contract promises restoration; the closed native helper was not execution-tested because paste is forbidden in this read-only spike.',
  };
  assert.equal(syntheticArgs.disable_diff, true);

  const window2Observations = new Map([[syntheticWindow.id, { app: syntheticWindow.app, owner: syntheticWindow.owner, sequence: 0, screenshot_ids: [] }]]);
  let window2StateArgs;
  let window2TypeTextArgs;
  const syntheticWindow2Computer = {
    async get_window_state(args) {
      window2StateArgs = args;
      return { window: syntheticWindow, screenshots: [], accessibility: { tree: 'synthetic Window2 AX' } };
    },
    async type_text(args) { window2TypeTextArgs = args; },
  };
  const syntheticWindow2App = bindWindowsApp(syntheticWindow2Computer, { window: syntheticWindow, observations: window2Observations });
  await syntheticWindow2App.getAXState({ disableDiffing: true });
  await syntheticWindow2App.paste('synthetic-only');
  evidence.window2FallbackSynthetic = {
    disableDiffKeyPresent: Object.hasOwn(window2StateArgs, 'disable_diff'),
    disableDiffValue: window2StateArgs.disable_diff ?? null,
    pasteFallbackArguments: window2TypeTextArgs,
    pasteUsesTypeText: window2TypeTextArgs?.text === 'synthetic-only',
    nativeInputExecuted: false,
  };
  assert.equal(evidence.window2FallbackSynthetic.disableDiffKeyPresent, false);
  assert.equal(evidence.window2FallbackSynthetic.pasteUsesTypeText, true);

  evidence.actualProtocolNegotiation = {
    serviceInfo: transportDiagnostics.serviceInfo,
    transportCloseCalls: transportDiagnostics.closeCalls,
    remoteWindow3MethodsPresent: ['move', 'select_text', 'paste'].every(key => typeof rawCua.computer[key] === 'function'),
    classification: 'window2-fallback',
  };

  const afterFirst = await processes();
  const ownedAfterFirst = ownedProcesses(afterFirst, baseline);
  evidence.helperAfterFirstState = ownedAfterFirst.map(publicProcess);
  const helper = ownedAfterFirst.find(item => item.name.toLowerCase() === 'codex-computer-use.exe');
  assert(helper, 'Codex Computer Use helper process was not found');

  const handlers = [...turnHandlers];
  for (const handler of handlers) {
    const timeoutMs = handler.timeoutMs ?? 4000;
    let timer;
    try {
      const result = await Promise.race([
        handler.run({ session_id: 'p9s1s', turn_id: 'p9s1turn1' }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`turnEnded timed out after ${timeoutMs}ms`)), timeoutMs); }),
      ]);
      turnResults.push({ ok: true, result: result ?? null, timeoutMs });
    } finally { clearTimeout(timer); }
  }
  requestMeta = { 'x-codex-turn-metadata': JSON.stringify({ session_id: 'p9s1s', turn_id: 'p9s1turn2' }) };
  const secondState = await rawCua.getState();
  const afterSecond = await processes();
  const helperAliveAfterEndTurn = afterSecond.some(item => identity(item) === identity(helper));
  evidence.endTurn = {
    handlers: turnResults,
    secondState: summarizeState(secondState),
    helperPid: helper.pid,
    helperAliveAfterEndTurnAndSecondState: helperAliveAfterEndTurn,
    helperProcessReused: helperAliveAfterEndTurn,
  };
  assert(helperAliveAfterEndTurn, 'end_turn did not preserve a reusable helper');

  // Functional reset check uses the existing evaluator with a read-only facade only.
  // The separate facade probe covers why host-function injection is not itself a security boundary.
  evaluator = new ReplEvaluator({
    cua: Object.freeze({ getState: () => rawCua.getState() }),
    sandboxNodeRepl: Object.freeze({ write() {}, async emitImage() {}, emitContentItem() {} }),
  });
  const beforeReset = await evaluator.evaluate('var p9s1Marker = 41; p9s1Marker + 1');
  await evaluator.evaluate('await cua.getState(); "native-call-before-reset-ok"');
  evaluator.reset();
  const afterResetBinding = await evaluator.evaluate('typeof p9s1Marker');
  await evaluator.evaluate('await cua.getState(); "native-call-after-reset-ok"');
  const afterReset = await processes();
  evidence.resetRepl = {
    evaluator: 'src/browser/repl-eval.mjs',
    facadeKeys: ['getState'],
    rawComputerExposed: false,
    beforeReset: beforeReset.value,
    bindingAfterReset: afterResetBinding.value,
    nativeGetStateAfterReset: 'ok',
    helperProcessReused: afterReset.some(item => identity(item) === identity(helper)),
    note: 'Functional reset only; VM/facade hostile-code security is tested separately.',
  };
  assert.equal(afterResetBinding.value, 'undefined');
  assert.equal(evidence.resetRepl.helperProcessReused, true);

  const serviceSource = await readFile(serviceEntry, 'utf8');
  evidence.withSuspendedTimeoutTotals = {
    suspendedCalls,
    suspendedMethods,
    maxSuspendedDepth,
    elicitationAttempts,
  };
  evidence.processExitLifecycle = {
    helperPid: helper.pid,
    helperAliveBeforeWorkerExit: true,
    remoteComputerCloseType: typeof rawCua.computer.close,
    window3FactoryCloseType: evidence.window3FactorySynthetic.methods.close,
    serviceStandaloneCloseSupported: /case"close"/.test(serviceSource),
    transportCloseLocation: 'targets/windows/internal/helper_transport.js#WindowsHelperTransport.close (internal, not exposed by service)',
    cleanupMode: 'worker-process-exit',
    cleanupDeferredToParent: true,
  };
} catch (error) {
  evidence.fatalError = { name: error.name, message: error.message, stack: error.stack };
} finally {
  try { evaluator?.close(); } catch {}
  turnHandlers.clear();
  if (globalThis.nodeRepl === installedNodeRepl) delete globalThis.nodeRepl;
  delete globalThis.cua;
  delete globalThis.agent;
  evidence.cleanup = { deferredToParent: true, temporaryRoot };
  evidence.finishedAt = new Date().toISOString();
  evidence.success = !evidence.fatalError;
  await writeFile(outputPath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
}

console.log(`P9-S1 native child exiting; evidence: ${outputPath}`);
// WindowsHelperTransport registers process.once("exit") to kill its helper. The parent
// runner performs the post-exit process diff and removes the private CODEX_HOME.
process.exit(evidence.success ? 0 : 1);
