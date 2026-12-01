import { AsyncLocalStorage } from 'node:async_hooks';
import { describeNativeError, ERROR_CODES, UnifiedError } from '../shared/errors.mjs';
import { normalizeRequestMeta } from '../shared/ids.mjs';
import { createWorkerProtocol } from '../shared/ipc.mjs';
import { installAppApprovalHook } from './app-consent.mjs';
import { loadComputerCua } from './computer-cua.mjs';
import { ComputerController, INPUT_ACTIONS, READ_ACTIONS } from './controller.mjs';
import { loadSky } from './sky-loader.mjs';

export function startComputerWorker({ loadSky: load = loadSky, loadCua = loadComputerCua, loadOptions, transport, exit, timers } = {}) {
  const callContext = new AsyncLocalStorage();
  let mode, initializing, runtime, legacyCapabilities, sky, controller, repl, uninstall, closing;
  let nativeCallVerified = false;
  // P9-04: a warm helper keeps the native transport (and overlay) alive across turns of the same owner.
  let warmHelper = false;

  async function initialize(message, signal) {
    const { config } = message;
    if (mode === 'repl') {
      warmHelper = config?.warmHelper === true;
      repl = await loadCua(config, {
        ...loadOptions, requestMeta: message,
        onAppApproval: request => callContext.getStore()?.approveApp(request) ?? false,
        assertCallActive: () => {
          const call = callContext.getStore();
          if (!call?.active) throw new UnifiedError('电脑调用已结束。', { code: ERROR_CODES.CALL_ABORTED });
          call.signal.throwIfAborted();
        },
      });
      signal.throwIfAborted();
      return;
    }
    const loaded = await load(config, loadOptions);
    ({ sky, runtime, capabilities: legacyCapabilities } = loaded);
    signal.throwIfAborted();
    controller = new ComputerController(sky, { ...config, capabilities: legacyCapabilities });
    uninstall = installAppApprovalHook(request => callContext.getStore()?.approveApp(request) ?? false);
  }

  function close() {
    return closing ??= (async () => {
      await initializing?.catch(() => {});
      try {
        if (repl) {
          repl.close();
          return 0;
        }
        if (typeof sky?.close !== 'function') return 0;
        await sky.close();
        return 1;
      } finally {
        if (controller) controller.observation = null;
        uninstall?.();
      }
    })();
  }

  async function status(message) {
    if (repl) return repl.status();
    const discovered = runtime ?? (await load(message.config, { ...loadOptions, inspectOnly: true })).runtime;
    return {
      runtime_loaded: Boolean(runtime), native_call_verified: nativeCallVerified, platform: 'windows',
      runtime_version: discovered.version, runtime_path: discovered.root, codex_cli_path: discovered.codexCliPath,
      connection: 'local-package', app_approval: 'dsh-session',
      ...(legacyCapabilities ? { capabilities: {
        protocol: legacyCapabilities.protocol, paste: legacyCapabilities.paste, disable_diff: legacyCapabilities.disable_diff,
      } } : {}),
      note: runtime ? '本机 Computer Use 接口已加载。' : '已定位本机 Computer Use 运行时与 codex.exe。',
    };
  }

  return createWorkerProtocol('computer', {
    transport, exit, timers,
    async onCall(message, hooks) {
      if (closing) throw new UnifiedError('电脑工作进程已关闭。', { code: ERROR_CODES.WORKER_STOPPED });
      if (message.action === 'status') return status(message);
      const requestedMode = message.action === 'js' ? 'repl' : 'legacy';
      if (requestedMode === 'repl' ? typeof message.args.code !== 'string' || !message.args.code.trim()
        : !READ_ACTIONS.includes(message.action) && !INPUT_ACTIONS.includes(message.action)) {
        throw new UnifiedError('需要有效的 JavaScript 或受支持的电脑动作。', { code: ERROR_CODES.INVALID_ARGUMENT });
      }
      if (mode && mode !== requestedMode) {
        throw new UnifiedError('同一个电脑工作进程只能使用一种调用模式。请停止当前工作进程，再切换工具。', { code: ERROR_CODES.INVALID_ARGUMENT });
      }
      mode = requestedMode;
      const call = { ...hooks, active: true };
      return callContext.run(call, async () => {
        try {
          await (initializing ??= initialize(message, hooks.signal));
          hooks.signal.throwIfAborted();
          if (repl) return await repl.execute(message.args.code, {
            sessionId: message.sessionId, turnId: message.turnId, callId: message.callId,
            reset_repl: message.args.reset_repl, signal: hooks.signal,
          });
          globalThis.nodeRepl.requestMeta = normalizeRequestMeta(message.sessionId, message.turnId);
          const result = await controller.execute(message.action, message.args, message.sessionId, hooks.signal);
          nativeCallVerified = true;
          return result;
        } catch (error) {
          throw describeNativeError(error);
        } finally {
          call.active = false;
        }
      });
    },
    async onTurnEnded(message, signal) {
      if (uninstall) globalThis.nodeRepl.requestMeta = normalizeRequestMeta(message.sessionId, message.turnId);
      if (repl) {
        const call = { signal, active: true };
        try {
          // P9-S1 constraint 1: run the registered end_turn handler with the normalized turn identity,
          // which also drops this turn's observations and transient approval state.
          return await callContext.run(call, () => repl.runTurnEnded(message));
        } finally {
          call.active = false;
          // Warm mode keeps the same helper for the next turn of this owner; the process exit is the
          // final cleanup path because @oai/sky/service exposes no public close() (D21).
          if (warmHelper !== true) await close();
        }
      }
      if (!initializing) return { ran: 0, errors: [] };
      try { return { ran: await close(), errors: [] }; }
      catch { return { ran: 1, errors: ['无法关闭 Codex 原生 Computer Use 连接。'] }; }
    },
    onShutdown: close,
  });
}

if (import.meta.main) startComputerWorker({ loadOptions: { requireCodexHome: true } });
