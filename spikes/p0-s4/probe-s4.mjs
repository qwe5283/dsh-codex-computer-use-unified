#!/usr/bin/env node
/**
 * P0-S4 reproducible probe. Run with: node spikes/p0-s4/probe-s4.mjs
 *
 * The parent process only orchestrates. Every sky session runs in a fresh Node
 * child process with a plugin-private CODEX_HOME. No clicks, keys, scrolling,
 * or text input are ever sent. Only a newly spawned, PID-matched blank Notepad
 * can be approved; every other elicitation is declined.
 */
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, lstat, rename, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const SCRIPT = fileURLToPath(import.meta.url);
const REPO = resolve(dirname(SCRIPT), '..', '..');
const PRIVATE_HOME = join(REPO, '.tmp', 's4-codex-home');
const CONFIG_DIR = join(PRIVATE_HOME, 'computer-use');
const CONFIG_PATH = join(CONFIG_DIR, 'config.json');
const EVIDENCE_DIR = join(PRIVATE_HOME, 'evidence');
const NATIVE_SCRIPT = join(REPO, 'spikes', 'p0-s4', 'native-evidence.ps1');
const POWERSHELL = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const DEFAULT_CONFIG = Object.freeze({
  accentColor: '#0285ff',
  direction: 'ltr',
  locale: 'zh-CN',
  strings: { usingComputer: '正在使用你的电脑', escToCancel: '按 Esc 取消' },
});
const PURPLE_CONFIG = Object.freeze({
  accentColor: '#7c3aed',
  direction: 'ltr',
  locale: 'zh-CN',
  strings: { usingComputer: '正在使用你的电脑（配置已修改）', escToCancel: '按 Esc 取消' },
});
const delay = ms => new Promise(resolveDelay => setTimeout(resolveDelay, ms));
const clone = value => JSON.parse(JSON.stringify(value));
const errorSummary = error => ({
  name: error?.name || 'Error',
  message: String(error?.message || error),
  ...(error?.code !== undefined ? { code: error.code } : {}),
});

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}
async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}
async function writeConfig(config) {
  await mkdir(CONFIG_DIR, { recursive: true });
  await writeFile(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}
async function sha256(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

async function nativeEvidence(targetPid = 0, includeNotepad = false, titleMarker = '') {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', NATIVE_SCRIPT];
  if (targetPid > 0) args.push('-TargetPid', String(targetPid));
  if (includeNotepad) args.push('-IncludeNotepad');
  if (titleMarker) args.push('-TitleMarker', titleMarker);
  const { stdout } = await execFileAsync(POWERSHELL, args, {
    windowsHide: true, timeout: 20000, maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout.trim());
}

async function snapshotDefaultCodexHome() {
  const root = join(process.env.USERPROFILE || homedir(), '.codex');
  const entries = {};
  const errors = [];
  async function walk(directory, depth, relativeDirectory) {
    let children;
    try { children = await readdir(directory, { withFileTypes: true }); }
    catch (error) { errors.push({ path: relativeDirectory || '.', ...errorSummary(error) }); return; }
    children.sort((a, b) => a.name.localeCompare(b.name));
    for (const child of children) {
      const absolute = join(directory, child.name);
      const relative = relativeDirectory ? `${relativeDirectory}/${child.name}` : child.name;
      let info;
      try { info = await lstat(absolute); }
      catch (error) { errors.push({ path: relative, ...errorSummary(error) }); continue; }
      entries[relative] = {
        type: info.isDirectory() ? 'directory' : info.isFile() ? 'file' : info.isSymbolicLink() ? 'symlink' : 'other',
        mtimeMs: info.mtimeMs,
        size: info.size,
      };
      // Never follow links/junctions. Root children are depth 1, grandchildren depth 2.
      if (child.isDirectory() && !child.isSymbolicLink() && depth < 2) {
        await walk(absolute, depth + 1, relative);
      }
    }
  }
  try {
    const rootInfo = await lstat(root);
    if (rootInfo.isDirectory() && !rootInfo.isSymbolicLink()) await walk(root, 1, '');
    else entries['.'] = { type: 'not-directory', mtimeMs: rootInfo.mtimeMs, size: rootInfo.size };
  } catch (error) {
    if (error.code === 'ENOENT') return { root, exists: false, entries, errors };
    errors.push({ path: '.', ...errorSummary(error) });
  }
  return { root, exists: true, entries, errors };
}

function diffSnapshots(before, after) {
  const added = [];
  const deleted = [];
  const modified = [];
  const keys = new Set([...Object.keys(before.entries), ...Object.keys(after.entries)]);
  for (const key of [...keys].sort()) {
    const a = before.entries[key];
    const b = after.entries[key];
    if (!a && b) added.push(key);
    else if (a && !b) deleted.push(key);
    else if (a && b && (a.type !== b.type || a.mtimeMs !== b.mtimeMs || a.size !== b.size)) {
      modified.push({ path: key, before: a, after: b });
    }
  }
  return { added, deleted, modified, unchanged: added.length + deleted.length + modified.length === 0 };
}

async function installedCodexPackage() {
  const query = "Get-AppxPackage -Name OpenAI.Codex | Where-Object { $_.InstallLocation -and $_.Status -eq 'Ok' } | Sort-Object { [version] $_.Version } -Descending | Select-Object -First 1 -ExpandProperty InstallLocation";
  try {
    const { stdout } = await execFileAsync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', query], {
      windowsHide: true, timeout: 10000, maxBuffer: 16 * 1024,
    });
    return stdout.trim() || undefined;
  } catch { return undefined; }
}
async function inspectSky(directory) {
  const root = resolve(directory);
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  if (manifest.name !== '@oai/sky') throw new Error('skyDir 必须指向 @oai/sky 包目录。');
  const require = createRequire(join(root, 'package.json'));
  return { root, entry: require.resolve('@oai/sky'), version: manifest.version };
}
async function discoverSky() {
  if (process.platform !== 'win32') throw new Error('P0-S4 仅支持 Windows。');
  const packageLocation = await installedCodexPackage();
  if (packageLocation) {
    const resources = join(packageLocation, 'app', 'resources');
    const root = join(resources, 'cua_node', 'bin', 'node_modules', '@oai', 'sky');
    try {
      return { ...(await inspectSky(root)), source: 'package', packageCodexPath: join(resources, 'codex.exe') };
    } catch {}
  }
  const runtimeRoot = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'OpenAI', 'Codex', 'runtimes', 'cua_node');
  const versions = await readdir(runtimeRoot, { withFileTypes: true });
  const candidates = await Promise.all(versions.filter(x => x.isDirectory()).map(async x => {
    const versionDir = join(runtimeRoot, x.name);
    try {
      return {
        ...(await inspectSky(join(versionDir, 'bin', 'node_modules', '@oai', 'sky'))),
        modified: (await lstat(versionDir)).mtimeMs,
      };
    } catch { return null; }
  }));
  const found = candidates.filter(Boolean).sort((a, b) => b.modified - a.modified || a.root.localeCompare(b.root));
  if (!found.length) throw new Error('未找到可加载的 @oai/sky。');
  return { ...found[0], source: 'extracted' };
}
async function discoverCodexCli(packageCodexPath) {
  const exists = async path => {
    if (typeof path !== 'string' || !isAbsolute(path) || extname(path).toLowerCase() !== '.exe') return false;
    try { return (await lstat(path)).isFile(); } catch { return false; }
  };
  if (await exists(packageCodexPath)) return resolve(packageCodexPath);
  if (await exists(process.env.DSH_CODEX_CLI_PATH)) return resolve(process.env.DSH_CODEX_CLI_PATH);
  if (await exists(process.env.CODEX_CLI_PATH)) return resolve(process.env.CODEX_CLI_PATH);
  const root = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'OpenAI', 'Codex', 'bin');
  let directories = [];
  try { directories = await readdir(root, { withFileTypes: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const paths = [join(root, 'codex.exe'), ...directories.filter(x => x.isDirectory()).map(x => join(root, x.name, 'codex.exe'))];
  for (const path of paths) if (await exists(path)) return path;
  for (const directory of (process.env.PATH || '').split(';')) {
    const clean = directory.trim().replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(clean)) continue;
    const path = join(clean, 'codex.exe');
    if (await exists(path)) return path;
  }
  throw new Error('未找到 codex.exe。');
}

function imageMetadata(image) {
  const value = image?.url ?? image?.data_url ?? image;
  let mediaType;
  let encodedLength;
  if (typeof value === 'string') {
    const match = /^data:([^;,]+)?(;base64)?,/i.exec(value);
    if (match) {
      mediaType = match[1] || 'application/octet-stream';
      encodedLength = value.length - match[0].length;
    }
  } else if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    const bytes = Buffer.from(value);
    encodedLength = bytes.length;
    if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) mediaType = 'image/png';
    else if (bytes[0] === 0xff && bytes[1] === 0xd8) mediaType = 'image/jpeg';
    else if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') mediaType = 'image/webp';
  }
  return {
    ...(image && typeof image === 'object' ? {
      id: image.id,
      width: image.width,
      height: image.height,
      originX: image.originX,
      originY: image.originY,
      zIndex: image.zIndex,
    } : {}),
    mediaType,
    format: mediaType?.startsWith('image/') ? mediaType.slice(6) : undefined,
    encodedLength,
    approximateDecodedBytes: typeof value === 'string' && encodedLength !== undefined
      ? Math.floor(encodedLength * 3 / 4) : encodedLength,
  };
}
function stateSummary(state) {
  const screenshots = Array.isArray(state?.screenshots) ? state.screenshots : [];
  return {
    topLevelKeys: state && typeof state === 'object' ? Object.keys(state) : [],
    window: state?.window ? { id: state.window.id, app: state.window.app, title: state.window.title } : undefined,
    screenshotRegionCount: screenshots.length,
    screenshots: screenshots.map(imageMetadata),
    accessibilityPresent: state?.accessibility != null,
    accessibilityKeys: state?.accessibility && typeof state.accessibility === 'object' ? Object.keys(state.accessibility) : [],
  };
}
function overlayTexts(evidence) {
  const texts = [];
  for (const window of evidence?.windows || []) {
    if (window.className !== 'codex-computer-use-status-pill') continue;
    if (window.title) texts.push(window.title);
    if (window.uia?.name) texts.push(window.uia.name);
    for (const child of window.uia?.descendants || []) if (child.name) texts.push(child.name);
  }
  return [...new Set(texts)];
}
function hasOverlay(evidence) {
  return (evidence?.windows || []).some(window =>
    window.className === 'codex-computer-use-status-pill' && window.visible && window.bounds?.width > 0 && window.bounds?.height > 0);
}
function ownedHelperPids(evidence, workerPid) {
  const processes = evidence?.helperProcesses || [];
  const byPid = new Map(processes.map(process => [process.pid, process]));
  const owned = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const process of processes) {
      if (owned.has(process.pid)) continue;
      if (process.parentPid === workerPid || owned.has(process.parentPid)) {
        owned.add(process.pid);
        changed = true;
      }
    }
  }
  // Evidence can be captured after a direct helper exited; only actual descendants count.
  return [...owned].filter(pid => byPid.has(pid));
}

async function closeOwnedNotepad(notepad) {
  if (!notepad) return { attempted: false };
  const current = await nativeEvidence(0, true);
  const known = new Map((notepad.identities || []).map(identity => [identity.pid, identity]));
  const killed = [];
  const refused = [];
  for (const identity of current.notepadProcesses || []) {
    const original = known.get(identity.pid);
    if (!original || original.creationDate !== identity.creationDate) continue;
    try { process.kill(identity.pid); killed.push(identity.pid); }
    catch (error) { refused.push({ pid: identity.pid, ...errorSummary(error) }); }
  }
  if (!known.size && notepad.child && notepad.child.exitCode === null && notepad.child.signalCode === null) {
    try { notepad.child.kill(); killed.push(notepad.child.pid); } catch {}
  }
  if (killed.length) await delay(750);
  const after = await nativeEvidence(0, true);
  const remainingOwned = (after.notepadProcesses || []).filter(identity => known.has(identity.pid));
  return {
    attempted: killed.length > 0,
    ...(killed.length === 0 && known.size === 0 ? { alreadyExited: true } : {}),
    killed,
    refused,
    remainingOwned,
    exited: remainingOwned.length === 0,
  };
}

async function launchAndFindOwnNotepad(sky, notepad) {
  const baseline = await nativeEvidence(0, true);
  if ((baseline.notepadProcesses || []).length) {
    throw new Error('测试前已有 Notepad 进程；为避免打开标签或触及其他窗口，本次不启动临时记事本。');
  }
  const marker = `s4-blank-${process.pid}-${Date.now()}`;
  const blankPath = join(PRIVATE_HOME, `${marker}.txt`);
  await writeFile(blankPath, '', 'utf8');
  notepad.blankPath = blankPath;
  notepad.marker = marker;
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'notepad.exe');
  const child = spawn(executable, [blankPath], { stdio: 'ignore', windowsHide: false });
  Object.assign(notepad, { child, pid: child.pid, identities: [], pids: [], window: null });
  child.once('error', () => {});
  await delay(1500);
  for (let attempt = 0; attempt < 10; attempt++) {
    const evidence = await nativeEvidence(0, true, marker);
    notepad.identities = evidence.notepadProcesses || [];
    notepad.pids = notepad.identities.map(identity => identity.pid);
    notepad.identity = notepad.identities[0];
    const windows = await sky.list_windows();
    notepad.lastMarkedWindows = evidence.windows.filter(window => String(window.title).includes(marker));
    notepad.lastSkyWindows = windows.filter(window => /notepad/i.test(String(window.app)) || String(window.title).includes(marker));
    const candidates = windows.filter(window =>
      /notepad/i.test(String(window.app)) && String(window.title).includes(marker)
    );
    if (candidates.length === 1) {
      notepad.window = candidates[0];
      notepad.evidence = evidence;
      return { windowCount: windows.length };
    }
    if (candidates.length > 1) throw new Error('本次唯一空白文件对应多个候选窗口，拒绝猜测目标。');
    await delay(500);
  }
  throw new Error('无法把 list_windows 中的唯一空白文件窗口与本次新 Notepad 进程精确对应，拒绝读取其他窗口。');
}

async function runChild(mode) {
  const resultPath = join(EVIDENCE_DIR, `${mode}-result.json`);
  const result = {
    mode,
    process: { pid: process.pid, ppid: process.ppid, execPath: process.execPath, startedAt: new Date().toISOString() },
    isolation: { codexHome: PRIVATE_HOME, configPath: CONFIG_PATH },
    calls: {},
    elicitations: [],
    emittedImages: [],
    writes: [],
    success: false,
  };
  let sky;
  let notepad = { identities: [] };
  let approvalContext = null;
  let ownedPids = [];
  let baselineNative = null;
  let afterSkyClose = null;
  const emitMetadata = image => {
    const metadata = imageMetadata(image);
    result.emittedImages.push(metadata);
    return metadata;
  };
  const createElicitation = async request => {
    const requestCopy = clone(request ?? null);
    const app = request?.meta?.tool_params?.app;
    const own = approvalContext
      && approvalContext.armed
      && typeof app === 'string'
      && app === approvalContext.app
      && /notepad/i.test(app);
    const response = { action: own ? 'accept' : 'decline' };
    result.elicitations.push({ receivedAt: new Date().toISOString(), request: requestCopy, ownNotepadAccepted: own === true, response });
    return response;
  };

  try {
    baselineNative = await nativeEvidence();
    result.baselineNative = baselineNative;
    const runtime = await discoverSky();
    const codexCliPath = await discoverCodexCli(runtime.packageCodexPath);
    // Child-process-local only. The parent and system/user environment are untouched.
    process.env.CODEX_HOME = PRIVATE_HOME;
    process.env.CODEX_CLI_PATH = codexCliPath;
    result.runtime = { ...runtime, codexCliPath };
    result.environmentProof = {
      CODEX_HOME: process.env.CODEX_HOME,
      CODEX_CLI_PATH: process.env.CODEX_CLI_PATH,
      privateHomeExists: true,
    };
    const imported = await import(pathToFileURL(runtime.entry).href);
    sky = imported.sky;
    const requiredMethods = ['close', 'list_windows', 'list_apps', 'get_window_state'];
    if (sky?.target !== 'windows' || requiredMethods.some(method => typeof sky[method] !== 'function')) {
      throw new Error(`@oai/sky ${runtime.version} 与所需 Windows API 不兼容。`);
    }
    if (globalThis.nodeRepl !== undefined) throw new Error('拒绝覆盖已有 nodeRepl。');
    globalThis.nodeRepl = {
      config: { createElicitation },
      createElicitation,
      requestMeta: {},
      write(value, itemId) {
        result.writes.push({ itemId, valueType: typeof value, valueLength: typeof value === 'string' ? value.length : undefined });
      },
      async emitImage(image) { emitMetadata(image); },
      async emitContentItem(item) {
        result.contentItems ||= [];
        result.contentItems.push({ type: item?.type, mediaType: item?.mediaType || item?.mimeType });
      },
      addTurnEndedHandler() { return () => {}; },
    };

    async function timedCall(name, fn) {
      const started = performance.now();
      try {
        const value = await fn();
        result.calls[name] = { ok: true, durationMs: Math.round(performance.now() - started) };
        return value;
      } catch (error) {
        result.calls[name] = { ok: false, durationMs: Math.round(performance.now() - started), error: errorSummary(error) };
        throw error;
      }
    }

    const windows = await timedCall('list_windows', () => sky.list_windows());
    result.calls.list_windows.count = windows.length;
    result.afterInitialList = await nativeEvidence();
    result.overlayVisibleAfterListWindows = hasOverlay(result.afterInitialList);

    try {
      const apps = await timedCall('list_apps', () => sky.list_apps());
      result.calls.list_apps.count = apps.length;
    } catch (error) {
      result.listAppsError = errorSummary(error);
    }

    if (typeof sky.service_info === 'function') {
      try {
        const info = await timedCall('service_info', () => sky.service_info());
        result.serviceInfo = info;
        result.window3V1 = Array.isArray(info?.capabilities) ? info.capabilities.includes('window3_v1') : undefined;
      } catch (error) { result.serviceInfoError = errorSummary(error); }
    } else {
      result.serviceInfo = { exposed: false };
    }

    // A get_window_state on our own blank Notepad is needed to verify elicitation,
    // screenshot media type/regions, and the active display overlay. No input follows.
    const launched = await launchAndFindOwnNotepad(sky, notepad);
    result.ownNotepad = {
      launcherPid: notepad.pid,
      pids: notepad.pids,
      identities: notepad.identities,
      window: notepad.window,
      blankFile: notepad.blankPath,
      listWindowsCount: launched.windowCount,
    };
    approvalContext = { armed: true, app: notepad.window.app, pid: notepad.pid, windowId: notepad.window.id };
    const state = await timedCall('get_window_state', () => sky.get_window_state({
      window: notepad.window,
      include_screenshot: true,
      include_text: true,
    }));
    result.getWindowState = stateSummary(state);
    approvalContext.armed = false;

    const holdMs = mode === 'initial' ? 6000 : mode === 'purple' ? 3000 : 1200;
    console.log(`[S4:${mode}] 原生顶栏应保持 ${Math.round(holdMs / 1000)} 秒；请勿按 Esc，探针不会点击或输入。`);
    result.overlayEvidence = await nativeEvidence(notepad.pid);
    result.overlayTexts = overlayTexts(result.overlayEvidence);
    result.overlayVisible = hasOverlay(result.overlayEvidence);
    const expected = mode === 'initial' ? DEFAULT_CONFIG : mode === 'purple' ? PURPLE_CONFIG : null;
    result.chineseConfirmed = expected
      ? result.overlayTexts.some(text => text.includes(expected.strings.usingComputer))
        && result.overlayTexts.some(text => text.includes(expected.strings.escToCancel))
      : undefined;
    result.configEvidence = {
      path: CONFIG_PATH,
      ...(mode === 'missing' ? { intentionallyMissing: true } : { sha256: await sha256(CONFIG_PATH) }),
      expected: expected || (mode === 'corrupt' ? { intentionallyCorrupt: true } : undefined),
      behavioralText: result.overlayTexts,
    };
    await delay(holdMs);
    result.afterHoldEvidence = await nativeEvidence(notepad.pid);
    result.afterHoldTexts = overlayTexts(result.afterHoldEvidence);

    if (mode === 'initial') {
      // First test an in-place config edit against the still-running helper.
      await writeConfig(PURPLE_CONFIG);
      await delay(1500);
      result.afterLiveConfigEdit = await nativeEvidence(notepad.pid);
      result.afterLiveConfigEditTexts = overlayTexts(result.afterLiveConfigEdit);
      result.liveConfigEdit = {
        config: PURPLE_CONFIG,
        textChangedWithoutWorkerRestart: result.afterLiveConfigEditTexts.some(text => text.includes(PURPLE_CONFIG.strings.usingComputer)),
        note: 'accentColor 需要肉眼确认；UIA 只能证明文案是否重读。',
      };
    }
    result.mainStepsCompleted = true;
  } catch (error) {
    result.error = errorSummary(error);
    result.notepadDebug = {
      marker: notepad.marker,
      pids: notepad.pids,
      identities: notepad.identities,
      markedWindows: notepad.lastMarkedWindows,
      skyWindows: notepad.lastSkyWindows,
    };
  } finally {
    if (approvalContext) approvalContext.armed = false;
    try {
      if (sky?.close) await sky.close();
      result.skyClose = { ok: true };
    } catch (error) {
      result.skyClose = { ok: false, error: errorSummary(error) };
    }
    await delay(750);
    try {
      afterSkyClose = await nativeEvidence(notepad?.pid || 0);
      result.afterSkyClose = afterSkyClose;
      const activeEvidence = result.afterHoldEvidence || result.overlayEvidence || result.afterInitialList;
      ownedPids = ownedHelperPids(activeEvidence, process.pid);
      result.ownedHelperPids = ownedPids;
      result.remainingOwnedHelpersAfterClose = (afterSkyClose.helperProcesses || []).filter(process => ownedPids.includes(process.pid));
      result.remainingOwnedPillsAfterClose = (afterSkyClose.windows || []).filter(window => window.className === 'codex-computer-use-status-pill' && ownedPids.includes(window.pid));
      result.gracefulClose = result.skyClose.ok && result.remainingOwnedHelpersAfterClose.length === 0 && result.remainingOwnedPillsAfterClose.length === 0;
    } catch (error) {
      result.closeEvidenceError = errorSummary(error);
      result.gracefulClose = false;
    }
    try { result.notepadCleanup = await closeOwnedNotepad(notepad); }
    catch (error) { result.notepadCleanup = { error: errorSummary(error) }; }
    if (notepad.blankPath) {
      try { await unlink(notepad.blankPath); }
      catch (error) { if (error.code !== 'ENOENT') result.blankFileCleanupError = errorSummary(error); }
    }
    if (globalThis.nodeRepl) delete globalThis.nodeRepl;
    result.finishedAt = new Date().toISOString();
    result.success = result.mainStepsCompleted === true && result.gracefulClose === true;
    await writeJson(resultPath, result);
    console.log(`[S4:${mode}] result=${result.success ? 'ok' : 'failed'} chinese=${result.chineseConfirmed} close=${result.gracefulClose} evidence=${resultPath}`);
  }
  return result;
}

async function spawnCase(mode) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (['codex_home', 'codex_cli_path', 'node_repl_trusted_services', 'cua_repl_enabled_surfaces'].includes(key.toLowerCase())) delete env[key];
  }
  const resultPath = join(EVIDENCE_DIR, `${mode}-result.json`);
  const child = spawn(process.execPath, [SCRIPT, '--child', mode], {
    env, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true,
  });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    // Only this probe's own process tree is eligible for forced cleanup.
    void execFileAsync('taskkill.exe', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, timeout: 5000 }).catch(() => {});
  }, 120000);
  const [code, signal] = await new Promise((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', (exitCode, exitSignal) => resolveExit([exitCode, exitSignal]));
  });
  clearTimeout(timeout);
  let result;
  try { result = await readJson(resultPath); }
  catch (error) { result = { mode, success: false, error: errorSummary(error) }; }
  result.childExit = { code, signal, timedOut };
  await writeJson(resultPath, result);
  return result;
}

async function runParent() {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const report = {
    probe: 'P0-S4',
    startedAt: new Date().toISOString(),
    repo: REPO,
    privateCodexHome: PRIVATE_HOME,
    safety: {
      inputActionsSent: false,
      defaultCodexHomeAccess: 'lstat/readdir only, maximum depth 2; no file contents',
      approvalRule: 'accept only exact app id of newly spawned PID-matched Notepad; decline everything else',
    },
  };
  report.defaultCodexHomeBefore = await snapshotDefaultCodexHome();
  report.baselineNative = await nativeEvidence();
  if (hasOverlay(report.baselineNative)) {
    throw new Error('测试前已存在 codex-computer-use-status-pill；为避免干扰其他 Computer Use 会话，本次不运行。');
  }
  await writeConfig(DEFAULT_CONFIG);
  report.initial = await spawnCase('initial');

  if (report.initial.success && report.initial.chineseConfirmed) {
    // The initial child already changed this file in-place. A fresh Node child
    // now proves whether a real worker restart re-reads it.
    await writeConfig(PURPLE_CONFIG);
    report.purpleRestart = await spawnCase('purple');

    const backup = join(CONFIG_DIR, 'config.json.s4-missing-backup');
    await rename(CONFIG_PATH, backup);
    try { report.missingConfig = await spawnCase('missing'); }
    finally { await rename(backup, CONFIG_PATH); }

    await writeFile(CONFIG_PATH, '{ this is intentionally invalid JSON\n', 'utf8');
    report.corruptConfig = await spawnCase('corrupt');

    await writeConfig(DEFAULT_CONFIG);
  } else {
    report.optionalSkipped = '首次中文 UIA 文案或优雅关闭未全部成功，因此不执行二次/退化用例。';
    await writeConfig(DEFAULT_CONFIG);
  }

  report.finalNative = await nativeEvidence();
  report.defaultCodexHomeAfter = await snapshotDefaultCodexHome();
  report.defaultCodexHomeDiff = diffSnapshots(report.defaultCodexHomeBefore, report.defaultCodexHomeAfter);
  const initialHelpers = new Set((report.baselineNative.helperProcesses || []).map(process => process.pid));
  report.remainingNewHelpers = (report.finalNative.helperProcesses || []).filter(process => !initialHelpers.has(process.pid));
  report.remainingStatusPills = (report.finalNative.windows || []).filter(window => window.className === 'codex-computer-use-status-pill');
  report.finishedAt = new Date().toISOString();
  report.verdict = report.initial.success && report.initial.chineseConfirmed && report.defaultCodexHomeDiff.unchanged
    ? 'passed'
    : report.initial.mainStepsCompleted ? 'partial' : 'failed';
  const output = join(EVIDENCE_DIR, 'probe-results.json');
  await writeJson(output, report);
  console.log(`\n[S4] verdict=${report.verdict}`);
  console.log(`[S4] ~/.codex diff: ${JSON.stringify(report.defaultCodexHomeDiff)}`);
  console.log(`[S4] evidence: ${output}`);
}

const args = process.argv.slice(2);
if (args[0] === '--child') {
  const mode = args[1];
  if (!['initial', 'purple', 'missing', 'corrupt'].includes(mode)) throw new Error('未知 child mode。');
  await runChild(mode);
} else {
  await runParent();
}
