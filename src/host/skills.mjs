import { readFile } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const UNIFIED_SKILL_NAMES = Object.freeze({
  computer: 'codex-computer-use',
  browser: 'codex-browser-use',
});
export const BUNDLED_SKILL_RANK = 30;

const SIDES = Object.freeze(['computer', 'browser']);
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

/** Parse the small, scalar-only YAML frontmatter used by bundled skills. */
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

/**
 * Register the two packaged skills without requiring the skills service in minimal profiles.
 * options.assetRoot and options.readFile are injectable for isolated host tests.
 */
export function registerUnifiedSkills(ctx, runtime, options = {}) {
  const assetRoot = options.assetRoot ?? fileURLToPath(new URL('../../skills/', import.meta.url));
  if (!isAbsolute(assetRoot)) throw new TypeError('dsh-cxu-skills: assetRoot must be an absolute directory');
  const readSkillFile = options.readFile ?? readFile;
  const reportedFailures = new Map();
  let registration;
  let fiber;
  let disposed = false;

  const availableSides = () => SIDES.filter(side => runtime?.conflicts?.[side]?.blocked !== true);

  function register(registryCtx) {
    if (typeof registryCtx?.skills?.registerProvider !== 'function') return;
    registration = registryCtx.skills.registerProvider(control => ({
      name: 'cxu',
      async list(listOptions = {}) {
        const reads = await Promise.all(availableSides().map(async side => {
          const skillName = UNIFIED_SKILL_NAMES[side];
          return { side, skillName, read: await readSkill(skillName, listOptions.signal) };
        }));
        const candidates = [];
        for (const { skillName, read } of reads) {
          if (read.kind === 'failed') continue;
          const directory = join(assetRoot, skillName);
          candidates.push({
            name: skillName,
            description: read.description,
            invocation: { modelInvocable: true, userInvocable: true },
            provider: 'cxu',
            source: 'bundled',
            rank: options.rank ?? BUNDLED_SKILL_RANK,
            resourceBase: { kind: 'directory', path: directory.split(sep).join('/') },
            locator: join(directory, 'SKILL.md'),
          });
        }
        return {
          candidates,
          complete: reads.every(({ read }) => read.kind === 'loaded' || read.persistent),
        };
      },
      async get(candidate, getOptions = {}) {
        const side = SIDES.find(key => UNIFIED_SKILL_NAMES[key] === candidate?.name);
        if (!side || !availableSides().includes(side)) return undefined;
        const read = await readSkill(UNIFIED_SKILL_NAMES[side], getOptions.signal);
        if (read.kind === 'failed') {
          if (!read.persistent) throw read.error;
          control.invalidate();
          return undefined;
        }
        const { rank: _rank, locator: _locator, ...summary } = candidate;
        return { ...summary, content: read.content };
      },
    }));
    if (disposed) removeDisposer(registration)?.();
  }

  async function readSkill(skillName, signal) {
    const path = join(assetRoot, skillName, 'SKILL.md');
    let raw;
    try {
      raw = await readSkillFile(path, { encoding: 'utf8', signal });
    } catch (error) {
      if (signal?.aborted === true) throw error;
      return failed(skillName, error, persistentReadFailure(error));
    }
    try {
      const skill = parseSkillMarkdown(raw, path);
      if (skill.name !== skillName) fail(path, `name must be "${skillName}"`);
      reportedFailures.delete(skillName);
      return { kind: 'loaded', ...skill };
    } catch (error) {
      return failed(skillName, error, true);
    }
  }

  function failed(skillName, error, persistent) {
    const message = String(error);
    if (reportedFailures.get(skillName) !== message) {
      reportedFailures.set(skillName, message);
      ctx?.logger?.warn?.(`dsh-cxu-skills: skill "${skillName}" is unavailable: ${message}`);
    }
    return { kind: 'failed', error, persistent };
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
    dispose() {
      if (disposed) return;
      disposed = true;
      removeDisposer(registration)?.();
      removeDisposer(fiber)?.();
    },
  };
}

/** Admit a tool set after its skill loads, with an always-on fallback for minimal hosts. */
export function createSkillActivationGate(ctx, { skillName, toolNames, mode = 'skill' } = {}) {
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

  const skillsAvailable = () => {
    try { return Boolean(ctx?.get?.('skills')) && Boolean(ctx?.tools?.get?.('skill')); }
    catch { return false; }
  };
  const isActivated = agent => validAgent(agent) && (marked.has(agent) || declared(agent));
  return {
    when({ agent } = {}) {
      if (mode === 'always' || !skillsAvailable()) return true;
      return isActivated(agent);
    },
    activate,
    isActivated,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const dispose of disposers) dispose?.();
      marked = new WeakSet();
    },
  };
}
