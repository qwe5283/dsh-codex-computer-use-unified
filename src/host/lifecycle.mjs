import { ERROR_CODES, UnifiedError } from '../shared/errors.mjs';
import { sanitizeDiagnosticText } from '../shared/logging.mjs';

const eventTurn = event => `turn-${event?.data?.turn ?? 0}`;

function briefDiagnostic(value, maxChars = 160) {
  const raw = typeof value === 'string' ? value : value?.message ?? String(value ?? '未知错误');
  const firstLine = raw.split(/\r?\n/, 1)[0];
  const clean = sanitizeDiagnosticText(firstLine).trim();
  if (!clean) return '未知错误';
  return clean.length > maxChars ? `${clean.slice(0, maxChars)}…` : clean;
}

export function describeSessionWorkerError(error, signal, sessionSignal) {
  // IPC reports every abort as CALL_ABORTED, including session teardown.
  if (error?.code !== ERROR_CODES.CALL_ABORTED || !sessionSignal?.aborted || signal.reason !== sessionSignal.reason) return error;
  return new UnifiedError('DSH 会话已释放，工作进程已停止。', {
    code: ERROR_CODES.WORKER_STOPPED, cause: error, details: error.details, outcome: error.outcome,
  });
}

export function createLifecycle(ctx, {
  computerPool, browserPool, approveApp, approveBrowserAccess, permissionStore, liveFeed, logger,
}) {
  const activeTurns = new Map();
  const announcedTurns = new Map();
  const stoppedTurns = new Map();
  const sessionControllers = new Map();
  const disposal = new AbortController();
  const pending = new Set();
  let disposed = false;

  const track = promise => {
    const task = Promise.resolve(promise).catch(error => logger?.warn?.(`生命周期清理失败：${error.message}`));
    pending.add(task);
    task.finally(() => pending.delete(task));
    return task;
  };
  const getSessionSignal = sessionId => {
    if (disposed) return disposal.signal;
    if (!sessionControllers.has(sessionId)) sessionControllers.set(sessionId, new AbortController());
    return sessionControllers.get(sessionId).signal;
  };
  const resolveTurnId = (sessionId, session) => {
    if (activeTurns.has(sessionId)) return activeTurns.get(sessionId);
    const turnId = typeof session?.turn === 'number' ? `turn-${session.turn}` : 'turn-0';
    activeTurns.set(sessionId, turnId);
    return turnId;
  };
  const isComputerStopped = (sessionId, turnId) => Boolean(sessionId && turnId && stoppedTurns.get(sessionId)?.has(turnId));
  const nativeStopError = () => new UnifiedError('Codex 原生运行时已停止本轮 Computer Use。', { code: ERROR_CODES.CODEX_COMPUTER_USE_STOPPED });
  const assertComputerTurnActive = (sessionId, turnId) => {
    if (isComputerStopped(sessionId, turnId)) throw nativeStopError();
  };
  const lockComputerTurn = (sessionId, turnId) => {
    const current = activeTurns.get(sessionId);
    if (!sessionId || !turnId || (current && current !== turnId)) return false;
    if (!stoppedTurns.has(sessionId)) stoppedTurns.set(sessionId, new Set());
    stoppedTurns.get(sessionId).add(turnId);
    return true;
  };

  const stopComputerSession = async (sessionId, reason = '用户已停止本会话的 Computer Use。') => {
    if (!sessionId) return false;
    return computerPool.stopSession(sessionId, reason);
  };
  const stopBrowserSession = async (sessionId, reason = '用户已停止本会话的 Browser Use。') => {
    if (!sessionId) return false;
    liveFeed?.clearSession(sessionId);
    const stopped = await browserPool.stopSession(sessionId, reason);
    await approveBrowserAccess.clearSession?.(sessionId);
    return stopped;
  };

  ctx.on('session/event', (session, event) => {
    const sessionId = session?.id;
    if (!sessionId) return;
    if (event?.type === 'turn/start') {
      const previous = activeTurns.get(sessionId);
      const turnId = eventTurn(event);
      if (previous && previous !== turnId) track(approveBrowserAccess.clearTurn?.(sessionId, previous));
      activeTurns.set(sessionId, turnId);
      announcedTurns.set(sessionId, turnId);
      stoppedTurns.delete(sessionId);
      // P9-04: desktop ownership is exclusive, so an idle warm computer worker must not survive
      // another session starting a turn. A busy owner (turnId set) is never interrupted here.
      if (typeof computerPool.stopIdleWarmOwner === 'function') {
        track(computerPool.stopIdleWarmOwner(sessionId, '电脑 worker 的 owner 会话已切换。'));
      }
      return;
    }
    if (event?.type !== 'turn/end') return;
    const announced = announcedTurns.get(sessionId);
    const turnId = announced ? eventTurn(event) : activeTurns.get(sessionId) ?? eventTurn(event);
    if (!announced || announced === turnId) {
      activeTurns.delete(sessionId);
      announcedTurns.delete(sessionId);
    }
    track(approveBrowserAccess.clearTurn?.(sessionId, turnId));
    track(Promise.allSettled([
      browserPool.endTurn(sessionId, turnId),
      computerPool.endTurn(sessionId, turnId),
    ]).then(results => {
      const surfaces = ['browser', 'computer'];
      results.forEach((result, index) => {
        const surface = surfaces[index];
        if (result.status === 'rejected') {
          logger?.warn?.(`轮结束清理失败（${surface}，${turnId}）：${briefDiagnostic(result.reason)}`);
        } else if (Array.isArray(result.value?.errors) && result.value.errors.length > 0) {
          const count = result.value.errors.length;
          logger?.warn?.(`轮结束钩子返回 ${count} 条错误（${surface}，${turnId}）：${briefDiagnostic(result.value.errors[0])}`);
        }
      });
    }));
  });

  ctx.on('agent/status', ({ agent, status }) => {
    const sessionId = agent?.session?.id;
    const turnId = sessionId ? activeTurns.get(sessionId) : null;
    if (status === 'idle' && sessionId && turnId) track(computerPool.release(sessionId, turnId));
  });

  const disposeSession = (sessionId, reason = 'session/disposed') => {
    if (!sessionId) return;
    const controller = sessionControllers.get(sessionId);
    sessionControllers.delete(sessionId);
    controller?.abort();
    activeTurns.delete(sessionId);
    announcedTurns.delete(sessionId);
    stoppedTurns.delete(sessionId);
    if (permissionStore) track(permissionStore.clearSession(sessionId));
    if (!permissionStore || approveApp.store !== permissionStore) track(approveApp.clear?.(sessionId));
    if (!permissionStore || approveBrowserAccess.store !== permissionStore) track(approveBrowserAccess.clearSession?.(sessionId));
    liveFeed?.clearSession(sessionId);
    track(Promise.allSettled([
      computerPool.stopSession(sessionId, 'DSH 会话已释放，Computer Use 已停止。'),
      browserPool.stopSession(sessionId, 'DSH 会话已释放，Browser Use 已停止。'),
    ]).then(([computerResult, browserResult]) => {
      const stopped = [];
      if (computerResult.status === 'fulfilled' && computerResult.value) stopped.push('computer');
      if (browserResult.status === 'fulfilled' && browserResult.value) stopped.push('browser');
      if (stopped.length > 0) {
        logger?.info?.(`会话生命周期释放（${reason}），已停止活跃 worker：${stopped.join(', ')}`);
      }
      if (computerResult.status === 'rejected') {
        logger?.warn?.(`会话生命周期释放停止 worker 失败（${reason}，computer）：${briefDiagnostic(computerResult.reason)}`);
      }
      if (browserResult.status === 'rejected') {
        logger?.warn?.(`会话生命周期释放停止 worker 失败（${reason}，browser）：${briefDiagnostic(browserResult.reason)}`);
      }
      computerPool.forgetSession?.(sessionId);
      browserPool.forgetSession?.(sessionId);
    }));
  };
  ctx.on('agent/disposed', ({ agent }) => disposeSession(agent?.session?.id, 'agent/disposed'));
  ctx.on('session/disposed', session => disposeSession(session?.id, 'session/disposed'));

  ctx.effect(() => async () => {
    if (disposed) return;
    disposed = true;
    disposal.abort();
    for (const controller of sessionControllers.values()) controller.abort();
    sessionControllers.clear();
    liveFeed?.dispose();
    activeTurns.clear();
    announcedTurns.clear();
    stoppedTurns.clear();
    const results = await Promise.allSettled([computerPool.dispose(), browserPool.dispose()]);
    for (const result of results) if (result.status === 'rejected') logger?.warn?.(`卸载 worker 池失败：${result.reason?.message}`);
    while (pending.size) await Promise.all([...pending]);
    if (permissionStore) {
      await permissionStore.clear();
      await permissionStore.drain();
    }
  }, 'dsh-codex-computer-use-unified: dispose workers and brokers');

  return {
    activeTurns, stoppedTurns, disposal, getSessionSignal, resolveTurnId, isComputerStopped,
    assertComputerTurnActive, lockComputerTurn, stopComputerSession, stopBrowserSession,
    async flush() { while (pending.size) await Promise.all([...pending]); },
  };
}
