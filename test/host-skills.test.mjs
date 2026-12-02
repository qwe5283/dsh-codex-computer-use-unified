import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import {
  BUNDLED_SKILL_RANK, UNIFIED_SKILL_NAMES, createSkillActivationGate,
  describeSkill, parseSkillMarkdown, registerUnifiedSkills,
} from '../src/host/skills.mjs';
import { createUnifiedPlugin } from '../src/index.mjs';
import {
  NATIVE_SKILL_SPECS, adaptSkillDescription, buildHostAdapterPreamble, syncNativeSkillsMirror,
} from '../src/host/native-skills.mjs';

const DEFAULT_VERSION = '26.1120.6357.1';
const COMPUTER_SKILL = [
  '---',
  'name: computer-use',
  'description: Control Windows apps from ChatGPT',
  '---',
  '',
  '# Computer Use',
  '',
  'Use this skill to automate the UI of Microsoft Windows apps.',
  '',
  '- `../../docs/guidance.md`: core runtime behavior.',
  '- `../../docs/api.md`: full `sky` API reference.',
  '- `../../docs/confirmations.md`: confirmation rules.',
  '',
].join('\n');
const CHROME_SKILL = [
  '---',
  'name: control-chrome',
  'description: "Control the user\'s Chrome browser for tasks that depend on existing Chrome state: tabs, logged-in sessions, or extensions. Prefer purpose-built connectors, APIs, or CLIs when available."',
  '---',
  '',
  '# Browser',
  '',
  'Bootstrap with `scripts/browser-client.mjs` before any browser action.',
  '',
].join('\n');
const COMPUTER_DOCS = {
  'guidance.md': '# Guidance\n\nNative runtime guidance.\n',
  'api.md': '# API\n\nNative sky API reference.\n',
  'confirmations.md': '# Confirmations\n\nNative confirmation policy.\n',
};
const NATIVE_BROWSER_CLIENT = '// native browser client source that must never be copied\nexport const setupBrowserRuntime = () => {};\n';

const markdown = (name, description = `Exercise ${name}`) => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nOriginal fixture content.\n`;

async function writeTree(root, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const target = join(root, ...relPath.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

async function nativePackageFixture(t, { version = DEFAULT_VERSION } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'cxu-native-codex-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const installLocation = join(root, `OpenAI.Codex_${version}`);
  const resourcesDir = join(installLocation, 'app', 'resources');
  const bundledDir = join(resourcesDir, 'plugins', 'openai-bundled', 'plugins');
  await writeTree(bundledDir, {
    'computer-use/skills/computer-use/SKILL.md': COMPUTER_SKILL,
    'computer-use/docs/guidance.md': COMPUTER_DOCS['guidance.md'],
    'computer-use/docs/api.md': COMPUTER_DOCS['api.md'],
    'computer-use/docs/confirmations.md': COMPUTER_DOCS['confirmations.md'],
    'chrome/skills/control-chrome/SKILL.md': CHROME_SKILL,
    'chrome/scripts/browser-client.mjs': NATIVE_BROWSER_CLIENT,
    'chrome/extension-host/windows/x64/extension-host.exe': 'native-binary',
    'browser/skills/control-in-app-browser/SKILL.md': markdown('control-in-app-browser', 'In-app browser'),
  });
  const pluginDataDir = join(root, 'plugin-data');
  await mkdir(pluginDataDir, { recursive: true });
  const codexPackage = {
    version, packageVersion: version, installLocation, resourcesDir, openaiBundledPluginsDir: bundledDir,
  };
  return { root, version, installLocation, resourcesDir, bundledDir, codexPackage, pluginDataDir };
}

function instrumentedFs(record) {
  const io = {};
  for (const method of ['stat', 'readFile', 'mkdir', 'writeFile', 'rename', 'rm', 'readdir']) {
    io[method] = async (...args) => {
      record.push([method, String(args[0])]);
      return fsPromises[method](...args);
    };
  }
  return io;
}

async function walkFiles(directory, prefix = '') {
  const files = [];
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await walkFiles(join(directory, entry.name), relPath));
    else files.push(relPath);
  }
  return files.sort();
}

async function exists(path) {
  try { await stat(path); return true; } catch { return false; }
}

async function providerFixture(t, options = {}) {
  const native = options.native ?? await nativePackageFixture(t, { version: options.version ?? DEFAULT_VERSION });
  const warnings = [];
  let discoverCalls = 0;
  let factory;
  let invalidations = 0;
  let registrationsDisposed = 0;
  let fibersDisposed = 0;
  let pluginOptions;
  let injectDependencies;
  const skills = {
    registerProvider(callback) {
      factory = callback;
      return () => { registrationsDisposed += 1; };
    },
  };
  const fiber = { dispose: () => { fibersDisposed += 1; } };
  const registration = options.direct ? { skills } : options.useInject ? {
    inject(dependencies, apply) {
      injectDependencies = dependencies;
      apply({ skills });
      return fiber;
    },
  } : {
    plugin(pluginDefinition) {
      pluginOptions = pluginDefinition;
      pluginDefinition.apply({ skills });
      return fiber;
    },
  };
  const ctx = { logger: { warn: message => warnings.push(message) }, ...registration };
  const registerOptions = {
    discoverPackage: options.discoverPackage ?? (async () => { discoverCalls += 1; return native.codexPackage; }),
    syncMirror: options.syncMirror ?? syncNativeSkillsMirror,
    ...(options.rank === undefined ? {} : { rank: options.rank }),
    ...(options.readFile === undefined ? {} : { readFile: options.readFile }),
  };
  const handle = registerUnifiedSkills(ctx, { conflicts: options.conflicts ?? {}, pluginDataDir: native.pluginDataDir }, registerOptions);
  const control = { invalidate: () => { invalidations += 1; } };
  const provider = factory(control);
  return {
    native, ctx, handle, provider, pluginOptions, injectDependencies, warnings,
    get discoverCalls() { return discoverCalls; },
    get invalidations() { return invalidations; },
    get registrationsDisposed() { return registrationsDisposed; },
    get fibersDisposed() { return fibersDisposed; },
  };
}

test('parseSkillMarkdown parses scalar metadata and trims content, including CRLF and quotes', () => {
  const parsed = parseSkillMarkdown('---\r\nname: "codex-computer-use"\r\ndescription: \'Operate \'\'Windows\'\' apps\'\r\n---\r\n\r\n# Guide\r\n', 'fixture.md');
  assert.deepEqual(parsed, {
    name: 'codex-computer-use', description: "Operate 'Windows' apps", content: '# Guide',
  });
  assert.equal(parseSkillMarkdown(markdown('codex-browser-use', '"Browser automation"')).description, 'Browser automation');
});

test('parseSkillMarkdown rejects missing fields, malformed frontmatter and empty content', () => {
  const invalid = [
    '# No metadata',
    '---\nname: codex-computer-use\n---\nBody',
    '---\nname: codex-computer-use\ndescription: [broken\n---\nBody',
    '---\nname: Bad_Name\ndescription: Desktop\n---\nBody',
    '---\nname: codex-computer-use\nname: codex-browser-use\ndescription: Desktop\n---\nBody',
    '---\nname: codex-computer-use\ndescription: "unterminated\n---\nBody',
    '---\nnot a mapping\n---\nBody',
    '---\nname: codex-computer-use\ndescription: Desktop\n---\n \n',
  ];
  for (const raw of invalid) assert.throws(() => parseSkillMarkdown(raw, 'bad.md'), /dsh-cxu-skills: bad\.md/);
});

test('syncNativeSkillsMirror mirrors both native sides, keeps layout and writes only the 2-line browser stub', async t => {
  const fixture = await nativePackageFixture(t);
  const sourceStats = await stat(join(fixture.bundledDir, 'computer-use', 'skills', 'computer-use', 'SKILL.md'));
  const result = await syncNativeSkillsMirror({ codexPackage: fixture.codexPackage, pluginDataDir: fixture.pluginDataDir });

  assert.equal(result.version, fixture.version);
  assert.equal(result.mirrorRoot, join(fixture.pluginDataDir, 'native-skills', fixture.version));
  assert.deepEqual(result.errors, { computer: null, browser: null });
  assert.deepEqual(Object.keys(result.entries).sort(), ['browser', 'computer']);

  const computer = result.entries.computer;
  assert.equal(computer.side, 'computer');
  assert.equal(computer.registeredName, 'codex-computer-use');
  assert.equal(computer.nativeName, 'computer-use');
  assert.equal(computer.pluginRoot, join(result.mirrorRoot, 'computer-use'));
  assert.equal(computer.skillPath, join(computer.pluginRoot, 'skills', 'computer-use', 'SKILL.md'));
  assert.equal(computer.resourceBaseDir, join(computer.pluginRoot, 'skills', 'computer-use'));
  assert.deepEqual(computer.stubPaths, []);
  assert.equal(await readFile(computer.skillPath, 'utf8'), COMPUTER_SKILL);
  for (const [name, content] of Object.entries(COMPUTER_DOCS)) {
    assert.equal(await readFile(join(computer.pluginRoot, 'docs', name), 'utf8'), content);
  }

  const browser = result.entries.browser;
  assert.equal(browser.side, 'browser');
  assert.equal(browser.registeredName, 'codex-browser-use');
  assert.equal(browser.nativeName, 'control-chrome');
  assert.equal(browser.pluginRoot, join(result.mirrorRoot, 'chrome'));
  assert.equal(browser.resourceBaseDir, join(browser.pluginRoot, 'skills', 'control-chrome'));
  assert.deepEqual(browser.stubPaths, [join(browser.pluginRoot, 'scripts', 'browser-client.mjs')]);
  assert.equal(await readFile(browser.skillPath, 'utf8'), CHROME_SKILL);
  const stub = await readFile(browser.stubPaths[0], 'utf8');
  assert.equal(stub, NATIVE_SKILL_SPECS.browser.stubFiles[0].content);
  assert.equal(stub.split('\n').filter(Boolean).length, 2);
  assert(!stub.includes('setupBrowserRuntime'));

  assert.deepEqual(await walkFiles(result.mirrorRoot), [
    '.mirror-manifest.json',
    'chrome/scripts/browser-client.mjs',
    'chrome/skills/control-chrome/SKILL.md',
    'computer-use/docs/api.md',
    'computer-use/docs/confirmations.md',
    'computer-use/docs/guidance.md',
    'computer-use/skills/computer-use/SKILL.md',
  ]);
  assert.equal(await exists(join(browser.pluginRoot, 'extension-host')), false);
  assert.equal(await exists(join(result.mirrorRoot, 'browser')), false);

  const sourceStatsAfter = await stat(join(fixture.bundledDir, 'computer-use', 'skills', 'computer-use', 'SKILL.md'));
  assert.equal(sourceStatsAfter.mtimeMs, sourceStats.mtimeMs);
  assert.equal(await readFile(join(fixture.bundledDir, 'chrome', 'scripts', 'browser-client.mjs'), 'utf8'), NATIVE_BROWSER_CLIENT);
});

test('syncNativeSkillsMirror reuses the same-version cache without rewriting files', async t => {
  const fixture = await nativePackageFixture(t);
  const first = await syncNativeSkillsMirror({ codexPackage: fixture.codexPackage, pluginDataDir: fixture.pluginDataDir });
  const record = [];
  const second = await syncNativeSkillsMirror({
    codexPackage: fixture.codexPackage, pluginDataDir: fixture.pluginDataDir, fs: instrumentedFs(record),
  });
  assert.deepEqual(second, first);
  const mutations = record.filter(([method]) => ['writeFile', 'rename', 'mkdir', 'rm'].includes(method));
  assert.deepEqual(mutations, [], '缓存命中时不得重复拷贝或写清单');
});

test('syncNativeSkillsMirror upgrades the mirror and cleans the previous version directory', async t => {
  const fixture = await nativePackageFixture(t, { version: '26.1.0' });
  const first = await syncNativeSkillsMirror({ codexPackage: fixture.codexPackage, pluginDataDir: fixture.pluginDataDir });
  const upgraded = await syncNativeSkillsMirror({
    codexPackage: { ...fixture.codexPackage, version: '26.2.0', packageVersion: '26.2.0' },
    pluginDataDir: fixture.pluginDataDir,
  });
  assert.equal(upgraded.version, '26.2.0');
  assert.notEqual(upgraded.mirrorRoot, first.mirrorRoot);
  assert.equal(await exists(first.mirrorRoot), false);
  assert.equal((await stat(upgraded.entries.computer.skillPath)).isFile(), true);
  assert.deepEqual((await readdir(join(fixture.pluginDataDir, 'native-skills'))).sort(), ['26.2.0']);
});

test('syncNativeSkillsMirror skips only the side with a missing native file and records the error', async t => {
  const fixture = await nativePackageFixture(t);
  await rm(join(fixture.bundledDir, 'chrome', 'skills', 'control-chrome', 'SKILL.md'));
  const result = await syncNativeSkillsMirror({ codexPackage: fixture.codexPackage, pluginDataDir: fixture.pluginDataDir });
  assert.deepEqual(Object.keys(result.entries), ['computer']);
  assert.equal(result.errors.computer, null);
  assert.match(result.errors.browser, /原生 Skill 文件缺失/);
  assert.equal(await exists(join(result.mirrorRoot, 'chrome')), false);
  const manifest = JSON.parse(await readFile(join(result.mirrorRoot, '.mirror-manifest.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest.sides), ['computer']);
});

test('syncNativeSkillsMirror refuses ~/.codex, the Codex install directory and relative data dirs without writing', async t => {
  const fixture = await nativePackageFixture(t);
  const record = [];
  const io = instrumentedFs(record);
  const homeDir = join(fixture.root, 'home');
  await assert.rejects(() => syncNativeSkillsMirror({
    codexPackage: fixture.codexPackage, pluginDataDir: join(homeDir, '.codex', 'data'), homeDir, fs: io,
  }), /pluginDataDir/);
  await assert.rejects(() => syncNativeSkillsMirror({
    codexPackage: fixture.codexPackage, pluginDataDir: join(fixture.installLocation, 'mirror'), fs: io,
  }), /pluginDataDir/);
  await assert.rejects(() => syncNativeSkillsMirror({
    codexPackage: fixture.codexPackage, pluginDataDir: join(fixture.root, 'some', '.codex', 'data'), fs: io,
  }), /pluginDataDir/);
  await assert.rejects(() => syncNativeSkillsMirror({
    codexPackage: fixture.codexPackage, pluginDataDir: 'relative/dir', fs: io,
  }), /pluginDataDir/);
  assert.deepEqual(record, []);
});

test('syncNativeSkillsMirror blocks case-variant Codex paths on Windows', async t => {
  const fixture = await nativePackageFixture(t);
  const record = [];
  const io = instrumentedFs(record);
  const homeDir = join(fixture.root, 'home');
  await mkdir(homeDir, { recursive: true });
  const windows = { platform: 'win32', homeDir, fs: io };
  await assert.rejects(() => syncNativeSkillsMirror({
    codexPackage: fixture.codexPackage, pluginDataDir: join(homeDir, '.CODEX', 'data'), ...windows,
  }), /pluginDataDir/);
  await assert.rejects(() => syncNativeSkillsMirror({
    codexPackage: fixture.codexPackage, pluginDataDir: join(homeDir, 'Data', '.Codex', 'x'), ...windows,
  }), /pluginDataDir/);
  await assert.rejects(() => syncNativeSkillsMirror({
    codexPackage: { ...fixture.codexPackage, installLocation: join(fixture.root, 'OPENAI.CODEX_INSTALL') },
    pluginDataDir: join(fixture.root, 'openai.codex_install', 'mirror'),
    ...windows,
  }), /pluginDataDir/);
  assert.deepEqual(record, []);
  const allowed = await syncNativeSkillsMirror({
    codexPackage: fixture.codexPackage, pluginDataDir: fixture.pluginDataDir, ...windows,
  });
  assert.equal(allowed.errors.computer, null);
});

test('syncNativeSkillsMirror sanitizes version directory names and reports unsafe versions', async t => {
  const fixture = await nativePackageFixture(t);
  const traversal = await syncNativeSkillsMirror({
    codexPackage: { ...fixture.codexPackage, version: '..\\..\\evil' }, pluginDataDir: fixture.pluginDataDir,
  });
  assert.equal(traversal.version, '.._.._evil');
  assert.equal(traversal.mirrorRoot, join(fixture.pluginDataDir, 'native-skills', '.._.._evil'));
  assert.equal(await exists(join(fixture.root, 'evil')), false);

  const unsafe = await syncNativeSkillsMirror({
    codexPackage: { ...fixture.codexPackage, version: '..' }, pluginDataDir: fixture.pluginDataDir,
  });
  assert.equal(unsafe.version, null);
  assert.equal(unsafe.mirrorRoot, null);
  assert.match(unsafe.errors.computer, /版本号缺失或无法安全用作镜像目录名/);
});

test('syncNativeSkillsMirror reports absent Codex and absent bundled plugin dir per side', async t => {
  const fixture = await nativePackageFixture(t);
  const absent = await syncNativeSkillsMirror({ codexPackage: null, pluginDataDir: fixture.pluginDataDir });
  assert.deepEqual(absent, {
    version: null, mirrorRoot: null, entries: {},
    errors: { computer: '未检测到本机已安装的 Codex Desktop（OpenAI.Codex），无法镜像原生 Skill。', browser: '未检测到本机已安装的 Codex Desktop（OpenAI.Codex），无法镜像原生 Skill。' },
  });
  const noDir = await syncNativeSkillsMirror({
    codexPackage: { ...fixture.codexPackage, openaiBundledPluginsDir: undefined }, pluginDataDir: fixture.pluginDataDir,
  });
  assert.equal(noDir.version, fixture.version);
  assert.match(noDir.errors.computer, /openaiBundledPluginsDir/);
  assert.match(noDir.errors.browser, /openaiBundledPluginsDir/);
});

test('buildHostAdapterPreamble maps DSH tools and prints the absolute mirror plugin root', () => {
  const computer = buildHostAdapterPreamble('computer', {});
  for (const token of ['codex_computer_js', 'title', 'codex_computer_status', 'codex_computer_stop', 'confirm: true', 'reason', '@oai/sky']) {
    assert(computer.includes(token), `电脑侧适配头缺少 ${token}`);
  }
  assert.equal(buildHostAdapterPreamble('computer', { pluginRoot: 'ignored' }), computer);

  const browser = buildHostAdapterPreamble('browser', { pluginRoot: 'C:\\data\\native-skills\\1\\chrome' });
  for (const token of ['codex_browser_js', 'title', 'reset_repl: true', 'max_output_tokens', 'codex_browser_status', 'confirm: true', 'C:/data/native-skills/1/chrome']) {
    assert(browser.includes(token), `浏览器侧适配头缺少 ${token}`);
  }
  assert(!browser.includes('\\'));
  assert.throws(() => buildHostAdapterPreamble('nope', {}), /未知的 Skill 侧/);
});

test('adaptSkillDescription and describeSkill align catalog descriptions with D25 boundaries', () => {
  assert.equal(NATIVE_SKILL_SPECS.computer.descriptionSuffix, undefined);

  assert.equal(
    adaptSkillDescription('computer', 'Control Windows apps from ChatGPT'),
    'Control Windows apps from DeepSeek Harness',
  );
  assert.equal(
    adaptSkillDescription('computer', 'Control Windows desktop apps'),
    'Control Windows desktop apps',
  );
  assert.equal(
    adaptSkillDescription('computer', 'Control Windows apps from ChatGPTPlus'),
    'Control Windows apps from ChatGPTPlus',
  );
  assert.equal(
    adaptSkillDescription('computer', 'Control Windows apps xfrom ChatGPT'),
    'Control Windows apps xfrom ChatGPT',
  );
  assert.equal(
    adaptSkillDescription('browser', 'Control Chrome from ChatGPT'),
    'Control Chrome from ChatGPT',
  );
  assert.equal(adaptSkillDescription('computer', null), '');
  assert.equal(adaptSkillDescription('browser', undefined), '');
  assert.throws(() => adaptSkillDescription('nope', 'Control Windows apps from ChatGPT'), /未知的 Skill 侧/);

  assert.equal(
    describeSkill('computer', 'Control Windows apps from ChatGPT'),
    'Control Windows apps from DeepSeek Harness',
  );
  assert.equal(
    describeSkill('computer', 'Control Windows desktop apps'),
    'Control Windows desktop apps',
  );
  assert.equal(
    describeSkill('browser', 'Control Chrome from ChatGPT'),
    'Control Chrome from ChatGPT',
  );
  assert.throws(() => describeSkill('unknown', 'Control Windows apps'), /未知的 Skill 侧/);

  const longComputer = `${'a'.repeat(485)}   from ChatGPT and more trailing text`;
  const truncatedComputer = describeSkill('computer', longComputer);
  assert.equal(truncatedComputer.length, 500);
  assert.equal(truncatedComputer, `${'a'.repeat(485)}   from DeepSee`);

  const trailingSpacesAtBoundary = `${'b'.repeat(495)}     ${'c'.repeat(20)}`;
  const truncatedSpaces = describeSkill('browser', trailingSpacesAtBoundary);
  assert.equal(truncatedSpaces.length, 495);
  assert.equal(truncatedSpaces, 'b'.repeat(495));
});

test('registerUnifiedSkills registers the two Codex-native skills from the mirror', async t => {
  const fixture = await providerFixture(t);
  assert.equal(fixture.pluginOptions.name, 'dsh-cxu-skills');
  assert.deepEqual(fixture.pluginOptions.inject, ['skills']);
  assert.equal(typeof fixture.pluginOptions.apply, 'function');
  assert.equal(fixture.provider.name, 'cxu');
  assert.deepEqual(fixture.handle.skillNames, UNIFIED_SKILL_NAMES);
  assert.equal(fixture.discoverCalls, 0, '注册阶段不得探测 Codex');

  const signal = new AbortController().signal;
  const catalog = await fixture.provider.list({ signal });
  assert.equal(catalog.complete, true);
  assert.deepEqual(catalog.candidates.map(item => item.name), ['codex-computer-use', 'codex-browser-use']);
  const [computer, browser] = catalog.candidates;
  for (const candidate of catalog.candidates) {
    assert.equal(candidate.provider, 'cxu');
    assert.equal(candidate.source, 'codex-native');
    assert.equal(candidate.rank, BUNDLED_SKILL_RANK);
    assert.deepEqual(candidate.invocation, { modelInvocable: true, userInvocable: true });
    assert.equal(candidate.resourceBase.kind, 'directory');
    assert(!candidate.resourceBase.path.includes('\\'));
  }
  const mirrorRoot = join(fixture.native.pluginDataDir, 'native-skills', fixture.native.version);
  assert.equal(computer.resourceBase.path, join(mirrorRoot, 'computer-use', 'skills', 'computer-use').split(sep).join('/'));
  assert.equal(computer.locator, join(mirrorRoot, 'computer-use', 'skills', 'computer-use', 'SKILL.md'));
  assert.equal(browser.resourceBase.path, join(mirrorRoot, 'chrome', 'skills', 'control-chrome').split(sep).join('/'));
  assert.equal(browser.locator, join(mirrorRoot, 'chrome', 'skills', 'control-chrome', 'SKILL.md'));

  const nativeComputer = parseSkillMarkdown(COMPUTER_SKILL);
  assert.equal(NATIVE_SKILL_SPECS.computer.descriptionSuffix, undefined);
  assert.equal(computer.description, 'Control Windows apps from DeepSeek Harness');
  assert(computer.description.length <= 500);
  assert.equal(browser.description, parseSkillMarkdown(CHROME_SKILL).description);

  const loaded = await fixture.provider.get(computer, {});
  assert.equal(loaded.name, 'codex-computer-use');
  assert.equal(loaded.rank, undefined);
  assert.equal(loaded.locator, undefined);
  assert.equal(loaded.description, computer.description);
  const separator = '\n\n---\n\n';
  const preamble = buildHostAdapterPreamble('computer', {});
  assert(loaded.content.startsWith(preamble));
  assert.equal(loaded.content.slice(preamble.length + separator.length), nativeComputer.content);
  assert(loaded.content.includes('codex_computer_js'));

  const loadedBrowser = await fixture.provider.get(browser, {});
  const browserPreamble = buildHostAdapterPreamble('browser', { pluginRoot: join(mirrorRoot, 'chrome') });
  assert(loadedBrowser.content.startsWith(browserPreamble));
  assert.equal(loadedBrowser.content.slice(browserPreamble.length + separator.length), parseSkillMarkdown(CHROME_SKILL).content);
  assert(loadedBrowser.content.includes('codex_browser_js'));
  assert(loadedBrowser.content.includes(join(mirrorRoot, 'chrome').split(sep).join('/')));

  await fixture.provider.list({});
  assert.equal(fixture.discoverCalls, 1, '发现与镜像结果在同次生命周期内缓存');

  fixture.handle.dispose();
  fixture.handle.dispose();
  assert.equal(fixture.registrationsDisposed, 1);
  assert.equal(fixture.fibersDisposed, 1);
  assert.deepEqual(await fixture.provider.list({}), { candidates: [], complete: true });
});

test('registerUnifiedSkills never falls back when Codex is absent and only warns', async t => {
  let calls = 0;
  const fixture = await providerFixture(t, { discoverPackage: async () => { calls += 1; return null; } });
  assert.equal(calls, 0);
  const catalog = await fixture.provider.list({});
  assert.deepEqual(catalog, { candidates: [], complete: true });
  assert.equal(calls, 1);
  assert.equal(fixture.warnings.length, 1);
  assert.match(fixture.warnings[0], /未检测到本机已安装的 Codex Desktop/);
  assert.equal(await fixture.provider.get({ name: 'codex-computer-use' }, {}), undefined);
  assert.equal(fixture.invalidations, 1);
  assert.equal(fixture.warnings.length, 2);
});

test('registerUnifiedSkills omits only the side whose native file is missing', async t => {
  const fixture = await providerFixture(t);
  await rm(join(fixture.native.bundledDir, 'chrome', 'skills', 'control-chrome', 'SKILL.md'));
  const catalog = await fixture.provider.list({});
  assert.deepEqual(catalog.candidates.map(item => item.name), ['codex-computer-use']);
  assert.equal(catalog.complete, true);
  assert(fixture.warnings.some(message => /browser 侧 Skill 不可用/.test(message)));
  assert.equal(await fixture.provider.get({ name: 'codex-browser-use' }, {}), undefined);
  assert.equal(fixture.invalidations, 1);
});

test('registerUnifiedSkills omits only the conflict-blocked side and keeps the catalog complete', async t => {
  const fixture = await providerFixture(t, {
    conflicts: { computer: { blocked: true }, browser: { blocked: false } },
  });
  const catalog = await fixture.provider.list({});
  assert.equal(catalog.complete, true);
  assert.deepEqual(catalog.candidates.map(item => item.name), ['codex-browser-use']);
  const blocked = await fixture.provider.get({ name: 'codex-computer-use' }, {});
  assert.equal(blocked, undefined);
  assert.equal(fixture.invalidations, 0);
});

test('read failures distinguish persistent invalidation from transient incomplete retries', async t => {
  const readSkillFile = async path => {
    if (path.endsWith(`${sep}computer-use${sep}SKILL.md`)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    throw Object.assign(new Error('temporary lock'), { code: 'EIO' });
  };
  const fixture = await providerFixture(t, { readFile: readSkillFile });
  const catalog = await fixture.provider.list({});
  assert.deepEqual(catalog.candidates, []);
  assert.equal(catalog.complete, false);
  assert.equal(await fixture.provider.get({ name: 'codex-computer-use' }, {}), undefined);
  assert.equal(fixture.invalidations, 1);
  await assert.rejects(() => fixture.provider.get({ name: 'codex-browser-use' }, {}), /temporary lock/);
  assert.equal(fixture.invalidations, 1);
  assert.equal(fixture.warnings.length, 2, 'identical failures are only reported once');
});

test('a mirror file deleted at runtime invalidates and the next list re-syncs to self-heal', async t => {
  const native = await nativePackageFixture(t);
  let syncCalls = 0;
  const fixture = await providerFixture(t, {
    native,
    syncMirror: async options => { syncCalls += 1; return syncNativeSkillsMirror(options); },
  });
  const mirrorRoot = join(native.pluginDataDir, 'native-skills', native.version);
  const mirroredSkill = join(mirrorRoot, 'computer-use', 'skills', 'computer-use', 'SKILL.md');
  const first = await fixture.provider.list({});
  assert.equal(first.candidates.length, 2);
  assert.equal(syncCalls, 1);

  await rm(mirroredSkill);
  assert.equal(await fixture.provider.get({ name: 'codex-computer-use' }, {}), undefined);
  assert.equal(fixture.invalidations, 1);

  const healed = await fixture.provider.list({});
  assert.equal(syncCalls, 2, 'invalidate 后下次 list 必须重新同步镜像');
  assert.deepEqual(healed.candidates.map(item => item.name), ['codex-computer-use', 'codex-browser-use']);
  assert.equal(healed.complete, true);
  assert.equal((await stat(mirroredSkill)).isFile(), true);
  assert.equal((await fixture.provider.get({ name: 'codex-computer-use' }, {})).name, 'codex-computer-use');
});

test('list() also drops the cached mirror after a persistent read failure', async t => {
  const native = await nativePackageFixture(t);
  let syncCalls = 0;
  const fixture = await providerFixture(t, {
    native,
    syncMirror: async options => { syncCalls += 1; return syncNativeSkillsMirror(options); },
  });
  const mirrorRoot = join(native.pluginDataDir, 'native-skills', native.version);
  const mirroredBrowserSkill = join(mirrorRoot, 'chrome', 'skills', 'control-chrome', 'SKILL.md');
  assert.equal((await fixture.provider.list({})).candidates.length, 2);
  assert.equal(syncCalls, 1);

  await rm(mirroredBrowserSkill);
  const degraded = await fixture.provider.list({});
  assert.deepEqual(degraded.candidates.map(item => item.name), ['codex-computer-use']);
  assert.equal(degraded.complete, true);
  assert.equal(syncCalls, 1, '命中缓存时 list 不会主动重同步');
  assert.equal(fixture.invalidations, 0);

  const healed = await fixture.provider.list({});
  assert.equal(syncCalls, 2, '持久读失败后下次 list 必须重新同步');
  assert.deepEqual(healed.candidates.map(item => item.name), ['codex-computer-use', 'codex-browser-use']);
  assert.equal((await stat(mirroredBrowserSkill)).isFile(), true);
});

test('a transient discovery failure retries on the next list instead of degrading', async t => {
  const native = await nativePackageFixture(t);
  let calls = 0;
  const fixture = await providerFixture(t, {
    native,
    discoverPackage: async () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error('probe failed'), { code: 'EIO' });
      return native.codexPackage;
    },
  });
  const first = await fixture.provider.list({});
  assert.deepEqual(first.candidates, []);
  assert.equal(first.complete, false);
  assert.match(fixture.warnings[0], /原生 Skill 镜像失败，稍后重试/);
  const second = await fixture.provider.list({});
  assert.equal(second.complete, true);
  assert.deepEqual(second.candidates.map(item => item.name), ['codex-computer-use', 'codex-browser-use']);
  assert.equal(calls, 2);
});

test('registerUnifiedSkills honors a rank override', async t => {
  const fixture = await providerFixture(t, { rank: 7 });
  const catalog = await fixture.provider.list({});
  assert(catalog.candidates.every(candidate => candidate.rank === 7));
});

test('registerUnifiedSkills requires an absolute pluginDataDir', () => {
  assert.throws(() => registerUnifiedSkills({}, {}, { pluginDataDir: 'relative/skills' }), /absolute directory/);
  assert.throws(() => registerUnifiedSkills({}, {}, {}), /absolute directory/);
});

test('registerUnifiedSkills supports ctx.inject, direct registry fallback and minimal hosts', async t => {
  const native = await nativePackageFixture(t);
  const useInject = await providerFixture(t, { native, useInject: true });
  assert.deepEqual(useInject.injectDependencies, ['skills']);
  assert.equal((await useInject.provider.list({})).candidates.length, 2);
  useInject.handle.dispose();
  assert.equal(useInject.fibersDisposed, 1);

  const direct = await providerFixture(t, { native, direct: true });
  assert.equal((await direct.provider.list({})).candidates.length, 2);
  direct.handle.dispose();

  const options = {
    pluginDataDir: native.pluginDataDir,
    discoverPackage: async () => native.codexPackage,
    syncMirror: syncNativeSkillsMirror,
  };
  for (const ctx of [{}, { plugin() {} }, { inject() {} }]) {
    const handle = registerUnifiedSkills(ctx, {}, options);
    assert.deepEqual(handle.skillNames, UNIFIED_SKILL_NAMES);
    assert.doesNotThrow(() => handle.dispose());
  }
});

function gateFixture({ skills = true, skillTool = true, headerTools = [] } = {}) {
  const events = new Map();
  const session = { id: 'session-1', requestHeader: () => ({ tools: headerTools }) };
  const agent = { session };
  const ctx = {
    get: name => name === 'skills' && skills ? {} : undefined,
    tools: { get: name => name === 'skill' && skillTool ? {} : undefined },
    agents: { get: id => id === session.id ? agent : undefined },
    on(name, callback) {
      const listeners = events.get(name) ?? [];
      listeners.push(callback);
      events.set(name, listeners);
      return () => { events.set(name, events.get(name).filter(item => item !== callback)); };
    },
  };
  const gate = createSkillActivationGate(ctx, {
    skillName: 'codex-computer-use',
    toolNames: ['codex_computer_js', 'codex_computer_status', 'codex_computer_stop'],
  });
  return {
    agent, session, gate, events,
    emit(name, ...args) { for (const listener of events.get(name) ?? []) listener(...args); },
  };
}

test('skill gate always mode is available without any host services', () => {
  const gate = createSkillActivationGate({}, {
    skillName: 'codex-browser-use', toolNames: ['codex_browser_js'], mode: 'always',
  });
  assert.equal(gate.when({ agent: undefined }), true);
  gate.dispose();
});

test('skill gate activates only after a successful matching skill result and cleans disposed agents', () => {
  const fixture = gateFixture();
  assert.equal(fixture.gate.when({ agent: fixture.agent }), false);
  fixture.emit('tools/result', { agent: fixture.agent, name: 'skill', arguments: { name: 'other' } }, { isError: false });
  fixture.emit('tools/result', { agent: fixture.agent, name: 'skill', arguments: { name: 'codex-computer-use' } }, { isError: true });
  assert.equal(fixture.gate.isActivated(fixture.agent), false);
  fixture.emit('tools/result', { agent: fixture.agent, name: 'skill', arguments: { name: 'codex-computer-use' } }, { isError: false });
  assert.equal(fixture.gate.when({ agent: fixture.agent }), true);
  fixture.emit('agent/disposed', { agent: fixture.agent });
  assert.equal(fixture.gate.isActivated(fixture.agent), false);

  assert.equal(Object.hasOwn(fixture.gate, 'activate'), false);
  assert.equal(fixture.gate.activate, undefined);
  fixture.emit('session/event', fixture.session, {
    type: 'user/message',
    data: { source: { kind: 'skill-invocation', name: 'codex-computer-use' } },
  });
  assert.equal(fixture.gate.when({ agent: fixture.agent }), true);
  fixture.gate.dispose();
  assert.equal(fixture.gate.isActivated(fixture.agent), false);
  assert.equal(fixture.events.get('tools/result').length, 0);
  assert.equal(fixture.events.get('session/event').length, 0);
  assert.equal(fixture.events.get('agent/disposed').length, 0);
});

test('skill gate recognizes slash invocation and request-header tool declarations', () => {
  const invoked = gateFixture();
  invoked.emit('session/event', invoked.session, {
    type: 'user/message',
    data: { source: { kind: 'skill-invocation', name: 'codex-computer-use' } },
  });
  assert.equal(invoked.gate.when({ agent: invoked.agent }), true);
  invoked.emit('agent/disposed', { agent: invoked.agent });

  const restored = gateFixture({ headerTools: [{ name: 'codex_computer_status' }] });
  assert.equal(restored.gate.when({ agent: restored.agent }), true);
  assert.equal(restored.gate.isActivated(restored.agent), true);
});

test('skill gate falls back to always available when skills service or skill tool is absent', () => {
  for (const options of [{ skills: false }, { skillTool: false }]) {
    const fixture = gateFixture(options);
    assert.equal(fixture.gate.when({ agent: fixture.agent }), true);
    assert.equal(fixture.gate.isActivated(fixture.agent), false);
  }
});

test('P10-09 skill gate resolves agent-scoped skill tool and non-strict/mounted skills service in DSH Desktop', () => {
  const events = new Map();
  const session = { id: 'desktop-session-1', requestHeader: () => ({ tools: [] }) };
  const agent = { session };
  const unequippedAgent = { session: { id: 'desktop-session-2', requestHeader: () => ({ tools: [] }) } };
  const agentsMap = new Map([[session.id, agent]]);

  // Simulate real DSH Desktop Cordis + ToolsService behavior:
  // - ctx.tools.get('skill') without scope returns undefined; only ctx.tools.get('skill', agent) returns the tool.
  // - ctx.get('skills', true) (default strict) returns undefined; only ctx.get('skills', false) returns the service.
  const ctx = {
    get: (name, strict = true) => {
      if (strict !== false) return undefined;
      if (name === 'skills') return { registerProvider() {} };
      if (name === 'agents') return agentsMap;
      return undefined;
    },
    tools: {
      get: (name, scope) => (name === 'skill' && scope === agent ? { name: 'skill' } : undefined),
    },
    get agents() { return ctx.get('agents', false); },
    on(name, callback) {
      const listeners = events.get(name) ?? [];
      listeners.push(callback);
      events.set(name, listeners);
      return () => { events.set(name, events.get(name).filter(item => item !== callback)); };
    },
  };
  const emit = (name, ...args) => { for (const listener of events.get(name) ?? []) listener(...args); };

  const gate = createSkillActivationGate(ctx, {
    skillName: 'codex-browser-use',
    toolNames: ['codex_browser_setup', 'codex_browser_js', 'codex_browser_status', 'codex_browser_stop'],
  });
  // Before skill is loaded: strictly gated to false for the agent that has the `skill` tool in its scope.
  assert.equal(gate.when({ agent }), false);
  // An agent with neither agent-scoped nor global `skill` tool still falls back to allowed.
  assert.equal(gate.when({ agent: unequippedAgent }), true);

  // Unrelated or failed skill calls do not unlock.
  emit('tools/result', { agent, name: 'skill', arguments: { name: 'codex-computer-use' } }, { isError: false });
  emit('tools/result', { agent, name: 'skill', arguments: { name: 'codex-browser-use' } }, { isError: true });
  assert.equal(gate.when({ agent }), false);

  // Matching tools/result unlocks.
  emit('tools/result', { agent, name: 'skill', arguments: { name: 'codex-browser-use' } }, { isError: false });
  assert.equal(gate.when({ agent }), true);

  // Reset and verify slash skill-invocation unlocks via non-strict agents lookup.
  emit('agent/disposed', { agent });
  assert.equal(gate.when({ agent }), false);
  emit('session/event', session, {
    type: 'user/message',
    data: { source: { kind: 'skill-invocation', name: 'codex-browser-use' } },
  });
  assert.equal(gate.when({ agent }), true);
  gate.dispose();
});

test('P10-09 registerUnifiedSkills exposes isSkillsMounted lifecycle and createUnifiedPlugin wires strict Cordis gate', async t => {
  const native = await nativePackageFixture(t);
  const effects = [];
  const events = new Map();
  const registrationOptions = new Map();
  const tools = new Map();
  const session = { id: 'desktop-s1', requestHeader: () => ({ tools: [] }) };
  const agent = { session };
  const agentWithoutSkill = { session: { id: 'desktop-s2', requestHeader: () => ({ tools: [] }) } };
  const agents = new Map([[session.id, agent]]);
  let skillMountEffectCleanup;

  // Test standalone registerUnifiedSkills.isSkillsMounted() mount / unmount / dispose transitions.
  const standaloneHandle = registerUnifiedSkills({
    plugin({ inject, apply }) {
      assert.deepEqual(inject, ['skills']);
      apply({
        skills: { registerProvider: () => () => {} },
        effect(fn) { skillMountEffectCleanup = fn(); },
      });
      return () => {};
    },
  }, {}, {
    pluginDataDir: native.pluginDataDir,
    discoverPackage: async () => native.codexPackage,
    syncMirror: syncNativeSkillsMirror,
  });
  assert.equal(standaloneHandle.isSkillsMounted(), true);
  skillMountEffectCleanup();
  assert.equal(standaloneHandle.isSkillsMounted(), false);
  standaloneHandle.dispose();
  assert.equal(standaloneHandle.isSkillsMounted(), false);

  // Test end-to-end createUnifiedPlugin with strict Cordis:
  // ctx.get('skills', true) AND ctx.get('skills', false) return undefined so ONLY hasSkillsService() detects skills,
  // while ctx.get('agents', false) resolves agents and ctx.tools.get('skill', scope) only resolves for `agent`.
  const ctx = {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    tools: {
      get: (name, scope) => (name === 'skill' && scope === agent ? { name: 'skill' } : tools.get(name)),
      register: (tool, options) => {
        tools.set(tool.name, tool);
        registrationOptions.set(tool.name, options);
        return () => tools.delete(tool.name);
      },
      guard: () => () => {},
    },
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    attachments: { saveImages: async () => [] },
    on(name, callback) {
      const listeners = events.get(name) ?? [];
      listeners.push(callback);
      events.set(name, listeners);
      return () => { events.set(name, events.get(name).filter(item => item !== callback)); };
    },
    effect: callback => effects.push(callback),
    get: (key, strict = true) => {
      if (key === 'dataDir') return native.pluginDataDir;
      if (key === 'agents' && strict === false) return agents;
      return undefined;
    },
    plugin({ inject, apply }) {
      if (inject?.includes('skills')) {
        apply({
          skills: { registerProvider: () => () => {} },
          effect: callback => effects.push(callback),
        });
      }
      return () => {};
    },
  };
  const noopPool = {
    call: async () => ({}),
    getStatus: () => ({ state: 'stopped', running: false }),
    getSessionStatus: () => ({ state: 'stopped', running: false }),
    stopSession: async () => true,
    stopAll: async () => {},
    release: async () => true,
    endTurn: async () => ({ ran: 0, errors: [] }),
    dispose: async () => {},
  };
  const runtime = createUnifiedPlugin(ctx, { __dataDir: native.pluginDataDir }, {
    computerPool: noopPool,
    browserPool: noopPool,
  });
  t.after(async () => { for (const effect of effects) await effect()(); });
  const emit = (name, ...args) => { for (const listener of events.get(name) ?? []) listener(...args); };

  const browserWhen = registrationOptions.get('codex_browser_js').when;
  const computerWhen = registrationOptions.get('codex_computer_js').when;
  assert.equal(browserWhen({ agent }), false);
  assert.equal(computerWhen({ agent }), false);
  // Agent without `skill` tool in either agent or global scope falls back to allowed.
  assert.equal(browserWhen({ agent: agentWithoutSkill }), true);

  // Unlock browser via slash skill-invocation (requires non-strict ctx.get('agents', false)).
  emit('session/event', session, {
    type: 'user/message',
    data: { source: { kind: 'skill-invocation', name: 'codex-browser-use' } },
  });
  assert.equal(browserWhen({ agent }), true);
  assert.equal(computerWhen({ agent }), false);

  // Unlock computer via tools/result.
  emit('tools/result', { agent, name: 'skill', arguments: { name: 'codex-computer-use' } }, { isError: false });
  assert.equal(computerWhen({ agent }), true);
});
