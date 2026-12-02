import { readFile } from 'node:fs/promises';
import { isAbsolute, sep } from 'node:path';
import { discoverCodexPackage } from '../shared/discovery.mjs';
import {
  NATIVE_SKILL_SPECS, adaptSkillDescription, buildHostAdapterPreamble, syncNativeSkillsMirror,
} from './native-skills.mjs';

const SIDES = Object.freeze(['computer', 'browser']);
const MAX_DESCRIPTION_LENGTH = 500;

export const UNIFIED_SKILL_NAMES = Object.freeze(Object.fromEntries(
  SIDES.map(side => [side, NATIVE_SKILL_SPECS[side].registeredName]),
));
export const BUNDLED_SKILL_RANK = 30;

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;

function fail(path, message) {
  throw new Error(`dsh-cxu-skills: ${path} ${message}`);
}

function scalar(raw, key, path) {
  const text = raw.trim();
  if (!text) fail(path, `has no ${key}`);
  if (text.startsWith('"')) {
    let value;
    try { value = JSON.parse(text); }
    catch { fail(path, `has invalid quoted ${key}`); }
    if (typeof value !== 'string' || !value.trim()) fail(path, `has invalid ${key}`);
    return value.trim();
  }
  if (text.startsWith("'")) {
    if (text.length < 2 || !text.endsWith("'")) fail(path, `has invalid quoted ${key}`);
    const value = text.slice(1, -1).replace(/''/gu, "'").trim();
    if (!value) fail(path, `has no ${key}`);
    return value;
  }
  if (/^[\[\]{|>&*!]/u.test(text)) fail(path, `has unsupported YAML value for ${key}`);
  return text.replace(/\s+#.*$/u, '').trim();
}

/** Parse the small, scalar-only YAML frontmatter used by native skills. */
export function parseSkillMarkdown(raw, path = 'SKILL.md') {
  if (typeof raw !== 'string') fail(path, 'must be UTF-8 text');
  const match = FRONTMATTER.exec(raw);
  if (match?.[1] === undefined) fail(path, 'has no valid YAML frontmatter');
  const values = new Map();
  for (const line of match[1].split(/\r?\n/u)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const field = /^([A-Za-z_][A-Za-z0-9_-]*):[ \t]*(.*)$/u.exec(line);
    if (!field) fail(path, 'has invalid YAML frontmatter');
    const [, key, value] = field;
    if (values.has(key)) fail(path, `has duplicate ${key}`);
    values.set(key, scalar(value, key, path));
  }
  const name = values.get('name');
  const description = values.get('description');
  if (!name) fail(path, 'has no name');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)) fail(path, 'has an invalid name');
  if (!description) fail(path, 'has no description');
  const content = raw.slice(match[0].length).trim();
  if (!content) fail(path, 'has no content');
  return { name, description, content };
}

function persistentReadFailure(error) {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function removeDisposer(disposer) {
  if (typeof disposer === 'function') return disposer;
  if (typeof disposer?.dispose === 'function') return () => disposer.dispose();
  return undefined;
}

function posixPath(value) {
  return String(value ?? '').split(sep).join('/');
}

export function describeSkill(side, description) {
  const text = adaptSkillDescription(side, description);
  if (text.length <= MAX_DESCRIPTION_LENGTH) return text;
  return text.slice(0, MAX_DESCRIPTION_LENGTH).trimEnd();
}

/**
 * Register the two Codex-native skills mirrored from the locally installed Codex Desktop.
 *
 * The mirror lives outside the sandbox in the plugin private data directory, so discovery and
 * syncing are resolved lazily inside `list`/`get`; registration itself never touches Codex and
 * never throws when Codex is absent. There is deliberately no bundled fallback (D23).
 */
export function registerUnifiedSkills(ctx, runtime, options = {}) {
  const pluginDataDir = options.pluginDataDir ?? runtime?.pluginDataDir;
  if (typeof pluginDataDir !== 'string' || !isAbsolute(pluginDataDir)) {
    throw new TypeError('dsh-cxu-skills: pluginDataDir must be an absolute directory');
  }
  const discoverPackage = options.discoverPackage ?? discoverCodexPackage;
  const syncMirror = options.syncMirror ?? syncNativeSkillsMirror;
  const readSkillFile = options.readFile ?? readFile;
  const logger = options.logger ?? ctx?.logger;
  const reported = new Set();
  let mirrorState;
  let mirrorPromise = null;
  let registration;
  let fiber;
  let skillsMounted = false;
  let disposed = false;

  const availableSides = () => SIDES.filter(side => runtime?.conflicts?.[side]?.blocked !== true);

  function warnOnce(key, message) {
    if (reported.has(key)) return;
    reported.add(key);
    try { logger?.warn?.(`dsh-cxu-skills: ${message}`); } catch {}
  }

  async function resolveMirror() {
    if (mirrorState) return mirrorState;
    if (mirrorPromise) return mirrorPromise;
    mirrorPromise = (async () => {
      try {
        const codexPackage = await discoverPackage();
        if (!codexPackage) {
          const message = '未检测到本机已安装的 Codex Desktop（OpenAI.Codex）；不再提供任何内置降级 Skill。';
          warnOnce('discovery:missing', message);
          mirrorState = { entries: {}, errors: {}, persistent: true, error: null };
          return mirrorState;
        }
        const result = await syncMirror({ codexPackage, pluginDataDir, logger });
        const entries = result?.entries ?? {};
        const errors = result?.errors ?? {};
        mirrorState = { entries, errors, persistent: true, error: null };
        for (const side of SIDES) {
          if (errors[side]) warnOnce(`mirror:${side}`, `原生 ${side} 侧 Skill 不可用：${errors[side]}`);
        }
        if (Object.keys(entries).length === 0 && !SIDES.some(side => errors[side])) {
          warnOnce('mirror:empty', '原生 Skill 镜像为空，未注册任何 Skill。');
        }
        return mirrorState;
      } catch (error) {
        // Keep the transient failure uncached so a later list()/get() retries.
        mirrorState = undefined;
        const message = error?.message ?? String(error);
        warnOnce(`mirror:error:${message}`, `原生 Skill 镜像失败，稍后重试：${message}`);
        return { entries: {}, errors: {}, persistent: false, error };
      } finally {
        mirrorPromise = null;
      }
    })();
    return mirrorPromise;
  }

  function failed(side, error, persistent) {
    const message = error?.message ?? String(error);
    warnOnce(`read:${side}:${message}`, `原生 Skill "${UNIFIED_SKILL_NAMES[side]}" 读取失败：${message}`);
    return { kind: 'failed', error, persistent };
  }

  async function readSide(side, entry, signal) {
    const spec = NATIVE_SKILL_SPECS[side];
    let raw;
    try {
      raw = await readSkillFile(entry.skillPath, { encoding: 'utf8', signal });
    } catch (error) {
      if (signal?.aborted === true) throw error;
      return failed(side, error, persistentReadFailure(error));
    }
    try {
      const parsed = parseSkillMarkdown(raw, entry.skillPath);
      if (parsed.name !== spec.nativeName) fail(entry.skillPath, `name must be "${spec.nativeName}"`);
      return { kind: 'loaded', ...parsed };
    } catch (error) {
      return failed(side, error, true);
    }
  }

  function candidateFor(side, entry, read) {
    const spec = NATIVE_SKILL_SPECS[side];
    return {
      name: spec.registeredName,
      description: describeSkill(side, read.description),
      invocation: { modelInvocable: true, userInvocable: true },
      provider: 'cxu',
      source: 'codex-native',
      rank: options.rank ?? BUNDLED_SKILL_RANK,
      resourceBase: { kind: 'directory', path: posixPath(entry.resourceBaseDir) },
      locator: entry.skillPath,
    };
  }

  function register(registryCtx) {
    if (typeof registryCtx?.skills?.registerProvider !== 'function') return;
    if (disposed) return;
    skillsMounted = true;
    registryCtx.effect?.(() => () => { skillsMounted = false; });
    registration = registryCtx.skills.registerProvider(control => ({
      name: 'cxu',
      async list(listOptions = {}) {
        if (disposed) return { candidates: [], complete: true };
        const sides = availableSides();
        const mirror = await resolveMirror();
        let complete = mirror.persistent === true;
        const candidates = [];
        for (const side of sides) {
          const entry = mirror.entries?.[side];
          if (!entry) {
            if (!mirror.errors?.[side] && mirror.persistent !== true) complete = false;
            continue;
          }
          const read = await readSide(side, entry, listOptions.signal);
          if (read.kind === 'failed') {
            // A persistent failure may mean the mirror file vanished at runtime; drop the cached
            // mirror so the next list() re-runs discovery/sync and can self-heal.
            if (read.persistent) mirrorState = undefined;
            else complete = false;
            continue;
          }
          candidates.push(candidateFor(side, entry, read));
        }
        return { candidates, complete };
      },
      async get(candidate, getOptions = {}) {
        if (disposed) return undefined;
        const side = SIDES.find(key => NATIVE_SKILL_SPECS[key].registeredName === candidate?.name);
        if (!side || !availableSides().includes(side)) return undefined;
        const mirror = await resolveMirror();
        const entry = mirror.entries?.[side];
        if (!entry) {
          if (mirror.persistent || mirror.errors?.[side]) {
            warnOnce(`get:${side}`, `原生 Skill "${UNIFIED_SKILL_NAMES[side]}" 不可用：${mirror.errors?.[side] ?? '未检测到 Codex Desktop'}`);
            control.invalidate();
            return undefined;
          }
          throw mirror.error ?? new Error('dsh-cxu-skills: 原生 Skill 镜像暂不可用。');
        }
        const read = await readSide(side, entry, getOptions.signal);
        if (read.kind === 'failed') {
          if (!read.persistent) throw read.error;
          // Forget the cached mirror so a later list() re-syncs the deleted/mutated file.
          mirrorState = undefined;
          control.invalidate();
          return undefined;
        }
        const { rank: _rank, locator: _locator, ...summary } = candidate;
        return {
          ...summary,
          content: `${buildHostAdapterPreamble(side, entry)}\n\n---\n\n${read.content}`,
        };
      },
    }));
    if (disposed) {
      skillsMounted = false;
      removeDisposer(registration)?.();
    }
  }

  if (typeof ctx?.plugin === 'function') {
    fiber = ctx.plugin({ name: 'dsh-cxu-skills', inject: ['skills'], apply: register });
  } else if (typeof ctx?.inject === 'function') {
    fiber = ctx.inject(['skills'], register);
  } else {
    register(ctx);
  }

  return {
    skillNames: UNIFIED_SKILL_NAMES,
    isSkillsMounted: () => skillsMounted && !disposed,
    dispose() {
      if (disposed) return;
      disposed = true;
      skillsMounted = false;
      removeDisposer(registration)?.();
      removeDisposer(fiber)?.();
    },
  };
}

/** Admit a tool set after its skill loads, with an always-on fallback for minimal hosts. */
export function createSkillActivationGate(ctx, { skillName, toolNames, mode = 'skill', hasSkillsService } = {}) {
  if (typeof skillName !== 'string' || !skillName) throw new TypeError('dsh-cxu-skills: skillName is required');
  if (!Array.isArray(toolNames) || toolNames.some(name => typeof name !== 'string' || !name)) {
    throw new TypeError('dsh-cxu-skills: toolNames must be an array of names');
  }
  if (!['always', 'skill'].includes(mode)) throw new TypeError(`dsh-cxu-skills: invalid activation mode "${mode}"`);

  let marked = new WeakSet();
  const names = new Set(toolNames);
  const disposers = [];
  let disposed = false;
  const validAgent = agent => (typeof agent === 'object' && agent !== null) || typeof agent === 'function';
  const declared = agent => {
    const tools = agent?.session?.requestHeader?.()?.tools;
    return Array.isArray(tools) && tools.some(tool => names.has(tool?.name));
  };
  const activate = agent => {
    if (!disposed && validAgent(agent)) marked.add(agent);
  };
  const on = (event, listener) => {
    if (mode !== 'skill' || typeof ctx?.on !== 'function') return;
    disposers.push(removeDisposer(ctx.on(event, listener)));
  };

  on('tools/result', (exec, result) => {
    if (disposed || result?.isError || exec?.name !== 'skill' || exec?.arguments?.name !== skillName) return;
    activate(exec.agent);
  });
  on('session/event', (session, event) => {
    if (disposed || event?.type !== 'user/message'
      || event.data?.source?.kind !== 'skill-invocation'
      || event.data?.source?.name !== skillName) return;
    const agent = ctx?.agents?.get?.(session?.id);
    if (agent?.session === session) activate(agent);
  });
  on('agent/disposed', ({ agent } = {}) => {
    if (validAgent(agent)) marked.delete(agent);
  });

  const safeGet = (target, key) => {
    if (typeof target?.get !== 'function') return undefined;
    try {
      const value = target.get(key, false);
      if (value) return value;
    } catch {}
    try { return target.get(key); } catch { return undefined; }
  };
  const skillsAvailable = agent => {
    let hasSkills = false;
    try { hasSkills = Boolean(hasSkillsService?.()); } catch {}
    if (!hasSkills) hasSkills = Boolean(safeGet(ctx, 'skills') || safeGet(agent?.ctx, 'skills'));
    if (!hasSkills) return false;
    let hasSkillTool = false;
    if (agent !== undefined) {
      try { hasSkillTool = Boolean(ctx?.tools?.get?.('skill', agent)); } catch {}
    }
    if (!hasSkillTool) {
      try { hasSkillTool = Boolean(ctx?.tools?.get?.('skill')); } catch {}
    }
    return hasSkillTool;
  };
  const isActivated = agent => validAgent(agent) && (marked.has(agent) || declared(agent));
  return {
    when({ agent } = {}) {
      if (mode === 'always' || !skillsAvailable(agent)) return true;
      return isActivated(agent);
    },
    isActivated,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const dispose of disposers) dispose?.();
      marked = new WeakSet();
    },
  };
}
