import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync, renameSync } from 'node:fs';
import { lstat, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, resolve, sep } from 'node:path';
import { ERROR_CODES, UnifiedError } from '../shared/errors.mjs';

const defaultStrings = {
  zh: { usingComputer: '正在使用你的电脑', escToCancel: '按 Esc 取消' },
  en: { usingComputer: 'Codex is using your computer', escToCancel: 'Esc to cancel' },
};
const invalid = message => new UnifiedError(message, { code: ERROR_CODES.INVALID_ARGUMENT });

function inside(root, candidate) {
  const prefix = root.endsWith(sep) ? root : root + sep;
  return candidate === root || candidate.startsWith(prefix);
}

export function isForbiddenCodexHome(candidatePath, { homeDir = homedir() } = {}) {
  if (typeof candidatePath !== 'string' || !candidatePath) return false;
  const candidate = /^~(?:[\\/]|$)/.test(candidatePath) ? join(homeDir, candidatePath.slice(2)) : candidatePath;
  return inside(resolve(homeDir, '.codex').toLowerCase(), resolve(candidate).toLowerCase());
}

function absoluteDirectory(candidate, homeDir) {
  if (typeof candidate !== 'string' || !isAbsolute(candidate) || candidate.includes('\0')) {
    throw invalid('私有 CODEX_HOME 和插件数据目录必须使用绝对路径。');
  }
  const directory = resolve(candidate);
  if (isForbiddenCodexHome(directory, { homeDir })) throw invalid('禁止使用用户的默认 Codex 目录或其子目录。');
  if (process.platform === 'win32') {
    const { root } = parse(directory);
    if (/^\\\\[?.]\\/.test(root) || directory.slice(root.length).split(sep).some(part => /[. ]$|:|~\d+(?:\.|$)/.test(part))) {
      throw invalid('私有 CODEX_HOME 路径包含不支持的 Windows 路径别名。');
    }
  }
  return directory;
}

function checkDirectoryChain(directory, homeDir) {
  const { root } = parse(directory);
  let current = root;
  for (const part of directory.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    try {
      // Check before following any symbolic link or junction towards a protected directory.
      if (!lstatSync(current).isDirectory()) throw invalid('私有 CODEX_HOME 路径只允许普通目录。');
      if (isForbiddenCodexHome(realpathSync.native(current), { homeDir })) throw invalid('禁止使用用户的默认 Codex 目录或其子目录。');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
  }
}

export function validateWorkerCodexHome(codexHome, { allowedRoot, homeDir = homedir() } = {}) {
  const directory = absoluteDirectory(codexHome, homeDir);
  if (allowedRoot !== undefined) {
    const root = absoluteDirectory(allowedRoot, homeDir).toLowerCase();
    if (directory.toLowerCase() === root || !inside(root, directory.toLowerCase())) {
      throw invalid('私有 CODEX_HOME 必须位于插件数据目录的专用子目录内。');
    }
  }
  checkDirectoryChain(directory, homeDir);
  return directory;
}

function hasWorkerConfig(path) {
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (!existing) return false;
  if (!existing.isFile() || existing.nlink !== 1) throw invalid('私有 Codex 配置必须是无链接的普通文件。');
  return true;
}

export async function ensureWorkerCodexConfig(codexHome, { allowedRoot, homeDir, logger = console } = {}) {
  const directory = validateWorkerCodexHome(codexHome, { allowedRoot, homeDir });
  const path = join(directory, 'config.toml');
  let temporaryPath;
  try {
    if (hasWorkerConfig(path)) return path;
    await mkdir(directory, { recursive: true });
    checkDirectoryChain(directory, homeDir);
    const stagingPath = join(directory, `config-${randomUUID()}.tmp`);
    const stagingFile = await open(stagingPath, 'wx');
    temporaryPath = stagingPath;
    try {
      // The Codex app server can start a marketplace Git process that outlives Sky.close().
      await stagingFile.writeFile('[features]\nplugins = false\n');
    } finally {
      await stagingFile.close();
    }
    checkDirectoryChain(directory, homeDir);
    if (!hasWorkerConfig(path)) renameSync(temporaryPath, path);
    return path;
  } catch (error) {
    if (error instanceof UnifiedError) throw error;
    logger?.warn?.('无法写入私有 Codex 配置，原生运行时将使用可用的配置。');
    return null;
  } finally {
    if (temporaryPath) await unlink(temporaryPath).catch(() => {});
  }
}

export function deriveTextDirection(locale) {
  try {
    const loc = new Intl.Locale(locale.replaceAll('_', '-'));
    return (loc.textInfo?.direction ?? loc.getTextInfo?.()?.direction) === 'rtl' ? 'rtl' : 'ltr';
  } catch {
    return 'ltr';
  }
}

export function canonicalOverlayLocale(value) {
  if (typeof value !== 'string') return undefined;
  try { return Intl.getCanonicalLocales(value)[0]; } catch { return undefined; }
}

export function normalizeOverlayAccent(value) {
  return typeof value === 'string' && value.length === 7 && /^#[\da-f]{6}$/i.test(value)
    ? value.toLowerCase() : undefined;
}

export function resolveEffectiveOverlay(config, uiState = {}) {
  const { enabled, locale, accentColor, direction } = config.computer.overlay;
  const language = locale ?? canonicalOverlayLocale(uiState.locale)
    ?? (Intl.DateTimeFormat().resolvedOptions().locale || 'zh-CN');
  const hostAccent = config.appearance === 'host' ? normalizeOverlayAccent(uiState.hostAccentColor) : undefined;
  return {
    enabled: enabled === true,
    ...buildOverlayConfig({ locale: language, accentColor: accentColor ?? hostAccent, direction }),
  };
}

export function buildOverlayConfig({ locale, accentColor, direction, strings } = {}) {
  const language = canonicalOverlayLocale(locale ?? 'zh-CN');
  const color = accentColor == null ? '#339cff' : normalizeOverlayAccent(typeof accentColor === 'string' ? accentColor.trim() : accentColor);
  const layout = direction ?? deriveTextDirection(language);
  if (!language || !color || !['ltr', 'rtl'].includes(layout)) {
    throw invalid('Computer Use overlay 的语言、强调色或布局方向无效。');
  }
  if (strings != null && (typeof strings !== 'object' || Array.isArray(strings))) throw invalid('Computer Use overlay 的文案无效。');
  const defaults = defaultStrings[language.split('-')[0] === 'zh' ? 'zh' : 'en'];
  const usingComputer = strings?.usingComputer ?? defaults.usingComputer;
  const escToCancel = strings?.escToCancel ?? defaults.escToCancel;
  if (![usingComputer, escToCancel].every(value => typeof value === 'string' && value.trim())) {
    throw invalid('Computer Use overlay 的文案无效。');
  }
  return { accentColor: color, direction: layout, locale: language, strings: { usingComputer, escToCancel } };
}

const overlayWrites = new Map();

async function writeOverlayFile(codexHome, overlayOptions, { allowedRoot, homeDir, logger }) {
  let temporaryPath;
  try {
    const directory = join(validateWorkerCodexHome(codexHome, { allowedRoot, homeDir }), 'computer-use');
    checkDirectoryChain(directory, homeDir);
    const path = join(directory, 'config.json');
    const config = buildOverlayConfig(overlayOptions);
    await mkdir(directory, { recursive: true });
    const previous = await lstat(path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (previous) {
      if (!previous.isFile() || previous.nlink !== 1) throw invalid('Computer Use overlay 配置必须是普通文件。');
      try {
        const current = JSON.parse(await readFile(path, 'utf8'));
        if (!current?.accentColor || !current.direction || !current.locale
          || !current.strings?.usingComputer || !current.strings?.escToCancel) throw invalid('overlay 配置字段不完整。');
        buildOverlayConfig(current);
      } catch {
        logger?.warn?.('Computer Use overlay 配置无法读取或已损坏，将尝试重写。');
      }
    }
    temporaryPath = join(directory, `config-${randomUUID()}.tmp`);
    await writeFile(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx' });
    await rename(temporaryPath, path);
    return path;
  } finally {
    if (temporaryPath) await unlink(temporaryPath).catch(() => {});
  }
}

export async function writeOverlayConfig(codexHome, overlayOptions, options = {}) {
  if (overlayOptions?.enabled === false) return null;
  let key, write;
  try {
    const directory = absoluteDirectory(codexHome, options.homeDir);
    key = join(directory, 'computer-use', 'config.json').toLowerCase();
    const previous = overlayWrites.get(key)?.catch(() => {});
    write = Promise.resolve(previous).then(() => writeOverlayFile(directory, overlayOptions, options));
    overlayWrites.set(key, write);
    return await write;
  } catch {
    options.logger?.warn?.('无法写入 Computer Use overlay 配置，原生运行时将使用可用的配置或默认文案。');
    return null;
  } finally {
    if (write && overlayWrites.get(key) === write) overlayWrites.delete(key);
  }
}
