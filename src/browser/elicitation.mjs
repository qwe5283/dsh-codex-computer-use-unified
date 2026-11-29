import { askUserChoice, createSessionGrantStore } from '../shared/approval.mjs';
import { BrowserUseError, FAILURE_STAGES } from '../shared/errors.mjs';
import { isUnsupportedElicitation } from '../shared/ipc.mjs';

/** True only for danger-full-access with an effective approval=never policy. */
export function isFullAccessNoApproval(ctx, exec) {
  const session = exec?.agent?.session;
  if (!session) return false;
  const sandboxMode = ctx?.sandboxPolicy?.resolve?.({ session })?.mode;
  if (sandboxMode !== 'danger-full-access') return false;
  const approval = ctx?.get?.('approval');
  const approvalPolicy = approval?.overrideOf?.(session) ?? approval?.config?.policy ?? 'ask';
  return approvalPolicy === 'never';
}

/** Authorize Browser Access grants explicitly, with optional session/turn caching. */
export function createBrowserAccessApprover(ctx, config = {}) {
  const grants = createSessionGrantStore({ maxSessions: 256 });
  const subject = 'browser-access';

  const approve = async (exec, { sessionId, turnId, reason, backends = 'chrome' }) => {
    exec?.signal?.throwIfAborted?.();
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId !== exec?.agent?.session?.id
      || typeof turnId !== 'string' || !turnId.trim()) {
      throw new BrowserUseError('Browser Access 授权需要有效的 DSH sessionId 与 turnId。', {
        stage: FAILURE_STAGES.BROWSER_ACCESS_AUTH,
      });
    }
    if ((config.autoApprove?.browserAccess ?? config.autoApproveBrowserAccess) === true) {
      return { allowed: true, scope: 'config' };
    }
    if (isFullAccessNoApproval(ctx, exec)) return { allowed: true, scope: 'policy' };
    if (grants.has(sessionId, subject, undefined)) return { allowed: true, scope: 'session' };
    if (grants.has(sessionId, subject, turnId)) return { allowed: true, scope: 'turn' };
    const allowTurn = '仅允许本轮';
    const allowSession = '允许本次会话访问外部浏览器';
    const reject = '拒绝';
    const chosen = await askUserChoice(ctx, exec, {
      idPrefix: 'cxu-browser-access',
      header: '浏览器访问授权',
      question: '允许本次 DSH 会话通过本机 Codex 运行时与 ChatGPT 扩展连接外部浏览器吗？',
      detail: [
        `目标 backend：${backends || '（空 backend 探针）'}。`,
        reason ? `说明：${reason}` : null,
        '包含发现浏览器扩展、读取标签与页面状态；具体站点授权、上传、提交、删除、付款等仍会按规则另行确认。',
      ].filter(Boolean).join('\n'),
      approve: allowTurn,
      always: allowSession,
      reject,
      options: [
        { label: allowTurn, description: '仅本轮对话有效，下一轮会重新询问。' },
        { label: allowSession, description: '本 DSH 会话内允许签发 Browser Access 令牌，站点和敏感操作仍单独确认。' },
        { label: reject, description: '拒绝访问外部浏览器。' },
      ],
    }, config.browser ?? config);

    exec?.signal?.throwIfAborted?.();
    if (chosen === allowSession) {
      grants.grant(sessionId, subject);
      return { allowed: true, scope: 'session' };
    }
    if (chosen === allowTurn) {
      grants.grant(sessionId, subject, turnId);
      return { allowed: true, scope: 'turn' };
    }
    throw new BrowserUseError('用户拒绝了外部浏览器访问授权，未签发 Browser Access 令牌。', {
      stage: FAILURE_STAGES.USER_DENIED,
    });
  };

  approve.clearTurn = (sessionId, turnId) => grants.clearTurn(sessionId, turnId);
  approve.clearSession = sessionId => grants.clearSession(sessionId);
  return approve;
}

/** Bridge native browser elicitations to DSH questions, failing closed on secrets/forms. */
export function createElicitationHandler(ctx, config = {}) {
  return async (exec, request) => {
    if (isUnsupportedElicitation(request)) {
      return { action: 'cancel', meta: { 'openai/client_unsupported': true } };
    }
    if (exec?.signal?.aborted) return { action: 'cancel' };

    const meta = request?.meta && typeof request.meta === 'object' ? request.meta : {};
    const message = typeof request?.message === 'string' && request.message.trim()
      ? request.message.trim()
      : '浏览器运行时请求确认此操作。';
    const origin = typeof meta.origin === 'string' ? meta.origin : null;
    const pageUrl = typeof meta.page_url === 'string' ? meta.page_url : null;
    const toolName = typeof meta.tool_name === 'string' ? meta.tool_name : null;
    const toolTitle = typeof meta.tool_title === 'string' ? meta.tool_title : null;
    const connectorName = typeof meta.connector_name === 'string' ? meta.connector_name : '外部浏览器';
    const canPersistSession = meta.persist === 'always' || meta.persist === 'session' || toolName === 'access_browser_origin';

    if (toolName === 'access_browser_origin' && isFullAccessNoApproval(ctx, exec)) {
      return { action: 'accept' };
    }

    const allowOnce = '允许本次';
    const allowSession = '允许本次会话';
    const reject = '拒绝';
    const options = canPersistSession
      ? [
          { label: allowOnce, description: '仅允许这一次请求。' },
          { label: allowSession, description: '在当前 DSH 会话内记住对该站点的允许。' },
          { label: reject },
        ]
      : [
          { label: allowOnce, description: '仅允许这一次操作。' },
          { label: reject },
        ];
    const detail = [
      `浏览器：${connectorName}`,
      toolTitle ? `操作：${toolTitle}${toolName ? ` (${toolName})` : ''}` : (toolName ? `操作：${toolName}` : null),
      origin ? `站点来源：${origin}` : null,
      pageUrl ? `页面 URL：${pageUrl}` : null,
      meta.tool_description ? `说明：${meta.tool_description}` : null,
    ].filter(Boolean).join('\n');

    const chosen = await askUserChoice(ctx, exec, {
      idPrefix: toolName === 'access_browser_origin' ? 'cxu-site' : 'cxu-browser-confirm',
      header: toolName === 'access_browser_origin' ? '站点访问授权' : '浏览器安全确认',
      question: message,
      detail,
      approve: allowOnce,
      ...(canPersistSession ? { always: allowSession } : {}),
      reject,
      options,
    }, config.browser ?? config);
    if (chosen === allowSession && canPersistSession) {
      return { action: 'accept', meta: { approvals_reviewer: 'user', persist: 'session' } };
    }
    if (chosen === allowOnce) return { action: 'accept', meta: { approvals_reviewer: 'user' } };
    if (chosen === reject) return { action: 'decline', meta: { approvals_reviewer: 'user' } };
    return { action: 'cancel' };
  };
}
