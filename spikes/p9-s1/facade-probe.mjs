import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { ReplEvaluator } from '../../src/browser/repl-eval.mjs';

const outputPath = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), 'facade-evidence.json'));
const evidence = { schema: 1, startedAt: new Date().toISOString(), syntheticNativeOnly: true, desktopActionsExecuted: [] };

function errorText(error) {
  return error?.message ?? String(error);
}

async function rejection(run) {
  try {
    await run();
    return { rejected: false };
  } catch (error) {
    return { rejected: true, name: error.name, message: errorText(error) };
  }
}

// Demonstrate why simply injecting a host function into vm is not a hostile-code boundary.
{
  const context = vm.createContext({ cua: Object.freeze({ getState() { return {}; } }) });
  const naive = {
    constructorEscapePid: vm.runInContext('cua.getState.constructor("return process")().pid', context),
    probePid: process.pid,
    dynamicImport: await rejection(() => new vm.Script('import("@oai/sky")', {
      importModuleDynamically: async specifier => { throw new Error(`Blocked synthetic import: ${specifier}`); },
    }).runInContext(context)),
  };
  naive.constructorEscapeWorks = naive.constructorEscapePid === process.pid;
  evidence.naiveHostFunctionFacade = naive;
  assert.equal(naive.constructorEscapeWorks, true);
  assert.equal(naive.dynamicImport.rejected, true);
}

// Check the actual shared evaluator candidate rather than assuming raw vm behavior applies to node:repl.
{
  const evaluator = new ReplEvaluator({
    cua: Object.freeze({ getState() { return {}; } }),
    sandboxNodeRepl: Object.freeze({ write() {}, async emitImage() {}, emitContentItem() {} }),
  });
  try {
    const builtinImport = await evaluator.evaluate('const imported = await import("node:fs"); typeof imported.readFile');
    const hostConstructorEscape = await evaluator.evaluate('Buffer.constructor("return process")().pid');
    evidence.currentReplEvaluator = {
      builtinImport,
      hostConstructorEscape,
      probePid: process.pid,
      constructorEscapeWorks: hostConstructorEscape.value === process.pid,
      note: 'Read-only synthetic evaluation; no native computer or filesystem method was invoked.',
    };
  } finally {
    evaluator.close();
  }
}

const windows = [
  { id: 'w-allowed', app: 'AllowedApp.exe', owner: 'owner-a' },
  { id: 'w-other', app: 'OtherApp.exe', owner: 'owner-b' },
  { id: 'w-lock', app: 'LockApp.exe', owner: 'owner-lock' },
];
const native = {
  sessionId: 'synthetic-native-session-1',
  closeCalls: 0,
  listAppsCalls: 0,
  getWindowCalls: 0,
  axCalls: 0,
  actionCalls: 0,
  lastDiffOption: null,
  async getState() {
    this.listAppsCalls += 1;
    return { apps: [{ id: 'AllowedApp.exe', windows: [windows[0]] }], browsers: [] };
  },
  async getWindow(windowId) {
    this.getWindowCalls += 1;
    return windows.find(item => item.id === windowId);
  },
  async getAXState(options) {
    this.axCalls += 1;
    this.lastDiffOption = options?.disableDiffing ?? null;
    return { tree: 'synthetic AX', options };
  },
  async pressKey() { this.actionCalls += 1; },
};

function createControlledBridge() {
  const allowedApps = new Set(['AllowedApp.exe', 'LockApp.exe']);
  const bindings = new Map();
  let clock = 0;
  const ttlMs = 1000;
  const authorize = window => {
    if (!window) throw new Error('Unknown window binding.');
    if (/LockApp\.exe/i.test(window.app)) throw new Error('Windows desktop is locked; unlock before Computer Use.');
    if (allowedApps.size && !allowedApps.has(window.app)) throw new Error('Target app is not in allowedApps.');
    return window;
  };
  const binding = windowId => {
    const item = bindings.get(windowId);
    if (!item) throw new Error('Window binding is unavailable or expired.');
    authorize(item.window);
    return item;
  };
  const consumeObservation = item => {
    const observation = item.observation;
    if (!observation) throw new Error('A fresh observation is required before input.');
    item.observation = null;
    if (observation.expiresAt < clock) throw new Error('Observation expired; observe again.');
  };
  const api = {
    advanceTime(ms) { clock += ms; },
    clearEphemeralState() { bindings.clear(); },
    async dispatch(method, wireArgs) {
      const args = JSON.parse(wireArgs || '{}');
      let result;
      switch (method) {
        case 'getState':
          result = await native.getState();
          break;
        case 'getApp': {
          const window = windows.find(item => item.id === args.windowId);
          authorize(window);
          await native.getWindow(args.windowId);
          bindings.set(window.id, { window, observation: null });
          result = { windowId: window.id, app: window.app };
          break;
        }
        case 'getAXState': {
          const item = binding(args.windowId);
          const state = await native.getAXState(args.options);
          item.observation = { expiresAt: clock + ttlMs };
          result = state;
          break;
        }
        case 'pressKey': {
          const item = binding(args.windowId);
          consumeObservation(item);
          await native.pressKey(args.key);
          result = null;
          break;
        }
        case 'write':
          result = { accepted: typeof args.value === 'string' };
          break;
        default:
          throw new Error(`Unsupported facade method: ${method}`);
      }
      return JSON.stringify(result ?? null);
    },
  };
  return api;
}

const initializationSource = String.raw`
(() => {
  const hostBridge = globalThis.__bridge;
  delete globalThis.__bridge;
  const call = (method, args = {}) => new Promise((resolve, reject) => {
    let wire;
    try { wire = JSON.stringify(args); }
    catch { reject(new Error('Facade arguments must be JSON.')); return; }
    let returned;
    try { returned = hostBridge(method, wire); }
    catch (error) { reject(new Error(String(error && error.message || error))); return; }
    // Assimilate the host promise internally, but only return this context's Promise.
    Promise.resolve(returned).then(text => {
      try { resolve(JSON.parse(text)); }
      catch { reject(new Error('Facade returned invalid JSON.')); }
    }, error => reject(new Error(String(error && error.message || error))));
  });
  const appFor = descriptor => Object.freeze({
    windowId: descriptor.windowId,
    app: descriptor.app,
    getAXState: options => call('getAXState', { windowId: descriptor.windowId, options }),
    pressKey: key => call('pressKey', { windowId: descriptor.windowId, key }),
  });
  const controlledCua = Object.freeze({
    getState: () => call('getState'),
    getApp: async selector => appFor(await call('getApp', selector)),
  });
  const safeNodeRepl = Object.freeze({ write: value => call('write', { value: String(value) }) });
  Object.defineProperty(globalThis, 'cua', { value: controlledCua, configurable: false, writable: false });
  Object.defineProperty(globalThis, 'nodeRepl', { value: safeNodeRepl, configurable: false, writable: false });
})();
`;

class HardenedVmSession {
  constructor(bridge) {
    this.bridge = bridge;
    this.reset();
  }
  reset() {
    this.bridge.clearEphemeralState();
    this.context = vm.createContext({ __bridge: (method, wire) => this.bridge.dispatch(method, wire) }, {
      codeGeneration: { strings: false, wasm: false },
    });
    new vm.Script(initializationSource).runInContext(this.context);
  }
  run(code) {
    return new vm.Script(code, {
      importModuleDynamically: async specifier => {
        throw new Error(`Dynamic import blocked by P9-S1 policy: ${specifier}`);
      },
    }).runInContext(this.context, { timeout: 1000 });
  }
  runAsync(code) {
    return this.run(`(async () => { ${code}\n })()`);
  }
}

try {
  const bridge = createControlledBridge();
  const session = new HardenedVmSession(bridge);
  const isolation = await session.runAsync(`
    return {
      processType: typeof process,
      requireType: typeof require,
      rawBridgeType: typeof globalThis.__bridge,
      rawSkyType: typeof globalThis.sky,
      computerType: typeof cua.computer,
      rawNodeReplRpcType: typeof nodeRepl.rpc,
      facadeKeys: Object.keys(cua).sort()
    };
  `);
  assert.equal(isolation.processType, 'undefined');
  assert.equal(isolation.requireType, 'undefined');
  assert.equal(isolation.rawBridgeType, 'undefined');
  assert.equal(isolation.rawSkyType, 'undefined');
  assert.equal(isolation.computerType, 'undefined');
  assert.equal(isolation.rawNodeReplRpcType, 'undefined');
  evidence.hardenedFacade = { isolation };

  evidence.hardenedFacade.dynamicImport = await rejection(() => session.runAsync('return await import("@oai/sky");'));
  evidence.hardenedFacade.nodeBuiltinImport = await rejection(() => session.runAsync('return await import("node:fs");'));
  evidence.hardenedFacade.functionConstructor = await rejection(() => session.run('Function("return process")()'));
  evidence.hardenedFacade.exposedFunctionConstructor = await rejection(() => session.run('cua.getState.constructor("return process")()'));
  evidence.hardenedFacade.eval = await rejection(() => session.run('(0, eval)("process.pid")'));
  for (const key of ['dynamicImport', 'nodeBuiltinImport', 'functionConstructor', 'exposedFunctionConstructor', 'eval']) {
    assert.equal(evidence.hardenedFacade[key].rejected, true, `${key} was not blocked`);
  }

  const policy = {};
  policy.disallowedApp = await rejection(() => session.runAsync('await cua.getApp({ windowId: "w-other" });'));
  policy.lockApp = await rejection(() => session.runAsync('await cua.getApp({ windowId: "w-lock" });'));
  assert.equal(native.getWindowCalls, 0, 'Policy denials must precede native get_window');
  policy.allowedObservation = await session.runAsync(`
    const app = await cua.getApp({ windowId: 'w-allowed' });
    const state = await app.getAXState({ disableDiffing: true });
    return { windowId: app.windowId, app: app.app, tree: state.tree };
  `);
  assert.equal(native.lastDiffOption, true);

  const actionBeforeObservation = await rejection(() => session.runAsync(`
    const app = await cua.getApp({ windowId: 'w-allowed' });
    await app.pressKey('Enter');
  `));
  assert.equal(native.actionCalls, 0);
  const singleUseObservation = await session.runAsync(`
    const app = await cua.getApp({ windowId: 'w-allowed' });
    await app.getAXState();
    await app.pressKey('Enter');
    try { await app.pressKey('Enter'); return { secondRejected: false }; }
    catch (error) { return { secondRejected: true, message: error.message, actionCalls: 1 }; }
  `);
  assert.equal(singleUseObservation.secondRejected, true);
  assert.equal(native.actionCalls, 1);
  // Re-binding clears the previous observation, so use a direct binding and then expire it.
  await session.runAsync(`
    globalThis.expiryApp = await cua.getApp({ windowId: 'w-allowed' });
    await globalThis.expiryApp.getAXState();
  `);
  bridge.advanceTime(1001);
  const expiredWithoutRebind = await rejection(() => session.runAsync('await globalThis.expiryApp.pressKey("Enter");'));
  assert.equal(expiredWithoutRebind.rejected, true);
  assert.match(expiredWithoutRebind.message, /expired/i);
  evidence.hardenedFacade.policy = {
    disallowedApp: policy.disallowedApp,
    lockApp: policy.lockApp,
    allowedObservation: policy.allowedObservation,
    actionBeforeObservation,
    singleUseObservation,
    expiredObservation: expiredWithoutRebind,
    nativeGetWindowCallsAfterTwoDenials: 0,
    syntheticNativeActionCalls: native.actionCalls,
  };

  const tokenBefore = session.run('var p9s1Token = 123; p9s1Token');
  const nativeSessionBefore = native.sessionId;
  const nativeCloseCallsBefore = native.closeCalls;
  await session.runAsync('await cua.getState();');
  const listAppsBeforeReset = native.listAppsCalls;
  session.reset();
  const tokenAfter = session.run('typeof p9s1Token');
  await session.runAsync('await cua.getState();');
  evidence.resetRepl = {
    tokenBefore,
    tokenAfter,
    nativeSessionBefore,
    nativeSessionAfter: native.sessionId,
    nativeCloseCallsBefore,
    nativeCloseCallsAfter: native.closeCalls,
    nativeListAppsCallsBeforeReset: listAppsBeforeReset,
    nativeListAppsCallsAfterReset: native.listAppsCalls,
    nativeSessionPreserved: native.sessionId === nativeSessionBefore && native.closeCalls === nativeCloseCallsBefore,
  };
  assert.equal(tokenAfter, 'undefined');
  assert.equal(evidence.resetRepl.nativeSessionPreserved, true);
  assert(native.listAppsCalls > listAppsBeforeReset);

  evidence.success = true;
} catch (error) {
  evidence.success = false;
  evidence.fatalError = { name: error.name, message: error.message, stack: error.stack };
} finally {
  evidence.finishedAt = new Date().toISOString();
  await writeFile(outputPath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
}

if (!evidence.success) {
  console.error(`P9-S1 facade probe failed; evidence: ${outputPath}`);
  process.exitCode = 1;
} else {
  console.log(`P9-S1 facade probe passed; evidence: ${outputPath}`);
}
