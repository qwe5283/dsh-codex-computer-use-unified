import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import {
  BUNDLED_SKILL_RANK, UNIFIED_SKILL_NAMES, createSkillActivationGate,
  parseSkillMarkdown, registerUnifiedSkills,
} from '../src/host/skills.mjs';

const markdown = (name, description = `Exercise ${name}`) => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nOriginal fixture content.\n`;

async function assetFixture(t) {
  const assetRoot = await mkdtemp(join(tmpdir(), 'cxu-skills-'));
  t.after(() => rm(assetRoot, { recursive: true, force: true }));
  for (const name of Object.values(UNIFIED_SKILL_NAMES)) {
    const directory = join(assetRoot, name);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'SKILL.md'), markdown(name));
  }
  return assetRoot;
}

async function providerFixture(t, { direct = false, useInject = false, runtime = { conflicts: {} } } = {}) {
  const assetRoot = await assetFixture(t);
  const warnings = [];
  let factory;
  let invalidations = 0;
  let registrationsDisposed = 0;
  let fibersDisposed = 0;
  let pluginOptions;
  let injectDependencies;
  const skills = {
    registerProvider(callback) {
      factory = callback;
      return () => { registrationsDisposed += 1; };
    },
  };
  const fiber = { dispose: () => { fibersDisposed += 1; } };
  const registration = direct ? { skills } : useInject ? {
    inject(dependencies, apply) {
      injectDependencies = dependencies;
      apply({ skills });
      return fiber;
    },
  } : {
    plugin(options) {
      pluginOptions = options;
      options.apply({ skills });
      return fiber;
    },
  };
  const ctx = { logger: { warn: message => warnings.push(message) }, ...registration };
  const handle = registerUnifiedSkills(ctx, runtime, { assetRoot });
  const control = { invalidate: () => { invalidations += 1; } };
  const provider = factory(control);
  return {
    assetRoot, ctx, handle, provider, pluginOptions, injectDependencies, warnings,
    get invalidations() { return invalidations; },
    get registrationsDisposed() { return registrationsDisposed; },
    get fibersDisposed() { return fibersDisposed; },
  };
}

test('parseSkillMarkdown parses scalar metadata and trims content, including CRLF and quotes', () => {
  const parsed = parseSkillMarkdown('---\r\nname: "codex-computer-use"\r\ndescription: \'Operate \'\'Windows\'\' apps\'\r\n---\r\n\r\n# Guide\r\n', 'fixture.md');
  assert.deepEqual(parsed, {
    name: 'codex-computer-use', description: "Operate 'Windows' apps", content: '# Guide',
  });
  assert.equal(parseSkillMarkdown(markdown('codex-browser-use', '"Browser automation"')).description, 'Browser automation');
});

test('parseSkillMarkdown rejects missing fields, malformed frontmatter and empty content', () => {
  const invalid = [
    '# No metadata',
    '---\nname: codex-computer-use\n---\nBody',
    '---\nname: codex-computer-use\ndescription: [broken\n---\nBody',
    '---\nname: Bad_Name\ndescription: Desktop\n---\nBody',
    '---\nname: codex-computer-use\nname: codex-browser-use\ndescription: Desktop\n---\nBody',
    '---\nname: codex-computer-use\ndescription: "unterminated\n---\nBody',
    '---\nnot a mapping\n---\nBody',
    '---\nname: codex-computer-use\ndescription: Desktop\n---\n \n',
  ];
  for (const raw of invalid) assert.throws(() => parseSkillMarkdown(raw, 'bad.md'), /dsh-cxu-skills: bad\.md/);
});

test('registerUnifiedSkills uses an injected child provider and returns bundled summaries and content', async t => {
  const fixture = await providerFixture(t);
  assert.equal(fixture.pluginOptions.name, 'dsh-cxu-skills');
  assert.deepEqual(fixture.pluginOptions.inject, ['skills']);
  assert.equal(typeof fixture.pluginOptions.apply, 'function');
  assert.equal(fixture.provider.name, 'cxu');
  assert.deepEqual(fixture.handle.skillNames, UNIFIED_SKILL_NAMES);

  const catalog = await fixture.provider.list({ signal: new AbortController().signal });
  assert.equal(catalog.complete, true);
  assert.deepEqual(catalog.candidates.map(item => item.name), ['codex-computer-use', 'codex-browser-use']);
  for (const candidate of catalog.candidates) {
    assert.equal(candidate.provider, 'cxu');
    assert.equal(candidate.source, 'bundled');
    assert.equal(candidate.rank, BUNDLED_SKILL_RANK);
    assert.deepEqual(candidate.invocation, { modelInvocable: true, userInvocable: true });
    assert.equal(candidate.resourceBase.kind, 'directory');
    assert.equal(candidate.resourceBase.path, join(fixture.assetRoot, candidate.name).split(sep).join('/'));
    assert(!candidate.resourceBase.path.includes('\\'));
  }
  const loaded = await fixture.provider.get(catalog.candidates[0], {});
  assert.equal(loaded.content, '# codex-computer-use\n\nOriginal fixture content.');
  assert.equal(loaded.rank, undefined);
  assert.equal(loaded.locator, undefined);
  assert.equal(loaded.name, 'codex-computer-use');

  fixture.handle.dispose();
  fixture.handle.dispose();
  assert.equal(fixture.registrationsDisposed, 1);
  assert.equal(fixture.fibersDisposed, 1);
});

test('registerUnifiedSkills uses ctx.inject when ctx.plugin is unavailable and disposes both handles', async t => {
  const fixture = await providerFixture(t, { useInject: true });
  assert.deepEqual(fixture.injectDependencies, ['skills']);
  assert.equal((await fixture.provider.list({})).candidates.length, 2);
  fixture.handle.dispose();
  fixture.handle.dispose();
  assert.equal(fixture.registrationsDisposed, 1);
  assert.equal(fixture.fibersDisposed, 1);
});

test('registerUnifiedSkills supports direct registry fallback and no-service minimal hosts', async t => {
  const direct = await providerFixture(t, { direct: true });
  assert.equal((await direct.provider.list({})).candidates.length, 2);
  direct.handle.dispose();

  const assetRoot = await assetFixture(t);
  for (const ctx of [{}, { plugin() {} }, { inject() {} }]) {
    const handle = registerUnifiedSkills(ctx, {}, { assetRoot });
    assert.deepEqual(handle.skillNames, UNIFIED_SKILL_NAMES);
    assert.doesNotThrow(() => handle.dispose());
  }
  assert.throws(() => registerUnifiedSkills({}, {}, { assetRoot: 'relative/skills' }), /absolute directory/);
});

test('registerUnifiedSkills omits only the conflict-blocked side and keeps the catalog complete', async t => {
  const fixture = await providerFixture(t, {
    runtime: { conflicts: { computer: { blocked: true }, browser: { blocked: false } } },
  });
  const catalog = await fixture.provider.list({});
  assert.equal(catalog.complete, true);
  assert.deepEqual(catalog.candidates.map(item => item.name), ['codex-browser-use']);
  const blocked = await fixture.provider.get({ name: 'codex-computer-use' }, {});
  assert.equal(blocked, undefined);
  assert.equal(fixture.invalidations, 0);
});

test('read failures distinguish persistent invalidation from transient incomplete retries', async t => {
  const assetRoot = await mkdtemp(join(tmpdir(), 'cxu-skills-errors-'));
  t.after(() => rm(assetRoot, { recursive: true, force: true }));
  let factory;
  const warnings = [];
  const ctx = {
    logger: { warn: message => warnings.push(message) },
    skills: { registerProvider: callback => { factory = callback; } },
  };
  const readFile = async path => {
    const error = new Error(path.includes('codex-computer-use') ? 'missing' : 'temporary lock');
    error.code = path.includes('codex-computer-use') ? 'ENOENT' : 'EIO';
    throw error;
  };
  registerUnifiedSkills(ctx, {}, { assetRoot, readFile });
  let invalidations = 0;
  const provider = factory({ invalidate: () => { invalidations += 1; } });

  const catalog = await provider.list({});
  assert.deepEqual(catalog.candidates, []);
  assert.equal(catalog.complete, false);
  assert.equal(await provider.get({ name: 'codex-computer-use' }, {}), undefined);
  assert.equal(invalidations, 1);
  await assert.rejects(() => provider.get({ name: 'codex-browser-use' }, {}), /temporary lock/);
  assert.equal(invalidations, 1);
  await provider.list({});
  assert.equal(warnings.length, 2, 'identical failures are only reported once');
});

test('a catalog with only persistent read failures is complete', async t => {
  const assetRoot = await mkdtemp(join(tmpdir(), 'cxu-skills-missing-'));
  t.after(() => rm(assetRoot, { recursive: true, force: true }));
  let factory;
  const ctx = { logger: { warn() {} }, skills: { registerProvider: callback => { factory = callback; } } };
  const readFile = async () => { throw Object.assign(new Error('absent'), { code: 'ENOENT' }); };
  registerUnifiedSkills(ctx, {}, { assetRoot, readFile });
  const catalog = await factory({ invalidate() {} }).list({});
  assert.deepEqual(catalog, { candidates: [], complete: true });
});

function gateFixture({ skills = true, skillTool = true, headerTools = [] } = {}) {
  const events = new Map();
  const session = { id: 'session-1', requestHeader: () => ({ tools: headerTools }) };
  const agent = { session };
  const ctx = {
    get: name => name === 'skills' && skills ? {} : undefined,
    tools: { get: name => name === 'skill' && skillTool ? {} : undefined },
    agents: { get: id => id === session.id ? agent : undefined },
    on(name, callback) {
      const listeners = events.get(name) ?? [];
      listeners.push(callback);
      events.set(name, listeners);
      return () => { events.set(name, events.get(name).filter(item => item !== callback)); };
    },
  };
  const gate = createSkillActivationGate(ctx, {
    skillName: 'codex-computer-use',
    toolNames: ['codex_computer_js', 'codex_computer_status', 'codex_computer_stop'],
  });
  return {
    agent, session, gate, events,
    emit(name, ...args) { for (const listener of events.get(name) ?? []) listener(...args); },
  };
}

test('skill gate always mode is available without any host services', () => {
  const gate = createSkillActivationGate({}, {
    skillName: 'codex-browser-use', toolNames: ['codex_browser_js'], mode: 'always',
  });
  assert.equal(gate.when({ agent: undefined }), true);
  gate.dispose();
});

test('skill gate activates only after a successful matching skill result and cleans disposed agents', () => {
  const fixture = gateFixture();
  assert.equal(fixture.gate.when({ agent: fixture.agent }), false);
  fixture.emit('tools/result', { agent: fixture.agent, name: 'skill', arguments: { name: 'other' } }, { isError: false });
  fixture.emit('tools/result', { agent: fixture.agent, name: 'skill', arguments: { name: 'codex-computer-use' } }, { isError: true });
  assert.equal(fixture.gate.isActivated(fixture.agent), false);
  fixture.emit('tools/result', { agent: fixture.agent, name: 'skill', arguments: { name: 'codex-computer-use' } }, { isError: false });
  assert.equal(fixture.gate.when({ agent: fixture.agent }), true);
  fixture.emit('agent/disposed', { agent: fixture.agent });
  assert.equal(fixture.gate.isActivated(fixture.agent), false);

  fixture.gate.activate(fixture.agent);
  assert.equal(fixture.gate.when({ agent: fixture.agent }), true);
  fixture.gate.dispose();
  assert.equal(fixture.gate.isActivated(fixture.agent), false);
  assert.equal(fixture.events.get('tools/result').length, 0);
  assert.equal(fixture.events.get('session/event').length, 0);
  assert.equal(fixture.events.get('agent/disposed').length, 0);
});

test('skill gate recognizes slash invocation and request-header tool declarations', () => {
  const invoked = gateFixture();
  invoked.emit('session/event', invoked.session, {
    type: 'user/message',
    data: { source: { kind: 'skill-invocation', name: 'codex-computer-use' } },
  });
  assert.equal(invoked.gate.when({ agent: invoked.agent }), true);
  invoked.emit('agent/disposed', { agent: invoked.agent });

  const restored = gateFixture({ headerTools: [{ name: 'codex_computer_status' }] });
  assert.equal(restored.gate.when({ agent: restored.agent }), true);
  assert.equal(restored.gate.isActivated(restored.agent), true);
});

test('skill gate falls back to always available when skills service or skill tool is absent', () => {
  for (const options of [{ skills: false }, { skillTool: false }]) {
    const fixture = gateFixture(options);
    assert.equal(fixture.gate.when({ agent: fixture.agent }), true);
    assert.equal(fixture.gate.isActivated(fixture.agent), false);
  }
});
