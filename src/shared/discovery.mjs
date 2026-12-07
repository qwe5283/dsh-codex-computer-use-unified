import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { ERROR_CODES, UnifiedError } from './errors.mjs';

const execFileAsync = promisify(execFile);
const PKG_QUERY = "Get-AppxPackage -Name OpenAI.Codex | Where-Object { $_.InstallLocation -and $_.Status -eq 'Ok' } | Sort-Object { [version] $_.Version } -Descending | Select-Object -First 1 | ConvertTo-Json -Compress";
const PACKAGES = ['sky', 'browser-desktop', 'cua', 'cua-repl'];
const NATIVE_HOST = 'com.openai.codexextension';
const EXTENSIONS = [
  { id: 'hehggadaopoacecdllhhajmbjkdcmajg', label: 'ChatGPT (Chrome Web Store / stable)', channel: 'stable' },
  { id: 'odlomjlbamekndcpllcnffbgeohgkmjh', label: 'ChatGPT (Microsoft Edge Add-ons)', channel: 'stable-edge' },
  { id: 'lfkehkpjohcoelkpembgemeipeppanef', label: 'Codex (beta)', channel: 'beta' },
];

const failure = (message, cause) => new UnifiedError(message, { code: ERROR_CODES.RUNTIME_DISCOVERY_FAILED, cause });
const isWindows = ({ platform = process.platform }) => platform === 'win32';
const environment = ({ env = process.env }) => env;
const localPath = options => options.localAppData || environment(options).LOCALAPPDATA || join(options.homeDir ?? homedir(), 'AppData', 'Local');
const getSystemRoot = options => environment(options).SystemRoot || 'C:\\Windows';
const inside = (root, path) => path === root || path.startsWith(`${root}${sep}`);

function readOnlyFs(options) {
  const io = options.fs ?? fs;
  const codexHome = resolve(options.homeDir ?? homedir(), '.codex').toLowerCase();
  const checkPath = path => {
    const home = options.homeDir ?? homedir();
    const absolute = resolve(/^~[\\/]/.test(path) ? join(home, path.slice(2)) : path);
    if (inside(codexHome, absolute.toLowerCase()) || absolute.toLowerCase().split(sep).includes('.codex')) {
      throw failure('禁止访问用户的 Codex 主目录。');
    }
    if (process.platform === 'win32' && path !== '\\\\.\\pipe\\') {
      const { root } = parse(absolute);
      if (/^\\\\[?.]\\/.test(root) || absolute.slice(root.length).split(sep).some(part => /[. ]$|:|~\d+(?:\.|$)/.test(part))) {
        throw failure('运行时发现路径包含不支持的 Windows 路径别名。');
      }
    }
  };
  const safe = async (method, path, ...args) => {
    checkPath(path);
    if (io.realpath && path !== '\\\\.\\pipe\\') {
      const real = await io.realpath(path).catch(error => {
        if (['EACCES', 'EINVAL', 'EPERM'].includes(error.code)) return path;
        throw error;
      });
      checkPath(real);
    }
    return io[method](path, ...args);
  };
  return {
    json: async path => JSON.parse(await safe('readFile', path, 'utf8')),
    stat: path => safe('stat', path),
    lstat: path => safe('lstat', path),
    readdir: (path, ...args) => safe('readdir', path, ...args),
    file: async path => Boolean(path) && (await safe('stat', path).catch(() => null))?.isFile() === true,
    dir: async path => Boolean(path) && (await safe('stat', path).catch(() => null))?.isDirectory() === true,
  };
}

export async function discoverCodexPackage(options = {}) {
  if (!isWindows(options)) return null;
  const { getCodexPackage, getPackageLocation, execFileImpl = execFileAsync } = options;
  let raw;
  try {
    if (getCodexPackage) raw = await getCodexPackage();
    else if (getPackageLocation) raw = { installLocation: await getPackageLocation() };
    else {
      const exe = join(getSystemRoot(options), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const { stdout } = await execFileImpl(exe, ['-NoProfile', '-NonInteractive', '-Command', PKG_QUERY], {
        windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024,
      });
      raw = JSON.parse(stdout.trim());
    }
  } catch { return null; }
  const location = raw?.installLocation ?? raw?.InstallLocation;
  if (typeof location !== 'string' || !isAbsolute(location)) return null;
  const installLocation = resolve(location);
  const packageVersion = String(raw.packageVersion ?? raw.version ?? raw.Version ?? '') || null;
  const resourcesDir = join(installLocation, 'app', 'resources');
  return {
    installLocation, packageVersion, version: packageVersion, resourcesDir,
    openaiBundledPluginsDir: join(resourcesDir, 'plugins', 'openai-bundled', 'plugins'),
    packageFullName: raw.packageFullName ?? raw.PackageFullName ?? null,
    cuaNodeDir: join(resourcesDir, 'cua_node'),
    packageCodexPath: join(resourcesDir, 'codex.exe'),
  };
}

function packageInfo(options) {
  return Object.hasOwn(options, 'codexPackage') ? options.codexPackage : discoverCodexPackage(options);
}

function exportTarget(target) {
  if (typeof target === 'string') return target;
  if (!target || typeof target !== 'object') return undefined;
  return exportTarget(target.node) ?? exportTarget(target.import) ?? exportTarget(target.default);
}

async function inspectPackage(name, directory, io, { requireSkyService = false, requireSkyRepl = false } = {}) {
  const root = resolve(directory);
  const manifest = await io.json(join(root, 'package.json'));
  if (manifest.name !== `@oai/${name}`) throw failure(`配置目录必须指向 @oai/${name}。`);
  const resolveEntry = async (entry, fallback) => {
    const target = resolve(root, exportTarget(entry) ?? fallback);
    if (!inside(root, target) || !await io.file(target)) throw failure(`@oai/${name} 缺少有效的入口文件。`);
    return target;
  };
  const mainExport = manifest.exports?.['.'] ?? (typeof manifest.exports === 'string' ? manifest.exports : undefined);
  const version = manifest.version || 'unknown';
  if (name === 'sky') {
    const needService = requireSkyService || requireSkyRepl || manifest.exports?.['./service'] !== undefined;
    return {
      root, version, entry: await resolveEntry(mainExport, manifest.main || 'index.js'),
      ...(needService
        ? { serviceEntry: await resolveEntry(manifest.exports?.['./service'], 'dist/project/cua/sky_js/src/service.js') } : {}),
      // @oai/sky 0.8.1+ removed ./repl and routes nodeRepl.rpc directly through the main entry; keep replEntry optional for 0.7.x.
      ...(manifest.exports?.['./repl'] !== undefined
        ? { replEntry: await resolveEntry(manifest.exports?.['./repl'], 'dist/project/cua/sky_js/src/repl.js') } : {}),
    };
  }
  if (name === 'cua') {
    return {
      root, version, entry: await resolveEntry(mainExport, manifest.main || 'index.js'),
      tinySkyEntry: await resolveEntry(manifest.exports?.['./tinyskyAlt'], 'dist/lib/js/oai_js_cua/src/tinysky_alt/globals.js'),
    };
  }
  if (name !== 'browser-desktop') return { root, entry: await resolveEntry(mainExport, manifest.main || 'index.js'), version };
  const clientEntry = await resolveEntry(mainExport, './scripts/browser-client.mjs');
  const serviceEntry = await resolveEntry(manifest.exports?.['./service'], './scripts/browser-service.mjs');
  const wasmPath = join(root, 'scripts', 'browser-accessibility.wasm.br');
  return { root, version, clientEntry, serviceEntry, accessibilityWasmPath: await io.file(wasmPath) ? wasmPath : null };
}

function storeCandidate(pkg) {
  return pkg ? { source: 'package', cuaNodeDir: pkg.cuaNodeDir, packageVersion: pkg.packageVersion,
    installLocation: pkg.installLocation, codexAppVersion: pkg.packageVersion,
    codexInstallLocation: pkg.installLocation, packageCodexPath: pkg.packageCodexPath } : null;
}

async function extractedCandidates(options, io) {
  const runtimeRoot = join(localPath(options), 'OpenAI', 'Codex', 'runtimes', 'cua_node');
  const dirs = await io.readdir(runtimeRoot, { withFileTypes: true }).catch(() => []);
  const extracted = await Promise.all(dirs.filter(entry => entry.isDirectory()).map(async entry => {
    const cuaNodeDir = join(runtimeRoot, entry.name);
    return { source: 'extracted', cuaNodeDir, codexAppVersion: entry.name,
      modified: (await io.stat(cuaNodeDir).catch(() => null))?.mtimeMs ?? 0 };
  }));
  return extracted.sort((a, b) => b.modified - a.modified || a.cuaNodeDir.localeCompare(b.cuaNodeDir));
}

async function discoverPackageRuntime(name, options, loadExtracted) {
  if (!isWindows(options)) throw failure('此版本需要 Windows 宿主。');
  const io = readOnlyFs(options);
  const env = environment(options);
  const explicit = name === 'sky' ? options.skyDir || env.DSH_CODEX_SKY_DIR
    : name === 'cua' ? options.cuaDir || env.DSH_CODEX_CUA_DIR
    : name === 'browser-desktop' ? options.browserDesktopDir || env.DSH_CODEX_BROWSER_DESKTOP_DIR : null;
  if (explicit) {
    try { return { ...await inspectPackage(name, explicit, io, options), source: 'explicit', codexAppVersion: null }; }
    catch (cause) { throw failure(`显式配置的 @oai/${name} 运行时无法读取或加载。`, cause); }
  }
  const inspect = async ({ modified, ...candidate }) => {
    const directory = join(candidate.cuaNodeDir, 'bin', 'node_modules', '@oai', name);
    try { return { ...await inspectPackage(name, directory, io, options), ...candidate }; } catch { return null; }
  };
  const store = storeCandidate(await packageInfo(options));
  const fromStore = store && await inspect(store);
  if (fromStore) return fromStore;
  for (const candidate of await (loadExtracted ? loadExtracted() : extractedCandidates(options, io))) {
    const found = await inspect(candidate);
    if (found) return found;
  }
  throw failure(`未找到可用的 @oai/${name}。请安装或更新 Codex Desktop，或检查运行时配置。`);
}

export function discoverSky(options = {}) { return discoverPackageRuntime('sky', options); }
export function discoverCua(options = {}) { return discoverPackageRuntime('cua', options); }
export function discoverBrowserDesktop(options = {}) { return discoverPackageRuntime('browser-desktop', options); }

export async function discoverCodexCli(options = {}) {
  const io = readOnlyFs(options);
  const exists = path => typeof path === 'string' && isAbsolute(path) && extname(path).toLowerCase() === '.exe' && io.file(path);
  if (options.codexPath) {
    if (!await exists(options.codexPath)) throw failure('codexPath 必须指向现有的 Codex CLI 可执行文件的绝对路径。');
    return resolve(options.codexPath);
  }
  const packagePath = options.packageCodexPath ?? (await packageInfo(options))?.packageCodexPath;
  if (await exists(packagePath)) return resolve(packagePath);
  if (await exists(options.codexCliPathHint)) return resolve(options.codexCliPathHint);
  throw failure('未找到 codex.exe。请安装 Codex Desktop 或配置 codexPath。');
}

export async function discoverOaiPackages(options = {}) {
  const codexPackage = await packageInfo(options);
  const io = readOnlyFs(options);
  let extracted;
  const loadExtracted = () => (extracted ??= extractedCandidates(options, io));
  const packages = {};
  const errors = {};
  await Promise.all(PACKAGES.map(async name => {
    try { packages[name] = await discoverPackageRuntime(name, { requireSkyService: true, ...options, codexPackage }, loadExtracted); }
    catch (error) { packages[name] = null; errors[name] = error.message; }
  }));
  return { codexPackage, cuaNodeDir: (codexPackage?.cuaNodeDir && await readOnlyFs(options).dir(codexPackage.cuaNodeDir) ? codexPackage.cuaNodeDir
    : Object.values(packages).find(value => value?.cuaNodeDir)?.cuaNodeDir) ?? null, packages, errors };
}

async function queryRegistryValue(key, options) {
  if (options.queryReg) return options.queryReg(key);
  if (!isWindows(options)) return null;
  try {
    const { stdout } = await (options.execFileImpl ?? execFileAsync)(join(getSystemRoot(options), 'System32', 'reg.exe'), ['query', key, '/ve'], {
      windowsHide: true, timeout: 5000, maxBuffer: 16 * 1024,
    });
    return /REG_(?:SZ|EXPAND_SZ)\s+(.+)$/m.exec(stdout)?.[1].trim() ?? null;
  } catch { return null; }
}

async function inspectNativeHost(browser, regSubPaths, options, io) {
  const defaults = { browser, registered: false, registryKey: null, viaChromeFallback: false, manifestPath: null,
    valid: false, executablePath: null, executableExists: false, isAppExecutionAlias: false, allowedOrigins: [] };
  for (const [index, regSubPath] of regSubPaths.entries()) {
    for (const hive of ['HKCU', 'HKLM']) {
      const registryKey = `${hive}\\${regSubPath}\\${NATIVE_HOST}`;
      const manifestPath = await queryRegistryValue(registryKey, options);
      if (!manifestPath) continue;
      const registration = { ...defaults, registryKey, viaChromeFallback: browser === 'edge' && index > 0, manifestPath, registered: true };
      try {
        const manifest = await io.json(manifestPath);
        const executablePath = typeof manifest.path === 'string' ? resolve(manifestPath, '..', manifest.path) : null;
        let isAppExecutionAlias = false;
        let executableExists = false;
        if (executablePath) {
          try { executableExists = (await io.stat(executablePath)).isFile(); }
          catch (error) {
            if (['EACCES', 'EINVAL', 'EPERM'].includes(error.code) && /[\\/]Microsoft[\\/]WindowsApps[\\/]/i.test(executablePath)) {
              isAppExecutionAlias = Boolean(await io.lstat(executablePath).catch(() => null));
              executableExists = isAppExecutionAlias;
            }
          }
        }
        const valid = manifest.name === NATIVE_HOST && manifest.type === 'stdio' && executableExists;
        return { ...registration, executablePath, executableExists, isAppExecutionAlias, valid,
          allowedOrigins: Array.isArray(manifest.allowed_origins) ? manifest.allowed_origins : [],
          error: valid ? null : '原生消息宿主 manifest 不完整或可执行文件不存在。' };
      } catch { return { ...registration, error: '无法读取原生消息宿主 manifest。' }; }
    }
  }
  return { ...defaults, error: `未在注册表找到 ${NATIVE_HOST}（${browser}）。` };
}

async function readExtensions(userDataDir, io) {
  const state = await io.json(join(userDataDir, 'Local State')).catch(() => null);
  const profiles = state?.profile?.info_cache ?? {};
  let ids = Object.keys(profiles).filter(id => basename(id) === id && !['.', '..'].includes(id));
  if (!ids.length) {
    const entries = await io.readdir(userDataDir, { withFileTypes: true }).catch(() => []);
    ids = entries.filter(entry => entry.isDirectory() && /^(Default|Profile \d+)$/.test(entry.name)).map(entry => entry.name);
  }
  return (await Promise.all(ids.map(async profileId => {
    const profile = join(userDataDir, profileId);
    const prefs = await Promise.all(['Secure Preferences', 'Preferences'].map(name => io.json(join(profile, name)).catch(() => null)));
    return (await Promise.all(EXTENSIONS.map(async extension => {
      const extDir = join(profile, 'Extensions', extension.id);
      const settings = prefs.map(value => value?.extensions?.settings?.[extension.id]).find(Boolean);
      const hasExtensionFiles = await io.dir(extDir);
      if (!hasExtensionFiles && !settings) return null;
      const versions = hasExtensionFiles ? await io.readdir(extDir, { withFileTypes: true }).catch(() => []) : [];
      const diskVersion = versions.filter(entry => entry.isDirectory()).map(entry => entry.name).sort().at(-1);
      const disabled = settings?.state === 0 || (Array.isArray(settings?.disable_reasons)
        ? settings.disable_reasons.length > 0 : settings?.disable_reasons > 0);
      return { ...extension, profileId, profileName: profiles[profileId]?.name || profileId,
        version: settings?.manifest?.version || diskVersion || 'unknown', hasExtensionFiles,
        enabled: disabled ? false : settings && [1, undefined].includes(settings.state) ? true : null };
    }))).filter(Boolean);
  }))).flat();
}

export async function inspectBrowserEnvironment(options = {}) {
  const io = readOnlyFs(options);
  const chromeReg = 'Software\\Google\\Chrome\\NativeMessagingHosts';
  async function inspect(key, displayName, dirs, registry) {
    const userDataDir = join(localPath(options), ...dirs, 'User Data');
    const installed = await io.dir(userDataDir);
    const [nativeHost, extensions] = await Promise.all([
      inspectNativeHost(key, registry, options, io), installed ? readExtensions(userDataDir, io) : [],
    ]);
    const enabled = extensions.find(extension => extension.enabled !== false);
    const ready = installed && nativeHost.valid && Boolean(enabled);
    let diagnostic;
    if (!installed) diagnostic = `未找到 ${displayName} 用户数据目录。`;
    else if (!nativeHost.valid) diagnostic = `${displayName} 的原生消息宿主未就绪。${nativeHost.error}`;
    else if (!extensions.length) diagnostic = `${displayName} 缺少 ChatGPT 浏览器扩展。`;
    else if (!enabled) diagnostic = `${displayName} 的 ChatGPT 浏览器扩展已禁用。`;
    else diagnostic = `${displayName} 的扩展及原生消息宿主前置条件就绪。`;
    return { key, displayName, installed, userDataDir, nativeHost, extensions, ready, diagnostic };
  }
  let runtimeError = null;
  const [runtime, edge, chrome, activeExtensionPipes] = await Promise.all([
    discoverBrowserDesktop(options).catch(error => { runtimeError = error.message; return null; }),
    inspect('edge', 'Microsoft Edge', ['Microsoft', 'Edge'], ['Software\\Microsoft\\Edge\\NativeMessagingHosts', chromeReg]),
    inspect('chrome', 'Google Chrome', ['Google', 'Chrome'], [chromeReg]),
    isWindows(options) ? io.readdir('\\\\.\\pipe\\').then(items => items.filter(name => name.startsWith('codex-browser-use'))
      .map(name => `\\\\.\\pipe\\${name}`).sort()).catch(() => []) : [],
  ]);
  const readyBrowsers = [edge, chrome].filter(browser => browser.ready).map(browser => browser.key);
  return { platform: options.platform ?? process.platform, runtimeFound: Boolean(runtime), runtimeError, runtime,
    codexAppVersion: runtime?.codexAppVersion ?? options.codexPackage?.packageVersion ?? null,
    browsers: { edge, chrome }, readyBrowsers, activeExtensionPipes, liveBrowserVerified: false,
    note: readyBrowsers.length ? '已检查浏览器扩展的本机前置条件。实时连接需要用户授权。' : '请检查 Edge 和 Chrome 的扩展与原生消息宿主诊断。',
  };
}

export async function inspectUnifiedEnvironment(options = {}) {
  const runtime = await discoverOaiPackages(options);
  const resolved = { ...options, codexPackage: runtime.codexPackage };
  let codexCliError = null;
  const [browser, codexCliPath] = await Promise.all([
    inspectBrowserEnvironment(resolved),
    discoverCodexCli(resolved).catch(error => { codexCliError = error.message; return null; }),
  ]);
  const sky = runtime.packages.sky;
  const cua = runtime.packages.cua;
  const computerReady = Boolean(sky?.entry && sky?.serviceEntry && cua?.tinySkyEntry);
  const computerError = runtime.errors.sky ?? runtime.errors.cua
    ?? (computerReady ? null : '未找到完整的 @oai/cua 与 @oai/sky computer-only 入口。');
  return { platform: options.platform ?? process.platform, ...runtime, browser,
    computer: { runtime: sky, runtimeFound: computerReady, runtimeError: computerError,
      cuaRuntime: cua, codexCliPath, codexCliError },
  };
}
