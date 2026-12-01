import test from 'node:test';
import assert from 'node:assert/strict';
import { ReplEvaluator, rewriteDynamicImports } from '../src/shared/repl-eval.mjs';
import * as browserReplEval from '../src/browser/repl-eval.mjs';

const SKY = '@oai/sky';
const BROWSER_CLIENT = 'C:\\plugin-root\\scripts\\browser-client.mjs';

/* ------------------------------------------------------------------ */
/* rewriteDynamicImports lexical matrix                                */
/* ------------------------------------------------------------------ */

test('rewriteDynamicImports rewrites expression-position import() and preserves everything else', () => {
  const rewritten = [
    ['import("x")', '__cxuImport("x")'],
    ['import /* a */ ("x")', '__cxuImport /* a */ ("x")'],
    ['import\n("x")', '__cxuImport\n("x")'],
    ['import(name)', '__cxuImport(name)'],
    ['await import("@oai/sky")', 'await __cxuImport("@oai/sky")'],
    ['`${await import("@oai/sky")}`', '`${await __cxuImport("@oai/sky")}`'],
    ['[...await import("x")]', '[...await __cxuImport("x")]'],
    // `,`/`{`/`;` only imply a method definition when the matching `)` is followed by `{`.
    ['f(a, import("y"))', 'f(a, __cxuImport("y"))'],
    ['{ import("x") }', '{ __cxuImport("x") }'],
    ['const ratio = 10 / 2; import("x")', 'const ratio = 10 / 2; __cxuImport("x")'],
    ['`a${`b${import("x")}`}`', '`a${`b${__cxuImport("x")}`}`'],
    ['(() => import("x"))()', '(() => __cxuImport("x"))()'],
    ['x = cond ? import("a") : import("b")', 'x = cond ? __cxuImport("a") : __cxuImport("b")'],
  ];
  for (const [input, expected] of rewritten) {
    assert.equal(rewriteDynamicImports(input), expected, input);
  }

  // Every native init shape from `computer-use/SKILL.md` and `control-chrome/SKILL.md`.
  assert.equal(
    rewriteDynamicImports('if (!globalThis.sky) {\n  const { sky } = await import("@oai/sky");\n  globalThis.sky = sky;\n}'),
    'if (!globalThis.sky) {\n  const { sky } = await __cxuImport("@oai/sky");\n  globalThis.sky = sky;\n}',
  );
  assert.equal(
    rewriteDynamicImports(`const { setupBrowserRuntime } = await import(${JSON.stringify(BROWSER_CLIENT)});`),
    `const { setupBrowserRuntime } = await __cxuImport(${JSON.stringify(BROWSER_CLIENT)});`,
  );
});

test('rewriteDynamicImports never rewrites strings, templates, comments, regexes, properties, or method names', () => {
  const untouched = [
    "'import(\"x\")'",
    '"import(\'x\')"',
    "'it\\'s import(\"x\")'",
    '`import("@oai/sky")`',
    '`${1} import("x")`',
    '// import("x")\n1',
    '/* import("x") */1',
    '/*\n import("x")\n*/1',
    'const re = /import("x")/g;',
    'const re = /[/]import("x")/;',
    'const re = /a\\/import("x")/;',
    'obj.import("x")',
    'obj?.import("x")',
    'this.#import("x")',
    'myImport("x")',
    're_import("x")',
    'import_("x")',
    'const o = { import(x) { return x; } };',
    'const o = { import(x) {} };',
    'class A { async import(x) {} }',
    'class A { static import(x) {} }',
    'class A { *import(x) {} }',
    'class A { get import() {} }',
    'import.meta.url',
    'x = { import: 1 }',
    'x = { "import": 1 }',
  ];
  for (const source of untouched) {
    assert.equal(rewriteDynamicImports(source), source, source);
  }
});

test('rewriteDynamicImports is a pure, total function over arbitrary input', () => {
  assert.equal(rewriteDynamicImports(''), '');
  assert.equal(rewriteDynamicImports(undefined), undefined);
  assert.equal(rewriteDynamicImports(null), null);
  assert.equal(rewriteDynamicImports(42), 42);
  assert.equal(rewriteDynamicImports('const a = 1;'), 'const a = 1;');
  // Custom helper names are honoured (Wave 2 may want a different binding).
  assert.equal(rewriteDynamicImports('import("x")', '__mod'), '__mod("x")');
  // Unbalanced input must not throw.
  assert.doesNotThrow(() => rewriteDynamicImports('import(`a${b'));
  assert.doesNotThrow(() => rewriteDynamicImports('{ import(x) '));
  // Re-exported through the browser-facing module path used by src/browser/worker.mjs.
  assert.equal(browserReplEval.rewriteDynamicImports, rewriteDynamicImports);
});

/* ------------------------------------------------------------------ */
/* hardened VM (computer side)                                         */
/* ------------------------------------------------------------------ */

const HARDENED_FACADE = `
  const moduleAllowList = Object.create(null);
  moduleAllowList['@oai/sky'] = true;
  const buildSky = () => Object.freeze({
    list_apps: () => call('sky.list_apps'),
    get_window: options => call('sky.get_window', options),
    get_window_state: options => call('sky.get_window_state', options),
    type_text: options => call('sky.type_text', options),
    click: options => call('sky.click', options),
  });
  Object.defineProperty(globalThis, '__cxuImport', {
    value: async specifier => {
      if (typeof specifier !== 'string' || moduleAllowList[specifier] !== true) {
        throw new SafeError('Module import is not allowed: ' + String(specifier));
      }
      await call('import', { specifier });
      return Object.freeze({ sky: buildSky() });
    },
    writable: false,
    enumerable: false,
    configurable: false,
  });
`;

function hardenedFixture({ facadeSource = HARDENED_FACADE } = {}) {
  const imports = [];
  const writes = [];
  const calls = [];
  const bridge = {
    async dispatch(method, wire) {
      const args = JSON.parse(wire);
      calls.push(method);
      if (method === 'import') {
        imports.push(args.specifier);
        return JSON.stringify({ specifier: args.specifier });
      }
      if (method === 'write') {
        writes.push(args.value);
        return 'null';
      }
      if (method === 'sky.list_apps') {
        return JSON.stringify([{ id: 'notepad.exe', windows: [{ id: 7, app: 'notepad.exe' }] }]);
      }
      if (method === 'sky.get_window_state') {
        return JSON.stringify({ window: args.window, accessibility: { tree: '1 edit' } });
      }
      if (method === 'sky.type_text' || method === 'sky.click') return JSON.stringify({ ok: true });
      throw new Error(`Unexpected bridge method: ${method}`);
    },
  };
  const evaluator = new ReplEvaluator({ hardened: true, bridge, facadeSource });
  return { evaluator, imports, writes, calls, bridge };
}

test('hardened VM runs the native computer-use init cell and keeps globalThis.sky across cells', async t => {
  const f = hardenedFixture();
  t.after(() => f.evaluator.close());

  const init = 'if (!globalThis.sky) {\n  const { sky } = await import("@oai/sky");\n  globalThis.sky = sky;\n}';
  assert.equal((await f.evaluator.evaluate(init)).hasValue, false);
  assert.deepEqual(f.imports, [SKY]);

  assert.equal((await f.evaluator.evaluate('typeof sky')).value, 'object');
  assert.equal((await f.evaluator.evaluate('globalThis.sky === sky')).value, true);
  assert.equal((await f.evaluator.evaluate('typeof sky.list_apps')).value, 'function');
  assert.equal((await f.evaluator.evaluate('Object.isFrozen(sky)')).value, true);

  // Re-running the native init cell is a no-op (no second module load).
  await f.evaluator.evaluate(init);
  assert.deepEqual(f.imports, [SKY]);

  // A string or comment that merely mentions import() must not reach the bridge.
  assert.equal((await f.evaluator.evaluate('"import(\'@oai/sky\')"')).value, "import('@oai/sky')");
  assert.deepEqual(f.imports, [SKY]);
});

test('hardened VM supports guidance.md block scopes, try/catch and globalThis.state across cells', async t => {
  const f = hardenedFixture();
  t.after(() => f.evaluator.close());

  await f.evaluator.evaluate('const { sky } = await import("@oai/sky");\nglobalThis.sky = sky;');

  // Typical guidance.md workflow cells: globalThis persistence + bare global reads.
  const observed = await f.evaluator.evaluate(`
globalThis.apps = await sky.list_apps();
globalThis.targetWindow = apps[0].windows[0];
globalThis.state = await sky.get_window_state({ window: targetWindow });
`);
  assert.equal(observed.value.accessibility.tree, '1 edit');

  const blockCell = `{
  function describe(observation) {
    return observation?.accessibility?.tree ?? "no accessibility";
  }
  const observation = globalThis.state;
  if (observation == null) {
    throw new Error("No accessibility observation; reobserve before acting");
  }
  globalThis.state = null;
  try {
    await sky.type_text({ window: observation.window, text: "hello" });
    globalThis.state = await sky.get_window_state({ window: observation.window });
    nodeRepl.write(describe(state));
  } catch (error) {
    globalThis.lastError = String(error?.message ?? error);
  }
}`;
  assert.equal((await f.evaluator.evaluate(blockCell)).hasValue, false);
  assert.deepEqual(f.writes, ['1 edit']);
  assert.equal((await f.evaluator.evaluate('state.accessibility.tree')).value, '1 edit');
  assert.equal((await f.evaluator.evaluate('typeof lastError')).value, 'undefined');

  // Redeclaring a top-level const/let in a repeated cell must not fail.
  await f.evaluator.evaluate('let state = 1; state');
  await f.evaluator.evaluate('let state = 2; state');
  assert.equal((await f.evaluator.evaluate('state')).value, 2);
});

test('hardened VM enforces the module allow-list and keeps constructor escapes blocked', async t => {
  const f = hardenedFixture();
  t.after(() => f.evaluator.close());

  await assert.rejects(f.evaluator.evaluate('await import("node:fs")'), /Module import is not allowed: node:fs/);
  await assert.rejects(f.evaluator.evaluate('await import(42)'), /Module import is not allowed: 42/);
  await assert.rejects(f.evaluator.evaluate('await import("constructor")'), /Module import is not allowed: constructor/);
  assert.deepEqual(f.imports, []);

  for (const code of [
    '({}).constructor.constructor("return process")()',
    'globalThis.constructor.constructor("return process")()',
    '__cxuImport.constructor.constructor("return process")()',
    '(await import("@oai/sky")).constructor.constructor("return process")()',
    '(await import("@oai/sky")).sky.list_apps.constructor("return process")()',
  ]) {
    await assert.rejects(f.evaluator.evaluate(code), /Code generation from strings disallowed/, code);
  }
  assert.equal((await f.evaluator.evaluate('[typeof process, typeof require, typeof __bridge]')).value.join(','),
    'undefined,undefined,undefined');

  // The controlled loader itself is read-only inside the VM realm.
  const descriptor = await f.evaluator.evaluate(`(() => {
    const d = Object.getOwnPropertyDescriptor(globalThis, "__cxuImport");
    globalThis.__cxuImport = null;
    try { delete globalThis.__cxuImport; } catch {}
    return { writable: d.writable, enumerable: d.enumerable, configurable: d.configurable, kind: typeof __cxuImport };
  })()`);
  assert.deepEqual(descriptor.value, { writable: false, enumerable: false, configurable: false, kind: 'function' });
});

test('hardened VM without a facade loader keeps hard-blocking every dynamic import', async t => {
  const requests = [];
  const evaluator = new ReplEvaluator({
    hardened: true,
    bridge: { async dispatch(method, wire) { requests.push([method, JSON.parse(wire)]); return 'null'; } },
  });
  t.after(() => evaluator.close());

  for (const code of ['await import("node:fs")', 'async () => import("@oai/sky")', '__cxuImport("node:fs")']) {
    await assert.rejects(evaluator.evaluate(code), /Dynamic import is blocked/, code);
  }
  // The fail-closed blocker is promise-shaped too, so callers can `.catch()` it like native import().
  assert.equal(
    (await evaluator.evaluate('__cxuImport("node:fs").catch(error => error.message)')).value,
    'Dynamic import is blocked by the computer REPL policy.',
  );
  assert.equal((await evaluator.evaluate(`(() => {
    try {
      const pending = __cxuImport("node:fs");
      pending.catch(() => {});
      return typeof pending.then;
    } catch {
      return 'sync-throw';
    }
  })()`)).value, 'function');
  // An un-awaited blocker must not become an unhandled rejection that takes down the worker.
  assert.equal((await evaluator.evaluate('__cxuImport("node:fs"); 1')).value, 1);
  assert.equal((await evaluator.evaluate('typeof __cxuImport')).value, 'function');
  assert.deepEqual(requests, []);
});

/* ------------------------------------------------------------------ */
/* node:repl (browser side)                                            */
/* ------------------------------------------------------------------ */

function replFixture({ importResolver = null } = {}) {
  const agent = { id: 'worker-agent', tabs: () => [] };
  const seen = [];
  const logs = [];
  const evaluator = new ReplEvaluator({
    agent,
    sandboxNodeRepl: Object.freeze({ write: v => logs.push(`write:${String(v)}`), emitImage: async () => {}, emitContentItem: () => {} }),
    onLog: line => logs.push(line),
    importResolver: importResolver
      ? async specifier => { seen.push(specifier); return importResolver(specifier, agent); }
      : null,
  });
  return { evaluator, agent, seen, logs };
}

const BROWSER_INIT = `const { setupBrowserRuntime } = await import(${JSON.stringify(BROWSER_CLIENT)});
const agent = await setupBrowserRuntime();
agent.id`;

test('node:repl runs the native control-chrome init cell, reuses the agent, and survives redeclaration', async t => {
  const f = replFixture({
    importResolver: async (specifier, agent) => {
      if (specifier !== BROWSER_CLIENT) throw new Error(`Module import is not allowed: ${specifier}`);
      return Object.freeze({ setupBrowserRuntime: async () => agent });
    },
  });
  t.after(() => f.evaluator.close());

  assert.equal((await f.evaluator.evaluate(BROWSER_INIT)).value, 'worker-agent');
  assert.deepEqual(f.seen, [BROWSER_CLIENT]);
  assert.equal((await f.evaluator.evaluate('await setupBrowserRuntime() === agent')).value, true);

  // Same cell again: top-level `const` redeclaration must not raise SyntaxError.
  assert.equal((await f.evaluator.evaluate(BROWSER_INIT)).value, 'worker-agent');
  assert.deepEqual(f.seen, [BROWSER_CLIENT, BROWSER_CLIENT]);

  await assert.rejects(f.evaluator.evaluate('await import("node:fs")'), /Module import is not allowed: node:fs/);
  await assert.rejects(f.evaluator.evaluate('await import(42)'), /import\(\) 的模块名必须是字符串/);

  // Native `import()` semantics: the helper always returns a promise, never throws synchronously.
  assert.equal((await f.evaluator.evaluate('import(123).catch(error => error.name)')).value, 'TypeError');
  assert.equal(
    (await f.evaluator.evaluate('import("node:fs").catch(error => error.message)')).value,
    'Module import is not allowed: node:fs',
  );
  assert.equal((await f.evaluator.evaluate(`(() => {
    try {
      const pending = import(123);
      pending.catch(() => {});
      return typeof pending.then;
    } catch {
      return 'sync-throw';
    }
  })()`)).value, 'function');

  // The controlled loader cannot be overwritten or deleted by model code.
  const guarded = await f.evaluator.evaluate(`(() => {
    const d = Object.getOwnPropertyDescriptor(globalThis, '__cxuImport');
    globalThis.__cxuImport = null;
    delete globalThis.__cxuImport;
    return { writable: d.writable, enumerable: d.enumerable, configurable: d.configurable, kind: typeof __cxuImport,
      own: Object.keys(globalThis).includes('__cxuImport') };
  })()`);
  assert.deepEqual(guarded.value, { writable: false, enumerable: false, configurable: false, kind: 'function', own: false });
});

test('node:repl without importResolver keeps the exact legacy behaviour', async t => {
  const f = replFixture();
  t.after(() => f.evaluator.close());

  assert.equal((await f.evaluator.evaluate('typeof __cxuImport')).value, 'undefined');
  // Ordinary dynamic-import-looking text is left alone and does not blow up the REPL.
  assert.equal((await f.evaluator.evaluate('"import(\\"x\\")"')).value, 'import("x")');
  assert.equal((await f.evaluator.evaluate('const value = await Promise.resolve(21); value * 2')).value, 42);
});
