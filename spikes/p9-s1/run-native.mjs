import { spawn } from 'node:child_process';
import { execFile } from 'node:child_process';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const childEntry = join(here, 'native-probe.mjs');
const outputPath = resolve(process.argv[2] ?? join(here, 'native-evidence.json'));
const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
const processScript = String.raw`
@(
  Get-CimInstance Win32_Process |
    Where-Object { $_.Name -match '^(codex|codex-computer-use|codex-computer-use-swift|git)\.exe$' } |
    ForEach-Object {
      [pscustomobject]@{
        pid = [int]$_.ProcessId
        name = [string]$_.Name
        parentPid = [int]$_.ParentProcessId
        created = $_.CreationDate.ToUniversalTime().ToString('o')
        path = [string]$_.ExecutablePath
      }
    }
) | ConvertTo-Json -Compress
`;

async function processes() {
  const { stdout } = await execFileAsync(powershell, ['-NoProfile', '-NonInteractive', '-Command', processScript], {
    windowsHide: true, timeout: 15_000, maxBuffer: 1024 * 1024,
  });
  const parsed = JSON.parse(stdout.trim() || '[]');
  return Array.isArray(parsed) ? parsed : [parsed];
}

const identity = item => `${item.pid}:${item.created}`;
const publicProcess = item => ({ pid: item.pid, name: item.name, parentPid: item.parentPid, created: item.created });
const delay = ms => new Promise(resolveDelay => setTimeout(resolveDelay, ms));
const freshProcesses = (snapshot, baseline) => {
  const before = new Set(baseline.map(identity));
  return snapshot.filter(item => !before.has(identity(item)));
};

function ownedProcesses(snapshot, baseline, childPid) {
  const fresh = freshProcesses(snapshot, baseline);
  const byPid = new Map(fresh.map(item => [item.pid, item]));
  const owned = new Set();
  const visit = item => {
    if (owned.has(item.pid)) return true;
    if (item.parentPid === childPid) {
      owned.add(item.pid);
      return true;
    }
    const parent = byPid.get(item.parentPid);
    if (parent && visit(parent)) {
      owned.add(item.pid);
      return true;
    }
    return false;
  };
  for (const item of fresh) visit(item);
  return fresh.filter(item => owned.has(item.pid));
}

async function waitForFreshExit(baseline, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let snapshot = await processes();
  while (Date.now() < deadline) {
    const remaining = freshProcesses(snapshot, baseline);
    if (!remaining.length) return { remaining, snapshot };
    await delay(200);
    snapshot = await processes();
  }
  return { remaining: freshProcesses(snapshot, baseline), snapshot };
}

const baseline = await processes();
const child = spawn(process.execPath, [childEntry, outputPath], {
  stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true,
});
const childExit = await new Promise((resolveExit, reject) => {
  child.once('error', reject);
  child.once('exit', (code, signal) => resolveExit({ code, signal, pid: child.pid }));
});

let evidence;
try {
  evidence = JSON.parse(await readFile(outputPath, 'utf8'));
} catch (error) {
  evidence = { success: false, fatalError: { message: `Child evidence unavailable: ${error.message}` } };
}
evidence.parentRunner = { baselineProcesses: baseline.map(publicProcess), childExit };

const graceful = await waitForFreshExit(baseline, 10_000);
evidence.parentRunner.freshRemainingImmediatelyAfterChildExit = graceful.remaining.map(publicProcess);
const forcedCleanup = [];
if (graceful.remaining.length) {
  const owned = ownedProcesses(graceful.snapshot, baseline, child.pid);
  const byPid = new Map(owned.map(item => [item.pid, item]));
  const roots = owned.filter(item => !byPid.has(item.parentPid));
  for (const item of roots) {
    try {
      await execFileAsync(taskkill, ['/T', '/F', '/PID', String(item.pid)], { windowsHide: true, timeout: 3000 });
      forcedCleanup.push(publicProcess(item));
    } catch (error) {
      forcedCleanup.push({ ...publicProcess(item), error: error.message });
    }
  }
  await waitForFreshExit(baseline, 5000);
}

const finalSnapshot = await processes();
const finalFresh = freshProcesses(finalSnapshot, baseline);
let temporaryRootRemoved = false;
let temporaryRootError = null;
const temporaryRoot = evidence.isolation?.temporaryRoot;
if (temporaryRoot) {
  const resolved = resolve(temporaryRoot);
  const tempPrefix = resolve(tmpdir()) + sep;
  if (!resolved.startsWith(tempPrefix) || !resolved.slice(tempPrefix.length).startsWith('p9-s1-cua-computer-')) {
    temporaryRootError = `Refusing to delete unexpected path: ${resolved}`;
  } else {
    try {
      await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      await stat(resolved).then(() => { throw new Error('temporary root still exists'); }, error => {
        if (error.code !== 'ENOENT') throw error;
      });
      temporaryRootRemoved = true;
    } catch (error) {
      temporaryRootError = error.message;
    }
  }
}
evidence.cleanup = {
  mode: 'worker-process-exit',
  forcedCleanup,
  freshResidualProcesses: finalFresh.map(publicProcess),
  zeroFreshResidualProcesses: finalFresh.length === 0,
  temporaryRootRemoved,
  temporaryRootError,
  finalMatchingProcesses: finalSnapshot.map(publicProcess),
};
evidence.parentFinishedAt = new Date().toISOString();
evidence.success = evidence.success === true && childExit.code === 0
  && finalFresh.length === 0 && (!temporaryRoot || temporaryRootRemoved);
await writeFile(outputPath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');

if (!evidence.success) {
  console.error(`P9-S1 native probe failed; evidence: ${outputPath}`);
  process.exitCode = 1;
} else {
  console.log(`P9-S1 native probe passed with zero fresh residual processes; evidence: ${outputPath}`);
}
