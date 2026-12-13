import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { resolveConfig } from '../src/config.mjs';
import { createUiState, registerUiAssetRoutes } from '../src/host/ui-assets.mjs';

const JSON_OK = { 'content-type': 'application/json' };
const CONFIG_PATH = '/cxu/ui-config/v1';
const STATE_PATH = '/cxu/ui-state/v1';
const LEGACY_ASSET_PATH = '/cxu/local-asset/v1';

async function httpFixture(t, options = {}) {
  const routes = new Map();
  const uiState = createUiState();
  const config = resolveConfig(options.config);
  const ctx = {
    connection: { requestRejection(req) {
      if (req.headers.origin === 'https://untrusted.invalid') return 403;
      return req.headers.authorization === 'test-owner' ? undefined : 401;
    } },
    webServer: { register(route) {
      assert.equal(route.kind, 'exact');
      routes.set(route.path, route.handler);
      return () => routes.delete(route.path);
    } },
  };
  registerUiAssetRoutes(ctx, { config, uiState });
  const server = createServer((req, res) => {
    const handle = routes.get(new URL(req.url, 'http://localhost').pathname);
    if (!handle) return res.writeHead(404).end();
    handle(req, res).catch(() => res.writeHead(500).end());
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  function call(path, { method = 'GET', headers = {}, chunks = [] } = {}) {
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port: server.address().port, path, method,
        headers: { authorization: 'test-owner', ...headers },
      }, res => {
        const parts = [];
        res.on('data', part => parts.push(part));
        res.on('error', reject);
        res.on('end', () => {
          const body = Buffer.concat(parts);
          resolve({ status: res.statusCode, headers: res.headers, body, json: () => JSON.parse(body.toString()) });
        });
      });
      req.on('error', reject);
      for (const chunk of chunks) req.write(chunk);
      req.end();
    });
  }
  const post = (data, headers) => call(STATE_PATH, { method: 'POST', headers: { ...JSON_OK, ...headers }, chunks: [JSON.stringify(data)] });
  return { call, post, routes, uiState };
}

function assertStatus(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers['cache-control'], 'no-store');
}

test('default GET ui-config returns trimmed overlay payload and does not register local-asset route', async t => {
  const { call, routes } = await httpFixture(t);
  assert.deepEqual([...routes.keys()], [CONFIG_PATH, STATE_PATH]);
  const response = await call(CONFIG_PATH);
  assertStatus(response, 200);
  assert.equal(response.headers['content-type'], 'application/json');
  const actual = response.json();
  assert.deepEqual(actual, {
    version: 1,
    overlay: { enabled: true, accentColor: '#339cff', locale: actual.overlay.locale, direction: actual.overlay.direction },
  });
  assert(actual.overlay.locale);
  assert.equal((await call(`${LEGACY_ASSET_PATH}?kind=computer-sprite`)).status, 404);
});

test('all UI routes check authentication before method, body, or state changes', async t => {
  const { call, post, uiState } = await httpFixture(t);
  for (const [headers, status] of [[{ authorization: '' }, 401], [{ origin: 'https://untrusted.invalid' }, 403]]) {
    assertStatus(await call(CONFIG_PATH, { method: 'PUT', headers }), status);
    assertStatus(await post({ locale: 'ar-SA' }, headers), status);
  }
  assert.deepEqual(uiState.get(), {});
  const wrongState = await call(STATE_PATH);
  assertStatus(wrongState, 405);
  assert.equal(wrongState.headers.allow, 'POST');
  const wrongConfig = await call(CONFIG_PATH, { method: 'HEAD' });
  assertStatus(wrongConfig, 405);
  assert.equal(wrongConfig.headers.allow, 'GET');
});

test('POST UI state merges validated fields while the effective overlay keeps the default Codex blue', async t => {
  const { call, post, uiState } = await httpFixture(t);
  const ar = await post({ locale: 'ar-sa', colorScheme: 'dark', hostAccentColor: '#A9B8C7', unknown: true });
  assertStatus(ar, 200);
  assert.deepEqual(ar.json(), { overlay: { enabled: true, accentColor: '#339cff', locale: 'ar-SA', direction: 'rtl' } });
  assert.deepEqual(uiState.get(), { locale: 'ar-SA', colorScheme: 'dark', hostAccentColor: '#a9b8c7' });
  const en = await post({ locale: 'en-US' });
  assert.deepEqual(en.json().overlay, { enabled: true, accentColor: '#339cff', locale: 'en-US', direction: 'ltr' });
  const clear = await post({ hostAccentColor: null });
  assert.deepEqual(clear.json().overlay, en.json().overlay);
  const after = await call(CONFIG_PATH);
  assertStatus(after, 200);
  assert.deepEqual(after.json(), { version: 1, overlay: clear.json().overlay });
  const explicit = await httpFixture(t, { config: { computer: { overlay: { accentColor: '#ab12cd' } } } });
  const overridden = await explicit.post({ locale: 'en-US', hostAccentColor: '#A9B8C7' });
  assertStatus(overridden, 200);
  assert.deepEqual(overridden.json().overlay, { enabled: true, accentColor: '#ab12cd', locale: 'en-US', direction: 'ltr' });
});

test('POST UI state rejects invalid JSON, invalid fields and oversized streams without partial updates', async t => {
  const { call, post, uiState } = await httpFixture(t);
  assertStatus(await post({ locale: 'en-US' }), 200);
  for (const value of [null, [], 3, 'state', { locale: 'en_US' }, { locale: 1 }, { locale: 'en-x-12345678-12345678-12345678-12345678' },
    { locale: 'ar-SA', colorScheme: 'system' }, { hostAccentColor: '#AABBCC\n' }, { hostAccentColor: ' #AABBCC' }, { hostAccentColor: '#abc' }]) {
    assertStatus(await post(value), 400);
  }
  for (const chunks of [[], ['{broken'], [Buffer.from([0xff])], [' '.repeat(2048), ' '.repeat(2049)]]) {
    assertStatus(await call(STATE_PATH, { method: 'POST', headers: JSON_OK, chunks }), 400);
  }
  assertStatus(await call(STATE_PATH, { method: 'POST', headers: { 'content-length': 4097 }, chunks: [' '.repeat(4097)] }), 400);
  assert.deepEqual(uiState.get(), { locale: 'en-US' });
  assertStatus(await call(STATE_PATH, { method: 'POST', chunks: [' '.repeat(4094), '{}'] }), 200);
});

test('UI routes support DSH 0.3 connection without requestRejection via peer or admit', async () => {
  const routes = new Map();
  const uiState = createUiState();
  const config = resolveConfig();
  const ctx = {
    connection: {
      admit(req) {
        if (req.headers.rejected) return { rejection: req.headers.rejected };
        return { peer: { principal: { kind: req.headers.role ?? 'owner' } } };
      },
    },
    webServer: { register(route) {
      assert.equal(route.kind, 'exact');
      assert.equal(route.auth, 'required');
      routes.set(route.path, route.handler);
      return () => routes.delete(route.path);
    } },
  };
  registerUiAssetRoutes(ctx, { config, uiState });
  const run = async (path, { method = 'GET', headers = {}, peer } = {}) => {
    const req = { method, headers, resume() {} };
    const res = {
      headers: {}, setHeader(k, v) { this.headers[k] = v; },
      writeHead(status, extra) { this.status = status; Object.assign(this.headers, extra); return this; },
      end(body) { this.body = body ? JSON.parse(body) : undefined; },
    };
    await routes.get(path)(req, res, peer);
    return res;
  };
  assert.equal((await run(CONFIG_PATH, { peer: { principal: { kind: 'owner' } } })).status, 200);
  assert.equal((await run(CONFIG_PATH, { peer: { principal: { kind: 'guest' } } })).status, 403);
  assert.equal((await run(CONFIG_PATH, { headers: { rejected: 401 } })).status, 401);
  assert.equal((await run(CONFIG_PATH)).status, 200);
});
