import { execFile, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CONFIG_LIMITS } from '../config.mjs';
import { ERROR_CODES, FAILURE_STAGES, OUTCOMES, UnifiedError, fromWireError, toWireError } from './errors.mjs';
import { sanitizeDiagnosticText, truncateTail } from './logging.mjs';

export const IPC_PROTOCOL_VERSION = 1;
export const HOST_MESSAGE_TYPES = Object.freeze({ CALL: 'call', TURN_ENDED: 'turn-ended', SHUTDOWN: 'shutdown', APPROVAL_RESULT: 'approval-result', ELICITATION_RESULT: 'elicitation-result' });
export const WORKER_MESSAGE_TYPES = Object.freeze({ RESULT: 'result', ERROR: 'error', APPROVAL: 'approval', ELICITATION: 'elicitation', TURN_ENDED_RESULT: 'turn-ended-result', FEED: 'feed' });
export const IPC_EXIT_CODES = Object.freeze({ PROTOCOL_ERROR: 76, VERSION_MISMATCH: 78 });
export const BROWSER_ACCESS_ENV_KEYS = Object.freeze([
  'BROWSER_USE_ACCESS_EXECUTOR_ID', 'BROWSER_USE_ACCESS_PIPE_PATH', 'BROWSER_USE_ACCESS_VERIFYING_IDENTITY',
]);
const ACTIONS = {
  browser: ['setup', 'js'],
  computer: ['status', 'js', 'list_windows', 'list_apps', 'get_window_state', 'launch_app', 'click', 'press_key', 'type_text',
    'paste', 'scroll', 'set_value', 'drag', 'perform_secondary_action', 'activate_window'],
};
const READ_ACTIONS = new Set(['status', 'list_windows', 'list_apps', 'get_window_state']);
const TURN_TIMEOUT = 5000;
const SHUTDOWN_TIMEOUT = 5000;
const FORCE_TIMEOUT = 1000;
const MIN_RESUMED_BUDGET = 10_000;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const nonEmpty = value => typeof value === 'string' && Boolean(value.trim());
const integerIn = (value, [min, max]) => Number.isInteger(value) && value >= min && value <= max;
const make = (code, message, options = {}) => new UnifiedError(message, { ...options, code });
const protocol = (message = '工作进程消息不符合 IPC 协议。') => make(ERROR_CODES.IPC_PROTOCOL_ERROR, message);
const enforce = (valid, message) => { if (!valid) throw protocol(message); };
const matches = (actual, expected, keys) => keys.every(key => actual[key] === expected[key]);
const callIdentity = message => ({ id: message.id, sessionId: message.sessionId, callId: message.callId });
const turnIdentity = message => ({ id: message.id, sessionId: message.sessionId, turnId: message.turnId });
const identityKeys = isTurn => ['id', 'sessionId', isTurn ? 'turnId' : 'callId'];
const envelope = (type, body = {}) => ({ v: IPC_PROTOCOL_VERSION, type, ...body });
const deferred = () => Promise.withResolvers();

function isJson(value, parents = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return true;
  if ((!isObject(value) && !Array.isArray(value)) || parents.has(value)) return false;
  parents.add(value);
  const valid = (Array.isArray(value) ? Array.from(value) : Object.values(value)).every(item => isJson(item, parents));
  parents.delete(value);
  return valid;
}

function validateEnvelope(message, surface, types) {
  enforce(isObject(message));
  if (message.v !== IPC_PROTOCOL_VERSION) throw make(ERROR_CODES.IPC_VERSION_MISMATCH, '工作进程 IPC 版本不兼容。');
  enforce(Object.hasOwn(ACTIONS, surface) && Object.values(types).includes(message.type), 'IPC 消息方向或类型无效。');
}

function validateIdentity(message, isTurn = false) {
  enforce(identityKeys(isTurn).every(key => nonEmpty(message[key])), 'IPC 消息缺少请求身份。');
}

function validateWireConfig(config, surface) {
  enforce(isObject(config) && integerIn(config.timeoutMs, CONFIG_LIMITS[surface].timeoutMs)
    && integerIn(config.approvalTimeoutMs, CONFIG_LIMITS.approvalTimeoutMs), 'IPC 超时配置无效。');
  const fields = surface === 'browser' ? ['availableBackends', 'browserDesktopDir']
    : ['allowedApps', 'observationTtlMs', 'warmHelper', 'skyDir', 'codexPath', 'codexCliPathHint', 'codexHome'];
  enforce(Object.keys(config).every(key => ['timeoutMs', 'approvalTimeoutMs', ...fields].includes(key)), 'IPC 配置包含未允许的字段。');
  if (surface === 'browser') {
    enforce(typeof config.availableBackends === 'string'
      && !config.availableBackends.split(',').some(value => value.trim().toLowerCase() === 'iab')
      && (!Object.hasOwn(config, 'browserDesktopDir') || nonEmpty(config.browserDesktopDir)), 'IPC 浏览器配置无效。');
  } else {
    const paths = ['skyDir', 'codexPath', 'codexCliPathHint', 'codexHome'];
    enforce(Array.isArray(config.allowedApps) && Array.from(config.allowedApps).every(nonEmpty)
      && integerIn(config.observationTtlMs, CONFIG_LIMITS.computer.observationTtlMs)
      && (!Object.hasOwn(config, 'warmHelper') || typeof config.warmHelper === 'boolean')
      && paths.every(key => !Object.hasOwn(config, key) || nonEmpty(config[key])), 'IPC 电脑配置无效。');
  }
}

function validateElicitationResponse(response) {
  enforce(isObject(response) && ['accept', 'decline', 'cancel'].includes(response.action), 'IPC 浏览器交互决定无效。');
  if (!Object.hasOwn(response, 'meta')) return;
  const { meta, action } = response;
  enforce(isObject(meta) && Object.entries(meta).every(([key, value]) => {
    if (key === 'approvals_reviewer') return value === 'user';
    if (key === 'persist') return value === 'session' && action === 'accept';
    return key === 'openai/client_unsupported' && value === true && action === 'cancel';
  }), 'IPC 浏览器交互元数据无效。');
}

export function validateHostMessage(message, surface) {
  validateEnvelope(message, surface, HOST_MESSAGE_TYPES);
  if (message.type === 'shutdown') return message;
  validateIdentity(message, message.type === 'turn-ended');
  if (message.type === 'call') {
    enforce(nonEmpty(message.turnId) && ACTIONS[surface].includes(message.action)
      && isObject(message.args) && isJson(message.args), 'IPC 调用参数或动作无效。');
    validateWireConfig(message.config, surface);
    if (surface === 'browser') {
      const { accessEnv } = message;
      enforce(isObject(accessEnv) && Object.keys(accessEnv).length === BROWSER_ACCESS_ENV_KEYS.length
        && BROWSER_ACCESS_ENV_KEYS.every(key => Object.hasOwn(accessEnv, key) && nonEmpty(accessEnv[key])), 'IPC 应仅携带三个 Browser Access 连接字段。');
    } else enforce(!Object.hasOwn(message, 'accessEnv'), '电脑 worker 禁止接收 Browser Access 环境。');
  } else if (message.type === 'approval-result') {
    enforce(surface === 'computer' && nonEmpty(message.approvalId) && typeof message.accepted === 'boolean');
  } else if (message.type === 'elicitation-result') {
    enforce(surface === 'browser' && nonEmpty(message.elicitationId));
    validateElicitationResponse(message.response);
  }
  return message;
}

export function validateWorkerMessage(message, surface) {
  validateEnvelope(message, surface, WORKER_MESSAGE_TYPES);
  validateIdentity(message, message.type === 'turn-ended-result');
  switch (message.type) {
    case 'result':
      enforce(Object.hasOwn(message, 'value') && isJson(message.value), 'IPC 成功结果不是合法 JSON。');
      break;
    case 'error':
      enforce(typeof message.error === 'string' && Object.values(FAILURE_STAGES).includes(message.stage)
        && Object.values(ERROR_CODES).includes(message.code) && Object.values(OUTCOMES).includes(message.outcome)
        && fromWireError(message).stage === message.stage && fromWireError(message).outcome === message.outcome
        && (!Object.hasOwn(message, 'details') || (isObject(message.details) && isJson(message.details))), 'IPC 错误终态无效。');
      break;
    case 'approval':
      enforce(surface === 'computer' && nonEmpty(message.approvalId) && isObject(message.request)
        && nonEmpty(message.request.app) && message.request.app !== 'computer-audio' && typeof message.request.displayName === 'string');
      break;
    case 'elicitation': {
      const { request } = message;
      enforce(surface === 'browser' && nonEmpty(message.elicitationId) && isObject(request)
        && (!Object.hasOwn(request, 'message') || typeof request.message === 'string')
        && (!Object.hasOwn(request, 'requestedSchema') || (isObject(request.requestedSchema) && isJson(request.requestedSchema)))
        && (!Object.hasOwn(request, 'meta') || isObject(request.meta)));
      const textKeys = ['codex_approval_kind', 'tool_name', 'origin', 'page_url', 'tool_title', 'connector_name', 'tool_description', 'persist'];
      enforce(textKeys.every(key => !Object.hasOwn(request.meta ?? {}, key) || typeof request.meta[key] === 'string'));
      break;
    }
    case 'turn-ended-result':
      enforce(isObject(message.result) && Number.isInteger(message.result.ran) && message.result.ran >= 0
        && Array.isArray(message.result.errors) && Array.from(message.result.errors).every(error => typeof error === 'string'));
      break;
    case 'feed':
      enforce(isObject(message.event));
      break;
  }
  return message;
}

export function sanitizeWorkerEnv(baseEnv = process.env) {
  const excluded = /^(?:CODEX_CLI_PATH|CODEX_HOME|BROWSER_USE_.*|NODE_REPL_TRUSTED_SERVICES|CUA_REPL_ENABLED_SURFACES|ELECTRON_RUN_AS_NODE)$/i;
  return { ...Object.fromEntries(Object.entries(baseEnv).filter(([key]) => !excluded.test(key))), ELECTRON_RUN_AS_NODE: '1' };
}

export function isUnsupportedElicitation(request) {
  const kind = request?.meta?.codex_approval_kind;
  const schema = request?.requestedSchema;
  if (kind === 'browser_auth' || kind === 'browser_email_otp') return true;
  if (!schema) return false;
  return Object.entries(schema).some(([key, value]) => {
    if (key === 'type') return value !== 'object';
    if (key === 'properties') return !isObject(value) || Object.keys(value).length > 0;
    if (key === 'required') return !Array.isArray(value) || value.length > 0;
    if (key === 'additionalProperties') return value !== false;
    return !['title', 'description', '$schema'].includes(key);
  });
}

const execFileAsync = promisify(execFile);
async function killWindowsTree(pid) {
  const system = process.env.SystemRoot || 'C:\\Windows';
  await execFileAsync(join(system, 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(pid)], { windowsHide: true, timeout: FORCE_TIMEOUT });
  return true;
}

export class WorkerChannel {
  constructor({ surface, workerPath, workerUrl, forkImpl = fork, killTreeImpl = killWindowsTree,
    baseEnv = process.env, now = () => performance.now(), timers = globalThis, onStopping, logger,
  }) {
    this.surface = surface;
    const path = workerPath ?? workerUrl ?? new URL(`../${surface}/worker.mjs`, import.meta.url);
    this.workerPath = path instanceof URL ? fileURLToPath(path) : path;
    if (!isAbsolute(this.workerPath) || !Object.hasOwn(ACTIONS, surface)) throw protocol('worker 入口须为绝对路径。');
    Object.assign(this, { forkImpl, killTreeImpl, baseEnv, now, timers, onStopping, logger });
    this.state = 'starting';
    this.child = null;
    this.pending = null;
    this.retired = new Set();
    this.seenInteractions = new Set();
    this.stderr = '';
    this.diagnostic = null;
    this.exit = null;
    this.stopTask = null;
    this.stopError = null;
    this.treeKilled = false;
    this.forceAttempted = false;
  }

  start() {
    if (this.state !== 'starting') return this;
    try {
      const child = this.forkImpl(this.workerPath, [], {
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true, execArgv: [], serialization: 'json',
        env: sanitizeWorkerEnv(this.baseEnv),
      });
      this.child = child;
      const decoder = new TextDecoder();
      const capture = chunk => {
        if (this.child === child) this.stderr = truncateTail(this.stderr + chunk, 2048);
      };
      child.stderr?.on('data', chunk => capture(decoder.decode(chunk, { stream: true })));
      child.stderr?.on('end', () => capture(decoder.decode()));
      child.on('message', message => { if (this.child === child) this.#onMessage(message); });
      child.on('exit', (code, signal) => {
        if (this.child !== child) return;
        this.exit = { code, signal };
        this.#recordDiagnostic();
        this.checkStop?.();
        if (this.state !== 'stopping') this.#fail(this.#exitError());
      });
      child.on('error', cause => {
        if (this.child !== child || this.state === 'stopping') return;
        this.#fail(make(child.pid ? ERROR_CODES.IPC_WORKER_EXITED : ERROR_CODES.IPC_SEND_FAILED, '工作进程通信失败。', { cause }));
      });
      child.on('disconnect', () => {
        if (this.child !== child) return;
        if (this.state === 'stopping' || this.state === 'stopped') return;
        // Node can emit disconnect immediately before exit, which carries protocol exit codes.
        this.disconnectTimer = this.timers.setTimeout(() => {
          if (this.child === child && this.state !== 'stopping' && this.state !== 'stopped') this.#fail(this.#exitError());
        }, 0);
      });
      this.state = 'idle';
      return this;
    } catch (cause) {
      const error = make(ERROR_CODES.IPC_SEND_FAILED, '无法启动工作进程。', { cause });
      this.#fail(error);
      throw error;
    }
  }

  call(action, args = {}, { sessionId, turnId, callId, config, accessEnv, signal, onApproval, onElicitation, onFeed, beforeSend } = {}) {
    const identity = { id: randomUUID(), sessionId, turnId, callId };
    const message = envelope('call', { ...identity, action, args, config, ...(accessEnv === undefined ? {} : { accessEnv }) });
    const outcome = this.surface === 'computer' && READ_ACTIONS.has(action) ? OUTCOMES.NOT_EXECUTED : OUTCOMES.UNKNOWN;
    return this.#dispatch(message, config?.timeoutMs, { signal, onApproval, onElicitation, onFeed, beforeSend, outcome });
  }

  endTurn(sessionId, turnId) {
    return this.#dispatch(envelope('turn-ended', { id: randomUUID(), sessionId, turnId }), TURN_TIMEOUT, {});
  }

  #dispatch(message, budget, options) {
    if (options.signal?.aborted) return Promise.reject(make(ERROR_CODES.CALL_ABORTED, '调用在派发前已取消。'));
    try {
      try { validateHostMessage(message, this.surface); }
      catch (cause) { throw make(ERROR_CODES.INVALID_ARGUMENT, cause.message, { cause }); }
      this.start();
      if (this.state !== 'idle') throw this.stopError ?? make(ERROR_CODES.WORKER_STOPPED, '工作进程已停止或仍在运行。');
      options.beforeSend?.();
      if (options.signal?.aborted) throw make(ERROR_CODES.CALL_ABORTED, '调用在派发前已取消。');
    } catch (error) {
      return this.stopTask ? this.stopTask.then(() => { throw error; }) : Promise.reject(error);
    }
    const pending = {
      ...options, ...deferred(), message, budget, controller: new AbortController(),
      interactions: new Map(), seen: new Set(), feedBusy: false,
    };
    pending.onAbort = () => this.#fail(make(ERROR_CODES.CALL_ABORTED, '工作进程调用已取消。'));
    this.pending = pending;
    this.state = 'busy';
    this.#resume(pending, budget);
    pending.signal?.addEventListener('abort', pending.onAbort, { once: true });
    this.#send(message, pending);
    return pending.promise;
  }

  #resume(pending, budget) {
    pending.deadline = this.now() + budget;
    pending.timer = this.timers.setTimeout(() => {
      if (this.pending === pending) this.#checkDeadline(pending);
    }, budget);
  }

  #checkDeadline(pending) {
    if (pending.signal?.aborted) { pending.onAbort(); return false; }
    const now = this.now();
    if (pending.deadline !== null && now >= pending.deadline) {
      this.#fail(make(ERROR_CODES.CALL_TIMEOUT, '工作进程执行超过时限。', { details: { timeoutMs: pending.budget } }));
      return false;
    }
    if ([...pending.interactions.values()].some(item => now >= item.deadline)) {
      this.#fail(make(ERROR_CODES.APPROVAL_TIMEOUT, '工作进程人工交互超过时限。', { details: { timeoutMs: pending.message.config.approvalTimeoutMs } }));
      return false;
    }
    return true;
  }

  #send(message, pending) {
    const child = this.child;
    try {
      child.send(message, error => {
        if (error && this.child === child && this.pending === pending) {
          this.#fail(make(ERROR_CODES.IPC_SEND_FAILED, '发送工作进程消息失败。', { cause: error }));
        }
      });
    } catch (cause) {
      if (this.pending === pending) this.#fail(make(ERROR_CODES.IPC_SEND_FAILED, '发送工作进程消息失败。', { cause }));
    }
  }

  #onMessage(raw) {
    if (this.state === 'stopping' || this.state === 'stopped') return;
    const pending = this.pending;
    if (this.retired.has(raw?.id)) return;
    if (raw?.type === 'feed') {
      if (!pending || pending.message.type !== 'call' || !matches(raw, pending.message, identityKeys(false))) return;
      try { validateWorkerMessage(raw, this.surface); }
      catch (error) {
        if (error.code === ERROR_CODES.IPC_VERSION_MISMATCH) this.#fail(error);
        return;
      }
      if (pending.feedBusy || !pending.onFeed) return;
      pending.feedBusy = true;
      const { sessionId, callId, turnId } = pending.message;
      void Promise.resolve().then(() => {
        if (this.pending === pending) return pending.onFeed(raw.event, { sessionId, callId, turnId });
      }).catch(() => {}).finally(() => { pending.feedBusy = false; });
      return;
    }
    try { validateWorkerMessage(raw, this.surface); } catch (error) { this.#fail(error); return; }
    if (!pending) return;
    const isTurn = pending.message.type === 'turn-ended';
    if (!matches(raw, pending.message, identityKeys(isTurn)) || isTurn !== (raw.type === 'turn-ended-result')) {
      this.#fail(protocol('IPC 应答与当前请求身份不匹配。'));
      return;
    }
    if (!this.#checkDeadline(pending)) return;
    if (raw.type === 'approval' || raw.type === 'elicitation') {
      this.#interact(pending, raw);
      return;
    }
    if (pending.interactions.size) { this.#fail(protocol('IPC 调用在人工交互完成前结算。')); return; }
    if (raw.type === 'error') {
      const error = fromWireError(raw);
      if ([ERROR_CODES.NODE_REPL_ADAPTER_FAILED, ERROR_CODES.CODEX_COMPUTER_USE_STOPPED].includes(error.code)) this.#fail(error);
      else this.#settle(pending, error);
    } else this.#settle(pending, null, raw.type === 'result' ? raw.value : raw.result);
  }

  #interact(pending, message) {
    const approval = message.type === 'approval';
    const key = approval ? 'approvalId' : 'elicitationId';
    const id = message[key];
    if (pending.seen.has(id)) return;
    if (this.seenInteractions.has(id)) { this.#fail(protocol('IPC 子请求标识不能跨调用复用。')); return; }
    this.seenInteractions.add(id);
    pending.seen.add(id);
    if (pending.interactions.size === 0) {
      pending.remaining = pending.deadline - this.now();
      pending.deadline = null;
      this.timers.clearTimeout(pending.timer);
    }
    const timeoutMs = pending.message.config.approvalTimeoutMs;
    const item = { deadline: this.now() + timeoutMs };
    pending.interactions.set(id, item);
    item.timer = this.timers.setTimeout(() => {
      if (this.pending === pending && pending.interactions.has(id)) this.#checkDeadline(pending);
    }, timeoutMs);
    const callback = approval ? pending.onApproval : pending.onElicitation;
    void Promise.resolve().then(() => {
      if (this.pending !== pending || !this.#checkDeadline(pending)) return;
      if (!approval && isUnsupportedElicitation(message.request)) {
        return { action: 'cancel', meta: { 'openai/client_unsupported': true } };
      }
      if (!callback) throw make(ERROR_CODES.APPROVAL_UNAVAILABLE, '工作进程缺少可用的人工确认入口。');
      return callback(message.request, pending.controller.signal, callIdentity(message));
    }).then(response => {
      if (this.pending !== pending || !this.#checkDeadline(pending)) return;
      const reply = envelope(`${message.type}-result`, { ...callIdentity(message), [key]: id,
        ...(approval ? { accepted: response === true } : { response }),
      });
      validateHostMessage(reply, this.surface);
      this.timers.clearTimeout(item.timer);
      pending.interactions.delete(id);
      this.#send(reply, pending);
      if (this.pending === pending && !pending.interactions.size) this.#resume(pending, Math.max(pending.remaining, MIN_RESUMED_BUDGET));
    }).catch(error => {
      if (this.pending !== pending || !this.#checkDeadline(pending)) return;
      this.#fail(error instanceof UnifiedError ? error : make(ERROR_CODES.APPROVAL_UNAVAILABLE, '工作进程人工交互失败。', { cause: error }));
    });
  }

  #takePending(pending) {
    this.pending = null;
    this.retired.add(pending.message.id);
    this.timers.clearTimeout(pending.timer);
    for (const item of pending.interactions.values()) this.timers.clearTimeout(item.timer);
    pending.interactions.clear();
    pending.signal?.removeEventListener('abort', pending.onAbort);
    pending.controller.abort();
  }

  #settle(pending, error, value) {
    this.#takePending(pending);
    this.state = 'idle';
    if (error) pending.reject(error);
    else pending.resolve(value);
  }

  #exitError() {
    const code = this.exit?.code === IPC_EXIT_CODES.VERSION_MISMATCH ? ERROR_CODES.IPC_VERSION_MISMATCH
      : this.exit?.code === IPC_EXIT_CODES.PROTOCOL_ERROR ? ERROR_CODES.IPC_PROTOCOL_ERROR : ERROR_CODES.IPC_WORKER_EXITED;
    return make(code, '工作进程已退出或断开连接。', {
      details: this.exit ? { exitCode: this.exit.code, signal: this.exit.signal } : undefined,
    });
  }

  #recordDiagnostic() {
    this.diagnostic = {
      exitCode: this.exit?.code ?? null,
      signal: this.exit?.signal ?? null,
      stderr: truncateTail(sanitizeDiagnosticText(this.stderr), 2048).trim(),
    };
    if (this.exit?.code !== 0) {
      try { this.logger?.warn?.(`工作进程诊断 ${JSON.stringify(this.diagnostic)}`); } catch {}
    }
  }

  #fail(error) { void this.stop(error).catch(() => {}); }

  stop(reason = make(ERROR_CODES.WORKER_STOPPED, '工作进程已停止。')) {
    if (this.state === 'stopped') return Promise.resolve();
    if (this.stopTask) return this.stopTask;
    const retry = this.state === 'stopping';
    const pending = this.pending;
    this.state = 'stopping';
    this.timers.clearTimeout(this.disconnectTimer);
    const completion = deferred();
    this.stopTask = completion.promise;
    if (pending) this.#takePending(pending);
    let brokerStop;
    try { brokerStop = this.onStopping?.(reason, { retry }); } catch (error) { brokerStop = Promise.reject(error); }
    void this.#finishStop(brokerStop, retry).then(() => {
      this.stopTask = null;
      this.stopError = null;
      this.state = 'stopped';
      this.stderr = '';
      if (this.exit?.code === 0 && !this.treeKilled) this.diagnostic = null;
      if (pending) {
        const error = reason?.code === ERROR_CODES.IPC_WORKER_EXITED ? this.#exitError() : reason;
        pending.reject(make(error?.code ?? ERROR_CODES.WORKER_STOPPED, error?.message ?? String(error), {
          cause: error, details: error?.details,
          outcome: error?.code === ERROR_CODES.CODEX_COMPUTER_USE_STOPPED ? error.outcome : pending.outcome ?? OUTCOMES.NOT_EXECUTED,
        }));
      }
      completion.resolve();
    }, () => {
      this.#recordDiagnostic();
      this.stopTask = null;
      this.stopError = make(ERROR_CODES.IPC_STOP_FAILED, '无法证实工作进程及其资源已释放。', {
        details: { native_cleanup_unproven: true, triggerCode: reason?.code, exitCode: this.exit?.code },
        outcome: pending?.outcome ?? OUTCOMES.NOT_EXECUTED,
      });
      pending?.reject(this.stopError);
      completion.reject(this.stopError);
    });
    return this.stopTask;
  }

  #finishStop(brokerStop, retry) {
    const child = this.child;
    return new Promise((resolve, reject) => {
      let timer;
      let forcing = false;
      let settled = false;
      let brokerClosed = !brokerStop;
      let brokerFailed = false;
      const done = callback => {
        if (settled) return;
        settled = true;
        this.timers.clearTimeout(timer);
        this.checkStop = null;
        this.forceStop = null;
        callback();
      };
      const released = () => {
        if (!child?.pid) return true;
        if (!this.exit) return false;
        if (this.forceAttempted) return this.treeKilled;
        if (this.surface === 'browser') return true;
        // These exits are reserved for workers that completed local shutdown.
        return [0, IPC_EXIT_CODES.PROTOCOL_ERROR, IPC_EXIT_CODES.VERSION_MISMATCH].includes(this.exit.code);
      };
      const check = () => {
        if (released() && (brokerClosed || brokerFailed)) done(brokerFailed ? reject : resolve);
      };
      const force = () => {
        if (settled || forcing) return;
        if (released()) { check(); return; }
        forcing = true;
        this.timers.clearTimeout(timer);
        timer = this.timers.setTimeout(() => done(reject), FORCE_TIMEOUT);
        if (this.treeKilled || (this.exit && this.killTreeImpl === killWindowsTree)) return;
        Promise.resolve().then(() => {
          check();
          if (settled || (this.exit && this.killTreeImpl === killWindowsTree)) return false;
          this.forceAttempted = true;
          return this.killTreeImpl(child.pid);
        }).then(result => {
          if (result === true) this.treeKilled = true;
          this.checkStop?.();
        }).catch(() => {});
      };
      this.checkStop = check;
      this.forceStop = force;
      Promise.resolve(brokerStop).then(() => { brokerClosed = true; check(); }, () => { brokerFailed = true; check(); });
      check();
      if (settled) return;
      timer = this.timers.setTimeout(() => {
        if (released()) done(reject);
        else force();
      }, SHUTDOWN_TIMEOUT);
      if (released()) return;
      if (!child.connected || retry || this.exit) { force(); return; }
      try { child.send(envelope('shutdown'), error => { if (error) force(); }); }
      catch { force(); }
    });
  }
}

export function createWorkerProtocol(surface, {
  onCall, onTurnEnded = () => ({ ran: 0, errors: [] }), onShutdown = () => {}, transport = process,
  timers = globalThis, exit = code => transport.exit(code),
}) {
  const seen = new Set();
  let active = null;
  let stopping = null;
  const tasks = new Map();
  let feedPending = false;
  let backpressured = false;

  function shutdown(code = 0) {
    if (stopping) return stopping;
    const completion = deferred();
    stopping = completion.promise;
    const current = active;
    current?.controller.abort();
    for (const task of tasks.values()) task.resolve(task.fallback);
    tasks.clear();
    let exited = false;
    const finish = finalCode => {
      if (exited) return;
      exited = true;
      timers.clearTimeout(timer);
      transport.off('message', receive);
      transport.off('disconnect', disconnected);
      completion.resolve(finalCode);
      exit(finalCode);
    };
    const timer = timers.setTimeout(() => finish(1), 4500);
    Promise.resolve().then(onShutdown).then(() => current?.done).then(() => finish(code), () => finish(1));
    return stopping;
  }

  function send(message, { feed = false, terminal = false } = {}) {
    validateWorkerMessage(message, surface);
    let callbackRan = false;
    try {
      const accepted = transport.send(message, error => {
        callbackRan = true;
        if (feed) feedPending = false;
        if (!error) backpressured = false;
        else if (!feed) void shutdown(1);
      });
      if (accepted === false && !callbackRan) backpressured = true;
    } catch {
      if (feed) feedPending = false;
      else if (!terminal || !stopping) void shutdown(1);
    }
  }

  function interact(current, type, request) {
    const approval = type === 'approval';
    const fallback = approval ? false : { action: 'cancel' };
    if (stopping || active !== current || current.message.type !== 'call') return Promise.resolve(fallback);
    const id = randomUUID();
    const task = { ...deferred(), type, fallback };
    tasks.set(id, task);
    try { send(envelope(type, { ...callIdentity(current.message), [approval ? 'approvalId' : 'elicitationId']: id, request })); }
    catch (error) { tasks.delete(id); task.reject(error); }
    return task.promise;
  }

  function feed(current, event) {
    if (active !== current || stopping || backpressured || feedPending) return false;
    if (current.message.type !== 'call' || !isObject(event)) return false;
    feedPending = true;
    send(envelope('feed', { ...callIdentity(current.message), event }), { feed: true });
    return true;
  }

  function receive(raw) {
    if (stopping) return;
    try {
      if (['approval-result', 'elicitation-result'].includes(raw?.type) && seen.has(raw.id) && raw.id !== active?.message.id) return;
      const message = validateHostMessage(raw, surface);
      if (message.type === 'shutdown') { void shutdown(); return; }
      if (message.type === 'approval-result' || message.type === 'elicitation-result') {
        if (!active || message.id !== active.message.id) return;
        enforce(active.message.type === 'call' && matches(message, active.message, identityKeys(false)), 'IPC 交互回复身份不匹配。');
        const approval = message.type === 'approval-result';
        const id = approval ? message.approvalId : message.elicitationId;
        const task = tasks.get(id);
        if (!task) return;
        enforce(`${task.type}-result` === message.type);
        tasks.delete(id);
        task.resolve(approval ? message.accepted : message.response);
        return;
      }
      enforce(!seen.has(message.id) && !active, 'IPC 请求重复或工作进程正忙。');
      seen.add(message.id);
      const current = { message, controller: new AbortController() };
      active = current;
      const turn = message.type === 'turn-ended';
      current.done = Promise.resolve().then(() => {
        if (stopping) return;
        if (turn) return onTurnEnded(message, current.controller.signal);
        return onCall(message, {
          signal: current.controller.signal,
          approveApp: request => interact(current, 'approval', request),
          elicit: request => interact(current, 'elicitation', request),
          feed: event => feed(current, event),
        });
      }).then(result => {
        if (stopping) return;
        if (tasks.size) throw protocol('调用结束时仍有未完成的交互。');
        const reply = turn ? envelope('turn-ended-result', { ...turnIdentity(message), result })
          : envelope('result', { ...callIdentity(message), value: result });
        send(reply, { terminal: true });
      }).catch(error => {
        if (stopping) return;
        if (turn || tasks.size) { void shutdown(error?.code === ERROR_CODES.IPC_PROTOCOL_ERROR ? IPC_EXIT_CODES.PROTOCOL_ERROR : 1); return; }
        send(envelope('error', { ...callIdentity(message), ...toWireError(error) }), { terminal: true });
      }).finally(() => { if (active === current) active = null; });
    } catch (error) {
      void shutdown(error.code === ERROR_CODES.IPC_VERSION_MISMATCH ? IPC_EXIT_CODES.VERSION_MISMATCH : IPC_EXIT_CODES.PROTOCOL_ERROR);
    }
  }

  const disconnected = () => { void shutdown(); };
  transport.on('message', receive);
  transport.on('disconnect', disconnected);
  return { shutdown };
}
