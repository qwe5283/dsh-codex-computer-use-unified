import test from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdtemp, mkdir, open, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildOverlayConfig, deriveTextDirection, ensureWorkerCodexConfig, isForbiddenCodexHome, resolveEffectiveOverlay,
  validateWorkerCodexHome, writeOverlayConfig,
} from '../src/computer/overlay-config.mjs';
import { resolveConfig } from '../src/config.mjs';
import { computerHomeFor } from '../src/host/tools.computer.mjs';
import { ERROR_CODES } from '../src/shared/errors.mjs';

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'cxu-overlay-'), { disposable: true });
  return root;
}

async function fixture(t) {
  const { mkdtempDisposable } = await import('node:fs/promises');
  const temporary = await mkdtempDisposable(join(tmpdir(), 'cxu-overlay-'));
  t.after(() => temporary.remove());
  const homeDir = join(temporary.path, 'user');
  const allowedRoot = join(temporary.path, 'plugin-data');
  const codexHome = join(allowedRoot, 'codex-home');
  const directory = join(codexHome, 'computer-use');
  return { temporary, homeDir, allowedRoot, codexHome, directory, path: join(directory, 'config.json') };
}

const invalid = { code: ERROR_CODES.INVALID_ARGUMENT };

test('用户默认目录按规范化路径和大小写禁止，保留同前缀的其他目录', async t => {
  const { homeDir, allowedRoot, codexHome } = await fixture(t);
  for (const forbidden of [join(homeDir, '.codex'), join(homeDir, '.CODEX', 'cache'),
    `${homeDir}/temp/../.CoDeX`, '~/.codex', '~/.codex/cache']) {
    assert(isForbiddenCodexHome(forbidden, { homeDir }));
    assert.throws(() => validateWorkerCodexHome(forbidden, { homeDir }), invalid);
  }
  assert(!isForbiddenCodexHome(join(homeDir, '.codex-backup'), { homeDir }));
  assert(!isForbiddenCodexHome(codexHome, { homeDir }));
  assert.equal(validateWorkerCodexHome(codexHome, { allowedRoot, homeDir }), codexHome);
  assert.equal(validateWorkerCodexHome(codexHome, { homeDir }), codexHome);
  for (const path of ['', undefined, 'relative/path', allowedRoot, `${allowedRoot}-sibling/private`]) {
    assert.throws(() => validateWorkerCodexHome(path, { allowedRoot, homeDir }), invalid);
  }
});

test('拒绝转向根目录外的 junction、symlink 和不可用 Windows 路径别名', async t => {
  const { temporary, allowedRoot, homeDir, codexHome } = await fixture(t);
  const outside = join(temporary.path, 'outside');
  await mkdir(allowedRoot);
  await mkdir(outside);
  await symlink(outside, codexHome, 'junction');
  assert.throws(() => validateWorkerCodexHome(codexHome, { allowedRoot, homeDir }), invalid);
  const warnings = [];
  assert.equal(await writeOverlayConfig(codexHome, undefined, { allowedRoot, homeDir, logger: { warn: text => warnings.push(text) } }), null);
  assert.equal(warnings.length, 1);
  assert.deepEqual(await readdir(outside), []);
  if (process.platform === 'win32') {
    for (const path of [`${homeDir}\\.codex.`, `${codexHome}:stream`, `\\\\?\\${codexHome}`]) {
      assert.throws(() => validateWorkerCodexHome(path, { homeDir }), invalid);
    }
  }
});

test('私有 TOML 并发初始化成功并清理临时文件，已有普通配置保留', async t => {
  const f = await fixture(t);
  const path = join(f.codexHome, 'config.toml');
  assert.deepEqual(await Promise.all(Array.from({ length: 3 }, () => ensureWorkerCodexConfig(f.codexHome, f))),
    [path, path, path]);
  assert.equal(await readFile(path, 'utf8'), '[features]\nplugins = false\n');
  assert.deepEqual(await readdir(f.codexHome), ['config.toml']);

  const custom = '[features]\nplugins = true\n';
  await writeFile(path, custom);
  assert.equal(await ensureWorkerCodexConfig(f.codexHome, f), path);
  assert.equal(await readFile(path, 'utf8'), custom);
});

test('私有 TOML 拦截默认目录、目录链接和配置硬链接', async t => {
  const f = await fixture(t);
  const forbidden = join(f.homeDir, '.codex');
  await assert.rejects(ensureWorkerCodexConfig(forbidden, { homeDir: f.homeDir }), invalid);
  assert.deepEqual(await readdir(f.temporary.path), []);

  const outside = join(f.temporary.path, 'outside');
  await mkdir(outside);
  await mkdir(f.allowedRoot);
  const redirected = join(f.allowedRoot, 'redirected');
  await symlink(outside, redirected, 'junction');
  await assert.rejects(ensureWorkerCodexConfig(redirected, f), invalid);
  assert.deepEqual(await readdir(outside), []);

  await mkdir(f.codexHome);
  const linked = join(f.codexHome, 'config.toml');
  await symlink(outside, linked, 'junction');
  await assert.rejects(ensureWorkerCodexConfig(f.codexHome, f), invalid);
  assert.deepEqual(await readdir(outside), []);

  const hardlinkedHome = join(f.allowedRoot, 'hardlinked');
  await mkdir(hardlinkedHome);
  const original = join(outside, 'unrelated.toml');
  await writeFile(original, 'external content');
  await link(original, join(hardlinkedHome, 'config.toml'));
  await assert.rejects(ensureWorkerCodexConfig(hardlinkedHome, f), invalid);
  assert.equal(await readFile(original, 'utf8'), 'external content');
});

test('默认中文与英文配置遵循原生分段文案及强调色契约', () => {
  const defaults = buildOverlayConfig();
  assert.deepEqual(defaults, { accentColor: '#339cff', direction: 'ltr', locale: 'zh-CN',
    strings: { usingComputer: 'DeepSeek Harness 正在使用你的电脑', escToCancel: '按 Esc 取消' } });
  assert.equal(`${defaults.strings.usingComputer}. ${defaults.strings.escToCancel}`, 'DeepSeek Harness 正在使用你的电脑. 按 Esc 取消');
  assert.deepEqual(buildOverlayConfig({ locale: 'en-US', accentColor: '#7c3aed', direction: 'rtl' }), {
    accentColor: '#7c3aed', direction: 'rtl', locale: 'en-US',
    strings: { usingComputer: 'Codex is using your computer', escToCancel: 'Esc to cancel' },
  });
  assert.deepEqual(buildOverlayConfig({ locale: 'ZH-tw', strings: { usingComputer: '正在使用你的電腦' } }).strings,
    { usingComputer: '正在使用你的電腦', escToCancel: '按 Esc 取消' });
  for (const options of [{ locale: 'bad_locale' }, { locale: ['zh-CN'] }, { accentColor: 'blue' }, { direction: 'up' },
    { strings: [] }, { strings: { usingComputer: '' } }]) assert.throws(() => buildOverlayConfig(options), invalid);
});

test('同目录 rename 原子覆盖配置；Windows 占用时保留旧文件并清理临时文件', async t => {
  const f = await fixture(t);
  const warnings = [];
  const options = { ...f, logger: { warn: text => warnings.push(text) } };
  assert.equal(await writeOverlayConfig(f.codexHome, {}, options), f.path);
  assert.deepEqual(JSON.parse(await readFile(f.path, 'utf8')), buildOverlayConfig());
  const replacement = { locale: 'en-US', accentColor: '#7c3aed' };
  assert.equal(await writeOverlayConfig(f.codexHome, replacement, options), f.path);
  const previous = await readFile(f.path, 'utf8');
  assert.deepEqual(JSON.parse(previous), buildOverlayConfig(replacement));
  assert.deepEqual(await readdir(f.directory), ['config.json']);
  assert.deepEqual(warnings, []);

  if (process.platform === 'win32') {
    const occupied = await open(f.path, 'r');
    try {
      assert.equal(await writeOverlayConfig(f.codexHome, { locale: 'zh-CN' }, options), null);
      assert.equal(await readFile(f.path, 'utf8'), previous);
      assert.deepEqual(await readdir(f.directory), ['config.json']);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /无法写入/);
    } finally { await occupied.close(); }
  }
});

test('损坏或字段缺失的旧配置记 warn 并重写有效配置', async t => {
  const f = await fixture(t);
  const warnings = [];
  const logger = { warn: text => warnings.push(text) };
  await mkdir(f.directory, { recursive: true });
  for (const damage of ['{bad', '{}', JSON.stringify({ ...buildOverlayConfig(), direction: 'up' })]) {
    await writeFile(f.path, damage);
    assert.equal(await writeOverlayConfig(f.codexHome, { locale: 'en' }, { ...f, logger }), f.path);
    assert.deepEqual(JSON.parse(await readFile(f.path, 'utf8')), buildOverlayConfig({ locale: 'en' }));
  }
  assert.equal(warnings.length, 3);
  assert(warnings.every(message => /损坏/.test(message)));
});

test('不安全的 CODEX_HOME 和写入失败都只记 warn，已有配置仍可使用', async t => {
  const f = await fixture(t);
  const warnings = [];
  const options = { ...f, logger: { warn: text => warnings.push(text) } };
  assert.equal(await writeOverlayConfig(join(f.homeDir, '.CODEX'), {}, options), null);
  assert.deepEqual(await readdir(f.temporary.path), []);
  assert.equal(await writeOverlayConfig(f.codexHome, {}, options), f.path);
  assert.equal(await writeOverlayConfig(f.codexHome, { accentColor: 'invalid' }, options), null);
  assert.deepEqual(JSON.parse(await readFile(f.path, 'utf8')), buildOverlayConfig());
  const blocked = join(f.allowedRoot, 'blocked');
  await mkdir(join(blocked, 'computer-use', 'config.json'), { recursive: true });
  assert.equal(await writeOverlayConfig(blocked, {}, options), null);
  assert.equal(warnings.length, 3);
  assert.deepEqual(await readdir(join(blocked, 'computer-use')), ['config.json']);
});

test('overlay 按完整语言推导中英与阿语和希伯来语方向，非法语言回退 ltr', () => {
  for (const locale of ['zh-CN', 'en-US', '@invalid', 'ar-!', '', null]) assert.equal(deriveTextDirection(locale), 'ltr');
  for (const locale of ['ar-SA', 'he-IL', 'ar_SA', 'he_IL']) assert.equal(deriveTextDirection(locale), 'rtl');
  assert.equal(buildOverlayConfig({ locale: 'ar-SA' }).direction, 'rtl');
  assert.equal(buildOverlayConfig({ locale: 'he-IL' }).direction, 'rtl');
  assert.equal(buildOverlayConfig({ accentColor: ' #F1A2B3\n' }).accentColor, '#f1a2b3');
});

test('有效 overlay 默认保持 Codex 蓝，仅显式 accentColor 覆盖，保留完整 locale 并按基础语言选择文案', () => {
  const codex = resolveConfig();
  const host = resolveConfig({ appearance: 'host' });
  const uiState = { locale: 'ZH-cn', hostAccentColor: '#A1B2C3' };
  assert.deepEqual(resolveEffectiveOverlay(codex, uiState), { enabled: true, ...buildOverlayConfig() });
  assert.deepEqual(resolveEffectiveOverlay(host, uiState), { enabled: true, ...buildOverlayConfig() });
  assert.deepEqual(resolveEffectiveOverlay(host, { locale: 'ar-sa', hostAccentColor: '#bad\n' }), {
    enabled: true, ...buildOverlayConfig({ locale: 'ar-SA', direction: 'rtl' }),
  });
  for (const hostAccentColor of [null, '#aabbcc', ' #aabbcc', '#aabbcc\n', '#aabbccdd']) {
    assert.equal(resolveEffectiveOverlay(host, { hostAccentColor }).accentColor, '#339cff');
  }
  const fallback = Intl.DateTimeFormat().resolvedOptions().locale || 'zh-CN';
  assert.equal(resolveEffectiveOverlay(host, { locale: '@invalid' }).locale, Intl.getCanonicalLocales(fallback)[0]);
  host.computer.overlay = { enabled: false, accentColor: ' #AB12CD ', locale: 'en-us', direction: 'rtl' };
  assert.deepEqual(resolveEffectiveOverlay(host, uiState), {
    enabled: false, ...buildOverlayConfig({ locale: 'en-US', accentColor: '#ab12cd', direction: 'rtl' }),
  });
});

test('同目标写入按调用顺序串行，失败后继续，禁用跳过目录和配置写入', async t => {
  const f = await fixture(t);
  const warnings = [];
  const options = { ...f, logger: { warn: text => warnings.push(text) } };
  assert.equal(await writeOverlayConfig(f.codexHome, { enabled: false }, options), null);
  assert.deepEqual(await readdir(f.temporary.path), []);
  const completions = [];
  const requests = [{ locale: 'zh-CN' }, { accentColor: 'invalid' }, { locale: 'he-IL' }];
  const results = await Promise.all(requests.map((request, index) => {
    const home = index === 2 && process.platform === 'win32' ? f.codexHome.toUpperCase() : f.codexHome;
    return writeOverlayConfig(home, request, options).then(result => { completions.push(index); return result; });
  }));
  assert.deepEqual(completions, [0, 1, 2]);
  assert.deepEqual(results.map(value => value?.toLowerCase() ?? null), [f.path.toLowerCase(), null, f.path.toLowerCase()]);
  assert.equal(warnings.length, 1);
  assert.deepEqual(JSON.parse(await readFile(f.path, 'utf8')), buildOverlayConfig({ locale: 'he-IL' }));
  assert.deepEqual(await readdir(f.directory), ['config.json']);
  assert.equal(await writeOverlayConfig(f.codexHome, { enabled: false, locale: 'zh' }, options), null);
  assert.deepEqual(JSON.parse(await readFile(f.path, 'utf8')), buildOverlayConfig({ locale: 'he-IL' }));
});

test('私有 CODEX_HOME 指纹取有效的开关、强调色、完整 locale 和方向', () => {
  const config = resolveConfig({ appearance: 'host' });
  const initial = resolveEffectiveOverlay(config, { locale: 'en-US', hostAccentColor: '#a1b2c3' });
  const home = overlay => computerHomeFor('plugin-data', overlay);
  assert.equal(initial.accentColor, '#339cff');
  assert.equal(home(initial), home(resolveEffectiveOverlay(config, { locale: 'en-us', hostAccentColor: '#A1B2C3', colorScheme: 'dark' })));
  assert.equal(home(initial), home(resolveEffectiveOverlay(config, { locale: 'en-US', hostAccentColor: '#ff0000' })));
  for (const override of [{ enabled: false }, { accentColor: '#ff0000' }, { locale: 'en-GB' }, { direction: 'rtl' }]) {
    assert.notEqual(home(initial), home({ ...initial, ...override }));
  }
});
