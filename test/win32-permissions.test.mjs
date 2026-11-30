import assert from 'node:assert/strict';
import test from 'node:test';
import { probeWin32Permissions } from '../src/computer/win32-permissions.mjs';

const now = () => 1234;
const baseline = { platform: 'win32', sessionLocked: null, captureAvailable: false, elevated: false, checkedAt: now() };

test('non-Windows returns unavailable without running a probe', async () => {
  const result = await probeWin32Permissions({ platform: 'linux', now, execFileImpl: () => assert.fail('unexpected subprocess') });
  assert.deepEqual(result, { ...baseline, platform: 'linux', error: '仅支持 Windows 桌面。' });
});

for (const [label, input, expected] of [
  ['standard interactive user', { sessionId: 1, sessionLocked: false, captureAvailable: true, elevated: false }, { sessionLocked: false, captureAvailable: true }],
  ['elevated interactive user', { sessionId: 9, sessionLocked: false, captureAvailable: true, elevated: true }, { sessionLocked: false, captureAvailable: true, elevated: true }],
  ['locked desktop', { sessionId: 2, sessionLocked: true, captureAvailable: true, elevated: false }, { sessionLocked: true }],
  ['session 0', { sessionId: 0, sessionLocked: false, captureAvailable: true, elevated: true }, { elevated: true }],
  ['unknown lock state', { sessionId: 2, sessionLocked: null, captureAvailable: true, elevated: false }, {}],
  ['unlock with unavailable capture', { sessionId: 2, sessionLocked: false, captureAvailable: false, elevated: false }, { sessionLocked: false }],
]) {
  test(`Windows permission probe reports ${label}`, async () => {
    let calls = 0;
    const result = await probeWin32Permissions({ platform: 'win32', now, timeoutMs: 20,
      async execFileImpl(exe, args, options) {
        calls += 1;
        assert.match(exe, /\\powershell\.exe$/i);
        assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
        for (const method of ['GetCurrentProcess', 'IsInRole', 'WTSQuerySessionInformationW', 'WTSFreeMemory',
          'LogonUI', 'OpenInputDesktop(0, false, 0x0100)', 'CloseDesktop', 'DwmIsCompositionEnabled', '18362']) assert(args[3].includes(method));
        assert.deepEqual(options, { windowsHide: true, maxBuffer: 32 * 1024, timeout: 20 });
        return { stdout: `${JSON.stringify(input)}\r\n` };
      },
    });
    assert.equal(calls, 1);
    assert.deepEqual(result, { ...baseline, ...expected });
  });
}

test('probe execution errors and non-JSON or invalid results fail safe without reporting raw commands', async () => {
  for (const execFileImpl of [
    async () => { throw new Error('timeout token=secret\nmore details'); },
    async () => { throw Object.assign(new Error('Command failed: raw script'), { cmd: 'raw script' }); },
    async () => ({ stdout: 'private output' }),
    async () => ({ stdout: '{"sessionLocked":"no","elevated":true,"captureAvailable":true}' }),
  ]) {
    const { error, ...result } = await probeWin32Permissions({ platform: 'win32', now, execFileImpl });
    assert.deepEqual(result, baseline);
    assert.equal(typeof error, 'string');
    assert.doesNotMatch(error, /secret|raw script|private output|more details/);
  }
});
