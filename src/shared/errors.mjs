import { sanitizeDiagnosticText, truncateTail } from './logging.mjs';

export const FAILURE_STAGES = Object.freeze({
  RUNTIME_DISCOVERY: 'runtime_discovery',
  NODE_REPL_ADAPTER: 'node_repl_adapter',
  BROWSER_ACCESS_AUTH: 'browser_access_auth',
  BACKEND_COMMAND: 'backend_command',
  USER_DENIED: 'user_denied',
  ABORTED_OR_TIMEOUT: 'aborted_or_timeout',
  WORKER_IPC: 'worker_ipc',
});

const codesByStage = {
  runtime_discovery: ['RUNTIME_DISCOVERY_FAILED'],
  node_repl_adapter: ['NODE_REPL_ADAPTER_FAILED'],
  browser_access_auth: ['BROWSER_ACCESS_DENIED'],
  backend_command: ['BACKEND_COMMAND_FAILED', 'INVALID_ARGUMENT', 'ACTION_OUTCOME_UNKNOWN', 'ACTION_REFRESH_FAILED', 'CODEX_COMPUTER_USE_STOPPED'],
  user_denied: ['USER_DENIED', 'APPROVAL_UNAVAILABLE', 'SANDBOX_ESCALATION_INVALID_ARGUMENT', 'SANDBOX_ESCALATION_UNAVAILABLE', 'SANDBOX_ESCALATION_REJECTED'],
  aborted_or_timeout: ['CALL_ABORTED', 'WORKER_STOPPED', 'CALL_TIMEOUT', 'APPROVAL_TIMEOUT', 'SANDBOX_ESCALATION_CANCELLED'],
  worker_ipc: ['IPC_WORKER_EXITED', 'IPC_POOL_LIMIT', 'IPC_SEND_FAILED', 'IPC_PROTOCOL_ERROR', 'IPC_VERSION_MISMATCH', 'IPC_STOP_FAILED'],
};
const stagesByCode = new Map(Object.entries(codesByStage).flatMap(([stage, codes]) => codes.map(code => [code, stage])));
export const ERROR_CODES = Object.freeze(Object.fromEntries([...stagesByCode.keys()].map(code => [code, code])));
export const OUTCOMES = Object.freeze({ NOT_EXECUTED: 'not_executed', UNKNOWN: 'unknown', EXECUTED: 'executed' });

export class UnifiedError extends Error {
  constructor(message, { stage, code, cause, details, outcome } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'UnifiedError';
    this.stage = stagesByCode.get(code) ?? (Object.hasOwn(codesByStage, stage) ? stage : FAILURE_STAGES.BACKEND_COMMAND);
    this.code = stagesByCode.has(code) ? code : codesByStage[this.stage][0];
    this.outcome = this.code === ERROR_CODES.ACTION_OUTCOME_UNKNOWN ? OUTCOMES.UNKNOWN
      : this.code === ERROR_CODES.ACTION_REFRESH_FAILED ? OUTCOMES.EXECUTED
      : outcome ?? OUTCOMES.NOT_EXECUTED;
    if (details !== undefined) this.details = details;
    if ((typeof code === 'string' || typeof code === 'number') && !stagesByCode.has(code)) {
      this.details = { ...details, nativeCode: code };
    }
  }
}

export { UnifiedError as BrowserUseError };

export function describeBrowserError(error, fallbackStage = FAILURE_STAGES.BACKEND_COMMAND) {
  if (error instanceof UnifiedError) return error;
  const message = error?.message ?? String(error ?? '未知错误');
  let stage = fallbackStage;
  if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') {
    stage = FAILURE_STAGES.ABORTED_OR_TIMEOUT;
  } else if (/Browser access denied|Cannot verify browser access|browser access host is unavailable|Cannot authenticate the browser access response|Local browser access is unavailable/i.test(message)) {
    stage = FAILURE_STAGES.BROWSER_ACCESS_AUTH;
  }
  return new UnifiedError(message, {
    stage, code: error?.code, cause: error,
    details: error?.details,
    outcome: error?.outcome ?? (stage === FAILURE_STAGES.BACKEND_COMMAND ? OUTCOMES.UNKNOWN : OUTCOMES.NOT_EXECUTED),
  });
}

const urlStop = /could not determine the current browser URL on Windows|browser URL policy enforcement is not yet supported/i;
const nativeStopMessage = /Computer Use (?:has been|was) stopped|Computer Use.*(?:turn ended|user stopped)/i;

export function isNativeStop(error) {
  const message = typeof error === 'string' ? error : error?.message ?? '';
  return error?.code === ERROR_CODES.CODEX_COMPUTER_USE_STOPPED || urlStop.test(message) || nativeStopMessage.test(message);
}

export function describeNativeError(error, { outcome = OUTCOMES.NOT_EXECUTED, stage, code } = {}) {
  if (isNativeStop(error)) {
    if (error instanceof UnifiedError && error.code === ERROR_CODES.CODEX_COMPUTER_USE_STOPPED) return error;
    const message = error?.message ?? String(error);
    const urlPolicy = urlStop.test(message);
    return new UnifiedError(urlPolicy ? 'Codex 原生运行时无法核验当前浏览器的 URL 策略，已停止本轮 Computer Use。' : 'Codex 原生运行时已停止本轮 Computer Use。', {
      code: ERROR_CODES.CODEX_COMPUTER_USE_STOPPED,
      cause: error,
      details: urlPolicy ? { nativeCode: error?.code, urlPolicy: true } : undefined,
    });
  }
  if (error instanceof UnifiedError) return error;
  const knownCode = code ?? (stagesByCode.has(error?.code) ? error.code : undefined);
  return new UnifiedError(error?.message ?? String(error ?? '未知错误'), {
    stage, code: knownCode ?? error?.code, cause: error, details: error?.details, outcome: error?.outcome ?? outcome,
  });
}

function wireDetails(details) {
  if (!details || typeof details !== 'object') return undefined;
  const result = {};
  for (const key of ['nativeCode', 'timeoutMs', 'exitCode', 'signal', 'triggerCode', 'native_cleanup_unproven', 'urlPolicy']) {
    const value = details[key];
    if (typeof value === 'string') result[key] = truncateTail(sanitizeDiagnosticText(value), 128);
    if (typeof value === 'boolean' || Number.isSafeInteger(value)) result[key] = value;
  }
  return Object.keys(result).length ? result : undefined;
}

export function toWireError(error) {
  const normalized = error instanceof UnifiedError ? error : describeNativeError(error);
  const details = wireDetails(normalized.details);
  return {
    error: truncateTail(sanitizeDiagnosticText(normalized.message), 512),
    stage: normalized.stage,
    code: normalized.code,
    outcome: normalized.outcome,
    ...(details ? { details } : {}),
  };
}

export function fromWireError({ error, stage, code, outcome, details }) {
  return new UnifiedError(sanitizeDiagnosticText(error), { stage, code, outcome, details: wireDetails(details) });
}

export function formatModelHint(error, surface) {
  const failure = error instanceof UnifiedError ? error : describeNativeError(error);
  if (failure.code === ERROR_CODES.CODEX_COMPUTER_USE_STOPPED) {
    return `${failure.details?.urlPolicy ? 'Codex 原生运行时无法核验该浏览器的 URL 策略。' : ''}请停止本轮桌面操作，勿在本轮重新观察、重启 worker 或重放输入。`;
  }
  const observe = surface === 'computer'
    ? '请重新调用 get_window_state，必要时先调用 list_windows。'
    : '请先只读检查页面状态，若 worker 已停止则重新建立浏览器会话后检查。';
  if (failure.outcome === OUTCOMES.UNKNOWN) return `操作结果未知，禁止自动重试。${observe}`;
  if (failure.outcome === OUTCOMES.EXECUTED) return `操作已执行，结果刷新或保存失败。禁止重复输入。${observe}`;
  if (failure.stage === FAILURE_STAGES.USER_DENIED) return '本次操作未获得所需授权。请等待用户决定。';
  if (failure.stage === FAILURE_STAGES.ABORTED_OR_TIMEOUT) return '本次调用已取消、停止或超时。';
  if (failure.stage === FAILURE_STAGES.RUNTIME_DISCOVERY) return '本机 Codex 运行时不可用。请运行状态诊断。';
  if (failure.stage === FAILURE_STAGES.NODE_REPL_ADAPTER) return '本机 Codex 运行时适配器初始化失败。请运行状态诊断。';
  if (failure.stage === FAILURE_STAGES.BROWSER_ACCESS_AUTH) return '浏览器访问校验失败。请检查当前会话的授权和运行时状态。';
  if (failure.stage === FAILURE_STAGES.WORKER_IPC) return '工作进程通信或清理失败。请检查状态后再操作。';
  return `操作失败（${failure.code}）。${observe}`;
}
