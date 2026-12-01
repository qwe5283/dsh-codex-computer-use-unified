import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { discoverCodexCli, discoverOaiPackages } from '../shared/discovery.mjs';
import { describeNativeError, ERROR_CODES, isNativeStop, OUTCOMES, UnifiedError } from '../shared/errors.mjs';
import { NodeReplHost } from '../shared/node-repl-host.mjs';
import { ReplEvaluator } from '../shared/repl-eval.mjs';
import { assertNotSensitiveApp, isSensitiveApp } from '../shared/security-policy.mjs';
import { ensureWorkerCodexConfig, validateWorkerCodexHome } from './overlay-config.mjs';

const OBSERVATIONS = ['getAXState', 'getScreenshot', 'getAXStateAndScreenshot'];
const INPUTS = ['click', 'drag', 'scroll', 'paste', 'pressKey', 'typeText', 'setValue', 'performSecondaryAction', 'activateWindow'];
const WINDOW_RPC = new Set(['get_window_state', 'click', 'drag', 'scroll', 'paste', 'press_key', 'type_text',
  'set_value', 'perform_secondary_action', 'activate_window', 'select_text']);
const FACADE_SOURCE = `
  const appFor = descriptor => {
    const { bindingId, ...info } = descriptor;
    const app = { ...info, capabilities: Object.freeze(info.capabilities) };
    for (const method of descriptor.methods) {
      app[method] = (...args) => call('app.' + method, { bindingId, args });
    }
    delete app.methods;
    return Object.freeze(app);
  };
  Object.defineProperty(globalThis, 'cua', { value: Object.freeze({
    getState: () => call('getState'),
    listApps: () => call('listApps'),
    listWindows: () => call('listWindows'),
    launchApp: value => call('launchApp', { app: typeof value === 'string' ? value : value?.app }),
    getApp: async selector => appFor(await call('getApp', selector)),
  }) });
`;

const invalid = message => new UnifiedError(message, { code: ERROR_CODES.INVALID_ARGUMENT });
const idValid = id => (typeof id === 'string' && id.length > 0) || (Number.isSafeInteger(id) && id > 0);
const array = value => Array.isArray(value) ? value : [];
const windowsOf = state => array(state?.apps).flatMap(app => array(app.windows));
const windowInfo = window => ({ id: window.id, app: window.app, displayName: window.displayName ?? window.app,
  ...(typeof window.title === 'string' ? { title: window.title } : {}) });

function jsonResult(value) {
  return JSON.stringify(value ?? null, (_key, item) => {
    if (typeof item === 'bigint') return `${item}n`;
    if (ArrayBuffer.isView(item) || item instanceof ArrayBuffer) return `[Binary ${item.byteLength} bytes]`;
    return item;
  });
}

function capabilitiesFor(setup) {
  const methods = array(setup?.methods);
  // The service runs the native service_info negotiation internally before returning setup.methods.
  const window3 = methods.includes('select_text') && methods.includes('move');
  return { protocol: window3 ? 'window3' : 'window2', paste: window3 && methods.includes('paste'), disable_diff: window3 };
}

/**
 * The private CODEX_HOME config is seeded as `[features]\nplugins = false`, but the native Codex
 * runtime rewrites the same file itself — it prepends the `notify` hook that drives `end_turn`.
 * The requirement is therefore semantic (`[features].plugins === false`), not byte equality:
 * a byte check would reject every worker fork after the first one on the same CODEX_HOME.
 */
export function pluginsDisabled(text) {
  if (typeof text !== 'string') return false;
  let inFeatures = false;
  let plugins = null;
  for (const line of text.replaceAll('\r\n', '\n').split('\n')) {
    const section = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (section) { inFeatures = section[1].trim() === 'features'; continue; }
    if (!inFeatures) continue;
    const assignment = /^\s*plugins\s*=\s*(true|false)\s*(?:#.*)?$/.exec(line);
    if (assignment) plugins = assignment[1] === 'true';
  }
  return plugins === false;
}

export class ControlledComputerBridge {
  constructor(rawCua, { host, allowedApps = [], observationTtlMs = 120000, now = Date.now, capabilities } = {}) {
    this.rawCua = rawCua;
    this.host = host;
    this.allowedApps = new Set(allowedApps);
    this.ttl = observationTtlMs;
    this.now = now;
    this.capabilities = capabilities;
    this.bindings = new Map();
    this.target = new AsyncLocalStorage();
    this.execution = new AsyncLocalStorage();
    this.owner = null;
    this.lastWindow = null;
    this.lastState = null;
  }

  clearEphemeralState() {
    this.bindings.clear();
    this.lastWindow = null;
    this.lastState = null;
  }

  clearObservations() {
    for (const binding of this.bindings.values()) binding.observedAt = null;
  }

  allowed(app) { return !this.allowedApps.size || this.allowedApps.has(app); }

  checkApp(target, app = target.app) {
    assertNotSensitiveApp(target);
    if (typeof app !== 'string' || !app.trim() || !this.allowed(app)) {
      throw invalid('目标应用标识无效或不在插件配置的 allowedApps 中。');
    }
  }

  visibleWindow(window) { return idValid(window?.id) && this.allowed(window.app) && !isSensitiveApp(window); }

  checkWindow(window, expected) {
    if (!window || window.id !== expected.id || window.app !== expected.app
      || (expected.owner !== undefined && window.owner !== expected.owner)) {
      this.clearObservations();
      throw invalid('窗口身份已变化，请从清单重新绑定并观察。');
    }
    this.checkApp(window);
  }

  async handleRpc(service, request) {
    if (request.type === 'setup') return service.handleRpc(request);
    if (request.type !== 'execute') throw invalid('不支持的 computer-only Sky RPC。');
    const { method } = request;
    if (method === 'list_apps' || method === 'list_windows') return service.handleRpc(request);
    const scope = this.target.getStore();
    const input = request.args?.[0];
    if (method === 'launch_app' && scope?.launchApp === input?.app) {
      this.checkApp(input);
      return service.handleRpc(request);
    }
    if (!scope?.window) throw invalid('Sky RPC 需要受控窗口绑定。');
    if (method === 'get_window' && input?.id === scope.window.id) {
      const window = await service.handleRpc(request);
      this.checkWindow(window, scope.window);
      return window;
    }
    if (!WINDOW_RPC.has(method)) throw invalid('不支持的受控窗口动作。');
    this.checkWindow(input?.window, scope.window);
    if (method === 'get_window_state') {
      const state = await service.handleRpc(request);
      this.checkWindow(state?.window, scope.window);
      if (scope.capture) {
        for (const shot of array(state.screenshots)) await this.host.recordImage(shot.url, shot);
      }
      return state;
    }
    return service.handleRpc(request);
  }

  async run(owner, evaluate) {
    if (this.owner !== owner) this.clearEphemeralState();
    this.owner = owner;
    this.lastWindow = null;
    const call = { open: true, tail: Promise.resolve(), failure: null, actionExecuted: false };
    return this.execution.run(call, async () => {
      try {
        const result = await evaluate();
        call.open = false;
        await call.tail;
        if (call.failure) throw call.failure;
        return result;
      } catch (error) {
        call.open = false;
        await call.tail;
        const failure = call.failure ?? describeNativeError(error);
        if (call.actionExecuted && failure.outcome === OUTCOMES.NOT_EXECUTED && !isNativeStop(failure)) {
          throw new UnifiedError('之前的输入已执行，后续代码失败。禁止重复输入。', {
            code: ERROR_CODES.ACTION_REFRESH_FAILED, cause: failure,
          });
        }
        throw failure;
      }
    });
  }

  dispatch(method, wire) {
    const call = this.execution.getStore();
    if (!call?.open) throw invalid('电脑 REPL 调用已结束。');
    // One native stream prevents concurrent VM calls from racing observation ownership.
    const pending = call.tail.then(async () => {
      if (call.failure) throw call.failure;
      return jsonResult(await this.#dispatch(method, JSON.parse(wire), call));
    });
    call.tail = pending.catch(error => {
      if (isNativeStop(error) || error?.outcome === OUTCOMES.UNKNOWN) {
        this.clearObservations();
        call.failure = describeNativeError(error);
      }
    });
    return pending;
  }

  async #inventory() {
    this.lastState = await this.rawCua.getState({ emit: false });
    return this.lastState;
  }

  async #input(action, call) {
    this.clearObservations();
    try {
      const result = await action();
      call.actionExecuted = true;
      return result;
    } catch (cause) {
      if (isNativeStop(cause) || cause instanceof UnifiedError) throw cause;
      throw new UnifiedError('操作结果未知，禁止自动重试。', { code: ERROR_CODES.ACTION_OUTCOME_UNKNOWN, cause });
    }
  }

  async #dispatch(method, args, call) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalid('Facade 参数必须是 JSON 对象。');
    if (method === 'write') return this.host.recordOutput(args.value);
    if (method === 'emitImage') return this.host.recordImage(args.value);
    if (method === 'getState' || method === 'listApps') {
      const state = await this.#inventory();
      const apps = array(state?.apps).filter(app => this.allowed(app.id) && !isSensitiveApp(app)).map(app => ({
        id: app.id, displayName: app.displayName ?? app.id, isRunning: app.isRunning === true,
        windows: array(app.windows).filter(window => this.visibleWindow(window)).map(windowInfo),
      }));
      return method === 'getState' ? { apps, browsers: [] } : apps;
    }
    if (method === 'listWindows') {
      return windowsOf(await this.#inventory()).filter(window => this.visibleWindow(window)).map(windowInfo);
    }
    if (method === 'launchApp') {
      const { app } = args;
      this.checkApp({ app }, app);
      if (typeof this.rawCua.computer.launch_app !== 'function') throw invalid('当前运行时不支持启动应用。');
      this.lastState = null;
      await this.#input(() => this.target.run({ launchApp: app }, () => this.rawCua.computer.launch_app({ app })), call);
      return windowsOf(await this.#inventory()).filter(window => this.visibleWindow(window)).map(windowInfo);
    }
    if (method === 'getApp') {
      const { windowId } = args;
      if (!idValid(windowId)) throw invalid('cua.getApp() 需要清单中的 { windowId }。');
      const windows = windowsOf(await this.#inventory()).filter(window => window.id === windowId);
      if (windows.length !== 1) throw invalid('目标窗口不存在或无法唯一确定，请重新调用 cua.getState()。');
      const window = windows[0];
      this.checkApp(window);
      const rawApp = await this.target.run({ window }, () => this.rawCua.getApp({ windowId }));
      const bindingId = randomUUID();
      for (const [id, binding] of this.bindings) {
        if (binding.window.id === windowId) this.bindings.delete(id);
      }
      this.clearObservations();
      this.bindings.set(bindingId, { rawApp, window, owner: this.owner, observedAt: null });
      this.lastWindow = window;
      const methods = [...OBSERVATIONS, ...INPUTS, ...(this.capabilities.protocol === 'window3' ? ['selectText'] : [])]
        .filter(name => typeof rawApp[name] === 'function' || (name === 'activateWindow' && typeof this.rawCua.computer.activate_window === 'function'));
      return { ...windowInfo(window), bindingId, windowId, capabilities: this.capabilities, methods };
    }

    if (!method.startsWith('app.')) throw invalid('不支持的 computer facade 方法。');
    const name = method.slice(4);
    const binding = this.bindings.get(args.bindingId);
    if (!binding || binding.owner !== this.owner) throw invalid('窗口绑定已失效，请重新 cua.getApp()。');
    const { window, rawApp } = binding;
    this.checkApp(window);
    const nativeArgs = array(args.args);
    if (OBSERVATIONS.includes(name) && typeof rawApp[name] === 'function') {
      this.clearObservations();
      const options = { emit: nativeArgs[0]?.emit !== false };
      if (name !== 'getAXState') options.emit = true;
      if (this.capabilities.disable_diff && typeof nativeArgs[0]?.disableDiffing === 'boolean') {
        options.disableDiffing = nativeArgs[0].disableDiffing;
      }
      const result = await this.target.run({ window, capture: name !== 'getAXState' }, () => rawApp[name](options));
      binding.observedAt = this.now();
      this.lastWindow = window;
      return result;
    }

    if (!INPUTS.includes(name) && !(name === 'selectText' && this.capabilities.protocol === 'window3')) {
      throw invalid('当前运行时不支持该窗口动作。');
    }
    if (name === 'pressKey' && (typeof nativeArgs[0] !== 'string' || !nativeArgs[0].trim()
      || nativeArgs[0].split('+').some(key => /^(?:meta|windows|win|cmd|command|super|os)(?:_[lr])?$/i.test(key.trim())))) {
      throw invalid('按键无效或包含禁止的 Windows / Meta 快捷键。');
    }
    if (name !== 'activateWindow' && (binding.observedAt === null || this.now() - binding.observedAt > this.ttl)) {
      this.clearObservations();
      throw invalid('观察缺失或已过期，请重新观察后再输入。');
    }
    if (name === 'activateWindow' && typeof rawApp[name] !== 'function') {
      if (typeof this.rawCua.computer.activate_window !== 'function') throw invalid('当前运行时不支持激活窗口。');
      await this.#input(() => this.target.run({ window }, async () => {
        const current = await this.rawCua.computer.get_window({ id: window.id });
        return this.rawCua.computer.activate_window({ window: current });
      }), call);
      this.lastWindow = window;
      return;
    }
    if (typeof rawApp[name] !== 'function') throw invalid('当前运行时不支持该窗口动作。');
    if (name === 'paste' && !this.capabilities.paste) {
      if (typeof nativeArgs[0] !== 'string' || (nativeArgs[1]?.format && nativeArgs[1].format !== 'text')) {
        throw invalid('Window2 paste 仅支持纯文本，将使用 type_text。');
      }
      await this.#input(() => this.target.run({ window }, () => rawApp.typeText(nativeArgs[0])), call);
      this.lastWindow = window;
      return { fallback: 'type_text', clipboard: 'not_used' };
    }
    await this.#input(() => this.target.run({ window }, () => rawApp[name](...nativeArgs)), call);
    this.lastWindow = window;
  }
}

class ComputerCuaRuntime {
  constructor({ host, bridge, evaluator, runtime }) {
    Object.assign(this, { host, bridge, evaluator, runtime });
  }

  async execute(code, { reset_repl = false, sessionId, turnId, callId, signal } = {}) {
    this.host.setTurnMeta({ sessionId, turnId, callId });
    if (reset_repl === true || (this.bridge.owner !== null && this.bridge.owner !== sessionId)) this.evaluator.reset();
    const collector = this.host.beginExecution();
    try {
      const { hasValue, value } = await this.bridge.run(sessionId, () => this.evaluator.evaluate(code, { signal }));
      const hasResult = hasValue && value !== collector.lastNativeText;
      return {
        ok: true, has_result: hasResult, ...(hasResult ? { result: value } : {}),
        outputs: collector.outputs, screenshots: collector.screenshots,
        ...(this.bridge.lastWindow ? { window: windowInfo(this.bridge.lastWindow) } : {}),
        capabilities: this.bridge.capabilities, reset_performed: reset_repl === true,
      };
    } finally {
      this.host.endExecution();
    }
  }

  status() {
    return {
      runtime_loaded: true, native_call_verified: this.host.nativeCallVerified, platform: 'windows',
      runtime_version: this.runtime.version, runtime_path: this.runtime.root,
      cua_version: this.runtime.cuaVersion, cua_path: this.runtime.cuaRoot, codex_cli_path: this.runtime.codexCliPath,
      connection: 'computer-only-cua-repl', app_approval: 'dsh-session', capabilities: this.bridge.capabilities,
      note: 'Computer-only CUA REPL 已加载。',
    };
  }

  runTurnEnded(message) {
    this.bridge.clearObservations();
    return this.host.runTurnEnded(message);
  }

  close() {
    this.evaluator.close();
    this.bridge.clearEphemeralState();
    this.host.dispose();
  }
}

export async function loadComputerCua(config = {}, {
  discoverPackages = discoverOaiPackages, discoverCli = discoverCodexCli,
  importModule = url => import(url), env = process.env,
  allowedRoot = env.DSH_CXU_COMPUTER_DATA_ROOT, homeDir, logger,
  requestMeta, onAppApproval, assertCallActive, now,
  ...discoveryOptions
} = {}) {
  const codexHome = validateWorkerCodexHome(config.codexHome, { allowedRoot, homeDir });
  let host, ownsCuaGlobal = false;
  try {
    if (globalThis.nodeRepl !== undefined || globalThis.cua !== undefined) {
      throw new UnifiedError('拒绝覆盖已有 Codex REPL 环境。', { code: ERROR_CODES.NODE_REPL_ADAPTER_FAILED });
    }
    const options = { ...discoveryOptions, env, homeDir, skyDir: config.skyDir };
    const discovered = await discoverPackages(options);
    const cua = discovered.packages?.cua;
    const sky = discovered.packages?.sky;
    if (!cua?.tinySkyEntry || !sky?.serviceEntry || !sky.replEntry) {
      throw new UnifiedError('未找到完整的 @oai/cua 与 @oai/sky computer-only 入口。', { code: ERROR_CODES.RUNTIME_DISCOVERY_FAILED });
    }
    const codexCliPath = await discoverCli({
      ...options, codexPath: config.codexPath,
      packageCodexPath: discovered.codexPackage?.packageCodexPath ?? sky.packageCodexPath,
      codexCliPathHint: config.codexCliPathHint,
    });
    const configFile = await ensureWorkerCodexConfig(codexHome, { allowedRoot, homeDir, logger });
    if (!configFile || !pluginsDisabled(await readFile(configFile, 'utf8'))) {
      throw new Error('私有 CODEX_HOME 配置必须禁用 Codex 插件。');
    }
    for (const key of Object.keys(env)) {
      if (/^(?:BROWSER_USE_|SKY_CUA_NATIVE_PIPE|NODE_REPL_TRUSTED_SERVICES$|CUA_REPL_ENABLED_SURFACES$)/i.test(key)) delete env[key];
    }
    env.CODEX_HOME = codexHome;
    env.CODEX_CLI_PATH = codexCliPath;
    const service = await importModule(pathToFileURL(sky.serviceEntry).href);
    if (typeof service.handleRpc !== 'function') throw new Error('@oai/sky/service 缺少 handleRpc。');
    let setup, bridge;
    host = new NodeReplHost({
      skyService: { async handleRpc(request) {
        if (request?.type === 'setup' && !bridge) return setup = await service.handleRpc(request);
        if (!bridge) throw invalid('电脑 REPL 初始化期间只允许 Sky setup。');
        return bridge.handleRpc(service, request);
      } },
      onAppApproval, assertCallActive,
      // The checked get_window_state response carries screenshot IDs, dimensions, and layer ordering.
      onNativeImage() {},
    });
    Object.assign(env, host.env);
    host.setTurnMeta(requestMeta);
    host.install();
    ownsCuaGlobal = true;
    await importModule(pathToFileURL(cua.tinySkyEntry).href);
    const rawCua = globalThis.cua;
    if (rawCua?.computer?.target !== 'windows' || setup?.target !== 'windows' || !Array.isArray(setup.methods)
      || typeof rawCua.getState !== 'function' || typeof rawCua.getApp !== 'function') {
      throw new Error('@oai/cua/tinyskyAlt 未安装 Windows computer runtime。');
    }
    bridge = new ControlledComputerBridge(rawCua, { host, allowedApps: config.allowedApps,
      observationTtlMs: config.observationTtlMs, now, capabilities: capabilitiesFor(setup) });
    const runtime = { version: sky.version, root: sky.root, codexCliPath, cuaVersion: cua.version, cuaRoot: cua.root };
    const evaluator = new ReplEvaluator({ hardened: true, bridge, facadeSource: FACADE_SOURCE });
    return new ComputerCuaRuntime({ host, bridge, evaluator, runtime });
  } catch (cause) {
    host?.dispose();
    if (cause instanceof UnifiedError) throw cause;
    throw new UnifiedError('无法加载本机 Codex Computer Use REPL 运行时。', { code: ERROR_CODES.RUNTIME_DISCOVERY_FAILED, cause });
  } finally {
    if (ownsCuaGlobal) delete globalThis.cua;
  }
}
