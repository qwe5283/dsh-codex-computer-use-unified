import { normalizeRequestMeta } from './ids.mjs';
import { isUnsupportedElicitation } from './ipc.mjs';
import { canonicalAppKey } from './permission-store.mjs';
import { assertNotSensitiveApp } from './security-policy.mjs';
import { ERROR_CODES, UnifiedError } from './errors.mjs';
import {
  DEFAULT_MAX_IMAGE_BYTES,
  DEFAULT_MAX_IMAGES_PER_CALL,
  getImageDimensions,
  normalizeImageInput,
} from './images.mjs';

export const COMPUTER_REPL_ENV = Object.freeze({
  CUA_REPL_ENABLED_SURFACES: 'computer',
  NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ sky: '@oai/sky/service' }),
});

const MAX_OUTPUT_ITEMS = 200;
const MAX_OUTPUT_CHARS = 120_000;

function outputText(value) {
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); } catch { return String(value); }
}

function elicitationApp(request) {
  const meta = request?.meta;
  const app = meta?.tool_params?.app;
  if (meta?.connector_id !== 'computer-use' || !canonicalAppKey(app) || isUnsupportedElicitation(request)) {
    throw new UnifiedError('此版本只支持 Computer Use 的应用授权，不能处理该授权请求。', { code: ERROR_CODES.USER_DENIED });
  }
  const display = Array.isArray(meta.tool_params_display)
    && meta.tool_params_display.find(item => item?.name === 'app')?.value;
  return { app, displayName: typeof display === 'string' && display.trim() ? display : app };
}

/** Minimal computer-only host contract consumed by @oai/cua/tinyskyAlt and @oai/sky/service. */
export class NodeReplHost {
  constructor({ skyService, onAppApproval = null, assertCallActive = () => {}, onNativeImage = null } = {}) {
    if (typeof skyService?.handleRpc !== 'function') {
      throw new UnifiedError('NodeReplHost 需要提供 @oai/sky/service.handleRpc。', { code: ERROR_CODES.NODE_REPL_ADAPTER_FAILED });
    }
    this.skyService = skyService;
    this.onAppApproval = onAppApproval;
    this.assertCallActive = assertCallActive;
    this.onNativeImage = onNativeImage;
    this.env = Object.freeze({
      CUA_REPL_ENABLED_SURFACES: 'computer',
      NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ sky: '@oai/sky/service' }),
    });
    this.currentTurn = { sessionId: null, turnId: null, callId: null, normalized: {} };
    this.turnEndedHandlers = new Set();
    this.turnRuns = new Map();
    this.activeCollector = null;
    this.nodeReplObject = null;
    this.disposed = false;
    this.suspendedDepth = 0;
    this.maxSuspendedDepth = 0;
    this.nativeCallVerified = false;
  }

  get requestMeta() {
    return {
      'x-codex-turn-metadata': JSON.stringify(this.currentTurn.normalized),
      ...(this.currentTurn.callId ? { callId: this.currentTurn.callId } : {}),
    };
  }

  setTurnMeta({ sessionId, turnId, callId = null } = {}) {
    this.currentTurn = {
      sessionId: sessionId ?? null,
      turnId: turnId ?? null,
      callId,
      normalized: sessionId && turnId ? normalizeRequestMeta(sessionId, turnId) : {},
    };
    return this.currentTurn.normalized;
  }

  beginExecution() {
    this.activeCollector = { outputs: [], outputChars: 0, screenshots: [], outputsTruncated: false, screenshotsDropped: 0 };
    return this.activeCollector;
  }

  endExecution() {
    const collector = this.activeCollector ?? { outputs: [], screenshots: [] };
    this.activeCollector = null;
    return collector;
  }

  recordOutput(value, itemId) {
    const collector = this.activeCollector;
    if (!collector) return;
    if (collector.outputs.length >= MAX_OUTPUT_ITEMS || collector.outputChars >= MAX_OUTPUT_CHARS) {
      collector.outputsTruncated = true;
      return;
    }
    const text = outputText(value) ?? 'undefined';
    const remaining = MAX_OUTPUT_CHARS - collector.outputChars;
    const clipped = text.length > remaining ? `${text.slice(0, remaining)}... [truncated]` : text;
    collector.outputs.push(clipped);
    if (itemId === 'cua.state') collector.lastNativeText = text;
    collector.outputChars += clipped.length;
  }

  async recordImage(input, metadata = {}) {
    const normalized = normalizeImageInput(input, { maxImageBytes: DEFAULT_MAX_IMAGE_BYTES });
    const collector = this.activeCollector;
    if (!collector) return { recorded: false, mediaType: normalized.mediaType, bytes: normalized.bytes };
    if (collector.screenshots.length >= DEFAULT_MAX_IMAGES_PER_CALL) {
      collector.screenshotsDropped++;
      return { recorded: false, dropped: true, mediaType: normalized.mediaType, bytes: normalized.bytes };
    }
    const dimensions = getImageDimensions(normalized.buffer);
    const image = {
      id: typeof metadata.id === 'string' ? metadata.id : `shot-${collector.screenshots.length + 1}`,
      base64: normalized.buffer.toString('base64'),
      mediaType: normalized.mediaType,
      ...(dimensions ?? {}),
      ...(Number.isFinite(metadata.width) && metadata.width > 0 ? { width: metadata.width } : {}),
      ...(Number.isFinite(metadata.height) && metadata.height > 0 ? { height: metadata.height } : {}),
      ...(Number.isSafeInteger(metadata.zIndex) ? { zIndex: metadata.zIndex } : {}),
      ...(typeof metadata.label === 'string' ? { label: metadata.label.slice(0, 240) } : {}),
    };
    collector.screenshots.push(image);
    return { id: image.id, recorded: true, mediaType: image.mediaType, bytes: normalized.bytes };
  }

  async createElicitation(request) {
    if (this.disposed || typeof this.onAppApproval !== 'function') return { action: 'decline' };
    const { app, displayName } = elicitationApp(request);
    assertNotSensitiveApp({ app, displayName });
    if (await this.onAppApproval({ app, displayName }) !== true) return { action: 'decline' };
    this.assertCallActive();
    return { action: 'accept' };
  }

  async rpc(service, request) {
    this.assertCallActive();
    if (service !== 'sky') {
      throw new UnifiedError(`不支持的 NodeRepl 受信任服务：${String(service)}`, { code: ERROR_CODES.NODE_REPL_ADAPTER_FAILED });
    }
    if (this.disposed) throw new UnifiedError('NodeReplHost 已释放。', { code: ERROR_CODES.WORKER_STOPPED });
    const result = await this.skyService.handleRpc(request);
    if (request?.type === 'execute' && ['list_apps', 'list_windows', 'get_window_state'].includes(request.method)) {
      this.nativeCallVerified = true;
    }
    return result;
  }

  addTurnEndedHandler(handler) {
    const entry = typeof handler === 'function' ? { run: handler, timeoutMs: 4000 } : handler;
    if (typeof entry?.run !== 'function') throw new TypeError('addTurnEndedHandler requires a handler with run()');
    this.turnEndedHandlers.add(entry);
    return () => this.turnEndedHandlers.delete(entry);
  }

  withSuspendedTimeout(callback) {
    if (typeof callback !== 'function') throw new TypeError('withSuspendedTimeout requires a callback');
    this.suspendedDepth++;
    this.maxSuspendedDepth = Math.max(this.maxSuspendedDepth, this.suspendedDepth);
    // WorkerChannel owns the business deadline; its approval messages suspend that single timer.
    return Promise.resolve().then(callback).finally(() => { this.suspendedDepth--; });
  }

  async runTurnEnded({ sessionId = this.currentTurn.sessionId, turnId = this.currentTurn.turnId } = {}) {
    if (!sessionId || !turnId || sessionId !== this.currentTurn.sessionId || turnId !== this.currentTurn.turnId) {
      return { ran: 0, errors: [] };
    }
    const key = JSON.stringify([sessionId, turnId]);
    if (this.turnRuns.has(key)) {
      await this.turnRuns.get(key);
      return { ran: 0, errors: [] };
    }
    const handlers = [...this.turnEndedHandlers];
    const run = Promise.resolve().then(async () => {
      const errors = [];
      for (const handler of handlers) {
        try { await handler.run(this.currentTurn.normalized); }
        catch (error) { errors.push(error?.message ?? String(error)); }
      }
      return { ran: handlers.length, errors };
    });
    this.turnRuns.set(key, run);
    return run;
  }

  install() {
    if (this.disposed) throw new UnifiedError('NodeReplHost 已释放。', { code: ERROR_CODES.NODE_REPL_ADAPTER_FAILED });
    if (globalThis.nodeRepl !== undefined) {
      throw new UnifiedError('拒绝覆盖当前进程已存在的 globalThis.nodeRepl 环境。', { code: ERROR_CODES.NODE_REPL_ADAPTER_FAILED });
    }
    const host = this;
    const config = {
      async read() { return { config: {} }; },
      async readRequirements() { return { requirements: {} }; },
      async readToml() { return {}; },
      async writeToml() { throw new UnifiedError('Computer worker 的 Codex 配置为只读。', { code: ERROR_CODES.NODE_REPL_ADAPTER_FAILED }); },
      createElicitation: request => host.createElicitation(request),
    };
    this.nodeReplObject = {
      env: this.env,
      config,
      get requestMeta() { return host.requestMeta; },
      rpc: (service, request) => host.rpc(service, request),
      createElicitation: config.createElicitation,
      write: (value, itemId) => host.recordOutput(value, itemId),
      emitImage: (image, metadata) => host.onNativeImage ? host.onNativeImage(image) : host.recordImage(image, metadata),
      addTurnEndedHandler: handler => host.addTurnEndedHandler(handler),
      withSuspendedTimeout: callback => host.withSuspendedTimeout(callback),
    };
    globalThis.nodeRepl = this.nodeReplObject;
    return this.nodeReplObject;
  }

  dispose() {
    this.disposed = true;
    this.activeCollector = null;
    this.turnEndedHandlers.clear();
    if (globalThis.nodeRepl === this.nodeReplObject) delete globalThis.nodeRepl;
    this.nodeReplObject = null;
  }
}
