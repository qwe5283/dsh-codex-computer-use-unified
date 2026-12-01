import { askUserChoice, SUBJECT_ICONS } from '../shared/approval.mjs';
import { ERROR_CODES, UnifiedError } from '../shared/errors.mjs';
import { canonicalAppKey, createPermissionStore } from '../shared/permission-store.mjs';
import { assertNotSensitiveApp } from '../shared/security-policy.mjs';

const supportedApp = app => canonicalAppKey(app) !== null;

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

export function createAppApprover(ctx, config = {}, { permissionStore = createPermissionStore(ctx) } = {}) {
  const approve = async (exec, { app, displayName = app }) => {
    const checkAbort = () => {
      if (exec?.signal?.aborted) throw new UnifiedError('本次应用授权已取消。', { code: ERROR_CODES.CALL_ABORTED });
    };
    checkAbort();
    const session = exec?.agent?.session;
    const sessionId = session?.id;
    if (typeof sessionId !== 'string' || !sessionId.trim()) throw new UnifiedError('应用授权需要 DSH 会话。', { code: ERROR_CODES.APPROVAL_UNAVAILABLE });
    if (!supportedApp(app)) throw new UnifiedError('应用授权需要有效的应用标识。', { code: ERROR_CODES.INVALID_ARGUMENT });
    assertNotSensitiveApp({ app, displayName });
    const scope = await permissionStore.checkApp(sessionId, app);
    checkAbort();
    if (scope === 'always' || scope === 'session') return true;
    if (config.autoApprove?.apps === true || config.autoApproveApps === true) return true;
    // D22: danger-full-access + approval=never auto-allows ordinary apps; sensitive apps were rejected above.
    if (ctx?.sandboxPolicy?.resolve?.({ session })?.mode === 'danger-full-access') {
      const approval = ctx?.get?.('approval');
      if ((approval?.overrideOf?.(session) ?? approval?.config?.policy ?? 'ask') === 'never') return true;
    }

    const name = typeof displayName === 'string' && displayName.trim() && !displayName.includes('\0') ? displayName : app;
    const allow = '允许本次会话';
    const always = permissionStore.persistentAvailable ? '始终允许' : undefined;
    const question = `允许本次 DSH 会话通过 Codex Computer Use 读取和操作应用“${name}”吗？`;
    const detail = `应用标识为 ${app}。授权包括窗口截图、读取控件、鼠标和键盘操作。发送、删除和付款等仍需当次确认。`;
    const chosen = await askUserChoice(ctx, exec, {
      idPrefix: 'cxu-app', header: '应用授权', approve: allow, reject: '拒绝', always,
      subject: { name, icon: SUBJECT_ICONS.app }, question, detail,
      display: {
        question: { zh: question, en: `Allow this DSH conversation to use ${name} through Codex Computer Use?` },
        detail: { zh: detail, en: `Application ID: ${app}. Access includes screenshots, controls, mouse and keyboard input. Sending, deleting and payments still require confirmation.` },
        approve: { zh: allow, en: 'Allow for conversation' },
      },
    }, { approvalTimeoutMs: config.computer?.approvalTimeoutMs ?? config.approvalTimeoutMs });
    checkAbort();
    if (always && chosen === always) await permissionStore.grantAppAlways({ id: app, name }, { signal: exec?.signal });
    else if (chosen === allow) await permissionStore.grantAppSession(sessionId, { id: app, name }, { signal: exec?.signal });
    else return false;
    checkAbort();
    return true;
  };
  approve.clear = sessionId => permissionStore.clearSession(sessionId);
  approve.store = permissionStore;
  return approve;
}
