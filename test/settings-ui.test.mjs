import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const root = fileURLToPath(new URL('../', import.meta.url))
const { outputFiles: [{ text: source }] } = await build({
  absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
  external: ['react', 'react/jsx-runtime'],
  stdin: { resolveDir: root, contents: `
    export * from './client/src/settings/api';
    export * from './client/src/settings/messages';
    export * from './client/src/settings/SettingsIcons';
    export * from './client/src/settings/ComputerSettingsSection';
    export * from './client/src/settings/BrowserSettingsSection';
  ` },
})
const load = new Function('require', 'module', source)
const require = createRequire(import.meta.url)
const bundle = { exports: {} }
load(require, bundle)
const { createSettingsApi, SettingsApiError, normalizeAccentColor, normalizeBrowserBackends,
  win32Status, settingsMessages, settingsTranslator, BrowserSettingsIcon, ComputerSettingsIcon } = bundle.exports
const h = React.createElement
const tick = () => new Promise(resolve => setImmediate(resolve))
const json = (data, status = 200) => new Response(JSON.stringify(data), { status })
const baseUri = 'https://dsh.test/profile/ui/'

const savedConfig = {
  appearance: 'codex', assets: { useLocalCodexAssets: false },
  computer: { overlay: { enabled: true, accentColor: '#7c3aed' } }, browser: { availableBackends: 'chrome' },
}
const grants = {
  persistentAvailable: true,
  apps: [{ id: 'notepad.exe', name: 'Notepad', scope: 'always', grantedAt: 100, revoked: 0 }],
  sessionApps: [{ id: 'paint.exe', name: 'Paint', scope: 'session', sessionCount: 2 }],
  sites: [{ origin: 'https://example.test', label: 'Example', scope: 'always', grantedAt: 200, revoked: 0 }],
  sessionSites: [{ origin: 'https://session.test', label: 'Session site', scope: 'session', sessionCount: 1 }],
  browserAccess: { always: true, grantedAt: 300, activeSessions: 2, revoked: 0 },
}
const computer = {
  version: 1, configWritable: true, grants,
  config: { appearance: 'codex', useLocalCodexAssets: false, allowedAppsFilter: ['notepad.exe', 'paint.exe'],
    overlay: { enabled: true, accentColor: '#7c3aed', effectiveAccentColor: '#7c3aed', locale: null, effectiveLocale: 'en', direction: 'ltr' } },
  permissions: { platform: 'win32', sessionLocked: false, captureAvailable: true, elevated: false, checkedAt: 100, error: null },
  runtime: { runtimeFound: true, runtimeVersion: '0.7.26', codexCliReady: true, workerRunning: false, error: null },
}
const browser = {
  version: 1, configWritable: true, grants,
  config: { availableBackends: 'chrome', timeoutMs: 60000, approvalTimeoutMs: 120000 },
  diagnostics: {
    runtimeFound: true, runtimeVersion: '0.1.1', runtimeError: null, codexAppVersion: '26.1120.6357.1',
    readyBrowsers: ['edge'], activeExtensionPipes: ['pipe1', 'pipe2'], workerActiveSessions: 1,
    browsers: {
      edge: { key: 'edge', displayName: 'Microsoft Edge', installed: true, ready: true, diagnostic: 'Edge is ready.',
        nativeHost: { registered: true, valid: true, viaChromeFallback: true, error: null },
        extensions: [{ id: 'ext', label: 'Browser bridge', profileName: 'Default', version: '1.2.3', enabled: true },
          { id: 'ext', label: 'Browser bridge', profileName: 'Personal', version: 'unknown', enabled: null },
          { id: 'ext', label: 'Browser bridge', profileName: 'Work', version: '1.2.0', enabled: false }] },
      chrome: { key: 'chrome', displayName: 'Google Chrome', installed: false, ready: false, diagnostic: 'Chrome was not found.',
        nativeHost: { registered: false, valid: false, error: 'Missing host registration.' }, extensions: [] },
    },
  },
}

test('settings API uses prefixed same-origin URLs and sends only explicit fields', async () => {
  const calls = []
  const replies = [computer, browser, { ok: true, config: savedConfig }, { ok: true, grants }]
  const signal = new AbortController().signal
  const api = createSettingsApi({ baseUri, fetchImpl: async (url, init) => {
    calls.push([url.href, init.method, init.credentials, init.signal, init.headers, init.body])
    return json(replies.shift())
  } })
  const patch = { computer: { overlay: { accentColor: null } } }
  const grant = { kind: 'site', origin: 'https://example.test' }
  assert.deepEqual(await api.getComputerSettings(signal), computer)
  assert.deepEqual(await api.getBrowserSettings(), browser)
  assert.deepEqual(await api.saveConfig(patch), { ok: true, config: savedConfig })
  assert.deepEqual(await api.revokeGrant(grant), { ok: true, grants })
  const headers = { 'Content-Type': 'application/json' }
  assert.deepEqual(calls, [
    [`${baseUri}cxu/settings/computer/v1`, 'GET', 'same-origin', signal, undefined, undefined],
    [`${baseUri}cxu/settings/browser/v1`, 'GET', 'same-origin', undefined, undefined, undefined],
    [`${baseUri}cxu/settings/config/v1`, 'POST', 'same-origin', undefined, headers, JSON.stringify(patch)],
    [`${baseUri}cxu/settings/grants/revoke/v1`, 'POST', 'same-origin', undefined, headers, JSON.stringify(grant)],
  ])
})

test('settings API reports write errors with status, code and detail without replaying mutations', async () => {
  const errors = [[400, 'INVALID_ARGUMENT', /invalid value/], [409, 'CONFIG_REJECTED', /higher-priority/],
    [503, 'CONFIG_READ_ONLY', /does not allow configuration/], [500, undefined, /HTTP 500/]]
  let requests = 0
  const api = createSettingsApi({ baseUri, fetchImpl: async () => {
    const [status, code] = errors[requests++]
    return json({ ok: false, code, error: 'Host detail.' }, status)
  } })
  for (const [status, code, message] of errors.slice(0, -1)) {
    await assert.rejects(api.saveConfig({ appearance: 'host' }), error => error instanceof SettingsApiError
      && error.status === status && error.code === code && error.detail === 'Host detail.' && message.test(error.message))
  }
  await assert.rejects(api.revokeGrant({ kind: 'browserAccess' }), { status: 500, code: 'HTTP_500' })
  assert.equal(requests, 4)
  const network = createSettingsApi({ baseUri, fetchImpl: async () => { throw new TypeError('offline') } })
  await assert.rejects(network.saveConfig({ appearance: 'host' }), { status: 0, code: 'NETWORK_ERROR' })
})

test('snapshot retry handles a temporary missing route and transport failure, with a three-retry cap', async () => {
  let requests = 0
  const transient = createSettingsApi({ baseUri, fetchImpl: async () => {
    requests++
    if (requests === 1) return new Response('Reloading', { status: 404 })
    if (requests === 2) throw new TypeError('Connection reset')
    return json(computer)
  } })
  assert.deepEqual(await transient.getComputerSettings(), computer)
  assert.equal(requests, 3)
  requests = 0
  const missing = createSettingsApi({ baseUri, fetchImpl: async () => {
    requests++
    return new Response(null, { status: 404 })
  } })
  await assert.rejects(missing.getBrowserSettings(), { status: 404 })
  assert.equal(requests, 4)
})

test('snapshot abort cancels retry and terminal responses are not retried', async () => {
  let requests = 0
  const abort = new AbortController()
  const missing = createSettingsApi({ baseUri, fetchImpl: async () => {
    requests++
    return new Response('Reloading', { status: 404 })
  } })
  const pending = missing.getComputerSettings(abort.signal)
  await tick()
  abort.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(requests, 1)
  const denied = createSettingsApi({ baseUri, fetchImpl: async () => {
    requests++
    return new Response(null, { status: 403 })
  } })
  await assert.rejects(denied.getBrowserSettings(), { status: 403 })
  assert.equal(requests, 2)
  const incompatible = createSettingsApi({ baseUri, fetchImpl: async () => json({ version: 2 }) })
  await assert.rejects(incompatible.getComputerSettings(), { code: 'INVALID_RESPONSE' })
  await assert.rejects(incompatible.saveConfig({ appearance: 'host' }), { code: 'INVALID_RESPONSE' })
})

test('Win32 status maps desktop, capture and process privileges independently', () => {
  const permission = computer.permissions
  assert.deepEqual(win32Status(permission), { desktop: 'settings.state.available', capture: 'settings.state.available', privileges: 'settings.computer.standard' })
  assert.deepEqual(win32Status({ ...permission, sessionLocked: true, elevated: true }), {
    desktop: 'settings.computer.desktopLocked', capture: 'settings.state.unavailable', privileges: 'settings.computer.elevated',
  })
  assert.equal(win32Status({ ...permission, sessionLocked: null }).desktop, 'settings.state.unknown')
  assert.equal(win32Status({ ...permission, sessionLocked: null }).capture, 'settings.state.unavailable')
  assert.equal(win32Status({ ...permission, captureAvailable: false }).capture, 'settings.state.unavailable')
})

test('custom accent and backend normalization match v1 configuration', () => {
  assert.equal(normalizeAccentColor(' #Aa09EF '), '#aa09ef')
  for (const invalid of ['#123', '123456', '#1234567', '#zzzzzz', '', 'var(--accent)']) assert.equal(normalizeAccentColor(invalid), null)
  assert.equal(normalizeBrowserBackends(' chrome, IAB, , edge, custom.backend, chrome '), 'chrome,edge,custom.backend,chrome')
  assert.equal(normalizeBrowserBackends(' Iab ,, iab '), '')
})

test('settings copy supports locale variants, host translation and named parameters', () => {
  assert.deepEqual(Object.keys(settingsMessages.en), Object.keys(settingsMessages.zh))
  assert.ok(Object.keys(settingsMessages.en).every(key => key.startsWith('settings.')))
  assert.equal(settingsTranslator('zh-CN')('settings.computer.title'), '电脑操控')
  assert.equal(settingsTranslator('ar')('settings.browser.title'), 'Browser use')
  const translate = settingsTranslator('zh', key => key === 'settings.revokeTarget' ? '移除 {target}' : key)
  assert.equal(translate('settings.revokeTarget', { target: 'Example' }), '移除 Example')
  assert.equal(translate('settings.save'), '保存')
})

test('navigation icons inherit host color, scale to the requested size and stay decorative', () => {
  for (const Icon of [ComputerSettingsIcon, BrowserSettingsIcon]) {
    assert.match(renderToStaticMarkup(h(Icon)), /aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 16 16"/)
    assert.match(renderToStaticMarkup(h(Icon, { size: 20, active: true })), /width="20" height="20".*stroke="currentColor" stroke-width="1.5"/)
  }
})

// Run component hooks and handlers in Node, then let React DOM render the resulting elements for markup checks.
function mount(testContext, name, props) {
  const frames = new Map()
  const effects = []
  let frame
  let slot
  let nextId = 0
  const useSlot = initialize => {
    const index = slot++
    if (!(index in frame)) frame[index] = initialize()
    return frame[index]
  }
  const initialValue = value => typeof value === 'function' ? value() : value
  function dependencies(cell, deps) {
    const changed = !cell.deps || !deps || cell.deps.length !== deps.length || deps.some((value, i) => !Object.is(value, cell.deps[i]))
    cell.deps = deps
    return changed
  }
  const hooks = {
    useState(initial) {
      const cell = useSlot(() => ({ value: initialValue(initial) }))
      return [cell.value, update => { cell.value = typeof update === 'function' ? update(cell.value) : update }]
    },
    useRef: value => useSlot(() => ({ current: value })),
    useId: () => useSlot(() => `test-${nextId++}`),
    useCallback(callback, deps) {
      const cell = useSlot(() => ({}))
      if (dependencies(cell, deps)) cell.callback = callback
      return cell.callback
    },
    useEffect(effect, deps) {
      const cell = useSlot(() => ({}))
      if (dependencies(cell, deps)) effects.push(() => {
        cell.cleanup?.()
        cell.cleanup = effect()
      })
    },
  }
  const compiled = { exports: {} }
  load(id => id === 'react' ? hooks : require(id), compiled)
  const mockedWindow = new EventTarget()
  const previousWindow = globalThis.window
  globalThis.window = mockedWindow
  testContext.after(() => {
    for (const cells of frames.values()) for (const cell of cells) cell?.cleanup?.()
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  })
  const render = () => {
    const visited = new Set()
    const expand = (node, path) => {
      if (Array.isArray(node)) return node.map((child, i) => expand(child, `${path}/${child?.key ?? i}`))
      if (!React.isValidElement(node)) return node
      if (typeof node.type === 'function') {
        const identity = `${path}/${node.type.name}:${node.key ?? ''}`
        visited.add(identity)
        if (!frames.has(identity)) frames.set(identity, [])
        frame = frames.get(identity)
        slot = 0
        return expand(node.type(node.props), identity)
      }
      if (node.props.children === undefined) return node
      const children = expand(node.props.children, `${path}/${String(node.type)}`)
      return Array.isArray(children) ? React.cloneElement(node, {}, ...children) : React.cloneElement(node, {}, children)
    }
    const tree = expand(h(compiled.exports[name], props), 'root')
    for (const [id, cells] of frames) {
      if (!visited.has(id)) {
        for (const cell of cells) cell?.cleanup?.()
        frames.delete(id)
      }
    }
    effects.splice(0).forEach(effect => effect())
    return tree
  }
  return { render, markup: () => renderToStaticMarkup(render()), focus: () => mockedWindow.dispatchEvent(new Event('focus')),
    ApiError: compiled.exports.SettingsApiError }
}

const findAll = (node, predicate) => React.Children.toArray(node).flatMap(child => !React.isValidElement(child) ? []
  : [...(predicate(child) ? [child] : []), ...findAll(child.props.children, predicate)])
const find = (tree, predicate) => {
  const matches = findAll(tree, predicate)
  assert.equal(matches.length, 1)
  return matches[0].props
}
const button = (page, label) => find(page.render(), node => node.type === 'button' && (node.props['aria-label'] ?? node.props.children) === label)
const radio = (page, value) => find(page.render(), node => node.type === 'input' && node.props.type === 'radio' && node.props.value === value)
const form = page => find(page.render(), node => node.type === 'form')
const change = (page, value) => find(page.render(), node => node.type === 'input' && node.props.dir === 'ltr').onChange({ currentTarget: { value } })
const submit = page => form(page).onSubmit({ preventDefault() {} })
const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

for (const locale of ['en', 'zh-CN']) {
  const zh = locale.startsWith('zh')
  const t = settingsTranslator(locale)
  test(`computer settings markup and editable/readonly controls (${locale})`, async context => {
    let reads = 0
    let writable = true
    const api = { getComputerSettings: async () => {
      reads++
      return { ...computer, configWritable: writable,
        permissions: { ...computer.permissions, error: 'Session probe detail' }, runtime: { ...computer.runtime, error: 'CLI probe detail' },
        grants: { ...grants, persistentAvailable: false, apps: [] } }
    } }
    const page = mount(context, 'ComputerSettingsSection', { api, locale })
    assert.match(page.markup(), zh ? /正在加载设置/ : /Loading settings/)
    assert.equal(button(page, t('settings.refresh')).disabled, true)
    await tick()
    const markup = page.markup()
    for (const value of ['Esc', '@oai/sky', '0.7.26', 'codex.exe', 'paint.exe', '#7c3aed', 'Session probe detail', 'CLI probe detail']) {
      assert.ok(markup.includes(value), value)
    }
    for (const key of ['permissions', 'desktop', 'capture', 'privileges', 'stop', 'grants', 'always', 'session', 'emptyApps', 'filter', 'appearance', 'accentEffective', 'localAssetsHelp']) {
      assert.ok(markup.includes(t(`settings.computer.${key}`)), key)
    }
    assert.ok(markup.includes(t('settings.persistentUnavailable')))
    assert.equal(findAll(page.render(), node => node.props.role === 'alert').length, 2)
    assert.equal(button(page, t('settings.computer.overlay')).disabled, false)
    assert.equal(button(page, t('settings.computer.overlay'))['aria-checked'], true)
    assert.equal(button(page, t('settings.computer.accent.violet'))['aria-pressed'], true)
    assert.equal(button(page, t('settings.save')).disabled, true)
    assert.equal(button(page, t('settings.refresh')).disabled, false)
    writable = false
    page.focus()
    await tick()
    assert.equal(reads, 2)
    assert.ok(page.markup().includes(t('settings.readOnly')))
    for (const key of ['overlay', 'localAssets', 'hostAppearance', 'accent.blue', 'accentDefault']) {
      assert.equal(button(page, t(`settings.computer.${key}`)).disabled, true, key)
    }
    assert.equal(find(page.render(), node => node.type === 'input').disabled, true)
    assert.equal(button(page, t('settings.revokeTarget', { target: 'Paint' })).disabled, false)
  })

  test(`browser settings markup and editable/readonly controls (${locale})`, async context => {
    let writable = true
    const api = { getBrowserSettings: async () => ({ ...browser, configWritable: writable,
      config: { ...browser.config, availableBackends: 'custom-engine' },
      grants: { ...grants, persistentAvailable: false, sites: [], browserAccess: { ...grants.browserAccess, always: false, activeSessions: 0 } } }) }
    const page = mount(context, 'BrowserSettingsSection', { api, locale })
    page.render()
    await tick()
    const markup = page.markup()
    for (const value of ['@oai/browser-desktop', '0.1.1', '26.1120.6357.1', 'Microsoft Edge', 'Google Chrome', 'com.openai.codexextension', 'Default', '1.2.3', 'https://session.test']) {
      assert.ok(markup.includes(value), value)
    }
    for (const key of ['backend', 'backend.chrome', 'backend.edge', 'backend.chrome,edge', 'backend.iab', 'diagnostics', 'pipes', 'workers', 'nativeHost.fallback', 'extensions.empty', 'extensionEnabled', 'extensionDisabled', 'diagnostic.installBrowser', 'access', 'access.notAlways', 'always', 'session', 'emptySites']) {
      assert.ok(markup.includes(t(`settings.browser.${key}`)), key)
    }
    assert.ok(markup.includes(t('settings.persistentUnavailable')))
    assert.equal(button(page, t('settings.revokeTarget', { target: t('settings.browser.access') })).disabled, true)
    assert.equal(button(page, t('settings.revokeTarget', { target: 'Session site' })).disabled, false)
    assert.equal(radio(page, 'custom').checked, true)
    assert.equal(radio(page, 'edge').disabled, false)
    assert.equal(button(page, t('settings.save')).disabled, true)
    writable = false
    button(page, t('settings.refresh')).onClick()
    await tick()
    assert.ok(page.markup().includes(t('settings.readOnly')))
    for (const option of ['chrome', 'edge', 'chrome,edge', 'custom']) assert.equal(radio(page, option).disabled, true)
    assert.equal(find(page.render(), node => node.type === 'input' && node.props.dir === 'ltr').disabled, true)
  })
}

test('computer revocation guards reentry, renders returned grants and refreshes the snapshot', async context => {
  const pending = deferred()
  const revocations = []
  let reads = 0
  const page = mount(context, 'ComputerSettingsSection', { api: {
    getComputerSettings: async () => {
      reads++
      return reads === 1 ? computer : { ...computer, grants: { ...grants, apps: [] } }
    },
    revokeGrant: async grant => { revocations.push(grant); return pending.promise },
  } })
  page.render()
  await tick()
  const first = button(page, 'Revoke access for Notepad')
  first.onClick()
  first.onClick()
  assert.equal(button(page, 'Revoke access for Paint').disabled, true)
  assert.deepEqual(revocations, [{ kind: 'app', id: 'notepad.exe' }])
  pending.resolve({ ok: true, grants: { ...grants, apps: [] } })
  await tick()
  assert.equal(reads, 2)
  assert.match(page.markup(), /role="status">Access revoked/)
  assert.doesNotMatch(page.markup(), /Revoke access for Notepad/)
  assert.equal(button(page, 'Revoke access for Paint').disabled, false)
})

test('browser revokes by origin and enables browser-access revocation for a session-only grant', async context => {
  let current = { ...grants, browserAccess: { ...grants.browserAccess, always: false, activeSessions: 1 } }
  const revocations = []
  const page = mount(context, 'BrowserSettingsSection', { api: {
    getBrowserSettings: async () => ({ ...browser, grants: current }),
    revokeGrant: async grant => {
      revocations.push(grant)
      if (grant.kind === 'browserAccess') current = { ...current, browserAccess: { ...current.browserAccess, activeSessions: 0 } }
      if (grant.kind === 'site' && grant.origin === 'https://example.test') current = { ...current, sites: [] }
      if (grant.kind === 'site' && grant.origin === 'https://session.test') throw new page.ApiError(500, 'INTERNAL_ERROR', 'Write failed.')
      return { ok: true, grants: current }
    },
  } })
  page.render()
  await tick()
  const access = 'Revoke access for External browser access'
  assert.equal(button(page, access).disabled, false)
  button(page, access).onClick()
  await tick()
  assert.equal(button(page, access).disabled, true)
  button(page, 'Revoke access for Example').onClick()
  await tick()
  assert.match(page.markup(), /role="status">Access revoked/)
  assert.doesNotMatch(page.markup(), /Revoke access for Example/)
  button(page, 'Revoke access for Session site').onClick()
  await tick()
  assert.equal(button(page, 'Revoke access for Session site').disabled, false)
  assert.match(page.markup(), /role="alert".*Could not revoke access.*Write failed/)
  assert.doesNotMatch(page.markup(), /Access revoked/)
  assert.deepEqual(revocations, [{ kind: 'browserAccess' }, { kind: 'site', origin: 'https://example.test' }, { kind: 'site', origin: 'https://session.test' }])
})

test('computer writes the appearance, switches, and validated custom and default accent patches', async context => {
  let snapshot = computer
  let config = savedConfig
  const patches = []
  let callbacks = 0
  const page = mount(context, 'ComputerSettingsSection', { onConfigSaved: () => { callbacks++ }, api: {
    getComputerSettings: async () => snapshot,
    saveConfig: async patch => {
      patches.push(patch)
      config = { ...config, appearance: patch.appearance ?? config.appearance,
        assets: { ...config.assets, ...patch.assets }, computer: { overlay: { ...config.computer.overlay, ...patch.computer?.overlay } } }
      snapshot = { ...snapshot, config: { ...snapshot.config, appearance: config.appearance, useLocalCodexAssets: config.assets.useLocalCodexAssets,
        overlay: { ...snapshot.config.overlay, ...config.computer.overlay, effectiveAccentColor: config.computer.overlay.accentColor ?? '#0285ff' } } }
      return { ok: true, config }
    },
  } })
  page.render()
  await tick()
  button(page, 'Follow host').onClick()
  await tick()
  assert.equal(button(page, 'Follow host')['aria-pressed'], true)
  button(page, 'Desktop status bar overlay').onClick()
  await tick()
  assert.equal(button(page, 'Desktop status bar overlay')['aria-checked'], false)
  button(page, 'Use local Codex assets').onClick()
  await tick()
  assert.equal(button(page, 'Use local Codex assets')['aria-checked'], true)
  change(page, '#12')
  assert.match(page.markup(), /aria-invalid="true".*Enter a six-digit hex color/)
  assert.equal(button(page, 'Save').disabled, true)
  submit(page)
  change(page, ' #10A37F ')
  assert.equal(button(page, 'Save').disabled, false)
  submit(page)
  await tick()
  assert.equal(button(page, 'Teal')['aria-pressed'], true)
  button(page, 'Amber').onClick()
  await tick()
  assert.equal(button(page, 'Amber')['aria-pressed'], true)
  button(page, 'Follow default').onClick()
  await tick()
  assert.equal(button(page, 'Follow default')['aria-pressed'], true)
  assert.match(page.markup(), /Effective color.*#0285ff/)
  assert.deepEqual(patches, [{ appearance: 'host' }, { computer: { overlay: { enabled: false } } },
    { assets: { useLocalCodexAssets: true } }, { computer: { overlay: { accentColor: '#10a37f' } } },
    { computer: { overlay: { accentColor: '#e25507' } } }, { computer: { overlay: { accentColor: null } } }])
  assert.equal(callbacks, patches.length)
})

test('browser custom save reflects only accepted config, then refreshes and calls the bridge', async context => {
  const patches = []
  const order = []
  let availableBackends = 'chrome'
  let rejection
  const page = mount(context, 'BrowserSettingsSection', {
    locale: 'zh', onConfigSaved: () => { order.push('bridge') }, api: {
      getBrowserSettings: async () => { order.push('read'); return { ...browser, config: { ...browser.config, availableBackends } } },
      saveConfig: async patch => {
        patches.push(patch)
        order.push('save')
        if (rejection) throw rejection
        availableBackends = patch.browser.availableBackends
        return { ok: true, config: { ...savedConfig, browser: { availableBackends } } }
      },
    },
  })
  page.render()
  await tick()
  rejection = new page.ApiError(409, 'CONFIG_REJECTED', 'Overridden by policy.')
  radio(page, 'custom').onChange()
  change(page, ' edge, IAB, custom.backend ')
  submit(page)
  await tick()
  assert.match(page.markup(), /role="alert".*更高优先级.*Overridden by policy/)
  assert.doesNotMatch(page.markup(), /设置已保存/)
  for (const [status, code, message] of [[503, 'CONFIG_READ_ONLY', /不允许写入/], [400, 'INVALID_ARGUMENT', /无效的配置值/]]) {
    rejection = new page.ApiError(status, code)
    submit(page)
    await tick()
    assert.match(page.markup(), message)
    assert.doesNotMatch(page.markup(), /设置已保存/)
  }
  rejection = null
  submit(page)
  await tick()
  assert.match(page.markup(), /role="status">设置已保存/)
  assert.equal(button(page, '保存').disabled, true)
  assert.deepEqual(patches, Array.from({ length: 4 }, () => ({ browser: { availableBackends: 'edge,custom.backend' } })))
  assert.deepEqual(order, ['read', 'save', 'save', 'save', 'save', 'read', 'bridge'])
})

test('a saved config stays visible if the refreshed snapshot fails and retry recovers', async context => {
  let reads = 0
  let callbacks = 0
  const page = mount(context, 'BrowserSettingsSection', { onConfigSaved: () => { callbacks++ }, api: {
    getBrowserSettings: async () => {
      if (++reads === 2) throw new SettingsApiError(404, 'HTTP_404')
      return { ...browser, config: { ...browser.config, availableBackends: reads === 1 ? 'chrome' : 'edge' } }
    },
    saveConfig: async () => ({ ok: true, config: { ...savedConfig, browser: { availableBackends: 'edge' } } }),
  } })
  page.render()
  await tick()
  radio(page, 'edge').onChange()
  submit(page)
  await tick()
  assert.equal(callbacks, 1)
  assert.equal(radio(page, 'edge').checked, true)
  assert.match(page.markup(), /role="status">Settings saved/)
  assert.match(page.markup(), /role="alert".*Could not refresh settings.*HTTP 404/)
  button(page, 'Retry').onClick()
  await tick()
  assert.equal(reads, 3)
  assert.doesNotMatch(page.markup(), /Could not refresh settings/)
})

test('component styles use namespaced classes and inherit theme tokens', () => {
  const text = readFileSync(new URL('../client/src/settings/settings.css', import.meta.url), 'utf8')
  assert.ok([...text.matchAll(/\.([a-z][\w-]*)/g)].every(([, name]) => name.startsWith('cxu-')))
  assert.doesNotMatch(text, /--dsw-[\w-]+\s*:/)
  assert.match(text, /var\(--dsw-alias-state-error-primary, /)
  assert.match(text, /var\(--dsw-radius-md, /)
})
