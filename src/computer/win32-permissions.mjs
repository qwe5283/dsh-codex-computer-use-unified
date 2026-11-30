import { execFile } from 'node:child_process';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import { sanitizeDiagnosticText } from '../shared/logging.mjs';

const execFileAsync = promisify(execFile);
const PROBE = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class CxuDesktopPermissions {
  // Include the aligned member following SessionFlags so the union's offset matches WTSINFOEXW.
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct SessionInfo {
    public uint SessionId;
    public int State;
    public int SessionFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 33)] public string Station;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 21)] public string User;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 18)] public string Domain;
    public long LogonTime;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct SessionInfoEx { public uint Level; public SessionInfo Data; }

  [DllImport("wtsapi32.dll", ExactSpelling = true)]
  private static extern bool WTSQuerySessionInformationW(IntPtr server, int session, int infoClass, out IntPtr info, out int bytes);
  [DllImport("wtsapi32.dll")]
  private static extern void WTSFreeMemory(IntPtr buffer);
  [DllImport("user32.dll")]
  private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")]
  private static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  private static extern bool GetUserObjectInformationW(IntPtr handle, int index, StringBuilder value, uint bytes, out uint needed);
  [DllImport("dwmapi.dll")]
  private static extern int DwmIsCompositionEnabled([MarshalAs(UnmanagedType.Bool)] out bool enabled);

  public static bool? WtsLocked(int sessionId) {
    IntPtr buffer = IntPtr.Zero;
    try {
      int bytes;
      if (!WTSQuerySessionInformationW(IntPtr.Zero, -1, 25, out buffer, out bytes) || buffer == IntPtr.Zero) return null;
      int data = Marshal.OffsetOf(typeof(SessionInfoEx), "Data").ToInt32();
      int flags = data + Marshal.OffsetOf(typeof(SessionInfo), "SessionFlags").ToInt32();
      if (bytes < flags + sizeof(int) || Marshal.ReadInt32(buffer) != 1 || Marshal.ReadInt32(buffer, data) != sessionId) return null;
      int state = Marshal.ReadInt32(buffer, flags);
      return state == 0 ? (bool?)true : state == 1 ? (bool?)false : null;
    } catch { return null; }
    finally { if (buffer != IntPtr.Zero) WTSFreeMemory(buffer); }
  }

  public static bool? InputDesktopLocked() {
    IntPtr desktop = IntPtr.Zero;
    try {
      desktop = OpenInputDesktop(0, false, 0x0100);
      if (desktop == IntPtr.Zero) return null;
      StringBuilder name = new StringBuilder(128);
      uint needed;
      if (!GetUserObjectInformationW(desktop, 2, name, (uint)(name.Capacity * 2), out needed)) return null;
      if (String.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase)) return false;
      return null;
    } catch { return null; }
    finally { if (desktop != IntPtr.Zero) CloseDesktop(desktop); }
  }

  public static bool CompositionAvailable(int osBuild) {
    try {
      bool enabled;
      if (DwmIsCompositionEnabled(out enabled) == 0 && enabled) return true;
    } catch { }
    // DWM is always on for Windows 10/11; legacy application manifests may report false.
    return osBuild >= 18362;
  }
}
'@
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
try {
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  $elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
} finally { $identity.Dispose() }
$sessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId
$osBuild = [int][Microsoft.Win32.Registry]::GetValue('HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion', 'CurrentBuildNumber', [Environment]::OSVersion.Version.Build)
$sessionLocked = $null
if ($sessionId -gt 0) {
  $sessionLocked = [CxuDesktopPermissions]::WtsLocked($sessionId)
  if ($null -eq $sessionLocked) {
    $logonUI = Get-Process -Name LogonUI -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $sessionId }
    $sessionLocked = if ($logonUI) { $true } else { [CxuDesktopPermissions]::InputDesktopLocked() }
  }
}
$captureAvailable = $sessionId -gt 0 -and $sessionLocked -eq $false -and $osBuild -ge 18362 -and [CxuDesktopPermissions]::CompositionAvailable($osBuild)
@{ elevated = $elevated; sessionId = $sessionId; sessionLocked = $sessionLocked; captureAvailable = $captureAvailable } | ConvertTo-Json -Compress
`;

export async function probeWin32Permissions({
  platform = process.platform, execFileImpl = execFileAsync, timeoutMs = 5000, now = Date.now,
} = {}) {
  const unavailable = { platform, sessionLocked: null, captureAvailable: false, elevated: false };
  if (platform !== 'win32') return { ...unavailable, checkedAt: now(), error: '仅支持 Windows 桌面。' };
  try {
    const exe = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const { stdout } = await execFileImpl(exe, ['-NoProfile', '-NonInteractive', '-Command', PROBE], {
      windowsHide: true, timeout: timeoutMs, maxBuffer: 32 * 1024,
    });
    const result = JSON.parse(stdout.trim());
    if (typeof result?.elevated !== 'boolean' || typeof result.captureAvailable !== 'boolean'
      || (result.sessionLocked !== null && typeof result.sessionLocked !== 'boolean')
      || (result.sessionId !== undefined && (!Number.isSafeInteger(result.sessionId) || result.sessionId < 0))) {
      throw new TypeError('系统权限探测结果无效。');
    }
    const sessionLocked = result.sessionId === 0 ? null : result.sessionLocked;
    return { platform, sessionLocked, captureAvailable: sessionLocked === false && result.captureAvailable, elevated: result.elevated, checkedAt: now() };
  } catch (error) {
    const message = typeof error?.message === 'string' ? error.message : '';
    const detail = !error?.cmd && !(error instanceof SyntaxError) && !/command failed|failed to execute/i.test(message)
      ? sanitizeDiagnosticText(message).split(/\r?\n/, 1)[0].trim().slice(0, 160) : '';
    return { ...unavailable, checkedAt: now(), error: detail || '无法探测 Windows 系统权限。' };
  }
}
