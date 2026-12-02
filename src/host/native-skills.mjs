import * as fsPromises from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';

/**
 * Read-only mirror of the locally installed Codex Desktop native skills (D23).
 *
 * Only `plugins/computer-use` and `plugins/chrome` are ever mirrored; `plugins/browser`
 * (the in-app browser, IAB) is deliberately excluded. The Codex installation directory and
 * `~/.codex` stay untouched: everything is copied into the plugin private data directory and
 * the original files are only ever opened for reading.
 */

const MIRROR_DIR_NAME = 'native-skills';
const MANIFEST_NAME = '.mirror-manifest.json';
const MANIFEST_VERSION = 1;
const STUB_VERSION = 1;
const MAX_VERSION_LENGTH = 96;
const SAFE_VERSION = /^[A-Za-z0-9._-]+$/u;
const BACKSLASH = /\\/u;

export const NATIVE_SKILL_SPECS = Object.freeze({
  computer: Object.freeze({
    registeredName: 'codex-computer-use',
    nativeName: 'computer-use',
    pluginDir: 'computer-use',
    skillRelPath: 'skills/computer-use/SKILL.md',
    resourceRelDir: 'skills/computer-use',
    mirrorFiles: Object.freeze([
      'skills/computer-use/SKILL.md',
      'docs/guidance.md',
      'docs/api.md',
      'docs/confirmations.md',
    ]),
  }),
  browser: Object.freeze({
    registeredName: 'codex-browser-use',
    nativeName: 'control-chrome',
    pluginDir: 'chrome',
    skillRelPath: 'skills/control-chrome/SKILL.md',
    resourceRelDir: 'skills/control-chrome',
    mirrorFiles: Object.freeze(['skills/control-chrome/SKILL.md']),
    stubFiles: Object.freeze([Object.freeze({
      relPath: 'scripts/browser-client.mjs',
      content: '// Virtual browser-client entry intercepted inside codex_browser_js.\nexport {};\n',
    })]),
  }),
});

const SIDES = Object.freeze(Object.keys(NATIVE_SKILL_SPECS));
const stubVersionOf = relPath => `${STUB_VERSION}:${relPath}`;

function toPosix(value) {
  return String(value ?? '').replace(/\\/gu, '/');
}

function fail(message) {
  throw new Error(`dsh-cxu-native-skills: ${message}`);
}

function isInside(root, candidate) {
  return candidate === root || candidate.startsWith(`${root}${sep}`);
}

/** Windows paths are case-insensitive, so every guard comparison must be too. */
function pathComparator(platform) {
  return value => (platform === 'win32' ? value.toLowerCase() : value);
}

function assertSafeRelativePath(relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.startsWith('/') || BACKSLASH.test(relPath)
    || relPath.split('/').some(part => !part || part === '.' || part === '..')) {
    fail(`镜像清单包含非法相对路径：${String(relPath)}。`);
  }
  return relPath.split('/');
}

function sanitizeVersion(rawVersion) {
  const text = typeof rawVersion === 'string' || typeof rawVersion === 'number' ? String(rawVersion).trim() : '';
  if (!text) return null;
  const sanitized = text.replace(/[^A-Za-z0-9._-]/gu, '_').slice(0, MAX_VERSION_LENGTH);
  if (!sanitized || sanitized === '.' || sanitized === '..' || !SAFE_VERSION.test(sanitized)) return null;
  return sanitized;
}

function assertSafePluginDataDir(pluginDataDir, { codexPackage, homeDir, platform = process.platform } = {}) {
  if (typeof pluginDataDir !== 'string' || !pluginDataDir.trim() || !isAbsolute(pluginDataDir)) {
    fail('pluginDataDir 必须是绝对路径目录。');
  }
  const normalize = pathComparator(platform);
  const dataDir = resolve(pluginDataDir);
  const normalizedDataDir = normalize(dataDir);
  const forbidden = [
    join(homeDir ?? homedir(), '.codex'),
    codexPackage?.installLocation,
  ].filter(value => typeof value === 'string' && isAbsolute(value)).map(value => resolve(value));
  for (const root of forbidden) {
    if (isInside(normalize(root), normalizedDataDir)) fail(`pluginDataDir 不得指向 Codex 目录：${root}。`);
  }
  if (normalizedDataDir.split(sep).includes('.codex')) fail('pluginDataDir 不得位于 .codex 目录内。');
  return dataDir;
}

async function writeAtomic(io, target, data) {
  await io.mkdir(dirname(target), { recursive: true });
  const temp = `${target}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2)}`;
  await io.writeFile(temp, data);
  try {
    await io.rename(temp, target);
  } catch (error) {
    if (!['EPERM', 'EACCES', 'EEXIST', 'ENOTEMPTY', 'EBUSY'].includes(error?.code)) {
      await io.rm(temp, { force: true }).catch(() => {});
      throw error;
    }
    // Windows may refuse to replace a destination that another handle holds open.
    await io.rm(target, { force: true });
    await io.rename(temp, target);
  }
}

async function readManifest(io, mirrorRoot) {
  try {
    const raw = await io.readFile(join(mirrorRoot, MANIFEST_NAME), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function sourceRecordsOf(sources) {
  return sources.map(({ relPath, size, mtimeMs }) => ({ path: relPath, size, mtimeMs }));
}

function recordsMatch(left, right) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

async function fileExists(io, path) {
  try {
    return (await io.stat(path)).isFile() === true;
  } catch {
    return false;
  }
}

async function sideCacheHit(io, { mirrorRoot, spec, side, sources, stubs, manifest, bundledDir, safeVersion }) {
  if (!manifest || manifest.version !== MANIFEST_VERSION) return false;
  if (manifest.codexVersion !== safeVersion || manifest.sourceDir !== bundledDir) return false;
  const record = manifest.sides?.[side];
  if (!record || record.pluginDir !== spec.pluginDir) return false;
  if (!recordsMatch(record.files, sourceRecordsOf(sources))) return false;
  const expectedStubs = stubs.map(stub => ({ path: stub.relPath, version: stubVersionOf(stub.relPath) }));
  if (!recordsMatch(record.stubs, expectedStubs)) return false;
  const targets = [
    ...sources.map(source => join(mirrorRoot, spec.pluginDir, ...assertSafeRelativePath(source.relPath))),
    ...stubs.map(stub => join(mirrorRoot, spec.pluginDir, ...assertSafeRelativePath(stub.relPath))),
  ];
  for (const target of targets) if (!await fileExists(io, target)) return false;
  return true;
}

async function removeStaleVersions(io, mirrorRootParent, safeVersion, logger) {
  let entries;
  try {
    entries = await io.readdir(mirrorRootParent, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === safeVersion) continue;
    try {
      await io.rm(join(mirrorRootParent, entry.name), { recursive: true, force: true });
    } catch (error) {
      logger?.warn?.(`dsh-cxu-native-skills: 无法清理旧版本镜像 ${entry.name}：${error?.message ?? error}`);
    }
  }
}

/**
 * Mirror the whitelisted native skill files into `<pluginDataDir>/native-skills/<version>/`.
 * Returns `{ version, mirrorRoot, entries, errors }`; a side with any missing required source
 * file is reported in `errors` and skipped (there is deliberately no bundled fallback).
 */
export async function syncNativeSkillsMirror({ codexPackage, pluginDataDir, fs, logger, homeDir, platform } = {}) {
  const io = fs ?? fsPromises;
  const dataDir = assertSafePluginDataDir(pluginDataDir, { codexPackage, homeDir, platform });
  const emptyErrors = () => Object.fromEntries(SIDES.map(side => [side, null]));
  const emptyResult = (errors, version = null) => ({
    version, mirrorRoot: null, entries: {}, errors: Object.fromEntries(SIDES.map(side => [side, errors[side]])),
  });

  if (!codexPackage || typeof codexPackage !== 'object') {
    const message = '未检测到本机已安装的 Codex Desktop（OpenAI.Codex），无法镜像原生 Skill。';
    return emptyResult(Object.fromEntries(SIDES.map(side => [side, message])));
  }
  const safeVersion = sanitizeVersion(codexPackage.version ?? codexPackage.packageVersion);
  if (!safeVersion) {
    const message = 'Codex 版本号缺失或无法安全用作镜像目录名。';
    return emptyResult(Object.fromEntries(SIDES.map(side => [side, message])));
  }
  const bundledDir = codexPackage.openaiBundledPluginsDir;
  if (typeof bundledDir !== 'string' || !isAbsolute(bundledDir)) {
    const message = 'Codex 发现结果缺少 openaiBundledPluginsDir（原生插件目录）。';
    return emptyResult(Object.fromEntries(SIDES.map(side => [side, message])), safeVersion);
  }

  const mirrorRootParent = join(dataDir, MIRROR_DIR_NAME);
  const mirrorRoot = join(mirrorRootParent, safeVersion);
  const manifest = await readManifest(io, mirrorRoot);
  const errors = emptyErrors();
  const entries = {};
  const sides = {};
  let mirrored = false;

  for (const side of SIDES) {
    const spec = NATIVE_SKILL_SPECS[side];
    const sourceDir = join(bundledDir, spec.pluginDir);
    const sources = [];
    let missing = null;
    for (const relPath of spec.mirrorFiles) {
      let segments;
      try {
        segments = assertSafeRelativePath(relPath);
      } catch (error) {
        missing = error.message;
        break;
      }
      const sourcePath = join(sourceDir, ...segments);
      const stats = await io.stat(sourcePath).catch(() => null);
      if (!stats?.isFile()) {
        missing = `原生 Skill 文件缺失：${sourcePath}`;
        break;
      }
      sources.push({ relPath, sourcePath, size: stats.size, mtimeMs: stats.mtimeMs });
    }
    if (missing) {
      errors[side] = missing;
      continue;
    }
    const stubs = Array.isArray(spec.stubFiles) ? spec.stubFiles : [];
    for (const stub of stubs) assertSafeRelativePath(stub.relPath);
    const pluginRoot = join(mirrorRoot, spec.pluginDir);
    const cacheHit = await sideCacheHit(io, {
      mirrorRoot, spec, side, sources, stubs, manifest, bundledDir, safeVersion,
    });
    if (!cacheHit) {
      for (const source of sources) {
        const target = join(pluginRoot, ...assertSafeRelativePath(source.relPath));
        await writeAtomic(io, target, await io.readFile(source.sourcePath));
      }
      for (const stub of stubs) {
        await writeAtomic(io, join(pluginRoot, ...assertSafeRelativePath(stub.relPath)), stub.content);
      }
      mirrored = true;
    }
    entries[side] = {
      side,
      registeredName: spec.registeredName,
      nativeName: spec.nativeName,
      skillPath: join(pluginRoot, ...assertSafeRelativePath(spec.skillRelPath)),
      resourceBaseDir: join(pluginRoot, ...assertSafeRelativePath(spec.resourceRelDir)),
      pluginRoot,
      stubPaths: stubs.map(stub => join(pluginRoot, ...assertSafeRelativePath(stub.relPath))),
    };
    sides[side] = {
      pluginDir: spec.pluginDir,
      files: sourceRecordsOf(sources),
      stubs: stubs.map(stub => ({ path: stub.relPath, version: stubVersionOf(stub.relPath) })),
    };
  }

  if (Object.keys(sides).length > 0) {
    if (mirrored || !manifest) {
      await writeAtomic(io, join(mirrorRoot, MANIFEST_NAME), `${JSON.stringify({
        version: MANIFEST_VERSION,
        codexVersion: safeVersion,
        sourceDir: bundledDir,
        sides,
      }, null, 2)}\n`);
    }
    await removeStaleVersions(io, mirrorRootParent, safeVersion, logger);
  }
  return { version: safeVersion, mirrorRoot, entries, errors };
}

const ADAPTER_HEADER = '> **DSH 宿主适配头**（本插件运行时，覆盖下文原生文档中的 Codex 专属约定）';
const COMPUTER_PREAMBLE = Object.freeze([
  ADAPTER_HEADER,
  '>',
  '> - 下文原生文档里的 `node_repl` 对应本插件工具 **`codex_computer_js`**：每次调用必须传简短非空的 `title`，说明当前动作与目标应用。',
  '> - 只读环境诊断用 `codex_computer_status`；显式停止本会话电脑运行时用 `codex_computer_stop`（常规步骤勿调用）。',
  '> - 原生确认文档要求动作当刻确认的高风险操作，可传 `confirm: true` 与 `reason` 触发 DSH 确认卡片。',
  '> - `await import("@oai/sky")` 由 `codex_computer_js` 沙箱直接提供受控 `sky`，勿搜索或启动外部 helper。',
].join('\n'));

function browserPreamble(pluginRoot) {
  return [
    ADAPTER_HEADER,
    '>',
    '> - 下文原生文档里的 `mcp__node_repl__js` 对应本插件工具 **`codex_browser_js`**：传简短非空的 `title`，重置上下文用 `reset_repl: true` 代替 `js_reset`，无需执行 tool discovery 搜索 `node_repl js`。',
    '> - 忽略 Codex 专属的 `// @exec: {"max_output_tokens": ...}` pragma；本插件当前仅提供外部 Chrome/Edge 扩展（无 `dot` 与 `iab`）。',
    `> - \`<plugin root>\` 为当前镜像插件根路径：\`${pluginRoot || '(未知)'}\`；\`import("<plugin root>/scripts/browser-client.mjs")\` 由 \`codex_browser_js\` 沙箱直接拦截并返回受控 \`setupBrowserRuntime\`（会话 \`agent\` 亦已预初始化，也可先用 \`codex_browser_setup\` 预检）。`,
    '> - 扩展未安装或通信异常时优先用 `codex_browser_status` 诊断，勿引导用户前往 Codex Desktop 的 `Settings → Computer use`；高风险确认可传 `confirm: true` 与 `reason`。',
  ].join('\n');
}

/** Compact, deterministic DSH host adapter header prepended to the native `SKILL.md` body. */
export function buildHostAdapterPreamble(side, entry) {
  if (side === 'computer') return COMPUTER_PREAMBLE;
  if (side === 'browser') return browserPreamble(toPosix(entry?.pluginRoot));
  fail(`未知的 Skill 侧：${String(side)}。`);
}

const COMPUTER_BRAND_PATTERN = /\bfrom ChatGPT\b/gu;

/** Adapt a native skill catalog description for DSH without appending extra suffixes (D25). */
export function adaptSkillDescription(side, description) {
  const text = String(description ?? '');
  if (side === 'computer') return text.replace(COMPUTER_BRAND_PATTERN, 'from DeepSeek Harness');
  if (side === 'browser') return text;
  fail(`未知的 Skill 侧：${String(side)}。`);
}

