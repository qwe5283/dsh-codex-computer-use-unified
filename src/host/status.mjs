import { discoverCodexCli, discoverSky, inspectBrowserEnvironment } from '../shared/discovery.mjs';
import { sanitizeDiagnosticText } from '../shared/logging.mjs';
import { buildFrameRef } from './screenshots.mjs';

const short = value => typeof value === 'string' && value.trim()
  ? sanitizeDiagnosticText(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)
  : undefined;
const finite = value => typeof value === 'number' && Number.isFinite(value);

function cursorMeta(cursor) {
  if (!cursor || !finite(cursor.x) || !finite(cursor.y) || !finite(cursor.width) || !finite(cursor.height)
    || cursor.width <= 0 || cursor.height <= 0 || cursor.x < 0 || cursor.y < 0
    || cursor.x > cursor.width || cursor.y > cursor.height) return undefined;
  return { x: cursor.x, y: cursor.y, width: cursor.width, height: cursor.height };
}

function actionDetail(action, args) {
  if (action === 'scroll') {
    const direction = typeof args.direction === 'string' ? args.direction.trim().toLowerCase() : undefined;
    if (['up', 'down', 'left', 'right'].includes(direction)) return direction;
    const x = finite(args.scroll_x) ? args.scroll_x : 0;
    const y = finite(args.scroll_y) ? args.scroll_y : 0;
    if (x || y) {
      if (Math.abs(y) >= Math.abs(x)) return y < 0 ? 'up' : 'down';
      return x < 0 ? 'left' : 'right';
    }
    return undefined;
  }
  return short(args.text ?? args.key ?? args.secondary_action ?? args.value);
}

function previewDetail(value) {
  if (typeof value === 'string' && /^https?:\/\//i.test(value.trim())) {
    const url = URL.parse(value);
    if (url && url.origin.length <= 160) return url.origin;
  }
  return short(value);
}

export function buildCardMeta({ surface, action, args = {}, value = {}, extras = {} }) {
  if (!['computer', 'browser'].includes(surface)) throw new TypeError('Invalid card surface');
  const browser = surface === 'browser';
  const handoff = browser ? value?.handoff : null;
  const app = browser ? short(extras.app) ?? short(value?.browser?.name) : short(value?.window?.app ?? args?.app);
  const detail = (browser ? previewDetail(extras.detail) : undefined) ?? short(handoff?.detail) ?? actionDetail(action || args.action, args);
  const frameRef = buildFrameRef(value?.screenshots) ?? (browser ? buildFrameRef([{ attachment: extras.frameRef }]) : undefined);
  const cursor = cursorMeta(value?.cursor ?? (browser ? extras.cursor : undefined));
  const reason = ['authentication', 'captcha', 'other'].includes(handoff?.reason) ? handoff.reason : 'other';
  return {
    cxu: {
      version: 1,
      surface,
      action: String(action || args?.action || 'unknown'),
      status: handoff ? 'handoff' : 'completed',
      ...(app ? { app } : {}),
      ...(detail ? { detail } : {}),
      ...(handoff ? { handoff: { kind: 'user-action-required', reason, ...(short(handoff.detail) ? { detail: short(handoff.detail) } : {}) } } : {}),
      ...(frameRef ? { frameRef } : {}),
      ...(cursor ? { cursor } : {}),
    },
  };
}

export async function getComputerStatus({ config, computerPool, sessionId = null, lifecycle }) {
  let runtime = null;
  let cliPath = null;
  let runtimeError = null;
  let cliError = null;
  try {
    runtime = await discoverSky({ skyDir: config.computer.skyDir });
    cliPath = await discoverCodexCli({
      codexPath: config.computer.codexPath,
      packageCodexPath: runtime.packageCodexPath,
      codexCliPathHint: process.env.CODEX_CLI_PATH,
    });
  } catch (error) {
    if (runtime) cliError = error.message;
    else runtimeError = error.message;
  }
  return {
    runtime_found: Boolean(runtime),
    runtime_loaded: false,
    native_call_verified: false,
    platform: process.platform,
    ...(runtime ? { runtime_version: runtime.version, runtime_path: runtime.root, runtime_source: runtime.source } : {}),
    ...(cliPath ? { codex_cli_path: cliPath } : {}),
    ...(runtimeError ? { runtime_error: runtimeError } : {}),
    ...(cliError ? { codex_cli_error: cliError } : {}),
    worker: computerPool.getStatus(),
    ...(sessionId && lifecycle?.isComputerStopped(sessionId, lifecycle.activeTurns.get(sessionId))
      ? { turn_stopped: true } : {}),
    note: runtime && cliPath
      ? '已定位本机 Computer Use 运行时；当前查询未启动 worker 或访问桌面。请用 list_windows 验证原生连接。'
      : '本机 Computer Use 运行时或 codex.exe 尚未就绪。',
  };
}

export async function getBrowserStatus({ config, browserPool, sessionId = null, inspect = inspectBrowserEnvironment }) {
  const environment = await inspect({ browserDesktopDir: config.browser.browserDesktopDir });
  return { ...environment, worker: browserPool.getSessionStatus(sessionId) };
}
