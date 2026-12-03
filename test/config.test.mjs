import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, buildBrowserWireConfig, buildComputerWireConfig, getFixedConfigFingerprint, normalizeAvailableBackends, resolveConfig } from '../src/config.mjs';
import { UnifiedError } from '../src/shared/errors.mjs';
import { normalizeImageInput, normalizeImageInputs } from '../src/shared/images.mjs';

const invalid = error => error instanceof UnifiedError && error.code === 'INVALID_ARGUMENT';

test('default and namespaced config match the two wire projections', () => {
  const { warnings, ...defaults } = resolveConfig();
  assert.deepEqual(defaults, DEFAULT_CONFIG);
  assert.equal('appearance' in DEFAULT_CONFIG, false);
  assert.equal('assets' in DEFAULT_CONFIG, false);
  assert.deepEqual(warnings, []);
  const config = resolveConfig({
    computer: { timeoutMs: 1111, approvalTimeoutMs: 8, skyDir: 'C:\\sky', codexPath: 'C:\\codex.exe', allowedApps: ['app'],
      observationTtlMs: 1500, legacyTools: true, warmHelper: true, overlay: { enabled: false, accentColor: '#9fba0e', locale: 'zh-CN' } },
    browser: { timeoutMs: 3333, approvalTimeoutMs: 7, browserDesktopDir: 'C:\\browser', availableBackends: ' , edge, iab, IAB ,chrome' },
    autoApprove: { browserAccess: true, apps: false, sites: true }, toolActivation: 'always',
  });
  assert.deepEqual(config.computer.overlay, { enabled: false, accentColor: '#9fba0e', locale: 'zh-CN' });
  assert.deepEqual(config.autoApprove, { browserAccess: true, apps: false, sites: true });
  assert.equal(config.computer.legacyTools, true);
  assert.equal(config.computer.warmHelper, true);
  assert.equal(config.toolActivation, 'always');
  assert.equal('appearance' in config, false);
  assert.equal('assets' in config, false);
  assert.deepEqual(buildBrowserWireConfig(config, { timeoutMsOverride: 4444 }), {
    timeoutMs: 4444, approvalTimeoutMs: 7, browserDesktopDir: 'C:\\browser', availableBackends: 'edge,chrome',
  });
  assert.deepEqual(buildComputerWireConfig(config, { codexCliPathHint: 'C:\\hint.exe', codexHome: 'C:\\private' }), {
    timeoutMs: 1111, approvalTimeoutMs: 8, skyDir: 'C:\\sky', codexPath: 'C:\\codex.exe', allowedApps: ['app'],
    observationTtlMs: 1500, warmHelper: true, codexCliPathHint: 'C:\\hint.exe', codexHome: 'C:\\private',
  });
  assert.deepEqual(buildComputerWireConfig(resolveConfig()), {
    timeoutMs: 30_000, approvalTimeoutMs: 120_000, allowedApps: [], observationTtlMs: 120_000, warmHelper: false,
  });
  assert.throws(() => buildBrowserWireConfig(config, { timeoutMsOverride: 1000.5 }), invalid);
  assert.throws(() => buildBrowserWireConfig(config, { timeoutMsOverride: null }), invalid);
});

test('all legacy aliases fill both namespaces and explicit values take precedence', () => {
  const raw = { timeoutMs: 2000.7, approvalTimeoutMs: 55, autoApproveBrowserAccess: true, autoApproveApps: true, autoApproveSites: true,
    browserDesktopDir: 'desktop', availableBackends: 'edge, iab', skyDir: 'sky', codexPath: 'codex.exe', allowedApps: ['id'], observationTtlMs: 3456 };
  const legacy = resolveConfig(raw);
  assert.deepEqual(legacy.computer, { ...DEFAULT_CONFIG.computer, timeoutMs: 2001, approvalTimeoutMs: 55, skyDir: 'sky', codexPath: 'codex.exe', allowedApps: ['id'], observationTtlMs: 3456 });
  assert.deepEqual(legacy.browser, { timeoutMs: 2001, approvalTimeoutMs: 55, browserDesktopDir: 'desktop', availableBackends: 'edge' });
  assert.deepEqual(legacy.autoApprove, { browserAccess: true, apps: true, sites: true });
  const explicit = resolveConfig({ ...raw, browser: { availableBackends: '', timeoutMs: 6000 },
    computer: { allowedApps: [], codexPath: null }, autoApprove: { apps: false, sites: false } });
  assert.equal(explicit.browser.availableBackends, '');
  assert.equal(explicit.browser.timeoutMs, 6000);
  assert.equal(explicit.computer.timeoutMs, 2001);
  assert.equal(explicit.computer.codexPath, null);
  assert.deepEqual(explicit.computer.allowedApps, []);
  assert.deepEqual(explicit.autoApprove, { browserAccess: true, apps: false, sites: false });
});

test('D11 warns independently when a rounded legacy timeout crosses a limit', () => {
  const emitted = [];
  const options = { logger: { warn: warning => emitted.push(warning) } };
  const high = resolveConfig({ timeoutMs: 200_000.4 }, options);
  assert.equal(high.computer.timeoutMs, 120_000);
  assert.equal(high.browser.timeoutMs, 200_000);
  assert.equal(high.warnings.length, 1);
  assert.match(high.warnings[0], /computer\.timeoutMs/);
  const max = resolveConfig({ timeoutMs: 900_000, computer: { timeoutMs: 70_000 } }, options);
  assert.equal(max.computer.timeoutMs, 70_000);
  assert.equal(max.browser.timeoutMs, 300_000);
  assert.equal(max.warnings.length, 1);
  const min = resolveConfig({ timeoutMs: 100 }, options);
  assert.equal(min.computer.timeoutMs, 1000);
  assert.equal(min.browser.timeoutMs, 1000);
  assert.equal(min.warnings.length, 2);
  assert.deepEqual(emitted, [...high.warnings, ...max.warnings, ...min.warnings]);
  assert.deepEqual(resolveConfig({ timeoutMs: 999.5 }).warnings, []);
});

test('deprecated appearance and assets fields are tolerated with warnings for upgrade compatibility', () => {
  const emitted = [];
  const options = { logger: { warn: warning => emitted.push(warning) } };
  const resolved = resolveConfig({
    appearance: 'host',
    assets: { useLocalCodexAssets: true },
    computer: { overlay: { enabled: false, accentColor: '#10a37f' } },
    browser: { availableBackends: 'edge' },
  }, options);
  assert.equal('appearance' in resolved, false);
  assert.equal('assets' in resolved, false);
  assert.deepEqual(resolved.computer.overlay, { enabled: false, accentColor: '#10a37f', locale: null });
  assert.equal(resolved.browser.availableBackends, 'edge');
  assert.equal(resolved.warnings.length, 2);
  assert.match(resolved.warnings[0], /appearance/);
  assert.match(resolved.warnings[1], /assets/);
  assert.deepEqual(emitted, resolved.warnings);

  // Even malformed legacy values are ignored without crashing startup.
  const malformedLegacy = resolveConfig({ appearance: 'other', assets: null });
  assert.equal(malformedLegacy.warnings.length, 2);
  assert.equal('appearance' in malformedLegacy, false);
  assert.equal('assets' in malformedLegacy, false);

  // Invalid active keys alongside deprecated keys still fail validation.
  assert.throws(() => resolveConfig({ appearance: 'codex', toolActivation: 'sometimes' }), invalid);
});

test('explicit malformed settings fail with INVALID_ARGUMENT even with valid aliases', () => {
  for (const raw of [null, { computer: null }, { browser: [] }, { timeoutMs: 3000, computer: { timeoutMs: 1000.2 } },
    { timeoutMs: 3000, browser: { timeoutMs: 300001 } }, { approvalTimeoutMs: 10, browser: { approvalTimeoutMs: 0 } },
    { browser: { availableBackends: 3 } }, { computer: { allowedApps: [''] } }, { computer: { skyDir: '' } },
    { computer: { overlay: { accentColor: 'red' } } }, { autoApprove: { apps: 'false' } },
    { autoApprove: { sites: 'false' } }, { computer: { legacyTools: 0 } }, { computer: { warmHelper: 'false' } },
    { toolActivation: 'sometimes' }]) {
    assert.throws(() => resolveConfig(raw), invalid);
  }
  assert.equal(normalizeAvailableBackends(' ,iab,IAB,, '), '');
});

test('fixed fingerprints change for initialization and observation settings only', () => {
  const browser = buildBrowserWireConfig(DEFAULT_CONFIG);
  assert.equal(getFixedConfigFingerprint('browser', browser), getFixedConfigFingerprint('browser', { ...browser, timeoutMs: 1500 }));
  assert.notEqual(getFixedConfigFingerprint('browser', browser), getFixedConfigFingerprint('browser', { ...browser, availableBackends: '' }));
  const computer = buildComputerWireConfig(DEFAULT_CONFIG);
  assert.equal(getFixedConfigFingerprint('computer', computer), getFixedConfigFingerprint('computer', { ...computer, approvalTimeoutMs: 12 }));
  assert.notEqual(getFixedConfigFingerprint('computer', computer), getFixedConfigFingerprint('computer', { ...computer, allowedApps: ['new'] }));
  assert.notEqual(getFixedConfigFingerprint('computer', computer), getFixedConfigFingerprint('computer', { ...computer, codexHome: 'private-overlay-settings' }));
  // P9-04: toggling the warm helper must rebuild the worker instead of reusing the old helper process.
  assert.notEqual(getFixedConfigFingerprint('computer', computer), getFixedConfigFingerprint('computer', { ...computer, warmHelper: true }));
  const warm = buildComputerWireConfig(resolveConfig({ computer: { warmHelper: true } }));
  assert.equal(warm.warmHelper, true);
  assert.equal(getFixedConfigFingerprint('computer', warm), getFixedConfigFingerprint('computer', { ...warm, timeoutMs: 1500 }));
});

test('image normalization handles data URLs and limits bytes and count', () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const url = `data:image/png;base64,${png.toString('base64')}`;
  assert.deepEqual(normalizeImageInput(url), { buffer: png, bytes: 8, mediaType: 'image/png', ext: 'png' });
  assert.deepEqual(normalizeImageInputs([{ data: url }, new Uint8Array(png)])[1].buffer, png);
  assert.throws(() => normalizeImageInput(url, { maxImageBytes: 7 }), /超过上限/);
  assert.throws(() => normalizeImageInputs(Array(9).fill(url)), /最多返回 8/);
  assert.throws(() => normalizeImageInput(url.replace('png', 'webp')), /媒体类型不一致/);
});
