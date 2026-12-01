import { ERROR_CODES, UnifiedError } from './errors.mjs';

const rule = (id, category, reason, names, prefixes = [], titleNames = []) => Object.freeze({
  id, category, reason, names: Object.freeze(names), prefixes: Object.freeze(prefixes), titleNames: Object.freeze(titleNames),
});

/** Auditable Windows security-boundary rules; confirmation and auto-approval cannot override them. */
export const SENSITIVE_APP_RULES = Object.freeze([
  rule('windows-lock-screen', 'system-security', '锁屏界面只能由用户本人操作。', ['lockapp']),
  rule('windows-logon-ui', 'system-security', 'Windows 登录界面只能由用户本人操作。', ['logonui']),
  rule('windows-credential-ui', 'credential', 'Windows 凭据对话框只能由用户本人操作。', ['credentialuibroker', 'credential ui broker']),
  rule('windows-uac', 'system-security', 'UAC 与安全权限对话框只能由用户本人操作。', ['consent', 'user account control'], [],
    ['user account control', '用户帐户控制', '用户账户控制']),
  rule('windows-security', 'system-security', 'Windows 安全中心只能由用户本人操作。',
    ['sechealthui', 'microsoft.sechealthui', 'windowssecurity', 'windows security'],
    ['microsoft.sechealthui_', 'microsoft.windowssecurity_'], ['windows security', 'windows 安全中心']),
  rule('windows-task-manager', 'system-security', '任务管理器可终止安全与运行时进程，禁止自动控制。', ['taskmgr']),
  rule('1password', 'password-manager', '密码管理器只能由用户本人操作。', ['1password']),
  rule('bitwarden', 'password-manager', '密码管理器只能由用户本人操作。', ['bitwarden']),
  rule('keepass', 'password-manager', '密码管理器只能由用户本人操作。', ['keepass']),
  rule('keepassxc', 'password-manager', '密码管理器只能由用户本人操作。', ['keepassxc']),
  rule('dashlane', 'password-manager', '密码管理器只能由用户本人操作。', ['dashlane']),
  rule('lastpass', 'password-manager', '密码管理器只能由用户本人操作。', ['lastpass']),
  rule('enpass', 'password-manager', '密码管理器只能由用户本人操作。', ['enpass']),
  rule('roboform', 'password-manager', '密码管理器只能由用户本人操作。', ['roboform']),
  rule('protonpass', 'password-manager', '密码管理器只能由用户本人操作。', ['protonpass']),
  rule('keychain', 'password-manager', '系统钥匙串只能由用户本人操作。', ['keychain']),
  rule('authenticator', 'authenticator', '认证器与动态验证码只能由用户本人操作。', ['authenticator']),
]);

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tokenPattern = name => new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(name)}(?:$|[^a-z0-9])`, 'i');

function matchValue(value, titleOnly = false) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let normalized = value.trim();
  if (normalized.length > 1 && ((normalized.startsWith('"') && normalized.endsWith('"'))
    || (normalized.startsWith("'") && normalized.endsWith("'")))) normalized = normalized.slice(1, -1).trim();
  if (titleOnly) {
    const title = normalized.toLowerCase();
    return SENSITIVE_APP_RULES.find(candidate => candidate.titleNames.includes(title)) ?? null;
  }
  const basename = normalized.split(/[\\/]/).pop().toLowerCase();
  const stem = basename.endsWith('.exe') ? basename.slice(0, -4) : basename;
  for (const candidate of SENSITIVE_APP_RULES) {
    if (candidate.prefixes.some(prefix => basename.startsWith(prefix))) return candidate;
    if (candidate.names.some(name => basename === name || basename === `${name}.exe` || tokenPattern(name).test(stem))) {
      return candidate;
    }
  }
  return null;
}

export function matchSensitiveApp(target) {
  const object = target && typeof target === 'object' ? target : null;
  const values = typeof target === 'string' ? [target] : object ? [object.app, object.id, object.displayName] : [];
  const matched = values.map(value => matchValue(value)).find(Boolean) ?? (object && matchValue(object.title, true));
  return matched ? { blocked: true, ruleId: matched.id, category: matched.category, reason: matched.reason } : null;
}

export function isSensitiveApp(target) {
  return matchSensitiveApp(target) !== null;
}

export function assertNotSensitiveApp(target) {
  const matched = matchSensitiveApp(target);
  if (matched) throw new UnifiedError(`安全策略已阻止敏感应用：${matched.reason}`, {
    code: ERROR_CODES.INVALID_ARGUMENT,
    details: { ruleId: matched.ruleId, category: matched.category },
  });
}

function sensitiveDenial(matched) {
  return {
    reason: `安全策略已阻止敏感应用：${matched.reason}`,
    info: { ruleId: matched.ruleId, category: matched.category },
  };
}

function staticSensitiveLaunch(code) {
  const direct = /\b(?:launch_app|launchApp)\s*\(\s*(['"`])([^'"`\r\n]*)\1/g;
  const object = /\b(?:launch_app|launchApp)\s*\(\s*\{([\s\S]{0,2000}?)\}\s*\)/g;
  const appProperty = /\bapp\s*:\s*(['"`])([^'"`\r\n]*)\1/g;
  for (const match of code.matchAll(direct)) {
    const matched = matchSensitiveApp(match[2]);
    if (matched) return matched;
  }
  for (const call of code.matchAll(object)) {
    for (const match of call[1].matchAll(appProperty)) {
      const matched = matchSensitiveApp(match[2]);
      if (matched) return matched;
    }
  }
  return null;
}

/** Synchronous DSH ToolGuard. Runtime worker validation remains the second enforcement layer. */
export function createToolGuard(config = {}) {
  const configured = config.computer?.allowedApps ?? config.allowedApps ?? [];
  const allowedApps = Array.isArray(configured) ? new Set(configured) : new Set();
  return exec => {
    const name = exec?.name;
    if (typeof name !== 'string' || !(name.startsWith('codex_computer_') || name.startsWith('codex_browser_'))) return undefined;
    const rawArgs = exec?.arguments;
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    if (name === 'codex_computer_action' && args.action === 'launch_app') {
      const matched = matchSensitiveApp(args.app);
      if (matched) return sensitiveDenial(matched);
      if (allowedApps.size && !allowedApps.has(args.app)) return '目标应用不在 computer.allowedApps 允许列表中。';
    }
    if (name === 'codex_computer_action' && args.action === 'press_key' && typeof args.key === 'string'
      && args.key.split('+').some(key => /^(?:win|windows|meta|super|cmd|command|os)(?:_[lr])?$/i.test(key.trim()))) {
      return '不支持 Windows / Meta / Super / Command 快捷键。';
    }
    if (name === 'codex_computer_js') {
      if (typeof args.code === 'string' && !args.code.trim()) return 'codex_computer_js 的 code 不能为空白。';
      if (typeof args.code === 'string') {
        const matched = staticSensitiveLaunch(args.code);
        if (matched) return sensitiveDenial(matched);
      }
    }
    return undefined;
  };
}
