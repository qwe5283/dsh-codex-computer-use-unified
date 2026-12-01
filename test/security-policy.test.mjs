import assert from 'node:assert/strict';
import test from 'node:test';
import { ERROR_CODES, OUTCOMES } from '../src/shared/errors.mjs';
import {
  SENSITIVE_APP_RULES, assertNotSensitiveApp, createToolGuard, isSensitiveApp, matchSensitiveApp,
} from '../src/shared/security-policy.mjs';

const call = (name, args) => ({ name, arguments: args });
const denial = (guard, name, args) => {
  const result = guard(call(name, args));
  assert.equal(result instanceof Promise, false, 'ToolGuard 必须同步返回');
  return result;
};

test('敏感应用规则可审计，覆盖进程、路径、AUMID 与显示名', () => {
  assert.ok(SENSITIVE_APP_RULES.length >= 15);
  for (const rule of SENSITIVE_APP_RULES) {
    assert.ok(rule.id && rule.category && rule.reason);
    assert.ok(Object.isFrozen(rule));
  }
  for (const target of [
    '1Password.exe', 'C:\\Users\\user\\AppData\\Local\\1Password\\1Password.exe', 'KeePassXC.exe',
    'CredentialUIBroker.exe', 'LockApp.exe', 'consent.exe', 'C:\\Windows\\System32\\consent.exe', 'SecHealthUI.exe',
    'Microsoft.SecHealthUI_8wekyb3d8bbwe!App', 'WindowsSecurity', 'Taskmgr.exe',
    'Bitwarden', 'KeePass', 'Dashlane', 'LastPass', 'Enpass', 'RoboForm', 'ProtonPass', 'Keychain',
    { app: 'safe.exe', displayName: 'Microsoft Authenticator' },
  ]) {
    const matched = matchSensitiveApp(target);
    assert.equal(matched?.blocked, true, JSON.stringify(target));
    assert.ok(matched.ruleId && matched.category && matched.reason);
    assert.equal(isSensitiveApp(target), true);
  }
  assert.equal(matchSensitiveApp({ app: 'safe.exe', title: 'User Account Control' }).ruleId, 'windows-uac');
  assert.equal(matchSensitiveApp(null), null);
});

test('普通应用与相似子串不被敏感应用规则误杀', () => {
  for (const target of [
    'mspaint.exe', 'notepad.exe', 'Code.exe', 'Not1Password.exe', 'KeePassXCFork.exe',
    'AuthenticatorPro.exe', 'C:\\Tools\\MyTaskmgrHelper.exe',
    { app: 'Code.exe', title: 'app-consent.mjs - Visual Studio Code' },
    { app: 'notepad.exe', title: 'Keychain & Authenticator notes - Notepad' },
    { app: 'unknown', title: 'User Account Control - Settings' },
    null, undefined, '', {},
  ]) {
    assert.equal(matchSensitiveApp(target), null, JSON.stringify(target));
    assert.equal(isSensitiveApp(target), false);
    assert.doesNotThrow(() => assertNotSensitiveApp(target));
  }
  assert.throws(() => assertNotSensitiveApp('C:\\Windows\\System32\\consent.exe'), error => {
    assert.equal(error.code, ERROR_CODES.INVALID_ARGUMENT);
    assert.equal(error.outcome, OUTCOMES.NOT_EXECUTED);
    assert.equal(error.details.ruleId, 'windows-uac');
    return true;
  });
});

test('ToolGuard 同步硬拒敏感应用、允许列表外应用与系统修饰键', () => {
  const guard = createToolGuard({ computer: { allowedApps: ['1Password.exe', 'notepad.exe'] }, autoApprove: { apps: true } });
  const sensitive = denial(guard, 'codex_computer_action', { action: 'launch_app', app: '1Password.exe' });
  assert.match(sensitive.reason, /敏感应用/);
  assert.deepEqual(sensitive.info, { ruleId: '1password', category: 'password-manager' });
  assert.equal(denial(guard, 'codex_computer_action', { action: 'launch_app', app: 'notepad.exe' }), undefined);
  assert.match(denial(guard, 'codex_computer_action', { action: 'launch_app', app: 'mspaint.exe' }), /allowedApps/);
  for (const key of ['Win+r', 'Meta_L+a', 'Super+s', 'Command+r', 'Control_L+Windows_R+Return']) {
    assert.match(denial(guard, 'codex_computer_action', { action: 'press_key', key }), /快捷键/);
  }
  assert.equal(denial(guard, 'codex_computer_action', { action: 'press_key', key: 'Control_L+a' }), undefined);
  assert.equal(denial(guard, 'codex_browser_js', { code: 'return 1' }), undefined);
  assert.equal(denial(guard, 'other_tool', { action: 'launch_app', app: '1Password.exe' }), undefined);
});

test('ToolGuard 静态拒绝 computer_js 空白代码和字面量敏感启动', () => {
  const guard = createToolGuard();
  assert.match(denial(guard, 'codex_computer_js', { code: ' \n\t ' }), /不能为空白/);
  for (const code of [
    'await cua.launch_app({ app: "1Password.exe" })',
    "cua.launch_app('C:\\\\Windows\\\\System32\\\\consent.exe')",
    'cua.launchApp({ reason: "test", app: "KeePassXC.exe" })',
    'cua.launch_app({ app: `Bitwarden.exe` })',
  ]) {
    assert.equal(denial(guard, 'codex_computer_js', { code }).info.ruleId !== undefined, true);
  }
  for (const code of [
    'await cua.launch_app({ app: "notepad.exe" })',
    'const target = getTarget(); await cua.launch_app({ app: target })',
    'return 1 + 1',
  ]) {
    assert.equal(denial(guard, 'codex_computer_js', { code }), undefined);
  }
  assert.equal(denial(guard, 'codex_computer_status', {}), undefined);
});
