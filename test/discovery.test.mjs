import assert from 'node:assert/strict';
import test from 'node:test';
import { join, resolve } from 'node:path';
import { discoverBrowserDesktop, discoverCodexCli, discoverCodexPackage, discoverOaiPackages, discoverSky, inspectBrowserEnvironment, inspectUnifiedEnvironment } from '../src/shared/discovery.mjs';

function fixture() {
  const root = resolve('test', 'virtual-discovery');
  const homeDir = join(root, 'home');
  const localAppData = join(homeDir, 'AppData', 'Local');
  const entries = new Map();
  const operations = [];
  const missing = () => Object.assign(new Error('fixture path missing'), { code: 'ENOENT' });
  function entry(path, content, dir = false, mtimeMs = 1) {
    entries.set(path, { path, content, mtimeMs, isDirectory: () => dir, isFile: () => !dir });
  }
  function log(type, path) {
    assert.ok(!path.toLowerCase().startsWith(join(homeDir, '.codex').toLowerCase()), `Attempted forbidden ${type} at ${path}`);
    operations.push([type, path]);
  }
  const fs = {
    async stat(path) { log('stat', path); if (!entries.has(path)) throw missing(); return entries.get(path); },
    async readFile(path) { log('readFile', path); if (!entries.has(path)) throw missing(); return JSON.stringify(entries.get(path).content); },
    async readdir(path, options) {
      log('readdir', path);
      if (path === '\\\\.\\pipe\\') return ['codex-browser-use-demo', 'unrelated'];
      if (!entries.has(path)) throw missing();
      const full = join(path, '_').slice(0, -1);
      const children = [...entries.values()].filter(item => item.path.startsWith(full) && !/[\\/]/.test(item.path.slice(full.length)));
      return options?.withFileTypes ? children.map(item => ({ ...item, name: item.path.slice(full.length) })) : children;
    },
  };
  return { root, entry, entries, operations, options: { homeDir, localAppData, fs, env: {}, platform: 'win32' } };
}

function putPackage(entry, cuaNodeDir, name, version) {
  const dir = join(cuaNodeDir, 'bin', 'node_modules', '@oai', name);
  const exports = { '.': './client.mjs',
    ...(['browser-desktop', 'sky'].includes(name) ? { './service': './service.mjs' } : {}),
    ...(name === 'sky' ? { './repl': './repl.mjs' } : {}),
    ...(name === 'cua' ? { './tinyskyAlt': './tinysky-alt.mjs' } : {}),
  };
  entry(join(dir, 'package.json'), { name: `@oai/${name}`, version, exports });
  for (const file of Object.values(exports)) entry(join(dir, file), '');
  return dir;
}

test('Store discovery is dynamic and resolves the four packages with version and install fingerprint', async () => {
  const { root, entry, options } = fixture();
  let version = '26.1.1';
  options.getCodexPackage = async () => ({ InstallLocation: join(root, `Codex_${version}`), Version: version, PackageFullName: `Codex_${version}_x64` });
  const first = await discoverCodexPackage(options);
  assert.equal(first.packageVersion, version);
  assert.equal(first.installLocation, join(root, `Codex_${version}`));
  assert.equal(first.resourcesDir, join(first.installLocation, 'app', 'resources'));
  assert.equal(first.openaiBundledPluginsDir, join(first.resourcesDir, 'plugins', 'openai-bundled', 'plugins'));
  for (const name of ['sky', 'browser-desktop', 'cua', 'cua-repl']) putPackage(entry, first.cuaNodeDir, name, `${version}-${name}`);
  entry(first.cuaNodeDir, null, true);
  entry(first.packageCodexPath, '');
  const all = await discoverOaiPackages(options);
  assert.deepEqual(all.errors, {});
  assert.equal(all.cuaNodeDir, first.cuaNodeDir);
  assert.equal(all.packages.sky.packageCodexPath, first.packageCodexPath);
  assert.equal(all.packages.sky.serviceEntry, join(all.packages.sky.root, 'service.mjs'));
  assert.equal(all.packages.sky.replEntry, join(all.packages.sky.root, 'repl.mjs'));
  assert.equal(all.packages.cua.tinySkyEntry, join(all.packages.cua.root, 'tinysky-alt.mjs'));
  assert.equal(all.packages['cua-repl'].version, `${version}-cua-repl`);
  assert.equal((await inspectUnifiedEnvironment({ ...options, queryReg: async () => null })).computer.codexCliPath, first.packageCodexPath);
  version = '26.1.2';
  const next = await discoverCodexPackage(options);
  putPackage(entry, next.cuaNodeDir, 'sky', 'new-sky');
  const sky = await discoverSky(options);
  assert.equal(sky.version, 'new-sky');
  assert.equal(sky.installLocation, next.installLocation);
  assert.equal(sky.packageVersion, version);
});

test('falls back to latest extracted runtime and respects explicit overrides', async () => {
  const { entry, options } = fixture();
  const base = join(options.localAppData, 'OpenAI', 'Codex', 'runtimes', 'cua_node');
  const previous = join(base, '26.0');
  const newest = join(base, '26.1');
  entry(base, null, true);
  entry(previous, null, true, 1);
  entry(newest, null, true, 2);
  putPackage(entry, newest, 'browser-desktop', 'newer');
  const explicit = putPackage(entry, previous, 'browser-desktop', 'older');
  assert.equal((await discoverBrowserDesktop({ ...options, codexPackage: null })).version, 'newer');
  assert.equal((await discoverBrowserDesktop({ ...options, browserDesktopDir: explicit })).version, 'older');
  await assert.rejects(discoverBrowserDesktop({ ...options, browserDesktopDir: 'does-not-exist' }), { code: 'RUNTIME_DISCOVERY_FAILED' });
});

test('CLI priority is explicit, Store then read-only hint and discovery skips .codex', async () => {
  const { root, entry, options, operations } = fixture();
  const explicit = join(root, 'explicit.exe');
  const store = join(root, 'store.exe');
  const hint = join(root, 'hint.exe');
  for (const path of [explicit, store, hint]) entry(path, '');
  assert.equal(await discoverCodexCli({ ...options, codexPath: explicit, codexCliPathHint: hint, packageCodexPath: store }), explicit);
  assert.equal(await discoverCodexCli({ ...options, codexCliPathHint: hint, packageCodexPath: store }), store);
  assert.equal(await discoverCodexCli({ ...options, codexCliPathHint: hint, packageCodexPath: join(root, 'missing.exe') }), hint);
  const forbidden = join(options.homeDir, '.codex', 'codex.exe');
  await assert.rejects(discoverCodexCli({ ...options, codexPath: forbidden, packageCodexPath: store }), { code: 'RUNTIME_DISCOVERY_FAILED' });
  await assert.rejects(discoverSky({ ...options, skyDir: join(options.homeDir, '.codex') }), { code: 'RUNTIME_DISCOVERY_FAILED' });
  assert.ok(operations.every(([, path]) => !path.includes('.codex')));
});

test('browser diagnostics retain Chrome, Edge fallback, extension state and active pipe shape', async () => {
  const { root, entry, options } = fixture();
  const id = 'hehggadaopoacecdllhhajmbjkdcmajg';
  for (const [vendor, browser, state] of [['Google', 'Chrome', 1], ['Microsoft', 'Edge', 0]]) {
    const userData = join(options.localAppData, vendor, browser, 'User Data');
    entry(userData, null, true);
    entry(join(userData, 'Local State'), { profile: { info_cache: { Default: { name: 'Test' } } } });
    entry(join(userData, 'Default', 'Secure Preferences'), { extensions: { settings: { [id]: { state, manifest: { version: '1.2' } } } } });
  }
  const name = 'com.openai.codexextension';
  const manifestPath = join(root, 'host.json');
  entry(manifestPath, { name, type: 'stdio', path: 'host.exe', allowed_origins: [`chrome-extension://${id}/`] });
  entry(join(root, 'host.exe'), '');
  const result = await inspectBrowserEnvironment({ ...options, codexPackage: null,
    queryReg: async value => value === `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${name}` ? manifestPath : null,
  });
  assert.deepEqual(result.readyBrowsers, ['chrome']);
  assert.equal(result.browsers.edge.nativeHost.viaChromeFallback, true);
  assert.equal(result.browsers.edge.extensions[0].enabled, false);
  assert.equal(result.browsers.chrome.extensions[0].profileName, 'Test');
  assert.deepEqual(result.activeExtensionPipes, ['\\\\.\\pipe\\codex-browser-use-demo']);
  assert.equal(result.liveBrowserVerified, false);
});
