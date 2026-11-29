import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempDisposable, mkdir, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadSky } from '../src/computer/sky-loader.mjs';
import { INPUT_ACTIONS, READ_ACTIONS } from '../src/computer/controller.mjs';
import { ERROR_CODES } from '../src/shared/errors.mjs';
import { discoverCodexCli, discoverSky } from '../src/shared/discovery.mjs';

async function workspace(t) {
  const temporary = await mkdtempDisposable(join(tmpdir(), 'cxu-computer-runtime-'));
  t.after(() => temporary.remove());
  return temporary.path;
}

async function skyFixture(root, version) {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: '@oai/sky', version, main: 'index.mjs', exports: './index.mjs' }));
  const entry = join(root, 'index.mjs');
  await writeFile(entry, 'export const sky = {};\n');
  return entry;
}

const noPackage = { platform: 'win32', env: {}, codexPackage: null };
const runtimeFailure = { code: ERROR_CODES.RUNTIME_DISCOVERY_FAILED, stage: 'runtime_discovery', outcome: 'not_executed' };
const compatibleSky = () => ({ target: 'windows', ...Object.fromEntries(['close', ...READ_ACTIONS, ...INPUT_ACTIONS]
  .map(name => [name, () => assert.fail('加载不应调用桌面 API')])) });

test('显式 CLI 优先于包和提示，显式路径错误时返回结构化失败', async t => {
  const root = await workspace(t);
  const codexPath = join(root, 'codex-explicit.exe');
  const packageCodexPath = join(root, 'codex-package.exe');
  const codexCliPathHint = join(root, 'codex-hint.exe');
  for (const file of [codexPath, packageCodexPath, codexCliPathHint]) await writeFile(file, 'offline fixture');
  const options = { ...noPackage, codexPath, packageCodexPath, codexCliPathHint };
  assert.equal(await discoverCodexCli(options), codexPath);
  await assert.rejects(discoverCodexCli({ ...options, codexPath: 'codex.exe' }), runtimeFailure);
  await assert.rejects(discoverCodexCli({ ...options, codexPath: join(root, 'missing.exe') }), runtimeFailure);
  const invalid = join(root, 'codex.txt');
  await writeFile(invalid, 'offline fixture');
  await assert.rejects(discoverCodexCli({ ...options, codexPath: invalid }), runtimeFailure);
});

test('缺失包内 CLI 时仅使用已验证 Host 提示，忽略继承环境与 PATH', async t => {
  const root = await workspace(t);
  const cli = join(root, 'codex.exe');
  await writeFile(cli, 'offline fixture');
  const options = { ...noPackage, env: { CODEX_CLI_PATH: cli, DSH_CODEX_CLI_PATH: cli, Path: `"${root}"` },
    localAppData: root, packageCodexPath: join(root, 'missing.exe') };
  assert.equal(await discoverCodexCli({ ...options, codexCliPathHint: cli }), cli);
  await assert.rejects(discoverCodexCli(options), /未找到 codex.exe/);
  await assert.rejects(discoverCodexCli({ ...options, codexCliPathHint: 'codex.exe' }), runtimeFailure);
  await assert.rejects(discoverCodexCli({ ...options, codexCliPathHint: join(root, 'missing.exe') }), runtimeFailure);
});

test('优先使用当前 Desktop 安装包的 Sky 与配套 CLI', async t => {
  const root = await workspace(t);
  const packageLocation = join(root, 'OpenAI.Codex_current');
  const resources = join(packageLocation, 'app', 'resources');
  const skyRoot = join(resources, 'cua_node', 'bin', 'node_modules', '@oai', 'sky');
  const codexPath = join(resources, 'codex.exe');
  const entry = await skyFixture(skyRoot, '0.7.26');
  await writeFile(codexPath, 'offline fixture');
  const codexCliPathHint = join(root, 'inherited-codex.exe');
  await writeFile(codexCliPathHint, 'offline fixture');
  const options = { platform: 'win32', localAppData: join(root, 'empty'), env: {}, getPackageLocation: async () => packageLocation };
  const runtime = await discoverSky(options);
  assert.equal(runtime.root, skyRoot);
  assert.equal(runtime.entry, entry);
  assert.equal(runtime.version, '0.7.26');
  assert.equal(runtime.source, 'package');
  assert.equal(runtime.packageCodexPath, codexPath);
  assert.equal(await discoverCodexCli({ ...options, packageCodexPath: runtime.packageCodexPath, codexCliPathHint }), codexPath);
  assert.equal(await discoverCodexCli({ ...options, codexCliPathHint }), codexPath);
});

test('包内运行时不完整时按版本目录时间从提取目录回退，显式运行时优先', async t => {
  const root = await workspace(t);
  const extraction = join(root, 'local', 'OpenAI', 'Codex', 'runtimes', 'cua_node');
  const oldDir = join(extraction, 'old');
  const newDir = join(extraction, 'new');
  const suffix = ['bin', 'node_modules', '@oai', 'sky'];
  const extractedNew = join(newDir, ...suffix);
  const explicit = join(root, 'explicit-sky');
  await skyFixture(join(oldDir, ...suffix), '0.7.18');
  await skyFixture(extractedNew, '0.7.22');
  await mkdir(join(extraction, 'incomplete'));
  await utimes(oldDir, 100, 100);
  await utimes(newDir, 200, 200);
  await skyFixture(explicit, '0.7.5');
  const options = { platform: 'win32', localAppData: join(root, 'local'), env: {}, getPackageLocation: async () => join(root, 'incomplete') };
  const fallback = await discoverSky(options);
  assert.equal(fallback.root, extractedNew);
  assert.equal(fallback.source, 'extracted');
  const selected = await discoverSky({ ...options, skyDir: explicit, getPackageLocation: () => assert.fail('不应查询安装包') });
  assert.equal(selected.root, explicit);
  assert.equal(selected.version, '0.7.5');
  const fromEnvironment = await discoverSky({ ...options, env: { DSH_CODEX_SKY_DIR: explicit } });
  assert.equal(fromEnvironment.root, explicit);
});

test('不支持的系统和缺失运行时给出有操作提示的失败', async t => {
  await assert.rejects(discoverSky({ platform: 'linux' }), /Windows/);
  const root = await workspace(t);
  await assert.rejects(discoverSky({ ...noPackage, localAppData: root }), /未找到/);
});

test('loader 在导入本地文件 URL 前注入已验证 CLI 及私有 CODEX_HOME', async t => {
  const root = await workspace(t);
  const codexPath = join(root, 'codex explicit.exe');
  const codexCliPathHint = join(root, 'codex hint.exe');
  await writeFile(codexPath, 'offline fixture');
  await writeFile(codexCliPathHint, 'offline fixture');
  const entry = await skyFixture(join(root, 'sky fixture #1'), '0.7.26');
  const allowedRoot = join(root, 'data');
  const codexHome = join(allowedRoot, 'codex-home');
  const env = { DSH_CXU_COMPUTER_DATA_ROOT: allowedRoot };
  const sky = compatibleSky();
  const before = { CLI: process.env.CODEX_CLI_PATH, HOME: process.env.CODEX_HOME };
  const loaded = await loadSky({ skyDir: dirname(entry), codexPath, codexCliPathHint, codexHome }, {
    ...noPackage, env, async importModule(url) {
      assert.equal(url, pathToFileURL(entry).href);
      assert.equal(env.CODEX_CLI_PATH, codexPath);
      assert.equal(env.CODEX_HOME, codexHome);
      return { sky };
    },
  });
  assert.equal(loaded.sky, sky);
  assert.equal(loaded.runtime.codexCliPath, codexPath);
  assert.equal(loaded.runtime.source, 'explicit');
  assert.deepEqual({ CLI: process.env.CODEX_CLI_PATH, HOME: process.env.CODEX_HOME }, before);
});

test('loader 在任何发现或导入前拦截缺失、越界或用户默认 CODEX_HOME', async t => {
  const root = await workspace(t);
  const homeDir = join(root, 'user');
  const env = { DSH_CXU_COMPUTER_DATA_ROOT: join(root, 'data') };
  for (const codexHome of [undefined, 'relative-home', join(homeDir, '.CODEX', 'cache'), join(root, 'outside')]) {
    await assert.rejects(loadSky({ codexHome }, { env, homeDir, discoverSky: () => assert.fail('不应发现运行时') }),
      { code: ERROR_CODES.INVALID_ARGUMENT });
  }
  assert.deepEqual(Object.keys(env), ['DSH_CXU_COMPUTER_DATA_ROOT']);
});

test('loader 拒绝不兼容的 Sky API 和动态导入失败', async t => {
  const root = await workspace(t);
  const entry = await skyFixture(join(root, 'sky'), '0.7.26');
  const codexPath = join(root, 'codex.exe');
  await writeFile(codexPath, 'offline fixture');
  const config = { skyDir: dirname(entry), codexPath };
  const options = { ...noPackage, env: {} };
  for (const sky of [null, { ...compatibleSky(), target: 'linux' }, { ...compatibleSky(), click: undefined }]) {
    await assert.rejects(loadSky(config, { ...options, importModule: async () => ({ sky }) }), runtimeFailure);
  }
  await assert.rejects(loadSky(config, options), /与所需 Windows API 不兼容/);
  await writeFile(entry, 'this is not valid JavaScript');
  await assert.rejects(loadSky(config, { ...options, importModule: async () => { throw new SyntaxError('offline import failure'); } }), runtimeFailure);
});
