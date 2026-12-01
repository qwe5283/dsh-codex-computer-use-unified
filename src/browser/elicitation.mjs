import { askUserChoice, SUBJECT_ICONS } from '../shared/approval.mjs';
import { BrowserUseError, FAILURE_STAGES } from '../shared/errors.mjs';
import { isUnsupportedElicitation } from '../shared/ipc.mjs';
import { canonicalOrigin, createPermissionStore } from '../shared/permission-store.mjs';

const allowOnce = '允许本次';
const allowSession = '允许本次会话';
const allowAlways = '始终允许';
const reject = '拒绝';

/** True only for danger-full-access with an effective approval=never policy (D22). */
export function isFullAccessNoApproval(ctx, exec) {
  const session = exec?.agent?.session;
  if (!session) return false;
  const sandboxMode = ctx?.sandboxPolicy?.resolve?.({ session })?.mode;
  if (sandboxMode !== 'danger-full-access') return false;
  const approval = ctx?.get?.('approval');
  const approvalPolicy = approval?.overrideOf?.(session) ?? approval?.config?.policy ?? 'ask';
  return approvalPolicy === 'never';
}

export function createBrowserAccessApprover(ctx, config = {}, { permissionStore = createPermissionStore(ctx) } = {}) {
  const approve = async (exec, { sessionId, turnId, reason, backends = 'chrome' }) => {
    const { signal } = exec ?? {};
    signal?.throwIfAborted();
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
    const scope = await permissionStore.checkBrowserAccess(sessionId, turnId);
    signal?.throwIfAborted();
    if (scope) return { allowed: true, scope };

    const question = '允许本次 DSH 会话连接外部浏览器吗？';
    const detail = [
      `浏览器后端：${backends || '（空 backend 探针）'}。`,
      reason ? `说明：${reason}` : null,
      '授权包括通过 Codex 运行时与浏览器扩展发现浏览器、读取标签和页面状态。敏感操作及站点访问仍需单独授权。',
    ].filter(Boolean).join('\n');
    const always = permissionStore.persistentAvailable ? allowAlways : undefined;
    const choice = await askUserChoice(ctx, exec, {
      idPrefix: 'cxu-browser-access', header: '浏览器访问授权', question, detail,
      approve: allowSession, reject, always,
      subject: { name: backends || 'External Browser', icon: SUBJECT_ICONS.browser },
      display: {
        question: { zh: question, en: 'Allow this DSH conversation to connect to external browsers?' },
        detail: { zh: detail, en: [
          `Browser backends: ${backends || '(empty backend probe)'}.`, reason ? `Reason: ${reason}` : null,
          'Access includes finding browsers and reading tabs and page state through the Codex runtime and browser extension. Site access and sensitive actions require separate approval.',
        ].filter(Boolean).join('\n') },
        approve: { zh: allowSession, en: 'Allow for conversation' },
      },
    }, config.browser ?? config);

    signal?.throwIfAborted();
    if (always && choice === always) {
      await permissionStore.grantBrowserAccessAlways({ signal });
      signal?.throwIfAborted();
      return { allowed: true, scope: 'always' };
    }
    if (choice === allowSession) {
      await permissionStore.grantBrowserAccessSession(sessionId, undefined, { signal });
      signal?.throwIfAborted();
      return { allowed: true, scope: 'session' };
    }
    throw new BrowserUseError('用户拒绝了外部浏览器访问授权，未签发 Browser Access 令牌。', {
      stage: FAILURE_STAGES.USER_DENIED,
    });
  };

  approve.clearTurn = (sessionId, turnId) => permissionStore.clearTurn(sessionId, turnId);
  approve.clearSession = sessionId => (permissionStore.clearBrowserAccessSession ?? permissionStore.clearSession).call(permissionStore, sessionId);
  approve.store = permissionStore;
  return approve;
}

/** Bridge native browser elicitations to DSH questions, failing closed on secrets/forms. */
export function createElicitationHandler(ctx, config = {}, { permissionStore = createPermissionStore(ctx) } = {}) {
  return async (exec, request) => {
    if (isUnsupportedElicitation(request)) {
      return { action: 'cancel', meta: { 'openai/client_unsupported': true } };
    }
    const signal = exec?.signal;
    if (signal?.aborted) return { action: 'cancel' };

    const meta = request?.meta ?? {};
    const toolName = typeof meta.tool_name === 'string' ? meta.tool_name : null;
    const connectorName = typeof meta.connector_name === 'string' && meta.connector_name.trim() ? meta.connector_name : '外部浏览器';
    const isSite = toolName === 'access_browser_origin';
    const sessionId = exec?.agent?.session?.id;
    const origin = canonicalOrigin(meta.origin);
    try {
      if (isSite && isFullAccessNoApproval(ctx, exec)) return { action: 'accept' };
      if (isSite && (config.autoApprove?.sites === true || config.autoApproveSites === true)) return { action: 'accept' };
      if (isSite && origin && sessionId) {
        const scope = await permissionStore.checkSite(sessionId, origin);
        if (signal?.aborted) return { action: 'cancel' };
        if (scope === 'always' || scope === 'session') return { action: 'accept' };
      }

      const canPersistSession = Boolean(isSite && origin && typeof sessionId === 'string' && sessionId.trim());
      const always = canPersistSession && meta.persist !== 'session' && permissionStore.persistentAvailable ? allowAlways : undefined;
      const hostLabel = isSite && origin ? new URL(origin).host : connectorName;
      const approve = canPersistSession ? allowSession : allowOnce;
      const message = typeof request?.message === 'string' && request.message.trim() ? request.message.trim() : null;
      const operation = typeof meta.tool_title === 'string' && meta.tool_title.trim() && toolName
        ? `${meta.tool_title} (${toolName})` : toolName;
      const description = typeof meta.tool_description === 'string' ? meta.tool_description : null;
      const pageUrl = typeof meta.page_url === 'string' ? meta.page_url : null;
      const details = (browserLabel, actionLabel, originLabel, reasonLabel) => [
        `${browserLabel} ${connectorName}`, operation && `${actionLabel} ${operation}`,
        origin && `${originLabel} ${origin}`, pageUrl && `URL ${pageUrl}`, description && `${reasonLabel} ${description}`,
      ].filter(Boolean).join('\n');
      const question = isSite ? `是否允许访问站点 ${hostLabel}？` : '是否允许执行本次浏览器操作？';
      const detail = details('浏览器：', '操作：', '站点来源：', '说明：');
      const choice = await askUserChoice(ctx, exec, {
        idPrefix: isSite ? 'cxu-site' : 'cxu-browser-confirm',
        header: isSite ? '站点访问授权' : '浏览器安全确认', question: message ?? question, detail,
        approve, reject, always, subject: { name: hostLabel, icon: isSite ? SUBJECT_ICONS.site : SUBJECT_ICONS.confirm },
        display: {
          question: { zh: question, en: isSite ? `Allow access to ${hostLabel}?` : 'Allow this browser action to proceed?' },
          detail: {
            zh: [message, detail].filter(Boolean).join('\n'),
            en: [message, details('Browser:', 'Action:', 'Site origin:', 'Description:')].filter(Boolean).join('\n'),
          },
          approve: { zh: approve, en: canPersistSession ? 'Allow for conversation' : 'Allow once' },
        },
      }, config.browser ?? config);
      if (signal?.aborted) return { action: 'cancel' };
      if (always && choice === always) await permissionStore.grantSiteAlways({ origin, label: hostLabel }, { signal });
      else if (choice === approve && canPersistSession) await permissionStore.grantSiteSession(sessionId, { origin, label: hostLabel }, { signal });
      else if (choice === approve) return { action: 'accept', meta: { approvals_reviewer: 'user' } };
      else if (choice === reject) return { action: 'decline', meta: { approvals_reviewer: 'user' } };
      else return { action: 'cancel' };
      if (signal?.aborted) return { action: 'cancel' };
      return { action: 'accept', meta: { approvals_reviewer: 'user', persist: 'session' } };
    } catch {
      return { action: 'cancel' };
    }
  };
}
