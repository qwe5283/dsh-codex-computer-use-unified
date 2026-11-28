param(
  [int]$TargetPid = 0,
  [switch]$IncludeNotepad,
  [string]$TitleMarker = '',
  [string]$ScreenshotDirectory = ''
)

$ErrorActionPreference = 'Stop'
# Windows PowerShell 5.1 otherwise emits redirected stdout in the system OEM
# code page. Node decodes it as UTF-8, corrupting both overlay and Notepad UIA.
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8NoBom
$OutputEncoding = $utf8NoBom
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
if ($ScreenshotDirectory.Length -gt 0) {
  Add-Type -AssemblyName System.Drawing
  $null = New-Item -ItemType Directory -Force -Path $ScreenshotDirectory
}
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class S4Win32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder value, int maxCount);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder value, int maxCount);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  public class WindowInfo {
    public IntPtr Handle; public string ClassName; public string Title; public uint ProcessId;
    public bool Visible; public RECT Bounds;
  }
  public static WindowInfo[] GetWindows() {
    var items = new List<WindowInfo>();
    EnumWindows((handle, state) => {
      var className = new StringBuilder(512);
      GetClassName(handle, className, className.Capacity);
      var title = new StringBuilder(Math.Max(1024, GetWindowTextLength(handle) + 16));
      GetWindowText(handle, title, title.Capacity);
      uint processId; GetWindowThreadProcessId(handle, out processId);
      RECT rect; GetWindowRect(handle, out rect);
      items.Add(new WindowInfo { Handle=handle, ClassName=className.ToString(), Title=title.ToString(),
        ProcessId=processId, Visible=IsWindowVisible(handle), Bounds=rect });
      return true;
    }, IntPtr.Zero);
    return items.ToArray();
  }
}
"@

function Get-FiniteNumber([double]$Value) {
  if ([double]::IsNaN($Value) -or [double]::IsInfinity($Value)) { return $null }
  return $Value
}

function Get-UiaEvidence([IntPtr]$Handle) {
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($Handle)
    if ($null -eq $root) { return $null }
    $current = $root.Current
    $descendants = @()
    $all = $root.FindAll(
      [System.Windows.Automation.TreeScope]::Descendants,
      [System.Windows.Automation.Condition]::TrueCondition
    )
    $limit = [Math]::Min($all.Count, 64)
    for ($index = 0; $index -lt $limit; $index++) {
      $item = $all.Item($index).Current
      $bounds = $item.BoundingRectangle
      $descendants += [ordered]@{
        name = $item.Name
        automationId = $item.AutomationId
        controlType = $item.ControlType.ProgrammaticName
        className = $item.ClassName
        bounds = [ordered]@{
          x = (Get-FiniteNumber $bounds.X); y = (Get-FiniteNumber $bounds.Y)
          width = (Get-FiniteNumber $bounds.Width); height = (Get-FiniteNumber $bounds.Height)
        }
      }
    }
    $rootBounds = $current.BoundingRectangle
    return [ordered]@{
      name = $current.Name
      automationId = $current.AutomationId
      controlType = $current.ControlType.ProgrammaticName
      className = $current.ClassName
      bounds = [ordered]@{
        x = (Get-FiniteNumber $rootBounds.X); y = (Get-FiniteNumber $rootBounds.Y)
        width = (Get-FiniteNumber $rootBounds.Width); height = (Get-FiniteNumber $rootBounds.Height)
      }
      descendantCount = $all.Count
      descendants = $descendants
    }
  } catch {
    return [ordered]@{ error = $_.Exception.Message }
  }
}

$notepadProcesses = @()
$notepadPidMap = @{}
if ($IncludeNotepad) {
  $notepadProcesses = @(
    Get-CimInstance Win32_Process -Filter "Name='notepad.exe'" |
      ForEach-Object {
        $notepadPidMap[[int]$_.ProcessId] = $true
        [ordered]@{
          name = $_.Name
          pid = [int]$_.ProcessId
          parentPid = [int]$_.ParentProcessId
          executablePath = $_.ExecutablePath
          commandLine = $_.CommandLine
          creationDate = $_.CreationDate.ToUniversalTime().ToString('o')
        }
      }
  )
}

# Enumerate helper processes before windows. Every top-level HWND owned by any
# codex-computer-use*.exe PID is retained, regardless of its actual class name.
$processes = @(
  Get-CimInstance Win32_Process |
    Where-Object { $_.Name -like 'codex-computer-use*.exe' } |
    ForEach-Object {
      [ordered]@{
        name = $_.Name
        pid = [int]$_.ProcessId
        parentPid = [int]$_.ParentProcessId
        executablePath = $_.ExecutablePath
        commandLine = $_.CommandLine
        creationDate = $_.CreationDate.ToUniversalTime().ToString('o')
      }
    }
)
$helperPidMap = @{}
foreach ($helperProcess in $processes) { $helperPidMap[[int]$helperProcess.pid] = $true }

$windows = @()
foreach ($nativeWindow in [S4Win32]::GetWindows()) {
  $handle = $nativeWindow.Handle
  $className = $nativeWindow.ClassName
  [uint32]$processId = $nativeWindow.ProcessId
  $windowTitle = $nativeWindow.Title
  $isCodexOverlay = $className -like 'codex-computer-use*'
  $isHelperOwned = $helperPidMap.ContainsKey([int]$processId)
  $isTarget = $TargetPid -gt 0 -and $processId -eq [uint32]$TargetPid
  $isNotepad = $IncludeNotepad -and $notepadPidMap.ContainsKey([int]$processId)
  $isMarkedTitle = $TitleMarker.Length -gt 0 -and $windowTitle.Contains($TitleMarker)
  if (-not ($isCodexOverlay -or $isHelperOwned -or $isTarget -or $isNotepad -or $isMarkedTitle)) { continue }
  $rect = $nativeWindow.Bounds
  $windowEvidence = [ordered]@{
    hwnd = ('0x{0:X}' -f $handle.ToInt64())
    hwndDecimal = $handle.ToInt64().ToString()
    className = $className
    title = $windowTitle
    pid = [int]$processId
    isHelperOwned = $isHelperOwned
    visible = $nativeWindow.Visible
    bounds = [ordered]@{
      left = $rect.Left; top = $rect.Top; right = $rect.Right; bottom = $rect.Bottom
      width = ($rect.Right - $rect.Left); height = ($rect.Bottom - $rect.Top)
    }
    uia = Get-UiaEvidence $handle
  }
  if ($ScreenshotDirectory.Length -gt 0 -and ($isHelperOwned -or $isCodexOverlay) -and
      $nativeWindow.Visible -and $rect.Right -gt $rect.Left -and $rect.Bottom -gt $rect.Top) {
    $bitmap = $null
    $graphics = $null
    try {
      $width = $rect.Right - $rect.Left
      $height = $rect.Bottom - $rect.Top
      $bitmap = New-Object System.Drawing.Bitmap $width, $height
      $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
      $graphics.CopyFromScreen($rect.Left, $rect.Top, 0, 0, $bitmap.Size)
      $screenshotPath = Join-Path $ScreenshotDirectory ("helper-{0}-{1}.png" -f $handle.ToInt64(), [DateTime]::UtcNow.Ticks)
      $bitmap.Save($screenshotPath, [System.Drawing.Imaging.ImageFormat]::Png)
      $windowEvidence.screenshot = $screenshotPath
    } catch {
      $windowEvidence.screenshotError = $_.Exception.Message
    } finally {
      if ($null -ne $graphics) { $graphics.Dispose() }
      if ($null -ne $bitmap) { $bitmap.Dispose() }
    }
  }
  $windows += $windowEvidence
}

$targetProcess = $null
if ($TargetPid -gt 0) {
  $targetProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$TargetPid" |
    Select-Object -First 1
}
$targetEvidence = $null
if ($null -ne $targetProcess) {
  $targetEvidence = [ordered]@{
    name = $targetProcess.Name
    pid = [int]$targetProcess.ProcessId
    parentPid = [int]$targetProcess.ParentProcessId
    executablePath = $targetProcess.ExecutablePath
    commandLine = $targetProcess.CommandLine
    creationDate = $targetProcess.CreationDate.ToUniversalTime().ToString('o')
  }
}

[ordered]@{
  timestamp = (Get-Date).ToUniversalTime().ToString('o')
  windows = $windows
  helperProcesses = $processes
  notepadProcesses = $notepadProcesses
  targetProcess = $targetEvidence
} | ConvertTo-Json -Depth 12 -Compress
