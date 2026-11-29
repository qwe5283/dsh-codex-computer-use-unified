import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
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

export function buildOverlayConfig({ locale, accentColor, direction, strings } = {}) {
  let language;
  try {
    if (locale != null && typeof locale !== 'string') throw new TypeError();
    [language] = Intl.getCanonicalLocales(locale ?? 'zh-CN');
  } catch {
    throw invalid('Computer Use overlay 的语言无效。');
  }
  const color = accentColor ?? '#339cff';
  const layout = direction ?? 'ltr';
  if (!language || typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color) || !['ltr', 'rtl'].includes(layout)) {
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

export async function writeOverlayConfig(codexHome, overlayOptions, { allowedRoot, homeDir, logger } = {}) {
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
  } catch {
    logger?.warn?.('无法写入 Computer Use overlay 配置，原生运行时将使用可用的配置或默认文案。');
    return null;
  } finally {
    if (temporaryPath) await unlink(temporaryPath).catch(() => {});
  }
}
