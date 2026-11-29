import { AsyncLocalStorage } from 'node:async_hooks';
import { ERROR_CODES, UnifiedError } from '../shared/errors.mjs';
import { normalizeRequestMeta } from '../shared/ids.mjs';
import { createWorkerProtocol } from '../shared/ipc.mjs';
import { installAppApprovalHook } from './app-consent.mjs';
import { ComputerController } from './controller.mjs';
import { loadSky } from './sky-loader.mjs';

export function startComputerWorker({ loadSky: load = loadSky, loadOptions, transport, exit, timers } = {}) {
  const approvalContext = new AsyncLocalStorage();
  let initializing;
  let sky;
  let controller;
  let uninstall;
  let closing;

  async function initialize(config, signal) {
    const loaded = await load(config, loadOptions);
    sky = loaded.sky;
    signal.throwIfAborted();
    controller = new ComputerController(sky, config);
    uninstall = installAppApprovalHook(request => approvalContext.getStore()?.(request) ?? false);
    return loaded.runtime;
  }

  function close() {
    return closing ??= (async () => {
      await initializing?.catch(() => {});
      try {
        if (typeof sky?.close !== 'function') return 0;
        await sky.close();
        return 1;
      } finally {
        if (controller) controller.observation = null;
        uninstall?.();
      }
    })();
  }

  return createWorkerProtocol('computer', {
    transport, exit, timers,
    async onCall(message, { signal, approveApp }) {
      if (closing) throw new UnifiedError('电脑工作进程已关闭。', { code: ERROR_CODES.WORKER_STOPPED });
      const runtime = await (initializing ??= initialize(message.config, signal));
      signal.throwIfAborted();
      globalThis.nodeRepl.requestMeta = normalizeRequestMeta(message.sessionId, message.turnId);
      if (message.action === 'status') {
        return {
          runtime_loaded: true, native_call_verified: false, platform: 'windows',
          runtime_version: runtime.version, runtime_path: runtime.root, codex_cli_path: runtime.codexCliPath,
          connection: 'local-package', app_approval: 'dsh-session', next_action: 'list_windows',
          note: '接口已加载且已定位 codex.exe。请调用 list_windows 验证原生连接，成功后再继续操作。',
        };
      }
      return approvalContext.run(approveApp, () => controller.execute(message.action, message.args, message.sessionId, signal));
    },
    async onTurnEnded(message) {
      if (uninstall) globalThis.nodeRepl.requestMeta = normalizeRequestMeta(message.sessionId, message.turnId);
      try { return { ran: await close(), errors: [] }; }
      catch { return { ran: 1, errors: ['无法关闭 Codex 原生 Computer Use 连接。'] }; }
    },
    onShutdown: close,
  });
}

if (import.meta.main) startComputerWorker({ loadOptions: { requireCodexHome: true } });
