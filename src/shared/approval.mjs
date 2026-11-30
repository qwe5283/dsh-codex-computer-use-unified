import { randomUUID } from 'node:crypto';
import { ERROR_CODES, UnifiedError } from './errors.mjs';

const icon = path => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#63758b" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`)}`;
export const SUBJECT_ICONS = Object.freeze({
  app: icon('<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18m-14 4h3m4 0h3m-10 3h3m4 0h3"/>'),
  site: icon('<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>'),
  browser: icon('<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18m-5 3 2 2-2 2m-5-2h7"/>'),
  confirm: icon('<path d="M12 3 4 6v5c0 5 4 8 8 10 4-2 8-5 8-10V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>'),
});

function failure(code, message, cause) {
  return new UnifiedError(message, { code, cause });
}

export async function askUserChoice(ctx, exec, {
  header, question, detail, options, approve = options?.[0]?.label, reject = '拒绝', always, subject, display,
  idPrefix = 'cxu-consent',
}, { approvalTimeoutMs = 120_000, idPrefix: prefixOverride } = {}) {
  if (!Number.isInteger(approvalTimeoutMs) || approvalTimeoutMs < 1 || approvalTimeoutMs > 600_000) {
    throw failure(ERROR_CODES.INVALID_ARGUMENT, 'approvalTimeoutMs 应在 1–600000 毫秒之间。');
  }
  const timeout = new AbortController();
  const signal = exec?.signal ? AbortSignal.any([exec.signal, timeout.signal]) : timeout.signal;
  const cancelled = () => exec?.signal?.aborted
    ? failure(ERROR_CODES.CALL_ABORTED, '本次人工确认已取消。')
    : failure(ERROR_CODES.APPROVAL_TIMEOUT, '本次人工确认已超时。');
  if (signal.aborted) throw cancelled();
  const unavailable = cause => failure(ERROR_CODES.APPROVAL_UNAVAILABLE, '当前 DSH 会话无法请求人工确认。', cause);
  if (!exec?.agent?.session?.id) throw unavailable();
  let questions;
  try { questions = ctx?.get?.('userQuestions'); } catch (error) { throw unavailable(error); }
  if (typeof questions?.ask !== 'function') throw unavailable();

  const labels = [approve, reject, ...(always ? [always] : [])];
  const choices = options ?? labels.map(label => ({ label }));
  if (new Set(labels).size !== labels.length || !labels.every(label => typeof label === 'string' && label.trim())
    || !Array.isArray(choices) || choices.length !== labels.length
    || !labels.every(label => choices.some(choice => choice?.label === label))) {
    throw failure(ERROR_CODES.INVALID_ARGUMENT, '人工确认选项与批准、拒绝标签不匹配。');
  }
  const rawPrefix = String(prefixOverride ?? idPrefix);
  const id = `${rawPrefix.startsWith('cxu-') ? rawPrefix : `cxu-${rawPrefix}`}-${randomUUID()}`;
  const prompt = { id, header, question, detail, multiSelect: false, options: choices,
    intent: { kind: 'approval', approve, reject, ...(always ? { always } : {}),
      ...(subject ? { subject: { name: subject.name, ...(subject.icon ? { icon: subject.icon } : {}) } } : {}),
      ...(display ? { display } : {}),
    },
  };
  let onAbort;
  let result;
  const timer = setTimeout(() => timeout.abort(), approvalTimeoutMs);
  try {
    const abort = new Promise((_, rejectAnswer) => {
      onAbort = () => rejectAnswer(cancelled());
      signal.addEventListener('abort', onAbort, { once: true });
    });
    result = await Promise.race([abort, questions.ask({ agent: exec.agent, signal, questions: [prompt] })]);
  } catch (error) {
    if (signal.aborted) throw cancelled();
    throw unavailable(error);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
  if (signal.aborted) throw cancelled();
  if (!Array.isArray(result?.answers) || result.answers.length !== 1) return null;
  const [answer] = result.answers;
  if (!answer || answer.id !== id || 'custom' in Object(answer) || !Array.isArray(answer.selected)
    || answer.selected.length !== 1 || !labels.includes(answer.selected[0])) return null;
  return answer.selected[0];
}

export async function requestConsent(ctx, exec, { allow, approve = allow, ...prompt }, options) {
  return (await askUserChoice(ctx, exec, { ...prompt, approve }, options)) === approve;
}

export async function requestSandboxEscalation(
  { requestedMode = 'danger-full-access', effectiveMode, justification, subject = 'Codex use' },
  { approver, agent, callId, toolName, signal },
) {
  const cancelled = () => failure(ERROR_CODES.SANDBOX_ESCALATION_CANCELLED, '本次沙箱权限审批已取消。');
  if (signal?.aborted) throw cancelled();
  if (requestedMode === effectiveMode) return effectiveMode;
  const widerModes = { 'read-only': ['workspace-write', 'danger-full-access'], 'workspace-write': ['danger-full-access'] };
  if (!Object.hasOwn(widerModes, effectiveMode) || !widerModes[effectiveMode].includes(requestedMode)) {
    throw failure(ERROR_CODES.SANDBOX_ESCALATION_INVALID_ARGUMENT, '沙箱提权目标必须高于当前有效权限。');
  }
  const unavailable = cause => failure(ERROR_CODES.SANDBOX_ESCALATION_UNAVAILABLE, '当前 DSH 会话无法请求沙箱提权。', cause);
  if (typeof approver?.request !== 'function' || !agent) throw unavailable();
  let outcome;
  try {
    outcome = await approver.request({
      agent, toolName, callId, reason: `escalate sandbox to ${requestedMode}: ${justification}`,
      displayReason: {
        en: `Allow ${subject} (${requestedMode}): ${justification}`,
        zh: `允许 ${subject}（${requestedMode}）：${justification}`,
      },
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw cancelled();
    throw unavailable(error);
  }
  if (signal?.aborted || outcome === 'cancelled') throw cancelled();
  if (outcome === 'allowed-once') return requestedMode;
  if (outcome === 'rejected') throw failure(ERROR_CODES.SANDBOX_ESCALATION_REJECTED, '用户拒绝了本次沙箱提权。');
  throw unavailable();
}

export async function authorizeToolCall(ctx, exec, { surface, action, reason, confirm = false }, config = {}, {
  approveEscalation = requestSandboxEscalation,
} = {}) {
  if (surface !== 'browser' && surface !== 'computer') throw failure(ERROR_CODES.INVALID_ARGUMENT, '无效的 Codex 工具类型。');
  const session = exec.agent?.session;
  const effectiveMode = ctx.sandboxPolicy.resolve(session ? { session } : {}).mode;
  const subject = surface === 'browser' ? 'Codex Browser Use' : 'Codex Computer Use';
  const justification = reason || `通过 ${subject} 执行 ${action}。`;
  await approveEscalation({ effectiveMode, requestedMode: 'danger-full-access', justification, subject }, {
    approver: effectiveMode === 'danger-full-access' ? undefined : ctx.get('approval'),
    agent: exec.agent, callId: exec.callId, toolName: exec.name, signal: exec.signal,
  });
  if (confirm === true) {
    const approved = await requestConsent(ctx, exec, {
      idPrefix: 'cxu-confirm', header: 'Codex 操作确认', question: '是否允许执行本次操作？',
      detail: justification, allow: '确认执行', reject: '取消', subject: { name: subject, icon: SUBJECT_ICONS.confirm },
      display: {
        question: { zh: '是否允许执行本次操作？', en: 'Allow this action to proceed?' },
        detail: { zh: justification, en: justification },
        approve: { zh: '确认执行', en: 'Confirm action' },
      },
    }, config[surface] ?? config);
    if (!approved) throw failure(ERROR_CODES.USER_DENIED, '用户未批准本次操作。');
  }
  if (exec.signal?.aborted) throw failure(ERROR_CODES.CALL_ABORTED, '本次调用已取消。');
}

export function createSessionGrantStore({ maxSessions = 256 } = {}) {
  if (!Number.isSafeInteger(maxSessions) || maxSessions < 1) throw new RangeError('maxSessions must be positive');
  const sessions = new Map();
  function grant(sessionId, subject, turnId) {
    if (typeof sessionId !== 'string' || !sessionId || typeof subject !== 'string' || !subject
      || (turnId !== undefined && (typeof turnId !== 'string' || !turnId))) {
      throw failure(ERROR_CODES.INVALID_ARGUMENT, '授权需要有效的会话、主体和可选轮次标识。');
    }
    if (!sessions.has(sessionId)) {
      if (sessions.size >= maxSessions) sessions.delete(sessions.keys().next().value);
      sessions.set(sessionId, { session: new Set(), turns: new Map() });
    }
    const entry = sessions.get(sessionId);
    if (turnId === undefined) entry.session.add(subject);
    else {
      if (!entry.turns.has(turnId)) entry.turns.set(turnId, new Set());
      entry.turns.get(turnId).add(subject);
    }
  }
  return {
    grant,
    has(sessionId, subject, turnId) {
      const entry = sessions.get(sessionId);
      return entry?.session.has(subject) === true || entry?.turns.get(turnId)?.has(subject) === true;
    },
    clearTurn(sessionId, turnId) {
      const entry = sessions.get(sessionId);
      if (!entry) return;
      if (turnId === undefined) entry.turns.clear();
      else entry.turns.delete(turnId);
      if (!entry.session.size && !entry.turns.size) sessions.delete(sessionId);
    },
    clearSession: sessionId => sessions.delete(sessionId),
    clear: () => sessions.clear(),
  };
}
