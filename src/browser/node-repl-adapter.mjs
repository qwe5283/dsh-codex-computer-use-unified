import net from 'node:net';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { BrowserConfigStore } from './config-store.mjs';
import { sanitizeCodexId } from '../shared/ids.mjs';
import { BrowserUseError, FAILURE_STAGES } from '../shared/errors.mjs';
import {
  DEFAULT_MAX_IMAGE_BYTES,
  DEFAULT_MAX_IMAGES_PER_CALL,
  normalizeImageInput,
} from '../shared/images.mjs';
import { BROWSER_ACCESS_ENV_KEYS, isUnsupportedElicitation } from '../shared/ipc.mjs';

export const DEFAULT_CODEX_APP_VERSION = '26.1120.50957';

const MAX_OUTPUT_ITEMS = 200;
const MAX_NOTIFICATION_ITEMS = 64;
/**
 * Per-call output ceiling. Raised from `120_000` to `160_000` so the native `control-chrome` flow
 * (`nodeRepl.write(await browser.documentation())` right after the first connection) returns the
 * full documentation without truncation. Kept in sync with `MAX_DOCUMENTATION_CHARS` in
 * `src/browser/worker.mjs`.
 */
export const MAX_OUTPUT_CHAR_BUDGET = 160_000;
const MAX_DISPOSE_HOOK_TIMEOUT_MS = 1500;
const RUNNING_HOOK_GRACE_MS = 200;
const ELICITATION_META_KEYS = [
  'codex_approval_kind', 'tool_name', 'origin', 'page_url', 'tool_title', 'connector_name', 'tool_description', 'persist',
];

function formatWriteValue(value) {
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function truncateText(text, maxChars = 40_000) {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`;
}

const MAX_RESPONSE_META_STRING = 8_192;
const MAX_RESPONSE_META_DEPTH = 8;
const BASE64_DATA_URL_RE = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/i;

export function sanitizeResponseMeta(value, depth = 0, ancestors = new Set()) {
  if (value === null || typeof value === 'boolean') {
    return value;
  }
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'bigint') {
    return `${value}n`;
  }
  if (typeof value === 'string') {
    if (value.length > 256) {
      const match = BASE64_DATA_URL_RE.exec(value);
      if (match) {
        const mime = match[1];
        const compactLen = match[2].replace(/\s+/g, '').length;
        const approxBytes = Math.floor((compactLen * 3) / 4);
        return `[omitted data:${mime};base64, ~${approxBytes} bytes]`;
      }
    }
    if (value.length > MAX_RESPONSE_META_STRING) {
      return `${value.slice(0, MAX_RESPONSE_META_STRING)}... [truncated ${value.length - MAX_RESPONSE_META_STRING} chars]`;
    }
    return value;
  }
  if (ArrayBuffer.isView(value)) {
    return `[Binary ${value.byteLength} bytes]`;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (value instanceof URL) {
    return sanitizeResponseMeta(value.href, depth, ancestors);
  }
  if (typeof value !== 'object') {
    return String(value);
  }
  if (depth >= MAX_RESPONSE_META_DEPTH) {
    return '[MaxDepth]';
  }
  if (ancestors.has(value)) {
    return '[Circular]';
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return Array.from(value, item => {
        const sanitized = sanitizeResponseMeta(item, depth + 1, ancestors);
        return sanitized === undefined ? null : sanitized;
      });
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      const sanitized = sanitizeResponseMeta(v, depth + 1, ancestors);
      if (sanitized !== undefined) out[k] = sanitized;
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

function runWithTimeout(fn, timeoutMs) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.resolve().then(fn);
  }
  let timer;
  return Promise.race([
    Promise.resolve().then(fn),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Hook timed out after ${timeoutMs}ms`)), timeoutMs);
    }),
  ]).finally(() => {
    clearTimeout(timer);
  });
}

function observe(notify) {
  try {
    const result = notify();
    return typeof result === 'function' ? result : result?.catch?.(() => {});
  } catch { /* UI observation must not affect native behavior */ }
}

function connectPipe(pipePath, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipePath);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error(`Timed out connecting to native pipe: ${pipePath}`));
    }, timeoutMs);

    const onConnect = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('error', onError);
      resolve(socket);
    };
    const onError = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('connect', onConnect);
      reject(error);
    };
    socket.once('connect', onConnect);
    socket.once('error', onError);
  });
}

/**
 * DSH NodeRepl Host Adapter implementing the privileged `globalThis.nodeRepl`
 * contract expected by `@oai/browser-desktop`'s `browser-client.mjs` and
 * `browser-service-core.mjs`, without MCP or `node_repl.exe`.
 */
export class NodeReplAdapter {
  constructor({
    browserService,
    accessEnv,
    availableBackends = 'chrome',
    codexAppVersion = DEFAULT_CODEX_APP_VERSION,
    accessibilityWasmPath = null,
    configStore = new BrowserConfigStore(),
    cwd = process.cwd(),
    tmpDir = join(tmpdir(), `dsh-browser-use-${process.pid}-${randomBytes(4).toString('hex')}`),
    onElicitation = null,
    onUnsupportedElicitation = null,
    onRpc = null,
    onImageRecorded = null,
    assertCallActive = () => {},
  } = {}) {
    if (!browserService || typeof browserService.handleRpc !== 'function') {
      throw new BrowserUseError('NodeReplAdapter 需要提供带 handleRpc 的 browserService。', {
        stage: FAILURE_STAGES.NODE_REPL_ADAPTER,
      });
    }
    if (!BROWSER_ACCESS_ENV_KEYS.every(key => typeof accessEnv?.[key] === 'string' && accessEnv[key].trim())) {
      throw new BrowserUseError('NodeReplAdapter 缺少 Browser Access 环境变量（executorId / pipePath / verifyingIdentity）。', {
        stage: FAILURE_STAGES.BROWSER_ACCESS_AUTH,
      });
    }

    // Stage 1 explicitly excludes Codex IAB.
    const filteredBackends = String(availableBackends ?? '')
      .split(',')
      .map(s => s.trim())
      .filter(s => s && s.toLowerCase() !== 'iab')
      .join(',');

    this.browserService = browserService;
    this.configStore = configStore;
    this.cwd = cwd;
    this.tmpDir = tmpDir;
    this.onElicitation = onElicitation;
    this.onUnsupportedElicitation = onUnsupportedElicitation;
    this.onRpc = onRpc;
    this.onImageRecorded = onImageRecorded;
    this.assertCallActive = assertCallActive;

    this.env = Object.freeze({
      NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ browser: '@oai/browser-desktop/service' }),
      BROWSER_USE_AVAILABLE_BACKENDS: filteredBackends,
      BROWSER_USE_DISABLE_AMBIENT_NETWORK: '1',
      BROWSER_USE_TINYSKY_ENABLED: '1',
      BROWSER_USE_CODEX_APP_BUILD_FLAVOR: 'prod',
      BROWSER_USE_CODEX_APP_VERSION: String(codexAppVersion),
      CUA_REPL_ENABLED_SURFACES: 'browser',
      ...(accessibilityWasmPath ? { BROWSER_USE_ACCESSIBILITY_CORE_WASM_PATH: accessibilityWasmPath } : {}),
      ...Object.fromEntries(BROWSER_ACCESS_ENV_KEYS.map(key => [key, accessEnv[key]])),
    });

    this.currentTurn = {
      rawSessionId: null,
      rawTurnId: null,
      sessionId: null,
      turnId: null,
      callId: null,
    };

    this.turnEndedHandlers = new Set();
    this.turnRuns = new Map();
    this.afterSubmittedCodeHooks = new Set();
    this.openSockets = new Set();
    this.activeCollector = null;
    this.installed = false;
    this.disposed = false;
    this.nodeReplObject = null;
  }

  get requestMeta() {
    if (!this.currentTurn.sessionId || !this.currentTurn.turnId) {
      return {};
    }
    return {
      'x-codex-turn-metadata': JSON.stringify({
        session_id: this.currentTurn.sessionId,
        turn_id: this.currentTurn.turnId,
      }),
      ...(this.currentTurn.callId ? { callId: this.currentTurn.callId } : {}),
    };
  }

  setTurnMeta({ sessionId, turnId, callId = null } = {}) {
    const safeSession = sessionId ? sanitizeCodexId(sessionId, 'dshs') : null;
    const safeTurn = turnId ? sanitizeCodexId(turnId, 'dsht') : null;
    this.currentTurn = {
      rawSessionId: sessionId ?? null,
      rawTurnId: turnId ?? null,
      sessionId: safeSession,
      turnId: safeTurn,
      callId,
    };
    return { sessionId: safeSession, turnId: safeTurn };
  }

  beginExecution() {
    const collector = {
      outputs: [],
      outputChars: 0,
      outputsTruncated: false,
      notifications: [],
      screenshots: [],
      screenshotsDropped: 0,
      responseMeta: {},
      autoEmittedValues: new Set(),
    };
    this.activeCollector = collector;
    return collector;
  }

  markAutoEmitted(value) {
    if (this.activeCollector && value !== undefined) {
      this.activeCollector.autoEmittedValues.add(value);
    }
  }

  wasAutoEmitted(value) {
    return Boolean(this.activeCollector?.autoEmittedValues.has(value));
  }

  endExecution() {
    const collector = this.activeCollector;
    this.activeCollector = null;
    return collector || {
      outputs: [],
      outputChars: 0,
      outputsTruncated: false,
      notifications: [],
      screenshots: [],
      screenshotsDropped: 0,
      responseMeta: {},
    };
  }

  recordOutput(text) {
    const collector = this.activeCollector;
    if (!collector) return;
    if (collector.outputs.length >= MAX_OUTPUT_ITEMS || collector.outputChars >= MAX_OUTPUT_CHAR_BUDGET) {
      collector.outputsTruncated = true;
      return;
    }
    // A single write may use the whole per-call budget (native documentation dumps are one write).
    const normalized = truncateText(String(text), MAX_OUTPUT_CHAR_BUDGET);
    const remaining = MAX_OUTPUT_CHAR_BUDGET - collector.outputChars;
    if (normalized.length > remaining) {
      const clipped = `${normalized.slice(0, Math.max(0, remaining))}... [truncated]`;
      collector.outputs.push(clipped);
      collector.outputChars += clipped.length;
      collector.outputsTruncated = true;
      return;
    }
    collector.outputs.push(normalized);
    collector.outputChars += normalized.length;
  }

  recordNotification(item) {
    const collector = this.activeCollector;
    if (!collector) return;
    if (collector.notifications.length >= MAX_NOTIFICATION_ITEMS) return;
    if (typeof item === 'string') {
      try {
        const sanitized = sanitizeResponseMeta(JSON.parse(item));
        if (sanitized !== undefined) collector.notifications.push(sanitized);
        return;
      } catch {
        collector.notifications.push(truncateText(item, 16_000));
        return;
      }
    }
    const sanitized = sanitizeResponseMeta(item);
    if (sanitized !== undefined) collector.notifications.push(sanitized);
  }

  recordImage(input) {
    const collector = this.activeCollector;
    const normalized = normalizeImageInput(input, { maxImageBytes: DEFAULT_MAX_IMAGE_BYTES });
    observe(() => this.onImageRecorded?.(normalized));
    if (!collector) {
      return { mediaType: normalized.mediaType, bytes: normalized.bytes, recorded: false };
    }
    if (collector.screenshots.length >= DEFAULT_MAX_IMAGES_PER_CALL) {
      collector.screenshotsDropped += 1;
      return { mediaType: normalized.mediaType, bytes: normalized.bytes, recorded: false, dropped: true };
    }
    const id = `shot-${collector.screenshots.length + 1}`;
    collector.screenshots.push({
      id,
      mediaType: normalized.mediaType,
      ext: normalized.ext,
      bytes: normalized.bytes,
      base64: normalized.buffer.toString('base64'),
    });
    return { id, mediaType: normalized.mediaType, bytes: normalized.bytes, recorded: true };
  }

  recordResponseMeta(meta) {
    const collector = this.activeCollector;
    if (!collector || !meta || typeof meta !== 'object' || Array.isArray(meta)) return;
    const sanitized = sanitizeResponseMeta(meta);
    if (!sanitized || typeof sanitized !== 'object' || Array.isArray(sanitized)) return;
    for (const [k, v] of Object.entries(sanitized)) {
      if (v !== undefined) collector.responseMeta[k] = v;
    }
  }

  rawBrowserRpc(request) {
    this.assertCallActive();
    return this.browserService.handleRpc(request);
  }

  async install() {
    if (this.disposed) {
      throw new BrowserUseError('NodeReplAdapter 已释放，无法重新安装。', {
        stage: FAILURE_STAGES.NODE_REPL_ADAPTER,
      });
    }
    if (this.installed) return this.nodeReplObject;
    if (globalThis.nodeRepl !== undefined) {
      throw new BrowserUseError('拒绝覆盖当前进程已存在的 globalThis.nodeRepl 环境。', {
        stage: FAILURE_STAGES.NODE_REPL_ADAPTER,
      });
    }
    await mkdir(this.tmpDir, { recursive: true });

    const self = this;
    const nodeRepl = {
      env: this.env,
      cwd: this.cwd,
      tmpDir: this.tmpDir,
      config: this.configStore.toNodeReplConfig(),
      get requestMeta() {
        return self.requestMeta;
      },
      async rpc(service, request) {
        if (service !== 'browser') {
          self.assertCallActive();
          throw new BrowserUseError(`不支持的 NodeRepl 受信任服务：${String(service)}`, {
            stage: FAILURE_STAGES.NODE_REPL_ADAPTER,
          });
        }
        const after = observe(() => self.onRpc?.(request));
        let result, error;
        let failed = false;
        try {
          result = await self.rawBrowserRpc(request);
          return result;
        } catch (cause) {
          failed = true;
          error = cause;
          throw cause;
        } finally {
          if (typeof after === 'function') await observe(() => after({ result, error, failed }));
        }
      },
      nativePipe: {
        async createConnection(pipePath) {
          self.assertCallActive();
          if (self.disposed) {
            throw new BrowserUseError('Browser runtime adapter is disposed', {
              stage: FAILURE_STAGES.NODE_REPL_ADAPTER,
            });
          }
          const socket = await connectPipe(pipePath);
          if (self.disposed) {
            socket.destroy();
            throw new BrowserUseError('Browser runtime adapter is disposed', { stage: FAILURE_STAGES.NODE_REPL_ADAPTER });
          }
          self.openSockets.add(socket);
          socket.once('close', () => {
            self.openSockets.delete(socket);
          });
          return socket;
        },
      },
      async createElicitation(request) {
        if (isUnsupportedElicitation(request)) {
          if (!self.disposed) observe(() => self.onUnsupportedElicitation?.(request?.meta?.codex_approval_kind));
          return { action: 'cancel', meta: { 'openai/client_unsupported': true } };
        }
        if (self.disposed || typeof self.onElicitation !== 'function') {
          return { action: 'cancel', meta: { 'openai/client_unsupported': true } };
        }
        const meta = {};
        for (const key of ELICITATION_META_KEYS) {
          if (typeof request?.meta?.[key] === 'string') meta[key] = request.meta[key];
        }
        // Native can advertise more than one persistence scope. DSH only persists in session.
        const scopes = request?.meta?.persist;
        if (Array.isArray(scopes) && scopes.some(scope => scope === 'session' || scope === 'always')) meta.persist = 'session';
        const response = await self.onElicitation({
          ...(typeof request?.message === 'string' ? { message: request.message } : {}),
          meta,
        });
        return response ?? { action: 'cancel' };
      },
      addTurnEndedHandler(handler) {
        const entry = typeof handler === 'function' ? { run: handler, timeoutMs: 4000 } : handler;
        if (!entry || typeof entry.run !== 'function') {
          throw new TypeError('addTurnEndedHandler requires a handler with run()');
        }
        self.turnEndedHandlers.add(entry);
        return () => {
          self.turnEndedHandlers.delete(entry);
        };
      },
      addAfterSubmittedCodeHook(hook) {
        const entry = typeof hook === 'function' ? { run: hook, timeoutMs: 5000 } : hook;
        if (!entry || typeof entry.run !== 'function') {
          throw new TypeError('addAfterSubmittedCodeHook requires a hook with run()');
        }
        self.afterSubmittedCodeHooks.add(entry);
        return () => {
          self.afterSubmittedCodeHooks.delete(entry);
        };
      },
      setResponseMeta(meta) {
        self.recordResponseMeta(meta);
      },
      emitContentItem(item) {
        self.recordNotification(item);
      },
      async emitImage(image) {
        self.recordImage(image);
      },
      write(value) {
        self.recordOutput(formatWriteValue(value));
      },
      async fetch() {
        throw new BrowserUseError('已禁用环境隐式网络请求（BROWSER_USE_DISABLE_AMBIENT_NETWORK=1）。', {
          stage: FAILURE_STAGES.NODE_REPL_ADAPTER,
        });
      },
      telemetry: {
        startSpan() {
          return { end() {} };
        },
        recordMetric() {},
      },
    };

    globalThis.nodeRepl = nodeRepl;
    this.nodeReplObject = nodeRepl;
    this.installed = true;
    return nodeRepl;
  }

  /**
   * Frozen convenience facade exposed to user JS running in `codex_browser_js`.
   * Guards against accidental access to privileged host fields (not a V8 security
   * boundary, since injected host objects share prototype chains with the host realm).
   */
  createSandboxNodeRepl() {
    return Object.freeze({
      write: value => {
        this.recordOutput(formatWriteValue(value));
      },
      emitImage: async image => {
        this.recordImage(image);
      },
      emitContentItem: item => {
        this.recordNotification(item);
      },
    });
  }

  async runAfterSubmittedCodeHooks() {
    const errors = [];
    for (const hook of [...this.afterSubmittedCodeHooks]) {
      try {
        await runWithTimeout(() => hook.run(), hook.timeoutMs ?? 5000);
      } catch (error) {
        errors.push(error?.message ?? String(error));
      }
    }
    return { ran: this.afterSubmittedCodeHooks.size, errors };
  }

  async runTurnEnded({ sessionId = this.currentTurn.rawSessionId, turnId = this.currentTurn.rawTurnId } = {}) {
    if (!sessionId || !turnId || sessionId !== this.currentTurn.rawSessionId || turnId !== this.currentTurn.rawTurnId) {
      return { ran: 0, errors: [] };
    }
    const turnKey = JSON.stringify([sessionId, turnId]);
    const previousRun = this.turnRuns.get(turnKey);
    if (previousRun) {
      await previousRun.promise;
      return { ran: 0, errors: [] };
    }
    const run = { pending: true };
    run.promise = Promise.resolve().then(async () => {
      const errors = [];
      const handlers = [...this.turnEndedHandlers];
      for (const handler of handlers) {
        const timeoutMs = handler.timeoutMs ?? 4000;
        let timedOut = false;
        const timer = Number.isFinite(timeoutMs) && timeoutMs > 0
          ? setTimeout(() => { timedOut = true; }, timeoutMs) : undefined;
        try {
          // A local timeout is diagnostic only: the Host revokes grants after the IPC reply.
          await handler.run({ session_id: sanitizeCodexId(sessionId, 'dshs'), turn_id: sanitizeCodexId(turnId, 'dsht') });
          if (timedOut) errors.push(`Hook timed out after ${timeoutMs}ms`);
        } catch (error) {
          errors.push(error?.message ?? String(error));
        } finally {
          clearTimeout(timer);
        }
      }
      return { ran: handlers.length, errors };
    }).finally(() => { run.pending = false; });
    this.turnRuns.set(turnKey, run);
    return await run.promise;
  }

  closeAllSockets() {
    for (const socket of this.openSockets) {
      try {
        socket.destroy();
      } catch {}
    }
    this.openSockets.clear();
  }

  async dispose({ hookTimeoutMs } = {}) {
    if (this.disposed) return;
    this.disposed = true;
    let timer;
    try {
      const { rawSessionId, rawTurnId } = this.currentTurn;
      const currentRun = this.turnRuns.get(JSON.stringify([rawSessionId, rawTurnId]));
      // Leave time for resource cleanup before the worker's 4500 ms exit deadline.
      const maxWaitMs = currentRun?.pending ? RUNNING_HOOK_GRACE_MS : MAX_DISPOSE_HOOK_TIMEOUT_MS;
      const waitMs = Number.isFinite(hookTimeoutMs) ? Math.max(1, Math.min(hookTimeoutMs, maxWaitMs)) : maxWaitMs;
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('关闭浏览器运行时时，轮结束钩子超时未完成。')), waitMs);
        timer.unref?.();
      });
      const { errors } = await Promise.race([this.runTurnEnded(), deadline]);
      if (errors.length) throw new Error('关闭浏览器运行时时，轮结束钩子清理失败。');
    } finally {
      clearTimeout(timer);
      this.closeAllSockets();
      this.turnEndedHandlers.clear();
      this.afterSubmittedCodeHooks.clear();
      if (this.installed && globalThis.nodeRepl === this.nodeReplObject) {
        delete globalThis.nodeRepl;
      }
      this.installed = false;
      this.nodeReplObject = null;
      await rm(this.tmpDir, { recursive: true, force: true });
    }
  }
}
