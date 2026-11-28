#!/usr/bin/env node
/**
 * P0-S4b: locate the native overlay trigger without leaving the isolated worker.
 *
 * Run from the repository root: node spikes/p0-s4/probe-s4b.mjs
 *
 * Safety: pre-existing Notepad/helper/overlay processes refuse the run. Only a
 * newly spawned, PID-and-unique-title-matched blank Notepad is approved. The
 * ladder stops at the first visible helper-owned overlay. No other window is
 * activated or receives input. The original probe-s4.mjs remains untouched.
 */
import { spawn, execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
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
const EVIDENCE_DIR = join(PRIVATE_HOME, 'evidence-s4b');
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
  strings: { usingComputer: '正在使用你的电脑（紫色测试）', escToCancel: '按 Esc 取消' },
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

async function nativeEvidence(targetPid = 0, includeNotepad = false, titleMarker = '', screenshotDirectory = '') {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', NATIVE_SCRIPT];
  if (targetPid > 0) args.push('-TargetPid', String(targetPid));
  if (includeNotepad) args.push('-IncludeNotepad');
  if (titleMarker) args.push('-TitleMarker', titleMarker);
  if (screenshotDirectory) args.push('-ScreenshotDirectory', screenshotDirectory);
  const { stdout } = await execFileAsync(POWERSHELL, args, {
    windowsHide: true, timeout: 30000, maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(stdout.trim());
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
  if (process.platform !== 'win32') throw new Error('P0-S4b 仅支持 Windows。');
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
  throw new Error('未找到包内或受控提示中的 codex.exe；拒绝使用任意 PATH 可执行文件。');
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
    if (bytes[0] === 0xff && bytes[1] === 0xd8) mediaType = 'image/jpeg';
    else if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) mediaType = 'image/png';
  }
  return {
    ...(image && typeof image === 'object' ? {
      id: image.id, width: image.width, height: image.height,
      originX: image.originX, originY: image.originY, zIndex: image.zIndex,
    } : {}),
    mediaType, encodedLength,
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
  };
}
function overlayWindows(evidence) {
  const helperPids = new Set((evidence?.helperProcesses || []).map(process => process.pid));
  return (evidence?.windows || []).filter(window =>
    (window.isHelperOwned === true || helperPids.has(window.pid) || String(window.className).startsWith('codex-computer-use'))
    && window.visible && window.bounds?.width > 0 && window.bounds?.height > 0);
}
function textsForWindows(windows) {
  const texts = [];
  for (const window of windows || []) {
    if (window.title) texts.push(window.title);
    if (window.uia?.name) texts.push(window.uia.name);
    for (const child of window.uia?.descendants || []) if (child.name) texts.push(child.name);
  }
  return [...new Set(texts)];
}
function overlayDetection(evidence) {
  const windows = overlayWindows(evidence);
  return {
    detected: windows.length > 0,
    exactStatusPill: windows.some(window => window.className === 'codex-computer-use-status-pill'),
    classNames: [...new Set(windows.map(window => window.className))],
    helperOwnedHwnds: windows.filter(window => window.isHelperOwned).map(window => window.hwnd),
    texts: textsForWindows(windows),
    screenshots: windows.map(window => window.screenshot).filter(Boolean),
  };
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
  return [...owned].filter(pid => byPid.has(pid));
}

function mergeOwnedNotepadIdentities(notepad, evidence) {
  const all = evidence.notepadProcesses || [];
  const markedPids = evidence.windows.filter(window => String(window.title).includes(notepad.marker)).map(window => window.pid);
  const owned = new Set([notepad.pid, ...markedPids]);
  for (const identity of all) {
    if (String(identity.commandLine || '').includes(notepad.marker)) owned.add(identity.pid);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const identity of all) {
      if (!owned.has(identity.pid) && owned.has(identity.parentPid)) {
        owned.add(identity.pid);
        changed = true;
      }
    }
  }
  notepad.identities = all.filter(identity => owned.has(identity.pid));
  notepad.pids = notepad.identities.map(identity => identity.pid);
  return all.filter(identity => identity.pid === notepad.pid || String(identity.commandLine || '').includes(notepad.marker));
}

async function launchAndFindOwnNotepad(sky, notepad) {
  const baseline = await nativeEvidence(0, true);
  if ((baseline.notepadProcesses || []).length) {
    throw new Error('测试前已有 Notepad 进程；为避免触及其他窗口，本次安全拒绝。');
  }
  const marker = `s4b-blank-${process.pid}-${Date.now()}`;
  const blankPath = join(PRIVATE_HOME, `${marker}.txt`);
  await writeFile(blankPath, '', 'utf8');
  notepad.blankPath = blankPath;
  notepad.marker = marker;
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'notepad.exe');
  const child = spawn(executable, [blankPath], { stdio: 'ignore', windowsHide: false });
  Object.assign(notepad, { child, pid: child.pid, identities: [], pids: [], window: null });
  child.once('error', () => {});
  await delay(1500);
  for (let attempt = 0; attempt < 12; attempt++) {
    const evidence = await nativeEvidence(0, true, marker);
    const commandLineMatches = mergeOwnedNotepadIdentities(notepad, evidence);
    notepad.identity = notepad.identities[0];
    const windows = await sky.list_windows();
    const markedWindows = evidence.windows.filter(window => String(window.title).includes(marker));
    notepad.lastMarkedWindows = markedWindows;
    notepad.lastSkyWindows = windows.filter(window => /notepad/i.test(String(window.app)) || String(window.title).includes(marker));
    const skyCandidates = windows.filter(window => /notepad/i.test(String(window.app)) && String(window.title).includes(marker));
    if (markedWindows.length === 1 && skyCandidates.length === 1 && commandLineMatches.length > 0) {
      const nativeWindow = markedWindows[0];
      const ownedTarget = notepad.identities.some(identity => identity.pid === nativeWindow.pid);
      if (!ownedTarget) throw new Error('唯一标题窗口不属于本次新 Notepad PID，拒绝继续。');
      notepad.window = skyCandidates[0];
      notepad.nativeWindow = nativeWindow;
      notepad.evidence = evidence;
      return { windowCount: windows.length, nativePid: nativeWindow.pid, uniqueTitleVerified: true, commandLineVerified: true };
    }
    if (markedWindows.length > 1 || skyCandidates.length > 1) {
      throw new Error('本次唯一空白文件对应多个候选窗口，拒绝猜测目标。');
    }
    await delay(500);
  }
  throw new Error('无法同时以本次 PID、命令行和唯一标题锁定空白 Notepad，拒绝操作其他窗口。');
}

async function closeOwnedNotepad(notepad) {
  if (!notepad?.blankPath) return { attempted: false, exited: true, remainingOwned: [] };
  const current = await nativeEvidence(0, true);
  const known = new Map((notepad.identities || []).map(identity => [identity.pid, identity]));
  const killed = [];
  const refused = [];
  const matchingCurrent = () => (current.notepadProcesses || []).filter(identity => {
    const original = known.get(identity.pid);
    return original && original.creationDate === identity.creationDate;
  });
  for (const identity of matchingCurrent()) {
    try { process.kill(identity.pid); killed.push(identity.pid); }
    catch (error) { refused.push({ pid: identity.pid, ...errorSummary(error) }); }
  }
  if (!known.size && notepad.child && notepad.child.exitCode === null && notepad.child.signalCode === null) {
    try { notepad.child.kill(); killed.push(notepad.child.pid); } catch {}
  }
  if (killed.length) await delay(750);
  let after = await nativeEvidence(0, true);
  let remainingOwned = (after.notepadProcesses || []).filter(identity => {
    const original = known.get(identity.pid);
    return original && original.creationDate === identity.creationDate;
  });
  const taskkilled = [];
  for (const identity of remainingOwned) {
    try {
      await execFileAsync('taskkill.exe', ['/F', '/PID', String(identity.pid)], { windowsHide: true, timeout: 5000 });
      taskkilled.push(identity.pid);
    } catch (error) { refused.push({ pid: identity.pid, fallback: 'taskkill', ...errorSummary(error) }); }
  }
  if (taskkilled.length) {
    await delay(500);
    after = await nativeEvidence(0, true);
    remainingOwned = (after.notepadProcesses || []).filter(identity => known.has(identity.pid));
  }
  return { attempted: killed.length > 0 || taskkilled.length > 0, killed, taskkilled, refused, remainingOwned, exited: remainingOwned.length === 0 };
}

async function runChild(mode) {
  const resultPath = join(EVIDENCE_DIR, `${mode}-result.json`);
  const requestMeta = { session_id: `s4b-session-${randomUUID()}`, turn_id: 's4b-turn-1' };
  const result = {
    mode,
    process: { pid: process.pid, ppid: process.ppid, execPath: process.execPath, startedAt: new Date().toISOString() },
    isolation: { codexHome: PRIVATE_HOME, configPath: CONFIG_PATH },
    requestMeta,
    calls: {},
    elicitations: [],
    emittedImages: [],
    writes: [],
    observations: [],
    inputActionsSent: false,
    success: false,
  };
  let sky;
  let notepad = { identities: [] };
  let approvalContext = null;
  const ownedPids = new Set();
  const emitMetadata = image => {
    const metadata = imageMetadata(image);
    result.emittedImages.push(metadata);
    return metadata;
  };
  const createElicitation = async request => {
    const requestCopy = clone(request ?? null);
    const app = request?.meta?.tool_params?.app;
    const own = approvalContext?.armed === true
      && typeof app === 'string'
      && app === approvalContext.app
      && /notepad/i.test(app);
    const response = { action: own ? 'accept' : 'decline' };
    result.elicitations.push({ receivedAt: new Date().toISOString(), request: requestCopy, ownNotepadAccepted: own === true, response });
    return response;
  };
  const observe = async (step, attempt = 0, screenshots = false) => {
    const evidence = await nativeEvidence(
      notepad?.pid || 0,
      Boolean(notepad?.blankPath),
      notepad?.marker || '',
      screenshots ? join(EVIDENCE_DIR, 'screenshots', mode) : '',
    );
    for (const pid of ownedHelperPids(evidence, process.pid)) ownedPids.add(pid);
    const detection = overlayDetection(evidence);
    result.observations.push({ step, attempt, capturedAt: new Date().toISOString(), detection, evidence });
    return { evidence, detection };
  };

  try {
    result.baselineNative = await nativeEvidence(0, true);
    if ((result.baselineNative.notepadProcesses || []).length || overlayDetection(result.baselineNative).detected) {
      throw new Error('worker 启动前已有 Notepad 或可见 overlay，安全拒绝。');
    }
    const runtime = await discoverSky();
    const codexCliPath = await discoverCodexCli(runtime.packageCodexPath);
    process.env.CODEX_HOME = PRIVATE_HOME;
    process.env.CODEX_CLI_PATH = codexCliPath;
    result.runtime = { ...runtime, codexCliPath };
    result.environmentProof = { CODEX_HOME: process.env.CODEX_HOME, CODEX_CLI_PATH: process.env.CODEX_CLI_PATH };
    const imported = await import(pathToFileURL(runtime.entry).href);
    sky = imported.sky;
    const requiredMethods = ['close', 'list_windows', 'get_window_state', 'activate_window', 'type_text'];
    if (sky?.target !== 'windows' || requiredMethods.some(method => typeof sky[method] !== 'function')) {
      throw new Error(`@oai/sky ${runtime.version} 与 S4b 所需 Windows API 不兼容。`);
    }
    if (globalThis.nodeRepl !== undefined) throw new Error('拒绝覆盖已有 nodeRepl。');
    globalThis.nodeRepl = {
      config: { createElicitation },
      createElicitation,
      requestMeta,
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
    async function checkAfterStep(step) {
      await delay(400);
      let current = await observe(step, 0);
      if (!current.detection.detected) {
        await delay(800);
        current = await observe(step, 1);
      }
      result.ladder ||= [];
      result.ladder.push({ step, detected: current.detection.detected, exactStatusPill: current.detection.exactStatusPill });
      return current;
    }
    async function holdIfDetected(triggerStep, detection) {
      if (!detection.detected) return false;
      const holdMs = mode === 'initial' ? 5000 : 3000;
      console.log(`[S4b:${mode}] overlay 在 ${triggerStep} 出现，保持 ${holdMs / 1000} 秒；停止升级动作。`);
      const beforeHold = await observe(`${triggerStep}:hold-before`, 0, true);
      await delay(holdMs);
      const afterHold = await observe(`${triggerStep}:hold-after`, 0, true);
      const texts = [...new Set([...beforeHold.detection.texts, ...afterHold.detection.texts])];
      const expected = mode === 'initial' ? DEFAULT_CONFIG : mode === 'purple' ? PURPLE_CONFIG : null;
      result.overlay = {
        detected: true,
        triggerStep,
        holdMs,
        exactStatusPill: beforeHold.detection.exactStatusPill || afterHold.detection.exactStatusPill,
        classNames: [...new Set([...beforeHold.detection.classNames, ...afterHold.detection.classNames])],
        helperOwnedHwnds: [...new Set([...beforeHold.detection.helperOwnedHwnds, ...afterHold.detection.helperOwnedHwnds])],
        texts,
        screenshots: [...beforeHold.detection.screenshots, ...afterHold.detection.screenshots],
        chineseConfirmed: expected
          ? texts.some(text => text.includes(expected.strings.usingComputer)) && texts.some(text => text.includes(expected.strings.escToCancel))
          : undefined,
        defaultEnglishConfirmed: !expected
          ? texts.some(text => /(?:Codex|ChatGPT) is using your computer/.test(text)) && texts.some(text => text.includes('Esc to cancel'))
          : undefined,
      };
      return true;
    }

    const windows = await timedCall('list_windows', () => sky.list_windows());
    result.calls.list_windows.count = windows.length;
    let current = await checkAfterStep('list_windows');
    if (await holdIfDetected('list_windows', current.detection)) {
      result.mainStepsCompleted = true;
    } else {
      const launched = await launchAndFindOwnNotepad(sky, notepad);
      result.ownNotepad = {
        launcherPid: notepad.pid,
        pids: notepad.pids,
        identities: notepad.identities,
        window: notepad.window,
        nativeWindow: notepad.nativeWindow,
        blankFile: notepad.blankPath,
        ...launched,
      };
      approvalContext = { armed: true, app: notepad.window.app, pid: notepad.nativeWindow.pid, windowId: notepad.window.id };
      current = await checkAfterStep('target_acquired');
      if (await holdIfDetected('target_acquired', current.detection)) {
        result.mainStepsCompleted = true;
      } else {
        const state = await timedCall('get_window_state', () => sky.get_window_state({
          window: notepad.window,
          include_screenshot: true,
          include_text: true,
        }));
        result.getWindowState = stateSummary(state);
        current = await checkAfterStep('get_window_state');
        if (await holdIfDetected('get_window_state', current.detection)) {
          result.mainStepsCompleted = true;
        } else {
          await timedCall('activate_window', () => sky.activate_window({ window: notepad.window }));
          current = await checkAfterStep('activate_window');
          if (await holdIfDetected('activate_window', current.detection)) {
            result.mainStepsCompleted = true;
          } else {
            result.inputActionsSent = true;
            await timedCall('type_text', () => sky.type_text({ window: notepad.window, text: 'cxu-s4b' }));
            current = await checkAfterStep('type_text');
            if (!await holdIfDetected('type_text', current.detection)) {
              result.overlay = { detected: false, triggerStep: null, texts: [], message: '完整阶梯后仍无可见 helper 顶层窗口。' };
            }
            result.mainStepsCompleted = true;
          }
        }
      }
    }
    result.configEvidence = {
      path: CONFIG_PATH,
      expected: mode === 'initial' ? DEFAULT_CONFIG : mode === 'purple' ? PURPLE_CONFIG : mode === 'missing'
        ? { intentionallyMissing: true } : { intentionallyCorrupt: true },
      ...(mode === 'missing' ? { intentionallyMissing: true } : mode === 'corrupt'
        ? { intentionallyCorrupt: true } : { sha256: await sha256(CONFIG_PATH) }),
    };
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
      result.afterSkyClose = await nativeEvidence(notepad?.pid || 0, Boolean(notepad?.blankPath), notepad?.marker || '');
      result.ownedHelperPids = [...ownedPids];
      result.remainingOwnedHelpersAfterClose = (result.afterSkyClose.helperProcesses || []).filter(process => ownedPids.has(process.pid));
      result.remainingOwnedOverlayWindowsAfterClose = overlayWindows(result.afterSkyClose).filter(window => ownedPids.has(window.pid) || String(window.className).startsWith('codex-computer-use'));
      result.gracefulClose = result.skyClose.ok && result.remainingOwnedHelpersAfterClose.length === 0 && result.remainingOwnedOverlayWindowsAfterClose.length === 0;
      // Last-resort cleanup is restricted to PIDs proved to descend from this worker.
      for (const helper of result.remainingOwnedHelpersAfterClose) {
        try {
          await execFileAsync('taskkill.exe', ['/T', '/F', '/PID', String(helper.pid)], { windowsHide: true, timeout: 5000 });
          result.forcedHelperCleanup ||= [];
          result.forcedHelperCleanup.push(helper.pid);
        } catch (error) {
          result.forcedHelperCleanupErrors ||= [];
          result.forcedHelperCleanupErrors.push({ pid: helper.pid, ...errorSummary(error) });
        }
      }
    } catch (error) {
      result.closeEvidenceError = errorSummary(error);
      result.gracefulClose = false;
    }
    try { result.notepadCleanup = await closeOwnedNotepad(notepad); }
    catch (error) { result.notepadCleanup = { error: errorSummary(error), exited: false }; }
    if (notepad.blankPath) {
      try { await unlink(notepad.blankPath); }
      catch (error) { if (error.code !== 'ENOENT') result.blankFileCleanupError = errorSummary(error); }
    }
    if (globalThis.nodeRepl) delete globalThis.nodeRepl;
    result.finishedAt = new Date().toISOString();
    result.success = result.mainStepsCompleted === true && result.gracefulClose === true && result.notepadCleanup?.exited === true && !result.blankFileCleanupError;
    await writeJson(resultPath, result);
    console.log(`[S4b:${mode}] result=${result.success ? 'ok' : 'failed'} overlay=${result.overlay?.detected} trigger=${result.overlay?.triggerStep || '-'} chinese=${result.overlay?.chineseConfirmed} english=${result.overlay?.defaultEnglishConfirmed} close=${result.gracefulClose} evidence=${resultPath}`);
  }
  return result;
}

async function spawnCase(mode) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (['codex_home', 'codex_cli_path', 'node_repl_trusted_services', 'cua_repl_enabled_surfaces', 'node_repl_request_meta'].includes(key.toLowerCase())) delete env[key];
  }
  const resultPath = join(EVIDENCE_DIR, `${mode}-result.json`);
  const child = spawn(process.execPath, [SCRIPT, '--child', mode], {
    env, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true,
  });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    void execFileAsync('taskkill.exe', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, timeout: 5000 }).catch(() => {});
  }, 150000);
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

async function cleanupRunArtifacts(runStartedMs) {
  const cleanup = { killedNotepads: [], deletedBlankFiles: [], errors: [] };
  try {
    const evidence = await nativeEvidence(0, true);
    const owned = new Set();
    for (const identity of evidence.notepadProcesses || []) {
      const commandLine = String(identity.commandLine || '');
      if (commandLine.includes('s4b-blank-') && commandLine.includes(PRIVATE_HOME)) owned.add(identity.pid);
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const identity of evidence.notepadProcesses || []) {
        if (!owned.has(identity.pid) && owned.has(identity.parentPid)) { owned.add(identity.pid); changed = true; }
      }
    }
    for (const identity of evidence.notepadProcesses || []) {
      if (!owned.has(identity.pid)) continue;
      try {
        await execFileAsync('taskkill.exe', ['/F', '/PID', String(identity.pid)], { windowsHide: true, timeout: 5000 });
        cleanup.killedNotepads.push(identity.pid);
      } catch (error) { cleanup.errors.push({ kind: 'notepad', pid: identity.pid, ...errorSummary(error) }); }
    }
  } catch (error) { cleanup.errors.push({ kind: 'native-cleanup', ...errorSummary(error) }); }
  try {
    for (const name of await readdir(PRIVATE_HOME)) {
      if (!/^s4b-blank-\d+-\d+\.txt$/.test(name)) continue;
      const path = join(PRIVATE_HOME, name);
      const info = await lstat(path);
      if (!info.isFile() || info.mtimeMs < runStartedMs - 1000) continue;
      try { await unlink(path); cleanup.deletedBlankFiles.push(path); }
      catch (error) { if (error.code !== 'ENOENT') cleanup.errors.push({ kind: 'blank-file', path, ...errorSummary(error) }); }
    }
  } catch (error) { cleanup.errors.push({ kind: 'blank-scan', ...errorSummary(error) }); }
  return cleanup;
}

async function runParent() {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const runStartedMs = Date.now();
  const report = {
    probe: 'P0-S4b',
    startedAt: new Date(runStartedMs).toISOString(),
    repo: REPO,
    privateCodexHome: PRIVATE_HOME,
    safety: {
      defaultCodexHomeAccess: 'none',
      approvalRule: 'accept only exact app id of newly spawned PID/command-line/unique-title-matched Notepad; decline everything else',
      ladder: ['get_window_state', 'activate_window', "type_text('cxu-s4b')"],
      stopRule: 'stop at first visible helper-owned top-level window, including class-name variants',
    },
  };
  report.baselineNative = await nativeEvidence(0, true);
  if ((report.baselineNative.notepadProcesses || []).length) {
    throw new Error('启动前已有 Notepad 进程；按安全边界拒绝运行，不触碰用户窗口。');
  }
  if ((report.baselineNative.helperProcesses || []).length) {
    report.preExistingHelpers = report.baselineNative.helperProcesses;
    console.log(`[S4b] 保留 ${report.preExistingHelpers.length} 个测试前已有 helper；不触碰，最终单独核对本轮新增残留。`);
  }
  if (overlayDetection(report.baselineNative).detected) {
    throw new Error('启动前已有可见 Computer Use overlay；为避免干扰其他会话，拒绝运行。');
  }
  try {
    await writeConfig(DEFAULT_CONFIG);
    report.initial = await spawnCase('initial');
    if (report.initial.overlay?.detected && report.initial.mainStepsCompleted && report.initial.gracefulClose) {
      await writeConfig(PURPLE_CONFIG);
      report.purpleRestart = await spawnCase('purple');

      const backup = join(CONFIG_DIR, 'config.json.s4b-missing-backup');
      await rename(CONFIG_PATH, backup);
      try { report.missingConfig = await spawnCase('missing'); }
      finally { await rename(backup, CONFIG_PATH); }

      await writeFile(CONFIG_PATH, '{ this is intentionally invalid JSON\n', 'utf8');
      report.corruptConfig = await spawnCase('corrupt');
    } else {
      report.optionalSkipped = '首轮未出现 overlay 或未优雅关闭，按约定不执行改配与退化用例。';
    }
  } catch (error) {
    report.error = errorSummary(error);
  } finally {
    try { await writeConfig(DEFAULT_CONFIG); }
    catch (error) { report.configRestoreError = errorSummary(error); }
    if (report.initial?.childExit?.timedOut || report.purpleRestart?.childExit?.timedOut || report.missingConfig?.childExit?.timedOut || report.corruptConfig?.childExit?.timedOut) {
      report.runArtifactCleanup = await cleanupRunArtifacts(runStartedMs);
    }
    report.finalNative = await nativeEvidence(0, true);
    const baselineHelperPids = new Set((report.baselineNative.helperProcesses || []).map(process => process.pid));
    report.remainingHelpers = report.finalNative.helperProcesses || [];
    report.remainingNewHelpers = report.remainingHelpers.filter(process => !baselineHelperPids.has(process.pid));
    report.preExistingHelpersRemaining = report.remainingHelpers.filter(process => baselineHelperPids.has(process.pid));
    report.remainingOverlayWindows = (report.finalNative.windows || []).filter(window => window.isHelperOwned || String(window.className).startsWith('codex-computer-use'));
    report.remainingNewOverlayWindows = report.remainingOverlayWindows.filter(window => !baselineHelperPids.has(window.pid));
    report.remainingNotepads = report.finalNative.notepadProcesses || [];
    report.zeroResidue = report.remainingHelpers.length === 0 && report.remainingOverlayWindows.length === 0 && report.remainingNotepads.length === 0;
    report.zeroNewResidue = report.remainingNewHelpers.length === 0 && report.remainingNewOverlayWindows.length === 0 && report.remainingNotepads.length === 0;
    const cases = [report.initial, report.purpleRestart, report.missingConfig, report.corruptConfig].filter(Boolean);
    report.allCasesClosed = cases.every(item => item.gracefulClose && item.notepadCleanup?.exited);
    report.finishedAt = new Date().toISOString();
    const secondaryPassed = report.purpleRestart?.overlay?.detected
      && report.purpleRestart?.overlay?.chineseConfirmed
      && report.missingConfig?.overlay?.detected
      && report.missingConfig?.overlay?.defaultEnglishConfirmed
      && report.corruptConfig?.overlay?.detected
      && report.corruptConfig?.overlay?.defaultEnglishConfirmed;
    report.verdict = report.initial?.overlay?.detected && report.initial?.overlay?.chineseConfirmed && secondaryPassed && report.allCasesClosed && report.zeroNewResidue
      ? 'passed'
      : report.initial?.overlay?.detected ? 'partial' : 'failed';
    const output = join(EVIDENCE_DIR, 'probe-s4b-results.json');
    await writeJson(output, report);
    console.log(`\n[S4b] verdict=${report.verdict}`);
    console.log(`[S4b] initial trigger=${report.initial?.overlay?.triggerStep || '-'} chinese=${report.initial?.overlay?.chineseConfirmed}`);
    console.log(`[S4b] zeroNewResidue=${report.zeroNewResidue} absoluteZero=${report.zeroResidue} helpers=${report.remainingHelpers.length} newHelpers=${report.remainingNewHelpers.length} overlays=${report.remainingOverlayWindows.length} notepads=${report.remainingNotepads.length}`);
    console.log(`[S4b] evidence: ${output}`);
  }
}

const args = process.argv.slice(2);
if (args[0] === '--child') {
  const mode = args[1];
  if (!['initial', 'purple', 'missing', 'corrupt'].includes(mode)) throw new Error('未知 child mode。');
  await runChild(mode);
} else {
  await runParent();
}
