import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { discoverCodexCli, discoverOaiPackages } from '../shared/discovery.mjs';
import { describeNativeError, ERROR_CODES, isNativeStop, OUTCOMES, UnifiedError } from '../shared/errors.mjs';
import { NodeReplHost } from '../shared/node-repl-host.mjs';
import { ReplEvaluator } from '../shared/repl-eval.mjs';
import { assertNotSensitiveApp, isSensitiveApp } from '../shared/security-policy.mjs';
import { ensureWorkerCodexConfig, validateWorkerCodexHome } from './overlay-config.mjs';

/** The single virtual module the hardened computer REPL exposes (D23). */
const SKY_MODULE = '@oai/sky';
/** Window3-only methods: exposed only when the native runtime negotiated them (P9-S1). */
const WINDOW3_METHODS = ['paste', 'select_text', 'move'];
/** Window-scoped native methods the bridge is willing to forward. */
const WINDOW_RPC = new Set(['get_window_state', 'click', 'drag', 'scroll', 'paste', 'press_key', 'type_text',
  'set_value', 'perform_secondary_action', 'activate_window', 'select_text', 'move']);
/** Methods that inject input; they consume the observation before dispatch. */
const INPUT_METHODS = new Set(['click', 'drag', 'scroll', 'paste', 'press_key', 'type_text', 'set_value',
  'perform_secondary_action', 'select_text', 'move']);
/** Methods whose native input carries an optional `screenshotId` from the latest observation. */
const SCREENSHOT_METHODS = new Set(['click', 'drag', 'scroll', 'move']);
/** `sky` methods that are always available on the native window2 client. */
const WINDOW2_METHODS = ['list_apps', 'list_windows', 'get_window', 'launch_app', 'get_window_state', 'click',
  'press_key', 'type_text', 'scroll', 'set_value', 'drag', 'perform_secondary_action', 'activate_window'];
/** Native methods documented as `Promise<void>`; the facade resolves them to `undefined`. */
const VOID_METHODS = new Set(['launch_app', 'click', 'press_key', 'type_text', 'scroll', 'set_value', 'drag',
  'perform_secondary_action', 'activate_window', 'paste', 'select_text', 'move']);
const WINDOWS_KEY_RE = /^(?:meta|windows|win|cmd|command|super|os)(?:_[lr])?$/i;

const invalid = message => new UnifiedError(message, { code: ERROR_CODES.INVALID_ARGUMENT });
const notExecuted = message => new UnifiedError(message, {
  code: ERROR_CODES.INVALID_ARGUMENT, outcome: OUTCOMES.NOT_EXECUTED,
});
const idValid = id => (typeof id === 'string' && id.length > 0) || (Number.isSafeInteger(id) && id >= 0);
const array = value => Array.isArray(value) ? value : [];
const finite = value => typeof value === 'number' && Number.isFinite(value);
const key = window => String(window.id);
const windowInfo = window => ({
  id: window.id, app: window.app, displayName: window.displayName ?? window.app,
  ...(typeof window.title === 'string' ? { title: window.title } : {}),
});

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
 * Facade source installed inside the hardened VM realm (D23, plan A).
 *
 * It exposes exactly one controlled virtual module — `await import("@oai/sky")` → frozen `{ sky }` — built
 * entirely inside the VM domain, so no Host function, object or Error ever crosses the JSON bridge. The
 * loader is read-only and non-configurable; any other specifier rejects with a VM-domain `SafeError`
 * promise (never a synchronous throw, and never an unhandled rejection).
 */
export function facadeSource({ methods = [], capabilities = {} } = {}) {
  const exposed = [...WINDOW2_METHODS];
  if (capabilities.protocol === 'window3') {
    for (const name of WINDOW3_METHODS) if (methods.includes(name)) exposed.push(name);
  }
  const entries = exposed.map(name => (VOID_METHODS.has(name)
    ? `      ${name}: options => settleVoid(call('sky.${name}', options ?? {})),`
    : `      ${name}: options => call('sky.${name}', options ?? {}),`)).join('\n');
  return `
  const skyModuleName = ${JSON.stringify(SKY_MODULE)};
  // Promise<void> methods resolve to undefined so a bare "await sky.click(...)" cell reports no result.
  const settleVoid = promise => {
    const derived = apply(then, promise, [() => undefined]);
    apply(then, derived, [undefined, () => {}]);
    return derived;
  };
  const skyModule = Object.freeze({
    sky: Object.freeze({
      target: 'windows',
${entries}
    }),
  });
  const importFailure = message => {
    const promise = new NativePromise((_accept, reject) => {
      const error = new SafeError(message);
      error.code = 'INVALID_ARGUMENT';
      reject(error);
    });
    // A stray, un-awaited import must not become an unhandled rejection that kills the computer worker;
    // awaiting or .catch()-ing the same promise still observes the rejection.
    apply(then, promise, [undefined, () => {}]);
    return promise;
  };
  const describeSpecifier = value => {
    try { return String(value); } catch { return 'unknown'; }
  };
  Object.defineProperty(globalThis, '__cxuImport', {
    value: specifier => {
      if (typeof specifier !== 'string' || specifier !== skyModuleName) {
        return importFailure('Module import is not allowed: ' + describeSpecifier(specifier));
      }
      return apply(resolve, NativePromise, [skyModule]);
    },
    writable: false,
    enumerable: false,
    configurable: false,
  });
`;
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

/** Mirrors the legacy controller's `set_value` pre-check: refuse obviously read-only elements. */
function explicitlyNotSettable(accessibility, index) {
  for (const name of ['elements', 'controls', 'items', 'nodes']) {
    const values = accessibility?.[name];
    if (!Array.isArray(values)) continue;
    const element = values.find(item => item?.index === index || item?.element_index === index || item?.id === index);
    if (element && (element.settable === false || element.editable === false || element.can_set_value === false)) return true;
  }
  if (typeof accessibility?.tree !== 'string') return false;
  const line = accessibility.tree.split(/\r?\n/).find(item => new RegExp(`^\\s*${index}(?:\\s|:)`).test(item));
  if (!line) return false;
  if (/settable\s*[:=]\s*false|editable\s*[:=]\s*false|read[ -]?only/i.test(line)) return true;
  return /\b(?:button|checkbox|radio|menuitem|link)\b/i.test(line) && !/\b(?:edit|editable|settable)\b/i.test(line);
}

/**
 * Controlled `sky` bridge between the hardened VM facade and the native `@oai/sky` window client.
 *
 * Every `sky.*` call arrives as one JSON method on the bridge, is validated here (sensitive-app policy,
 * `allowedApps`, window-identity anti-drift, observation TTL, screenshot/element ownership, Windows-key
 * denial, `set_value` pre-check) and only then forwarded to the native client. Screenshot binaries are
 * recorded as DSH attachments and stripped from the value the VM sees.
 */
export class ControlledComputerBridge {
  constructor(rawCua, { host, allowedApps = [], observationTtlMs = 120000, now = Date.now, capabilities } = {}) {
    this.rawCua = rawCua;
    this.host = host;
    this.allowedApps = new Set(allowedApps);
    this.ttl = observationTtlMs;
    this.now = now;
    this.capabilities = capabilities;
    this.known = new Map();
    this.observations = new Map();
    this.target = new AsyncLocalStorage();
    this.execution = new AsyncLocalStorage();
    this.owner = null;
    this.lastWindow = null;
    this.lastAction = null;
  }

  clearEphemeralState() {
    this.known.clear();
    this.observations.clear();
    this.lastWindow = null;
    this.lastAction = null;
  }

  clearObservations() {
    this.observations.clear();
  }

  allowed(app) { return !this.allowedApps.size || this.allowedApps.has(app); }

  visibleWindow(window) {
    return idValid(window?.id) && typeof window.app === 'string' && window.app.trim() !== ''
      && this.allowed(window.app) && !isSensitiveApp(window);
  }

  checkApp(target, app = target.app) {
    assertNotSensitiveApp(target);
    if (typeof app !== 'string' || !app.trim() || !this.allowed(app)) {
      throw invalid('目标应用标识无效或不在插件配置的 allowedApps 中。');
    }
  }

  remember(window) {
    const remembered = {
      id: window.id, app: window.app,
      ...(typeof window.title === 'string' ? { title: window.title } : {}),
      ...(window.owner !== undefined ? { owner: window.owner } : {}),
    };
    this.known.set(key(window), remembered);
    return remembered;
  }

  /** Reject a window that did not come from a real `list_apps()` / `list_windows()` / `get_window()` return. */
  requireWindow(window) {
    if (!window || typeof window !== 'object' || Array.isArray(window)) {
      throw invalid('window 必须是 list_apps() / list_windows() / get_window() 返回的窗口对象。');
    }
    if (!idValid(window.id)) throw invalid('window.id 无效；不要手工构造窗口句柄。');
    if (typeof window.app !== 'string' || !window.app.trim()) throw invalid('window.app 必须是非空字符串。');
    const known = this.known.get(key(window));
    if (!known) throw invalid('窗口未出现在本次会话的真实返回中，请先调用 list_apps() 或 list_windows()。');
    // The VM only ever sees `{ id, app, displayName?, title? }`; `owner` stays host-side and is verified
    // against the native response inside `handleRpc`.
    if (window.app !== known.app) {
      this.clearObservations();
      throw invalid('窗口身份已变化，请从清单重新绑定并观察。');
    }
    this.checkApp(window);
    return known;
  }

  checkWindow(window, expected) {
    if (!window || key(window) !== key(expected) || window.app !== expected.app
      || (expected.owner !== undefined && window.owner !== expected.owner)) {
      this.clearObservations();
      throw invalid('窗口身份已变化，请从清单重新绑定并观察。');
    }
    this.checkApp(window);
  }

  requireObservation(known) {
    const observation = this.observations.get(key(known));
    if (!observation || observation.at === null || this.now() - observation.at > this.ttl) {
      this.clearObservations();
      throw invalid('观察缺失或已过期，请重新 get_window_state 观察后再输入。');
    }
    return observation;
  }

  async #native(name, input, scope = null) {
    const computer = this.rawCua?.computer;
    if (typeof computer?.[name] !== 'function') throw invalid(`当前运行时不支持 ${name}。`);
    const run = () => computer[name](input);
    return scope ? this.target.run(scope, run) : run();
  }

  async #input(action, call, operation) {
    // Consume the observation before dispatch so no failure path permits a replay.
    this.clearObservations();
    this.lastAction = action;
    try {
      const result = await operation();
      call.actionExecuted = true;
      return result;
    } catch (cause) {
      if (isNativeStop(cause) || cause instanceof UnifiedError) throw cause;
      throw new UnifiedError('操作结果未知，禁止自动重试。', { code: ERROR_CODES.ACTION_OUTCOME_UNKNOWN, cause });
    }
  }

  async handleRpc(service, request) {
    if (request?.type === 'setup') return service.handleRpc(request);
    if (request?.type !== 'execute') throw invalid('不支持的 computer-only Sky RPC。');
    const { method } = request;
    if (method === 'list_apps' || method === 'list_windows') return service.handleRpc(request);
    const scope = this.target.getStore();
    const input = array(request.args)[0];
    if (method === 'launch_app') {
      if (!scope || scope.launchApp === undefined || scope.launchApp !== input?.app) {
        throw invalid('Sky launch_app 需要受控的启动作用域。');
      }
      return service.handleRpc(request);
    }
    if (method === 'get_window') {
      if (!scope?.getWindow || String(input?.id) !== String(scope.getWindow.id)) {
        throw invalid('Sky get_window 需要受控的窗口核对作用域。');
      }
      const window = await service.handleRpc(request);
      if (!window || String(window.id) !== String(scope.getWindow.id)) {
        this.clearObservations();
        throw invalid('窗口身份已变化，请从清单重新绑定并观察。');
      }
      this.checkApp(window);
      return window;
    }
    if (!scope?.window) throw invalid('Sky RPC 需要受控窗口绑定。');
    if (!WINDOW_RPC.has(method)) throw invalid('不支持的受控窗口动作。');
    this.checkWindow(input?.window, scope.window);
    if (method === 'get_window_state') {
      const state = await service.handleRpc(request);
      this.checkWindow(state?.window, scope.window);
      if (scope.capture) {
        for (const shot of array(state.screenshots)) {
          const recorded = await this.host.recordImage(shot.url, shot);
          scope.screenshots.push({ id: shot.id, mediaType: recorded.mediaType, bytes: recorded.bytes });
        }
      }
      return state;
    }
    return service.handleRpc(request);
  }

  async run(owner, evaluate) {
    if (this.owner !== owner) this.clearEphemeralState();
    this.owner = owner;
    this.lastWindow = null;
    this.lastAction = null;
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

  async #dispatch(method, args, call) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalid('Facade 参数必须是 JSON 对象。');
    if (method === 'write') return this.host.recordOutput(args.value);
    if (method === 'emitImage') return this.host.recordImage(args.value);
    if (typeof method !== 'string' || !method.startsWith('sky.')) throw invalid('不支持的 computer sky 方法。');
    const name = method.slice(4);
    if (name === 'list_apps') return this.#listApps();
    if (name === 'list_windows') return this.#listWindows();
    if (name === 'get_window') return this.#getWindow(args);
    if (name === 'launch_app') return this.#launchApp(args, call);
    if (name === 'get_window_state') return this.#getWindowState(args);
    if (!WINDOW2_METHODS.includes(name) && !WINDOW3_METHODS.includes(name)) {
      throw invalid('不支持的 computer sky 方法。');
    }
    if (WINDOW3_METHODS.includes(name)) {
      if (this.capabilities?.protocol !== 'window3' || typeof this.rawCua?.computer?.[name] !== 'function') {
        throw invalid(`当前 ${this.capabilities?.protocol === 'window3' ? 'Window3' : 'Window2'} 运行时不支持 ${name}。`);
      }
    }
    return this.#inputAction(name, args, call);
  }

  async #listApps() {
    const apps = array(await this.#native('list_apps', {}));
    return apps
      .filter(app => this.allowed(app.id) && !isSensitiveApp(app))
      .map(app => ({
        id: app.id,
        displayName: app.displayName ?? app.id,
        isRunning: app.isRunning === true,
        ...(typeof app.lastUsedDate === 'string' ? { lastUsedDate: app.lastUsedDate } : {}),
        ...(Number.isFinite(app.useCount) ? { useCount: app.useCount } : {}),
        windows: array(app.windows).filter(window => this.visibleWindow(window))
          .map(window => windowInfo(this.remember(window))),
      }));
  }

  async #listWindows() {
    const windows = array(await this.#native('list_windows', {}));
    return windows.filter(window => this.visibleWindow(window))
      .map(window => windowInfo(this.remember(window)));
  }

  async #getWindow(args) {
    const { id } = args;
    if (!idValid(id)) throw invalid('get_window 需要来自真实返回的窗口 id。');
    const app = args.app;
    if (app !== undefined && (typeof app !== 'string' || !app.trim())) throw invalid('get_window 的 app 必须是非空字符串。');
    if (typeof app === 'string') this.checkApp({ app }, app);
    else {
      // Probing arbitrary ids would let model code fetch windows it never legitimately observed.
      const known = this.known.get(key({ id }));
      if (!known) throw invalid('get_window 需要 app 参数，或使用本次会话已返回过的窗口 id。');
      this.checkApp(known);
    }
    const input = { id, ...(typeof app === 'string' ? { app } : {}) };
    this.lastAction = 'get_window';
    const window = await this.#native('get_window', input, { getWindow: { id } });
    if (!window || typeof window !== 'object') throw invalid('get_window 未返回窗口。');
    this.checkApp(window);
    const remembered = this.remember(window);
    this.lastWindow = remembered;
    return windowInfo(remembered);
  }

  async #launchApp(args, call) {
    const { app } = args;
    if (typeof app !== 'string' || !app.trim()) throw invalid('launch_app 需要非空的 app 标识。');
    this.checkApp({ app }, app);
    this.lastWindow = null;
    await this.#input('launch_app', call, () => this.#native('launch_app', { app }, { launchApp: app }));
    return null;
  }

  async #getWindowState(args) {
    const known = this.requireWindow(args.window);
    const includeScreenshot = args.include_screenshot !== false;
    const includeText = args.include_text === true;
    if (!includeScreenshot && !includeText) {
      throw invalid('get_window_state 需要 include_screenshot 或 include_text 至少一个为 true。');
    }
    if (args.disable_diff !== undefined && typeof args.disable_diff !== 'boolean') {
      throw invalid('disable_diff 必须是布尔值。');
    }
    const input = { window: known, include_screenshot: includeScreenshot, include_text: includeText };
    // Window2 has no AX diff support; the capability gate silently degrades instead of lying.
    if (this.capabilities?.disable_diff === true && args.disable_diff !== undefined) {
      input.disable_diff = args.disable_diff;
    }
    const scope = { window: known, capture: includeScreenshot, screenshots: [] };
    this.lastAction = 'get_window_state';
    const state = await this.#native('get_window_state', input, scope);
    if (!state || typeof state !== 'object') throw invalid('get_window_state 未返回窗口状态。');
    this.checkWindow(state.window, known);
    this.lastWindow = known;
    const screenshots = array(state.screenshots).map((shot, index) => {
      const recorded = scope.screenshots.find(item => item.id === shot.id) ?? scope.screenshots[index];
      return {
        id: shot.id,
        ...(Number.isFinite(shot.width) ? { width: shot.width } : {}),
        ...(Number.isFinite(shot.height) ? { height: shot.height } : {}),
        ...(Number.isFinite(shot.zIndex) ? { zIndex: shot.zIndex } : {}),
        ...(typeof shot.label === 'string' ? { label: shot.label } : {}),
        mediaType: recorded?.mediaType ?? 'image/png',
        bytes: recorded?.bytes ?? 0,
      };
    });
    this.observations.set(key(known), {
      at: this.now(),
      screenshots: new Set(screenshots.map(shot => shot.id)),
      accessibility: state.accessibility ?? null,
    });
    return {
      window: windowInfo(state.window),
      screenshots,
      accessibility: includeText ? state.accessibility ?? null : null,
    };
  }

  async #inputAction(name, args, call) {
    if (!INPUT_METHODS.has(name) && name !== 'activate_window') throw invalid('当前运行时不支持该窗口动作。');
    const known = this.requireWindow(args.window);
    const observation = name === 'activate_window' ? null : this.requireObservation(known);
    const input = { window: known };
    if (observation && SCREENSHOT_METHODS.has(name) && args.screenshotId !== undefined) {
      if (typeof args.screenshotId !== 'string' || !observation.screenshots.has(args.screenshotId)) {
        throw invalid('screenshotId 必须来自当前窗口最新一次 get_window_state 观察。');
      }
      input.screenshotId = args.screenshotId;
    }
    const elementIndex = () => {
      if (!observation?.accessibility) throw invalid('当前观察没有控件信息，请使用 include_text: true 重新观察。');
      const index = args.element_index;
      if (!Number.isSafeInteger(index) || index < 0) throw invalid('element_index 必须是非负整数。');
      return index;
    };
    const coordinate = (value, label) => {
      if (!finite(value)) throw invalid(`${label} 必须是有限数值。`);
      return value;
    };
    const text = (value, label, allowEmpty = false) => {
      if (typeof value !== 'string' || (!allowEmpty && !value.trim())) throw invalid(`${label} 必须是有效文本。`);
      return value;
    };
    switch (name) {
      case 'click': {
        const indexed = args.element_index !== undefined;
        if (indexed && (args.x !== undefined || args.y !== undefined)) {
          throw invalid('element_index 与坐标不能同时传入。');
        }
        if (indexed) input.element_index = elementIndex();
        else {
          input.x = coordinate(args.x, 'x');
          input.y = coordinate(args.y, 'y');
        }
        const button = args.mouse_button ?? 'left';
        if (!['left', 'right', 'middle'].includes(button)) throw invalid('mouse_button 无效。');
        const count = args.click_count ?? 1;
        if (![1, 2, 3].includes(count)) throw invalid('click_count 只能是 1、2 或 3。');
        Object.assign(input, { mouse_button: button, click_count: count });
        break;
      }
      case 'press_key': {
        const pressed = text(args.key, 'key');
        if (pressed.split('+').some(part => WINDOWS_KEY_RE.test(part.trim()))) {
          throw invalid('按键无效或包含禁止的 Windows / Meta 快捷键。');
        }
        input.key = pressed;
        break;
      }
      case 'type_text':
        input.text = text(args.text, 'text', true);
        break;
      case 'paste':
        input.text = text(args.text, 'text', true);
        if (args.format !== undefined) {
          if (args.format !== 'text') throw invalid('paste 仅支持纯文本格式。');
          input.format = 'text';
        }
        break;
      case 'scroll':
        input.x = coordinate(args.x, 'x');
        input.y = coordinate(args.y, 'y');
        input.scrollX = coordinate(args.scrollX ?? 0, 'scrollX');
        input.scrollY = coordinate(args.scrollY ?? 0, 'scrollY');
        break;
      case 'set_value': {
        const index = elementIndex();
        if (explicitlyNotSettable(observation.accessibility, index)) {
          throw notExecuted('目标控件明确不支持 set_value；未派发输入，请改用 click + type_text 或 paste。');
        }
        input.element_index = index;
        input.value = text(args.value, 'value', true);
        break;
      }
      case 'drag':
        input.from_x = coordinate(args.from_x, 'from_x');
        input.from_y = coordinate(args.from_y, 'from_y');
        input.to_x = coordinate(args.to_x, 'to_x');
        input.to_y = coordinate(args.to_y, 'to_y');
        break;
      case 'perform_secondary_action':
        input.element_index = elementIndex();
        input.action = text(args.action, 'action');
        break;
      case 'select_text':
        break;
      case 'move':
        input.x = coordinate(args.x, 'x');
        input.y = coordinate(args.y, 'y');
        break;
      case 'activate_window':
        break;
      default:
        throw invalid('当前运行时不支持该窗口动作。');
    }
    // Every action consumes the observation before dispatch, including `activate_window`.
    await this.#input(name, call, () => this.#native(name, input, { window: known }));
    this.lastWindow = known;
    return null;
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
        ...(this.bridge.lastAction ? { action: this.bridge.lastAction } : {}),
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
      note: 'Computer-only CUA REPL 已加载（受控 sky 桥）。',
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
    const computer = rawCua?.computer;
    if (computer?.target !== 'windows' || setup?.target !== 'windows' || !Array.isArray(setup.methods)
      || typeof computer.list_apps !== 'function' || typeof computer.get_window_state !== 'function') {
      throw new Error('@oai/cua/tinyskyAlt 未安装 Windows computer runtime。');
    }
    const capabilities = capabilitiesFor(setup);
    bridge = new ControlledComputerBridge(rawCua, { host, allowedApps: config.allowedApps,
      observationTtlMs: config.observationTtlMs, now, capabilities });
    const runtime = { version: sky.version, root: sky.root, codexCliPath, cuaVersion: cua.version, cuaRoot: cua.root };
    const evaluator = new ReplEvaluator({
      hardened: true, bridge, facadeSource: facadeSource({ methods: setup.methods, capabilities }),
    });
    return new ComputerCuaRuntime({ host, bridge, evaluator, runtime });
  } catch (cause) {
    host?.dispose();
    if (cause instanceof UnifiedError) throw cause;
    throw new UnifiedError('无法加载本机 Codex Computer Use REPL 运行时。', { code: ERROR_CODES.RUNTIME_DISCOVERY_FAILED, cause });
  } finally {
    if (ownsCuaGlobal) delete globalThis.cua;
  }
}
