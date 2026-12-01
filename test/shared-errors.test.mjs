import assert from 'node:assert/strict';
import test from 'node:test';
import { ERROR_CODES, UnifiedError, formatErrorWithHint, fromWireError, toWireError } from '../src/shared/errors.mjs';

test('wire cause keeps only a sanitized, bounded summary', () => {
  const cause = new Error(`${'x'.repeat(250)} Element does not support ValuePattern at "C:\\Private Folder\\native.exe" token=private-value`);
  const original = new UnifiedError('Action failed', { code: ERROR_CODES.ACTION_OUTCOME_UNKNOWN, cause, details: { nativeCode: 'E_NATIVE', extra: 'discard' } });
  const wire = toWireError(original);
  assert.equal(wire.details.nativeCode, 'E_NATIVE');
  assert.equal(wire.details.extra, undefined);
  assert.ok(wire.details.cause.message.length <= 240);
  assert.match(wire.details.cause.message, /ValuePattern.*\[redacted path\].*token=\[redacted\]/);
  assert.doesNotMatch(JSON.stringify(wire), /Private Folder|private-value|stack/);
  const restored = fromWireError(wire);
  assert.deepEqual(restored.details, wire.details);
  assert.equal(restored.cause.message, wire.details.cause.message);
  assert.deepEqual(toWireError(restored), wire);
  assert.equal(toWireError(new UnifiedError('same', { cause: new Error('same') })).details, undefined);
});

test('combined error text keeps one retry warning and skips duplicate root causes', () => {
  const error = new UnifiedError('操作结果未知，禁止自动重试。先取得新的只读观察并核实状态。', {
    code: ERROR_CODES.ACTION_OUTCOME_UNKNOWN, cause: new Error('Element does not support ValuePattern'),
  });
  const formatted = formatErrorWithHint(fromWireError(toWireError(error)), 'computer');
  assert.equal(formatted.match(/禁止自动重试/g).length, 1);
  assert.match(formatted, /ValuePattern/);
  const refreshed = formatErrorWithHint(new UnifiedError('操作已执行，结果刷新失败。请重新观察，禁止重复输入。', {
    code: ERROR_CODES.ACTION_REFRESH_FAILED,
  }), 'computer');
  assert.equal(refreshed.match(/结果刷新/g).length, 1);
  assert.equal(refreshed.match(/禁止重复输入/g).length, 1);
  const repeated = formatErrorWithHint(new UnifiedError('读取失败：ValuePattern', { cause: new Error('ValuePattern') }), 'computer');
  assert.equal(repeated.match(/ValuePattern/g).length, 1);
});
