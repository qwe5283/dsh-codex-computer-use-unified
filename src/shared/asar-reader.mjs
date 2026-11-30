import * as fs from 'node:fs/promises';
import { join, parse, resolve, sep } from 'node:path';
import { discoverCodexPackage } from './discovery.mjs';

const HEADER_LIMIT = 32 * 1024 * 1024;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const ASSET_DIRECTORY = ['webview', 'assets'];
const assetPatterns = {
  'computer-sprite': /^computer\.[a-z0-9_-]+\.webp$/i,
  'font-regular': /^OpenAISans-Regular(?:[.-][a-z0-9_-]+)?\.woff2$/i,
  'font-medium': /^OpenAISans-Medium(?:[.-][a-z0-9_-]+)?\.woff2$/i,
  'font-semibold': /^OpenAISans-Semibold(?:[.-][a-z0-9_-]+)?\.woff2$/i,
};
export const LOCAL_CODEX_ASSET_KINDS = Object.freeze(Object.keys(assetPatterns));
const indexCache = new Map();
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isProtected = part => part.toLowerCase() === '.codex';
const isWindowsAlias = part => /[. ]$|[<>:"|?*\u0000-\u001f]|~\d+(?:\.|$)/.test(part)
  || /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(part);

function assertSafePath(path) {
  if (typeof path !== 'string' || !path || path.includes('\0') || path.split(/[\\/]+/).some(isProtected)) {
    throw new Error('Unsafe ASAR path');
  }
  if (process.platform === 'win32') {
    const { root } = parse(path);
    const parts = path.slice(root.length).split(/[\\/]+/).filter(part => part && part !== '.' && part !== '..');
    if (/^[\\/]{2}/.test(path) || (root && !/^[a-z]:[\\/]$/i.test(root)) || parts.some(isWindowsAlias)) {
      throw new Error('Unsafe Windows ASAR path');
    }
  }
}

function memberParts(memberPath) {
  if (typeof memberPath !== 'string' || memberPath.includes('\\')) throw new Error('Unsafe ASAR member path');
  const parts = memberPath.split('/');
  if (parts.some(part => !part || isProtected(part) || isWindowsAlias(part))) throw new Error('Unsafe ASAR member path');
  return parts;
}

function rawFs(call) {
  if (!process.versions.electron) return call();
  // Electron virtualizes .asar paths. Disable its path handling only while dispatching this operation.
  const previous = process.noAsar;
  process.noAsar = true;
  try { return call(); } finally {
    if (previous === undefined) delete process.noAsar;
    else process.noAsar = previous;
  }
}

async function safeFile(path, io) {
  assertSafePath(path);
  const absolute = resolve(path);
  assertSafePath(absolute);
  const { root } = parse(absolute);
  const parts = absolute.slice(root.length).split(sep);
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    if (!(await rawFs(() => io.lstat(current))).isDirectory()) throw new Error('ASAR path must use ordinary directories');
  }
  const stat = await rawFs(() => io.lstat(absolute));
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('ASAR path must be an ordinary file');
  const real = await rawFs(() => io.realpath(absolute));
  assertSafePath(real);
  return { path: real, stat };
}

async function withFile(path, options, read) {
  const io = options.fs ?? fs;
  const safe = await safeFile(path, io);
  const file = await rawFs(() => io.open(safe.path, 'r'));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== safe.stat.ino || stat.dev !== safe.stat.dev) {
      throw new Error('ASAR file changed while opening');
    }
    return await read(file, safe.path, stat);
  } finally {
    await file.close();
  }
}

async function readBytes(file, length, position) {
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await file.read(bytes, offset, length - offset, position + offset);
    if (!bytesRead) throw new Error('Truncated ASAR file');
    offset += bytesRead;
  }
  return bytes;
}

async function parseIndex(file, size) {
  const prefix = await readBytes(file, 16, 0);
  const pickleSize = prefix.readUInt32LE(4);
  const payloadSize = prefix.readUInt32LE(8);
  const jsonLength = prefix.readUInt32LE(12);
  const dataOffset = 8 + pickleSize;
  if (prefix.readUInt32LE(0) !== 4 || pickleSize > HEADER_LIMIT || dataOffset > size || jsonLength === 0
    || payloadSize !== pickleSize - 4 || pickleSize !== 8 + Math.ceil(jsonLength / 4) * 4) {
    throw new Error('Invalid ASAR header');
  }
  const header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBytes(file, jsonLength, 16)));
  if (!isRecord(header?.files)) throw new Error('Invalid ASAR file tree');
  return { files: header.files, dataOffset, size };
}

async function getIndex(file, path, { mtimeMs, size }) {
  const cached = indexCache.get(path);
  if (cached?.mtimeMs === mtimeMs && cached.size === size) return cached.index;
  const entry = { mtimeMs, size, index: parseIndex(file, size) };
  indexCache.set(path, entry);
  try { return await entry.index; } catch (error) {
    if (indexCache.get(path) === entry) indexCache.delete(path);
    throw error;
  }
}

export function readAsarIndex(asarPath, options = {}) {
  return withFile(asarPath, options, getIndex);
}

function findEntry(index, parts) {
  let entry = index;
  for (const part of parts) {
    if (!isRecord(entry?.files) || Object.hasOwn(entry, 'link') || !Object.hasOwn(entry.files, part)) return null;
    entry = entry.files[part];
  }
  return entry;
}

function fileEntry(index, parts, maxBytes) {
  const entry = findEntry(index, parts);
  if (!isRecord(entry) || Object.hasOwn(entry, 'files') || Object.hasOwn(entry, 'link')) return null;
  const { size, unpacked, offset } = entry;
  if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) throw new Error('Invalid ASAR member size');
  if (unpacked === true) return { size, unpacked };
  if (unpacked !== undefined && unpacked !== false) throw new Error('Invalid ASAR unpacked flag');
  const start = typeof offset === 'string' && offset && !/[^\d]/.test(offset) ? Number(offset) : offset;
  if (!Number.isSafeInteger(start) || start < 0 || start > index.size - index.dataOffset - size) {
    throw new Error('Invalid ASAR member offset');
  }
  return { size, position: index.dataOffset + start };
}

function maxMemberBytes(options) {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error('Invalid ASAR read limit');
  return maxBytes;
}

export async function readAsarFile(asarPath, memberPath, options = {}) {
  const parts = memberParts(memberPath);
  const maxBytes = maxMemberBytes(options);
  return withFile(asarPath, options, async (file, path, stat) => {
    const entry = fileEntry(await getIndex(file, path, stat), parts, maxBytes);
    if (!entry) return null;
    if (!entry.unpacked) return readBytes(file, entry.size, entry.position);
    return withFile(join(`${path}.unpacked`, ...parts), options, (unpacked, _path, unpackedStat) => {
      if (unpackedStat.size !== entry.size) throw new Error('Invalid unpacked ASAR member size');
      return readBytes(unpacked, entry.size, 0);
    });
  });
}

export async function locateLocalCodexAssets(options = {}) {
  const codex = await discoverCodexPackage(options);
  if (!codex) return null;
  const asarPath = join(codex.resourcesDir, 'app.asar');
  try {
    const index = await readAsarIndex(asarPath, options);
    const names = Object.keys(findEntry(index, ASSET_DIRECTORY)?.files ?? {});
    const maxBytes = maxMemberBytes(options);
    const members = {};
    for (const kind of LOCAL_CODEX_ASSET_KINDS) {
      for (const name of names.filter(name => assetPatterns[kind].test(name))) {
        const member = [...ASSET_DIRECTORY, name].join('/');
        try {
          const parts = memberParts(member);
          const entry = fileEntry(index, parts, maxBytes);
          if (!entry) continue;
          if (entry.unpacked) {
            const { stat } = await safeFile(join(`${asarPath}.unpacked`, ...parts), options.fs ?? fs);
            if (stat.size !== entry.size) continue;
          }
          members[kind] = member;
          break;
        } catch { /* try another matching member */ }
      }
    }
    return { asarPath, members };
  } catch { return null; }
}
