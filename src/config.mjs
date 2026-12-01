import { ERROR_CODES, UnifiedError } from './shared/errors.mjs';

export const CONFIG_LIMITS = Object.freeze({
  computer: Object.freeze({ timeoutMs: Object.freeze([1000, 120_000]), observationTtlMs: Object.freeze([1000, 600_000]) }),
  browser: Object.freeze({ timeoutMs: Object.freeze([1000, 300_000]) }),
  approvalTimeoutMs: Object.freeze([1, 600_000]),
});

export const DEFAULT_CONFIG = Object.freeze({
  computer: Object.freeze({
    timeoutMs: 30_000, approvalTimeoutMs: 120_000, skyDir: null, codexPath: null,
    allowedApps: Object.freeze([]), observationTtlMs: 120_000, legacyTools: false, warmHelper: false,
    overlay: Object.freeze({ enabled: true, accentColor: null, locale: null }),
  }),
  browser: Object.freeze({
    timeoutMs: 60_000, approvalTimeoutMs: 120_000, browserDesktopDir: null, availableBackends: 'chrome',
  }),
  autoApprove: Object.freeze({ browserAccess: false, apps: false, sites: false }),
  toolActivation: 'skill',
  appearance: 'codex',
  assets: Object.freeze({ useLocalCodexAssets: false }),
});

const own = (obj, key) => Object.hasOwn(obj, key);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isBoolean = value => typeof value === 'boolean';
const nonBlank = value => typeof value === 'string' && Boolean(value.trim()) && !value.includes('\0');
const optionalString = value => value === null || nonBlank(value);
const optionalLocale = value => {
  if (value === null) return true;
  if (!nonBlank(value)) return false;
  try { return Intl.getCanonicalLocales(value).length === 1; } catch { return false; }
};
const integerIn = ([min, max]) => value => Number.isInteger(value) && value >= min && value <= max;

function invalid(key) {
  return new UnifiedError(`配置项 ${key} 的值无效。`, { code: ERROR_CODES.INVALID_ARGUMENT });
}

export function normalizeAvailableBackends(value) {
  if (typeof value !== 'string') throw invalid('browser.availableBackends');
  return value.split(',').map(backend => backend.trim())
    .filter(backend => backend && backend.toLowerCase() !== 'iab').join(',');
}

export function resolveConfig(rawConfig = {}, { logger } = {}) {
  if (!isObject(rawConfig)) throw invalid('config');
  const warnings = [];
  const object = (source, key, label = key) => {
    if (!own(source, key)) return {};
    if (!isObject(source[key])) throw invalid(label);
    return source[key];
  };
  const read = (source, key, defaults, valid, label, alias) => {
    if (own(source, key)) {
      if (!valid(source[key])) throw invalid(label);
      return source[key];
    }
    return alias && own(rawConfig, alias) && valid(rawConfig[alias]) ? rawConfig[alias] : defaults[key];
  };
  const timeout = (surface, source) => {
    const [min, max] = CONFIG_LIMITS[surface].timeoutMs;
    if (!own(source, 'timeoutMs') && own(rawConfig, 'timeoutMs') && Number.isFinite(rawConfig.timeoutMs)) {
      const original = Math.round(rawConfig.timeoutMs);
      const bounded = Math.max(min, Math.min(max, original));
      if (bounded !== original) {
        const warning = `旧配置 timeoutMs=${rawConfig.timeoutMs} 已将 ${surface}.timeoutMs 调整为 ${bounded} ms。`;
        warnings.push(warning);
        logger?.warn?.(warning);
      }
      return bounded;
    }
    return read(source, 'timeoutMs', DEFAULT_CONFIG[surface], integerIn([min, max]), `${surface}.timeoutMs`);
  };
  const computer = object(rawConfig, 'computer');
  const browser = object(rawConfig, 'browser');
  const autoApprove = object(rawConfig, 'autoApprove');
  const assets = object(rawConfig, 'assets');
  const overlay = object(computer, 'overlay', 'computer.overlay');
  return {
    computer: {
      timeoutMs: timeout('computer', computer),
      approvalTimeoutMs: read(computer, 'approvalTimeoutMs', DEFAULT_CONFIG.computer, integerIn(CONFIG_LIMITS.approvalTimeoutMs), 'computer.approvalTimeoutMs', 'approvalTimeoutMs'),
      skyDir: read(computer, 'skyDir', DEFAULT_CONFIG.computer, optionalString, 'computer.skyDir', 'skyDir'),
      codexPath: read(computer, 'codexPath', DEFAULT_CONFIG.computer, optionalString, 'computer.codexPath', 'codexPath'),
      allowedApps: [...read(computer, 'allowedApps', DEFAULT_CONFIG.computer, value => Array.isArray(value) && Array.from(value).every(nonBlank), 'computer.allowedApps', 'allowedApps')],
      observationTtlMs: read(computer, 'observationTtlMs', DEFAULT_CONFIG.computer, integerIn(CONFIG_LIMITS.computer.observationTtlMs), 'computer.observationTtlMs', 'observationTtlMs'),
      legacyTools: read(computer, 'legacyTools', DEFAULT_CONFIG.computer, isBoolean, 'computer.legacyTools'),
      warmHelper: read(computer, 'warmHelper', DEFAULT_CONFIG.computer, isBoolean, 'computer.warmHelper'),
      overlay: {
        enabled: read(overlay, 'enabled', DEFAULT_CONFIG.computer.overlay, isBoolean, 'computer.overlay.enabled'),
        accentColor: read(overlay, 'accentColor', DEFAULT_CONFIG.computer.overlay, value => value === null || (typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value)), 'computer.overlay.accentColor'),
        locale: read(overlay, 'locale', DEFAULT_CONFIG.computer.overlay, optionalLocale, 'computer.overlay.locale'),
      },
    },
    browser: {
      timeoutMs: timeout('browser', browser),
      approvalTimeoutMs: read(browser, 'approvalTimeoutMs', DEFAULT_CONFIG.browser, integerIn(CONFIG_LIMITS.approvalTimeoutMs), 'browser.approvalTimeoutMs', 'approvalTimeoutMs'),
      browserDesktopDir: read(browser, 'browserDesktopDir', DEFAULT_CONFIG.browser, optionalString, 'browser.browserDesktopDir', 'browserDesktopDir'),
      availableBackends: normalizeAvailableBackends(read(browser, 'availableBackends', DEFAULT_CONFIG.browser, value => typeof value === 'string', 'browser.availableBackends', 'availableBackends')),
    },
    autoApprove: {
      browserAccess: read(autoApprove, 'browserAccess', DEFAULT_CONFIG.autoApprove, isBoolean, 'autoApprove.browserAccess', 'autoApproveBrowserAccess'),
      apps: read(autoApprove, 'apps', DEFAULT_CONFIG.autoApprove, isBoolean, 'autoApprove.apps', 'autoApproveApps'),
      sites: read(autoApprove, 'sites', DEFAULT_CONFIG.autoApprove, isBoolean, 'autoApprove.sites', 'autoApproveSites'),
    },
    toolActivation: read(rawConfig, 'toolActivation', DEFAULT_CONFIG, value => value === 'skill' || value === 'always', 'toolActivation'),
    appearance: read(rawConfig, 'appearance', DEFAULT_CONFIG, value => value === 'codex' || value === 'host', 'appearance'),
    assets: { useLocalCodexAssets: read(assets, 'useLocalCodexAssets', DEFAULT_CONFIG.assets, isBoolean, 'assets.useLocalCodexAssets') },
    warnings,
  };
}

export function buildBrowserWireConfig(resolvedConfig, { timeoutMsOverride } = {}) {
  const { timeoutMs, approvalTimeoutMs, availableBackends, browserDesktopDir } = resolvedConfig.browser;
  if (timeoutMsOverride !== undefined && !integerIn(CONFIG_LIMITS.browser.timeoutMs)(timeoutMsOverride)) {
    throw invalid('timeout_ms');
  }
  return {
    timeoutMs: timeoutMsOverride ?? timeoutMs, approvalTimeoutMs, availableBackends,
    ...(browserDesktopDir ? { browserDesktopDir } : {}),
  };
}

export function buildComputerWireConfig(resolvedConfig, { codexCliPathHint, codexHome } = {}) {
  const { timeoutMs, approvalTimeoutMs, allowedApps, observationTtlMs, skyDir, codexPath, warmHelper } = resolvedConfig.computer;
  return {
    timeoutMs, approvalTimeoutMs, allowedApps: [...allowedApps], observationTtlMs,
    // P9-04: the warm helper switch is fixed for a worker's lifetime, so it is part of the initialization fingerprint.
    warmHelper: warmHelper === true,
    ...(skyDir ? { skyDir } : {}), ...(codexPath ? { codexPath } : {}),
    ...(codexCliPathHint ? { codexCliPathHint } : {}),
    ...(codexHome ? { codexHome } : {}),
  };
}

export function getFixedConfigFingerprint(surface, wireConfig) {
  const config = wireConfig;
  if (surface === 'browser') return JSON.stringify([config.browserDesktopDir, config.availableBackends]);
  if (surface !== 'computer') throw invalid('surface');
  return JSON.stringify([config.skyDir, config.codexPath, config.codexCliPathHint, config.codexHome,
    config.allowedApps, config.observationTtlMs, config.warmHelper === true]);
}
