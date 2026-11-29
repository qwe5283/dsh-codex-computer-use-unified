import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = fileURLToPath(new URL('../', import.meta.url))
const script = path.join(root, 'scripts/build-client.mjs')
const outfile = path.join(root, 'lib/client.js')

function run(args) {
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`)
  return result
}

test('build emits a valid external-React DSH client module', () => {
  run([script])
  run(['--check', outfile])

  const source = readFileSync(outfile, 'utf8')
  assert.match(source, /window\.__ModuleLoader__\.load\(/)
  assert.doesNotMatch(source, /react\.production|react\.development|__SECRET_INTERNALS/)

  let registration
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(value) {
          registration = value
        },
      },
    },
    console: { info() {} },
  }
  vm.runInNewContext(source, sandbox, { filename: outfile })
  assert.equal(registration?.id, 'dsh-codex-computer-use-unified')
  assert.equal(typeof registration?.factory, 'function')
})

test('factory shell registers locale and releases every resource on dispose', () => {
  const source = readFileSync(outfile, 'utf8')
  let registration
  const logs = []
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(value) {
          registration = value
        },
      },
    },
    console: { info: message => logs.push(message) },
  }
  vm.runInNewContext(source, sandbox, { filename: outfile })

  const requests = []
  const react = { createElement: () => ({}) }
  const jsxRuntime = { Fragment: Symbol('Fragment'), jsx: () => ({}), jsxs: () => ({}) }
  const mockRequire = specifier => {
    requests.push(specifier)
    if (specifier === 'react') return react
    if (specifier === 'react/jsx-runtime') return jsxRuntime
    throw new Error(`Unexpected bundled or non-baseline dependency: ${specifier}`)
  }
  const client = registration.factory(mockRequire)
  assert.deepEqual(Array.from(client.inject), ['slots', 'locale'])
  assert.equal(typeof client.apply, 'function')
  assert.deepEqual(logs, [], 'factory materialization must not mount the shell')

  const effects = []
  const localeRegistrations = []
  const slotInjections = []
  const activeResources = new Set()
  const ctx = {
    effect(setup, description) {
      const cleanup = setup()
      effects.push({ cleanup, description })
    },
    locale: {
      register(namespace, resources) {
        const resource = { namespace, resources }
        localeRegistrations.push(resource)
        activeResources.add(resource)
        return () => {
          assert.ok(activeResources.delete(resource), 'locale cleanup must run exactly once')
        }
      },
    },
    slots: {
      inject(...args) {
        slotInjections.push(args)
      },
      register() {
        throw new Error('P1 shell must not register a slot')
      },
    },
  }

  assert.equal(client.apply(ctx), undefined)
  assert.equal(localeRegistrations.length, 1)
  assert.equal(localeRegistrations[0].namespace, 'cxu-unified')
  assert.ok(localeRegistrations[0].resources.en['shell.title'])
  assert.ok(localeRegistrations[0].resources.zh['shell.title'])
  assert.equal(slotInjections.length, 0, 'P1 must leave native toolviews untouched')
  assert.deepEqual(logs, ['[cxu] client shell mounted'])
  assert.equal(effects.length, 2)

  for (const { cleanup } of effects.reverse()) {
    if (typeof cleanup === 'function') cleanup()
  }
  assert.equal(activeResources.size, 0)
  assert.deepEqual(logs, ['[cxu] client shell mounted', '[cxu] client shell unmounted'])
  assert.ok(requests.every(specifier => specifier === 'react' || specifier === 'react/jsx-runtime'))
})
