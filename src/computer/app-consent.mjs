import { createSessionGrantStore, requestConsent } from '../shared/approval.mjs';
import { ERROR_CODES, UnifiedError } from '../shared/errors.mjs';

const supportedApp = app => typeof app === 'string' && app.trim() && app.trim().toLowerCase() !== 'computer-audio';

export function installAppApprovalHook(approveApp) {
  if (globalThis.nodeRepl !== undefined) {
    throw new UnifiedError('拒绝覆盖已有 Codex node_repl 环境。', { code: ERROR_CODES.NODE_REPL_ADAPTER_FAILED });
  }
  const hook = {
    config: {},
    requestMeta: {},
    async createElicitation(request) {
      const meta = request?.meta;
      const app = meta?.tool_params?.app;
      if (meta?.connector_id !== 'computer-use' || !supportedApp(app)) {
        throw new UnifiedError('此版本只支持 Computer Use 的应用授权，不能处理该授权请求。', { code: ERROR_CODES.USER_DENIED });
      }
      const display = Array.isArray(meta.tool_params_display) && meta.tool_params_display.find(item => item?.name === 'app')?.value;
      const displayName = typeof display === 'string' && display.trim() ? display : app;
      const accepted = await approveApp({ app, displayName });
      return { action: accepted === true ? 'accept' : 'decline' };
    },
  };
  globalThis.nodeRepl = hook;
  return function uninstall() {
    if (globalThis.nodeRepl === hook) delete globalThis.nodeRepl;
  };
}

export function createAppApprover(ctx, config = {}) {
  const grants = createSessionGrantStore();
  const approve = async (exec, { app, displayName = app }) => {
    if (exec?.signal?.aborted) throw new UnifiedError('本次应用授权已取消。', { code: ERROR_CODES.CALL_ABORTED });
    const session = exec?.agent?.session;
    const sessionId = session?.id;
    if (!sessionId) throw new UnifiedError('应用授权需要 DSH 会话。', { code: ERROR_CODES.APPROVAL_UNAVAILABLE });
    if (!supportedApp(app)) throw new UnifiedError('应用授权需要有效的应用标识。', { code: ERROR_CODES.INVALID_ARGUMENT });
    if (grants.has(sessionId, app)) return true;
    if (config.autoApprove?.apps === true || config.autoApproveApps === true) return true;
    if (ctx?.sandboxPolicy?.resolve({ session })?.mode === 'danger-full-access') {
      const approval = ctx.get?.('approval');
      const policy = approval?.overrideOf?.(session) ?? approval?.config?.policy;
      if (policy === 'never') return true;
    }

    const allowed = await requestConsent(ctx, exec, {
      idPrefix: 'cxu-app', header: '应用授权', allow: '允许本次会话', reject: '拒绝',
      subject: { name: displayName, detail: app },
      question: `允许本次 DSH 会话通过 Codex Computer Use 读取和操作应用“${displayName}”吗？`,
      detail: `应用标识为 ${app}。授权包括窗口截图、读取控件、鼠标和键盘操作。发送、删除和付款等仍需当次确认。`,
    }, { approvalTimeoutMs: config.computer?.approvalTimeoutMs ?? config.approvalTimeoutMs ?? 120000 });
    if (allowed) grants.grant(sessionId, app);
    return allowed;
  };
  approve.clear = sessionId => grants.clearSession(sessionId);
  return approve;
}
