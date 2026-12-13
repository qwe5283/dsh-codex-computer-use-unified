import { canonicalOverlayLocale, normalizeOverlayAccent, resolveEffectiveOverlay } from '../computer/overlay-config.mjs';
import { authorizeWebRoute } from './route-auth.mjs';

const MAX_STATE_BYTES = 4 * 1024;

export function createUiState() {
  let state = Object.freeze({});
  return {
    get: () => state,
    update(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected a UI state object');
      const next = { ...state };
      if (Object.hasOwn(value, 'locale')) {
        const locale = typeof value.locale === 'string' && value.locale.length <= 32 && canonicalOverlayLocale(value.locale);
        if (!locale) throw new TypeError('Invalid UI locale');
        next.locale = locale;
      }
      if (Object.hasOwn(value, 'colorScheme')) {
        if (!['light', 'dark'].includes(value.colorScheme)) throw new TypeError('Invalid UI color scheme');
        next.colorScheme = value.colorScheme;
      }
      if (Object.hasOwn(value, 'hostAccentColor')) {
        const accent = value.hostAccentColor === null ? null : normalizeOverlayAccent(value.hostAccentColor);
        if (accent === undefined) throw new TypeError('Invalid host accent color');
        next.hostAccentColor = accent;
      }
      state = Object.freeze(next);
      return state;
    },
  };
}

async function readStateBody(req) {
  if (Number(req.headers['content-length']) > MAX_STATE_BYTES) throw new Error('UI state body is too large');
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > MAX_STATE_BYTES) throw new Error('UI state body is too large');
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length)));
}

function overlaySnapshot(config, state) {
  const { enabled, accentColor, locale, direction } = resolveEffectiveOverlay(config, state);
  return { enabled, accentColor, locale, direction };
}

function sendJson(res, data) {
  return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
}

export function registerUiAssetRoutes(ctx, runtime) {
  const { config, uiState } = runtime;
  const snapshot = () => overlaySnapshot(config, uiState.get());

  function route(path, method, handle) {
    const register = () => ctx.webServer.register({
      kind: 'exact', path, auth: 'required',
      async handler(req, res, peer) {
        const auth = authorizeWebRoute(ctx.connection, req, peer, { requireOwner: true });
        res.setHeader('cache-control', 'no-store');
        if (auth.rejected !== undefined) return res.writeHead(auth.rejected).end();
        if (req.method !== method) return res.writeHead(405, { allow: method }).end();
        return handle(req, res);
      },
    });
    if (ctx.effect) ctx.effect(register, `cxu: ${path}`);
    else register();
  }

  route('/cxu/ui-config/v1', 'GET', async (_req, res) => sendJson(res, { version: 1, overlay: snapshot() }));

  route('/cxu/ui-state/v1', 'POST', async (req, res) => {
    try {
      uiState.update(await readStateBody(req));
    } catch {
      req.resume();
      return res.writeHead(400).end();
    }
    return sendJson(res, { overlay: snapshot() });
  });
}
