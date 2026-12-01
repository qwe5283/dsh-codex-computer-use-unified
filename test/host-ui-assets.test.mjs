import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { resolveConfig } from '../src/config.mjs';
import { createUiState, registerUiAssetRoutes } from '../src/host/ui-assets.mjs';
import { locateLocalCodexAssets, readAsarFile, readAsarIndex } from '../src/shared/asar-reader.mjs';
import { discoverCodexPackage } from '../src/shared/discovery.mjs';

const SPRITE = Buffer.from('RIFF\x04\x00\x00\x00WEBP');
const REGULAR = Buffer.from('wOF2 synthetic regular');
const MEDIUM = Buffer.from('wOF2 synthetic medium');
const EMPTY_ASSETS = { available: false, sprite: false, fonts: [] };
const JSON_OK = { 'content-type': 'application/json' };
const ASSET_PATH = '/cxu/local-asset/v1';
const CONFIG_PATH = '/cxu/ui-config/v1';
const STATE_PATH = '/cxu/ui-state/v1';

function archive(files, ...payloads) {
  const json = Buffer.from(JSON.stringify({ files }));
  const pickleSize = 8 + Math.ceil(json.length / 4) * 4;
  const header = Buffer.alloc(8 + pickleSize);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(pickleSize, 4);
  header.writeUInt32LE(pickleSize - 4, 8);
  header.writeUInt32LE(json.length, 12);
  json.copy(header, 16);
  return Buffer.concat([header, ...payloads]);
}

async function fixture(t) {
  const temporary = await fs.mkdtempDisposable(join(tmpdir(), 'cxu-asar-'));
  t.after(() => temporary.remove());
  const path = join(temporary.path, 'app', 'resources', 'app.asar');
  await fs.mkdir(dirname(path), { recursive: true });
  return { root: temporary.path, path, options: { platform: 'win32', getPackageLocation: () => temporary.path } };
}

async function assetFixture(t) {
  const f = await fixture(t);
  const files = { webview: { files: { assets: { files: {
    'computer.test_1.webp': { size: SPRITE.length, offset: '0' },
    'OpenAISans-Regular.test-2.woff2': { size: REGULAR.length, offset: String(SPRITE.length) },
    'OpenAISans-Medium.test-3.woff2': { size: MEDIUM.length, unpacked: true },
    'OpenAISans-Semibold.test-4.woff2': { size: 3, unpacked: true },
    'OpenAISans-Bold.test.woff2': { size: 1, offset: '0' },
    'computer.webp': { size: 1, offset: '0' },
    'other.webp': { size: 1, offset: '0' },
  } } } } };
  await fs.writeFile(f.path, archive(files, SPRITE, REGULAR));
  const unpacked = join(`${f.path}.unpacked`, 'webview', 'assets', 'OpenAISans-Medium.test-3.woff2');
  await fs.mkdir(dirname(unpacked), { recursive: true });
  await fs.writeFile(unpacked, MEDIUM);
  return f;
}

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
  registerUiAssetRoutes(ctx, { config, uiState, localAssetOptions: options.assets });
  const server = createServer((req, res) => {
    const handle = routes.get(new URL(req.url, 'http://localhost').pathname);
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
  return { call, post, uiState };
}

function assertStatus(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers['cache-control'], 'no-store');
}

test('ASAR reads Chromium Pickle headers, packed ranges and unpacked files without changing them', async t => {
  const f = await assetFixture(t);
  const index = await readAsarIndex(f.path);
  assert(index.dataOffset > 16);
  assert.equal(index.size - index.dataOffset, SPRITE.length + REGULAR.length);
  const assets = await locateLocalCodexAssets(f.options);
  assert.equal(assets.asarPath, f.path);
  assert.deepEqual(Object.keys(assets.members), ['computer-sprite', 'font-regular', 'font-medium']);
  for (const [kind, content] of [['computer-sprite', SPRITE], ['font-regular', REGULAR], ['font-medium', MEDIUM]]) {
    assert.deepEqual(await readAsarFile(f.path, assets.members[kind]), content);
  }
  assert.equal(await readAsarFile(f.path, 'webview/assets/missing.webp'), null);
  assert.equal(await readAsarFile(f.path, 'webview/assets'), null);
  await assert.rejects(readAsarFile(f.path, assets.members['computer-sprite'], { maxBytes: SPRITE.length - 1 }), /member size/);
});

test('ASAR caches the index by path, mtime and size and reparses it after replacement', async t => {
  const f = await fixture(t);
  const buffer = name => archive({ [name]: { size: 1, offset: '0' } }, Buffer.from('x'));
  await fs.writeFile(f.path, buffer('old'));
  let headers = 0;
  const io = { ...fs, async open(path, flag) {
    assert.equal(flag, 'r');
    const file = await fs.open(path, flag);
    return {
      stat: () => file.stat(), close: () => file.close(),
      read(...args) { if (args[3] === 16) headers += 1; return file.read(...args); },
    };
  } };
  const options = { fs: io };
  const [first, second] = await Promise.all([readAsarIndex(f.path, options), readAsarIndex(f.path, options)]);
  assert.equal(first, second);
  assert.deepEqual(await readAsarFile(f.path, 'old', options), Buffer.from('x'));
  assert.equal(headers, 1);
  await fs.writeFile(f.path, buffer('new'));
  const updatedTime = new Date(Date.now() + 2000);
  await fs.utimes(f.path, updatedTime, updatedTime);
  const updated = await readAsarIndex(f.path, options);
  assert.equal(updated.size, first.size);
  assert.deepEqual(Object.keys(updated.files), ['new']);
  assert.equal(headers, 2);
  await fs.writeFile(f.path, buffer('longer-member'));
  await fs.utimes(f.path, updatedTime, updatedTime);
  const larger = await readAsarIndex(f.path, options);
  assert(larger.size > updated.size);
  assert.deepEqual(Object.keys(larger.files), ['longer-member']);
  assert.equal(headers, 3);
});

test('ASAR rejects malformed Pickles, unsafe member offsets and non-file entries', async t => {
  const f = await fixture(t);
  const invalidHeader = archive({});
  invalidHeader.writeUInt32LE(33 * 1024 * 1024, 4);
  for (const invalid of [invalidHeader, Buffer.alloc(15), archive({}).subarray(0, 17), archive([])]) {
    await fs.writeFile(f.path, invalid);
    await assert.rejects(readAsarIndex(f.path));
  }
  const invalidJson = archive({});
  invalidJson[16] = 0xff;
  await fs.writeFile(f.path, invalidJson);
  await assert.rejects(readAsarIndex(f.path));
  await fs.writeFile(f.path, archive({
    neg: { size: 1, offset: '-1' }, past: { size: 1, offset: 2 }, asString: { size: 1, offset: '1e0' },
    huge: { size: 2 * 1024 * 1024 + 1, offset: 0 }, fractional: { size: 0.5, offset: 0 },
    fake: { size: 1, offset: 0, unpacked: 'false' }, link: { link: 'outside' },
  }, Buffer.from('x')));
  for (const key of ['neg', 'past', 'asString', 'huge', 'fractional', 'fake']) await assert.rejects(readAsarFile(f.path, key), /ASAR/);
  assert.equal(await readAsarFile(f.path, 'link'), null);
  assert.equal(await readAsarFile(f.path, 'constructor'), null);
});

test('ASAR rejects protected paths and Windows member aliases before I/O and rejects unpacked junctions', async t => {
  const f = await fixture(t);
  const noIo = new Proxy({}, { get() { assert.fail('unsafe path reached filesystem'); } });
  for (const member of ['../x', 'a/../x', '/x', 'a\\x', 'a/.CODEX/x', 'a/aux.txt', 'a/file:stream', 'a/file.']) {
    await assert.rejects(readAsarFile(f.path, member, { fs: noIo }), /Unsafe ASAR member path/);
  }
  for (const asarPath of [join(f.root, '.CODEX', 'app.asar'), `${f.root}/.codex/../app.asar`]) {
    await assert.rejects(readAsarIndex(asarPath, { fs: noIo }), /Unsafe ASAR path/);
  }
  if (process.platform === 'win32') {
    for (const alias of [`\\\\?\\${f.path}`, `${f.path}:stream`, `${f.path}.`, join(f.root, 'FOO~1', 'app.asar')]) {
      await assert.rejects(readAsarIndex(alias, { fs: noIo }), /Unsafe Windows ASAR path/);
    }
  }
  await fs.writeFile(f.path, archive({ 'file.bin': { size: 1, unpacked: true } }));
  const outside = join(f.root, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(join(outside, 'file.bin'), 'x');
  await fs.symlink(outside, `${f.path}.unpacked`, 'junction');
  await assert.rejects(readAsarFile(f.path, 'file.bin'), /ordinary directories/);
});

test('installed Codex asset availability is checked read-only when Codex is present', async t => {
  const codex = await discoverCodexPackage();
  if (!codex) return t.skip('Codex package is not installed');
  const assets = await locateLocalCodexAssets({ getCodexPackage: () => codex });
  assert(assets);
  const sprite = await readAsarFile(assets.asarPath, assets.members['computer-sprite']);
  assert.equal(sprite.toString('ascii', 0, 4), 'RIFF');
  assert.equal(sprite.toString('ascii', 8, 12), 'WEBP');
  for (const kind of ['font-regular', 'font-medium', 'font-semibold']) {
    const bytes = await readAsarFile(assets.asarPath, assets.members[kind]);
    assert.equal(bytes.toString('ascii', 0, 4), 'wOF2');
  }
});

test('default GET config returns a path-free overlay and disabled assets cause zero discovery or reads', async t => {
  let discovery = 0, reads = 0;
  const { call } = await httpFixture(t, { assets: {
    platform: 'win32', getCodexPackage() { discovery += 1; },
    fs: new Proxy({}, { get() { reads += 1; } }),
  } });
  const response = await call(CONFIG_PATH);
  assertStatus(response, 200);
  assert.equal(response.headers['content-type'], 'application/json');
  const actual = response.json();
  assert.deepEqual(actual, {
    version: 1, appearance: 'codex', useLocalCodexAssets: false,
    overlay: { enabled: true, accentColor: '#339cff', locale: actual.overlay.locale, direction: actual.overlay.direction },
    localAssets: EMPTY_ASSETS,
  });
  assert(actual.overlay.locale);
  for (const query of ['', '?kind=invalid', '?kind=computer-sprite']) assertStatus(await call(`${ASSET_PATH}${query}`), 404);
  assert.equal(discovery, 0);
  assert.equal(reads, 0);
});

test('all UI routes check authentication before method, body, state changes or disk work', async t => {
  const f = await assetFixture(t);
  let discovery = 0;
  const { call, post, uiState } = await httpFixture(t, {
    config: { assets: { useLocalCodexAssets: true } },
    assets: { ...f.options, getPackageLocation() { discovery += 1; return f.root; } },
  });
  for (const [headers, status] of [[{ authorization: '' }, 401], [{ origin: 'https://untrusted.invalid' }, 403]]) {
    assertStatus(await call(CONFIG_PATH, { method: 'PUT', headers }), status);
    assertStatus(await post({ locale: 'ar-SA' }, headers), status);
    assertStatus(await call(`${ASSET_PATH}?kind=computer-sprite`, { headers }), status);
  }
  assert.deepEqual(uiState.get(), {});
  assert.equal(discovery, 0);
  assertStatus(await call(STATE_PATH), 405);
  assertStatus(await call(CONFIG_PATH, { method: 'HEAD' }), 405);
  assertStatus(await call(ASSET_PATH, { method: 'POST' }), 405);
});

test('POST UI state merges validated fields while the effective overlay keeps the default Codex blue', async t => {
  const { call, post, uiState } = await httpFixture(t, { config: { appearance: 'host' } });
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
  assert.equal(after.json().appearance, 'host');
  assert.deepEqual(after.json().overlay, clear.json().overlay);
  const explicit = await httpFixture(t, { config: { appearance: 'host', computer: { overlay: { accentColor: '#ab12cd' } } } });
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

test('enabled D2 serves whitelisted sprite and fonts, reports available keys and rejects missing kinds', async t => {
  const f = await assetFixture(t);
  let discovery = 0;
  const { call } = await httpFixture(t, { config: { assets: { useLocalCodexAssets: true } },
    assets: { ...f.options, getPackageLocation() { discovery += 1; return f.root; } },
  });
  for (const query of ['', '?kind=invalid', '?kind=../app.asar', '?kind=constructor', '?kind=computer-sprite&kind=font-medium']) {
    assertStatus(await call(`${ASSET_PATH}${query}`), 400);
  }
  assert.equal(discovery, 0);
  const config = await call(CONFIG_PATH);
  assertStatus(config, 200);
  assert.equal(config.json().useLocalCodexAssets, true);
  assert.deepEqual(config.json().localAssets, { available: true, sprite: true, fonts: ['regular', 'medium'] });
  assert(!config.body.toString().includes('app.asar'));
  for (const [kind, bytes, contentType] of [['computer-sprite', SPRITE, 'image/webp'],
    ['font-regular', REGULAR, 'font/woff2'], ['font-medium', MEDIUM, 'font/woff2']]) {
    const response = await call(`${ASSET_PATH}?kind=${kind}`);
    assertStatus(response, 200);
    assert.equal(response.headers['content-type'], contentType);
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(response.body, bytes);
  }
  assertStatus(await call(`${ASSET_PATH}?kind=font-semibold`), 404);
  await fs.writeFile(f.path, Buffer.from('broken'));
  assert.deepEqual((await call(CONFIG_PATH)).json().localAssets, EMPTY_ASSETS);
  assertStatus(await call(`${ASSET_PATH}?kind=computer-sprite`), 404);
});
