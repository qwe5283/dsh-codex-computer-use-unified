import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { build } from 'esbuild'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const root = fileURLToPath(new URL('../', import.meta.url))
const script = path.join(root, 'scripts/build-client.mjs')
const outfile = path.join(root, 'lib/client.js')
const cursorFile = path.join(root, 'assets/browser-cursor.png')
const h = React.createElement
const tick = () => new Promise(resolve => setImmediate(resolve))

function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`)
}

function loadFactory(globals = {}) {
  let registration
  const source = readFileSync(outfile, 'utf8')
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(value) { registration = value } } },
    ...globals,
  }, { filename: outfile })
  assert.equal(registration?.id, 'dsh-codex-computer-use-unified')
  assert.equal(typeof registration?.factory, 'function')
  const requests = []
  const jsx = (type, props) => ({ type, props })
  const client = registration.factory(specifier => {
    requests.push(specifier)
    if (specifier === 'react') return {
      Fragment: Symbol('Fragment'),
      useSyncExternalStore: (subscribe, snapshot) => {
        const unsubscribe = subscribe(() => {})
        unsubscribe()
        return snapshot()
      },
    }
    if (specifier === 'react/jsx-runtime') return { Fragment: Symbol('Fragment'), jsx, jsxs: jsx }
    throw new Error(`Unexpected client runtime dependency: ${specifier}`)
  })
  assert.deepEqual([...new Set(requests)].sort(), ['react', 'react/jsx-runtime'])
  assert.deepEqual(Array.from(client.inject), ['slots', 'locale'])
  return { source, client }
}

function mountClient({ config = { version: 1 }, dark = false, sidebar = false } = {}) {
  let active = 'zh'
  let accent = '#EC9010'
  const requests = []
  const configFailures = []
  const observers = new Set()
  const stores = new Set()
  const styles = new Set()
  const slots = new Map()
  const tabSlots = new Map()
  const definitions = new Map()
  const featureSlots = new Map()
  const localeRegistrations = new Map()
  const cleanup = []
  const canvas = { clearRect() {}, fillRect() {}, getImageData: () => ({ data: [15, 110, 32, 255] }) }
  const document = {
    baseURI: 'https://dsh.test/workspace/',
    documentElement: {},
    body: { hasAttribute: name => name === 'data-ds-dark-theme' && dark },
    head: { append: style => styles.add(style) },
    createElement(tag) {
      if (tag === 'canvas') return { getContext: () => canvas }
      assert.equal(tag, 'style')
      const style = { dataset: {}, remove: () => assert.ok(styles.delete(style)) }
      return style
    },
  }
  const { client } = loadFactory({
    AbortController, URL, document, setTimeout,
    CSS: { supports: () => true },
    getComputedStyle: () => ({ getPropertyValue: key => key === '--dsw-alias-border-selected' ? accent : '' }),
    MutationObserver: class {
      constructor(listener) { this.listener = listener }
      observe() { observers.add(this.listener) }
      disconnect() { assert.ok(observers.delete(this.listener)) }
    },
    async fetch(url, options) {
      requests.push({ pathname: url.pathname, options })
      if (url.pathname.endsWith('/ui-config/v1')) {
        const failure = configFailures.shift()
        if (failure instanceof Error) throw failure
        if (failure) return { ok: false, status: failure }
        return { ok: true, async json() { return config } }
      }
      assert.ok(url.pathname.endsWith('/ui-state/v1'), `Unexpected request path: ${url.pathname}`)
      return { ok: true }
    },
  })
  const ctx = {
    effect(setup) { cleanup.push(setup()) },
    locale: {
      register(namespace, resources) {
        localeRegistrations.set(namespace, resources)
        return () => assert.ok(localeRegistrations.delete(namespace))
      },
      getSnapshot: () => ({ active }),
      resolveText: text => text[active] ?? text.en,
      subscribe(listener) {
        assert.equal(this, ctx.locale)
        stores.add(listener)
        return () => assert.ok(stores.delete(listener))
      },
    },
    slots: {
      inject(name, register) {
        assert.ok(['tool.call.toolview', 'sidebar.right.pane.tab', 'sidebar.right.pane.tab.title', 'conversation.composer', 'settings.section', 'settings.section.icon'].includes(name))
        return register()
      },
      register(options, view) {
        const isTool = options.name === 'tool.call.toolview'
        const isTab = options.name.startsWith('sidebar.right.pane.tab')
        const registry = isTool ? slots : isTab ? tabSlots : featureSlots
        const key = isTool ? options.key : options.id ? `${options.name}:${options.id}` : options.name
        registry.set(key, { options, view })
        const close = () => assert.ok(registry.delete(key))
        if (!isTab) cleanup.push(close)
        return isTab ? close : undefined
      },
    },
  }
  if (sidebar) ctx.inject = (requires, callback) => {
    assert.deepEqual(Array.from(requires), ['sidebarRight', 'sidebarRightTabs'])
    callback({ ...ctx, sidebarRight: { openTab() {} }, sidebarRightTabs: {
      register(definition) {
        definitions.set(definition.id, definition)
        return () => assert.ok(definitions.delete(definition.id))
      },
    } })
  }
  assert.equal(client.apply(ctx), undefined)

  return {
    requests, styles, localeRegistrations, slots, tabSlots, featureSlots, definitions, observers, stores,
    refreshConfig(next, ...failures) {
      config = next
      configFailures.push(...failures)
      return featureSlots.get('settings.section:cxu-computer').view({}).props.onConfigSaved()
    },
    switchLocale(locale) { active = locale; stores.forEach(listener => listener()) },
    switchTheme(color) { dark = !dark; accent = color; observers.forEach(listener => listener()) },
    dispose() { cleanup.reverse().forEach(dispose => dispose()) },
  }
}

function viewProps(client, overrides) {
  const toolName = overrides?.toolName ?? 'codex_computer_action'
  const { view } = client.slots.get(toolName)
  return view({
    phase: 'result', block: {}, callId: 'call-1', toolName,
    useDisclosure: () => ({ expanded: true, toggle() {} }),
    loadImage: async ref => `blob:${ref.attachmentId}`,
    ...overrides,
  }).props
}

async function loadActivityBundle() {
  const { outputFiles: [{ text: source }] } = await build({
    absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
    loader: { '.png': 'dataurl' }, external: ['react', 'react/jsx-runtime'],
    stdin: { resolveDir: root, contents: `
      export * from './client/src/computer/ActivityRow';
      export * from './client/src/computer/ComputerToolView';
      export * from './client/src/browser/BrowserToolView';
    ` },
  })
  const bundle = { exports: {} }
  new Function('require', 'module', source)(createRequire(import.meta.url), bundle)
  return bundle.exports
}

function renderMarkup(component, props) {
  const warn = console.error
  console.error = (message, ...args) => {
    if (typeof message === 'string' && message.startsWith('Warning: useLayoutEffect does nothing on the server')) return
    warn(message, ...args)
  }
  try {
    return renderToStaticMarkup(h(component, props))
  } finally {
    console.error = warn
  }
}

test('build emits a valid external-React DSH-native client module without sprite or local-asset bridge', () => {
  run([script])
  run(['--check', outfile])
  const { source } = loadFactory()
  assert.match(source, /window\.__ModuleLoader__\.load\(/)
  for (const key of ['conversation.composer', 'conversation.approval.card', 'conversation.images.content', 'settings.section', 'settings.section.icon', 'cxu-computer', 'cxu-browser']) {
    assert.ok(source.includes(`"${key}"`), `Missing Client registration or factory slot: ${key}`)
  }
  assert.match(source, /\.cxu-root/)
  assert.match(source, /--cxu-accent:\s*#0285ff/)
  assert.match(source, /--dsw-alias-label-primary/)
  assert.match(source, /--dsh-content-font-size-secondary/)
  assert.match(source, /font-family:\s*inherit/)
  assert.match(source, /\.cxu-io-card/)
  assert.match(source, /\.cxu-inspect-button/)
  assert.doesNotMatch(source, /data-appearance/)
  assert.doesNotMatch(source, /local-asset\/v1|computer-sprite|cxu-computer-hold|cxu-shimmer-cadenced/)
  assert.doesNotMatch(source, /react\.production|react\.development|__SECRET_INTERNALS|--dsw-[\w-]+\s*:/)
  assert.doesNotMatch(source, /tool\.call\.images|ComputerUseCard|click-circle|ripple/)
  assert.match(source, /browser-agent-cursor-overlay/)
  assert.match(source, /aspect-ratio:\s*18\s*\/\s*11/)
  assert.doesNotMatch(source, /OpenAISans|WindowsApps|openai\.com|\.research\/|webview\/assets\/|computer\.[\da-f]{8,}\.webp|codex-gzip/i)
  assert.equal(existsSync(path.join(root, 'assets/computer-sprite.png')), false)
  assert.equal(existsSync(path.join(root, 'scripts/generate-computer-sprite.mjs')), false)
  const embedded = [...source.matchAll(/data:[\w/+.-]+;base64,([\w+/=]+)/g)]
  const images = embedded.map(match => Buffer.from(match[1], 'base64'))
  assert.equal(images.length, 1)
  assert.ok(images[0].equals(readFileSync(cursorFile)))
})

test('client registers nine wire keys at priority -1 and disposes styles, subscriptions and slots without a sidebar', async () => {
  const client = mountClient()
  assert.deepEqual([...client.slots.keys()], [
    'codex_computer_read', 'codex_computer_action', 'codex_computer_js', 'codex_computer_status', 'codex_computer_stop',
    'codex_browser_setup', 'codex_browser_status', 'codex_browser_stop', 'codex_browser_js',
  ])
  assert.equal(client.slots.get('codex_browser_js').options.inject('example-session').sessionId, 'example-session')
  assert.equal(client.tabSlots.size, 0)
  for (const [key, { options, view }] of client.slots) {
    assert.equal(options.name, 'tool.call.toolview')
    assert.equal(options.key, key)
    assert.equal(options.priority, -1)
    assert.equal(options.locale, 'cxu-unified')
    assert.equal(Object.hasOwn(options, 'children'), false)
    assert.equal(typeof view, 'function')
  }
  const { en, zh } = client.localeRegistrations.get('cxu-unified')
  assert.deepEqual(Object.keys(en), Object.keys(zh))
  assert.equal(en['activity.click.active'], 'Clicking')
  assert.equal(zh['activity.click.active'], '正在点击')
  assert.equal(en['activity.inspect'], 'Inspect')
  assert.equal(zh['activity.inspect'], '查看')
  const composer = client.featureSlots.get('conversation.composer')
  assert.equal(composer.options.priority, -1)
  assert.equal(composer.options.select({ pendingInteraction: null }), null)
  const { resolveText } = composer.options.inject()
  assert.equal(resolveText({ en: 'yes', zh: '是' }), '是')
  assert.equal(composer.view({ resolveText }).props.locale, 'zh')
  for (const [id, order, label] of [['cxu-computer', 60, '电脑操控'], ['cxu-browser', 61, '浏览器操控']]) {
    const section = client.featureSlots.get(`settings.section:${id}`)
    assert.equal(section.options.order, order)
    assert.equal(section.options.label(), label)
    assert.equal(section.view({}).props.locale, 'zh')
    assert.equal(client.featureSlots.get(`settings.section.icon:${id}`).view({}).type, 'svg')
  }
  assert.equal(client.styles.size, 1)
  const [style] = client.styles
  assert.equal(style.dataset.cxuStyles, 'unified')
  assert.match(style.textContent, /\.cxu-io-card/)
  assert.match(style.textContent, /\.cxu-inspect-button/)
  assert.match(style.textContent, /\.cxu-settings-panel/)
  await tick()
  const [initial] = client.requests.filter(request => request.options.method === 'POST')
  assert.deepEqual(JSON.parse(initial.options.body), { locale: 'zh-CN', colorScheme: 'light', hostAccentColor: '#ec9010' })
  client.switchLocale('en')
  assert.equal(composer.view({ resolveText }).props.locale, 'en')
  assert.equal(client.featureSlots.get('settings.section:cxu-browser').options.label(), 'Browser use')
  client.switchTheme('rgb(15, 110, 32)')
  await tick()
  assert.deepEqual(JSON.parse(client.requests.at(-1).options.body), { locale: 'en', colorScheme: 'dark', hostAccentColor: '#0f6e20' })
  assert.ok(client.requests.every(request => request.options.credentials === 'same-origin'))
  assert.ok(client.requests.every(request => !request.pathname.includes('local-asset')))
  client.dispose()
  assert.ok(client.requests.every(request => request.options.signal.aborted))
  for (const resource of [client.styles, client.slots, client.featureSlots, client.observers, client.stores, client.localeRegistrations]) assert.equal(resource.size, 0)
})

test('optional sidebar registers the preview type and both tab seats without contributing to the guide', () => {
  const client = mountClient({ sidebar: true })
  const id = 'dsh-codex-computer-use-unified.browser-preview'
  const definition = client.definitions.get(id)
  assert.equal(definition.kind, 'cxu-browser-preview')
  assert.equal(definition.priority, 'extension')
  assert.equal(definition.multiple, false)
  assert.equal(definition.title(), '浏览器预览')
  assert.equal(definition.guide, undefined)
  assert.deepEqual([...client.tabSlots.keys()], ['sidebar.right.pane.tab', 'sidebar.right.pane.tab.title'])
  for (const { options } of client.tabSlots.values()) assert.equal(options.key, id)
  client.switchLocale('en')
  assert.equal(definition.title(), 'Browser preview')
  client.dispose()
  assert.equal(client.tabSlots.size, 0)
  assert.equal(client.definitions.size, 0)
})

test('ui-bridge refreshes config with retries and never calls /cxu/local-asset/v1', async () => {
  const client = mountClient({ config: { version: 1 } })
  await tick()
  await client.refreshConfig({ version: 1 }, 404, new TypeError('network'), 404)
  assert.equal(client.requests.filter(request => request.pathname.endsWith('/ui-config/v1')).length, 5)
  assert.equal(client.requests.some(request => request.pathname.includes('local-asset')), false)
  client.dispose()
})

test('toolview maps streamed and replayed calls, preserves errors, deduplicates durable screenshot references, and forwards inspect/renderFactorySlot', async () => {
  const client = mountClient()
  const inspect = () => {}
  const renderFactorySlot = () => null
  const read = { text: key => ({ action: 'scroll', app: 'Notepad' })[key], value: key => ({ scroll_y: -4 })[key] }
  const active = viewProps(client, { phase: 'preparing', block: { args: read }, inspect, renderFactorySlot })
  assert.equal(active.state, 'active')
  assert.equal(active.title, '电脑操控')
  assert.equal(active.summary, '正在 Notepad 中向上滚动')
  assert.equal(active.details.args.scroll_y, -4)
  assert.equal(active.expanded, true)
  assert.equal(active.inspect, inspect)
  assert.equal(active.renderFactorySlot, renderFactorySlot)
  const start = viewProps(client, { phase: 'start', block: { args: { action: 'launch_app', app: 'notepad.exe' }, argsRaw: '{"reason":"test"}' } })
  assert.equal(start.summary, '正在打开 应用')
  assert.equal(start.details.args.reason, 'test')
  const frame = { attachmentId: 'image-1', mediaType: 'image/png', bytes: 100, width: 64, height: 32 }
  const second = { ...frame, attachmentId: 'image-2' }
  const row = viewProps(client, { block: {
    call: { argsRaw: '{"action":"get_window_state"}' },
    meta: { cxu: { version: 1, surface: 'computer', action: 'get_window_state', status: 'completed', frameRef: frame, app: 'Notepad' } },
    content: [{ type: 'text', text: 'Result' }, { type: 'image', attachment: frame }, { type: 'image', attachment: second }],
  } })
  assert.equal(row.summary, '已查看 Notepad')
  assert.equal(row.state, 'completed')
  assert.equal(row.details.args.action, 'get_window_state')
  assert.equal(row.details.resultText, 'Result')
  assert.deepEqual(Array.from(row.details.images, image => image.id), ['image-1', 'image-2'])
  assert.equal(await row.loadImage(row.details.images[0].attachment), 'blob:image-1')
  const error = viewProps(client, { block: {
    argsRaw: '{oops', call: { argsRaw: '{"action":"get_state"}' }, isError: true,
    meta: { cxu: { version: 2, surface: 'computer', action: 'click', status: 'completed', frameRef: frame } },
    error: { code: 'denied', reason: 'Site denied\nsecond line' },
  } })
  assert.equal(error.state, 'failed')
  assert.equal(error.summary, 'Site denied')
  assert.equal(error.details.errorText, 'Site denied\nsecond line')
  assert.equal(error.details.images.length, 0)
  const errorFallback = viewProps(client, { block: {
    call: { argsRaw: '{"action":"get_state"}' }, isError: true,
  } })
  assert.equal(errorFallback.state, 'failed')
  assert.equal(errorFallback.summary, '查看失败')
  const cancelled = viewProps(client, { block: { error: { code: 'interrupted' } }, t: key => key === 'activity.stopped' ? '已停止' : key })
  assert.equal(cancelled.state, 'cancelled')
  assert.equal(cancelled.summary, '已停止')
  client.dispose()
})

test('computer toolviews read semantic titles, display codex_computer_js code directly, and derive wire actions', () => {
  const client = mountClient()
  const scriptCode = 'const win = await sky.activeWindow();\nnodeRepl.write(win.title);'
  for (const phase of ['preparing', 'start']) {
    const row = viewProps(client, { phase, toolName: 'codex_computer_js', block: { args: {
      text: key => key === 'title' ? '  整理发布说明  ' : key === 'code' ? scriptCode : undefined,
    } } })
    assert.equal(row.state, 'active')
    assert.equal(row.summary, '整理发布说明')
    assert.equal(row.details.args, scriptCode)
  }
  const replay = viewProps(client, { toolName: 'codex_computer_js', block: {
    call: { argsRaw: JSON.stringify({ title: '整理发布说明', code: scriptCode }) },
    meta: { cxu: { version: 1, surface: 'computer', action: 'js', status: 'completed', title: '整理发布说明' } },
  } })
  assert.equal(replay.summary, '整理发布说明')
  assert.equal(replay.state, 'completed')
  assert.equal(replay.details.args, scriptCode)
  const noCode = viewProps(client, { phase: 'start', toolName: 'codex_computer_js', block: { args: { title: 'Check files' } } })
  assert.deepEqual({ ...noCode.details.args }, { title: 'Check files' })
  const failed = viewProps(client, { toolName: 'codex_computer_js', block: { args: { title: '整理发布说明' }, isError: true } })
  assert.equal(failed.summary, '整理发布说明（失败）')
  assert.equal(failed.state, 'failed')
  client.switchLocale('en')
  const objectTitle = viewProps(client, { phase: 'start', toolName: 'codex_computer_js', block: { args: { title: 'Check files' } } })
  assert.equal(objectTitle.summary, 'Check files')
  const status = viewProps(client, { phase: 'preparing', toolName: 'codex_computer_status', block: {} })
  assert.equal(status.summary, 'Checking computer use status')
  const stop = viewProps(client, { phase: 'start', toolName: 'codex_computer_stop', block: {} })
  assert.equal(stop.summary, 'Stopping computer use')
  const js = viewProps(client, { phase: 'start', toolName: 'codex_computer_js', block: {} })
  assert.equal(js.summary, 'Using the computer')
  const browserSetup = viewProps(client, { phase: 'result', toolName: 'codex_browser_setup', block: {
    call: { argsRaw: '{"browser_id":"edge"}' },
    content: [{ type: 'text', text: 'Connected' }],
  } })
  assert.equal(browserSetup.title, 'Browser use')
  assert.equal(browserSetup.summary, 'Connected to the browser')
  assert.deepEqual({ ...browserSetup.details.args }, { browser_id: 'edge' })
  client.dispose()
})

test('ActivityRow renders DSH native ioCard, raw multiline code, conversation.images.content factory, fallback thumbnails, and hover inspect pill', async () => {
  const { ActivityRow, ComputerToolView } = await loadActivityBundle()
  const attachment = { attachmentId: 'shot-1', mediaType: 'image/png', bytes: 1200, width: 800, height: 600 }
  const loadImage = async ref => `blob:${ref.attachmentId}`
  const factoryCalls = []
  const renderFactorySlot = (name, input) => {
    factoryCalls.push({ name, input })
    return h('div', { 'data-native-gallery': name, 'data-align': input.align }, `${input.images.length} images`)
  }
  const inspect = () => {}

  // Collapsed state must NOT call renderFactorySlot or render inspect button
  const collapsedHtml = renderMarkup(ActivityRow, {
    state: 'completed', locale: 'zh', summary: '已查看 Notepad', expanded: false,
    details: { args: { action: 'get_state' }, images: [{ id: 'shot-1', attachment }] },
    loadImage, renderFactorySlot, inspect,
  })
  assert.equal(factoryCalls.length, 0)
  assert.match(collapsedHtml, /cxu-activity-leading/)
  assert.match(collapsedHtml, /cxu-activity-title[^>]*>电脑操控</)
  assert.match(collapsedHtml, /cxu-activity-sep/)
  assert.match(collapsedHtml, /cxu-activity-summary[^>]*>已查看 Notepad</)
  assert.doesNotMatch(collapsedHtml, /cxu-inspect-button/)
  assert.doesNotMatch(collapsedHtml, /data-appearance/)

  // Expanded state with renderFactorySlot and inspect invokes conversation.images.content & renders inspect pill
  const expandedHtml = renderMarkup(ComputerToolView, {
    phase: 'result', toolName: 'codex_computer_js', callId: 'call-js-1',
    useDisclosure: () => ({ expanded: true, toggle() {} }),
    loadImage, renderFactorySlot, inspect,
    block: {
      call: { argsRaw: JSON.stringify({ title: '检查窗口', code: 'const a = 1;\nreturn a + 1;' }) },
      content: [{ type: 'text', text: '2' }, { type: 'image', attachment }],
    },
  })
  assert.equal(factoryCalls.length, 1)
  assert.equal(factoryCalls[0].name, 'conversation.images.content')
  assert.equal(factoryCalls[0].input.align, 'start')
  assert.equal(factoryCalls[0].input.loadImage, loadImage)
  assert.deepEqual(factoryCalls[0].input.images, [{ attachment }])
  assert.match(expandedHtml, /cxu-io-card/)
  assert.match(expandedHtml, /cxu-io-label">Input<\/span><span class="cxu-io-text">const a = 1;\nreturn a \+ 1;<\/span>/)
  assert.match(expandedHtml, /cxu-io-divider/)
  assert.match(expandedHtml, /cxu-io-label">Output<\/span><span class="cxu-io-text">2<\/span>/)
  assert.match(expandedHtml, /cxu-image-body[^>]*><div data-native-gallery="conversation\.images\.content" data-align="start">1 images<\/div><\/div>/)
  assert.match(expandedHtml, /class="cxu-inspect-button"[^>]*>.*Inspect<\/button>/)

  const mixedProps = {
    state: 'completed', summary: 'Read Notepad', expanded: true, loadImage,
    details: { images: [
      { attachment, src: 'blob:valid-attachment' },
      { src: 'blob:inline' },
      { attachment: { ...attachment, bytes: 0 }, src: 'blob:invalid-attachment' },
    ] },
  }
  const thumbnailSources = html => [...html.matchAll(/<img class="cxu-detail-image" src="([^"]+)"/g)].map(([, src]) => src)
  const mixedGallery = renderMarkup(ActivityRow, { ...mixedProps, renderFactorySlot })
  assert.deepEqual(factoryCalls.at(-1).input.images, [{ attachment }])
  assert.match(mixedGallery, /data-native-gallery=/)
  assert.deepEqual(thumbnailSources(mixedGallery), ['blob:inline', 'blob:invalid-attachment'])

  const missingFactory = renderMarkup(ActivityRow, {
    ...mixedProps,
    renderFactorySlot: (_name, _input, options) => h(() => options?.fallback ?? null),
  })
  const allThumbnails = ['blob:valid-attachment', 'blob:inline', 'blob:invalid-attachment']
  assert.deepEqual(thumbnailSources(missingFactory), allThumbnails)
  assert.deepEqual(thumbnailSources(renderMarkup(ActivityRow, mixedProps)), allThumbnails)

  // Fallback without renderFactorySlot renders thumbnail button for src images and omits inspect when absent
  const fallbackHtml = renderMarkup(ActivityRow, {
    state: 'failed', locale: 'zh', summary: '超时失败', expanded: true,
    details: {
      errorText: '超时失败',
      images: [{ id: 'src-1', src: 'data:image/png;base64,AA==', width: 100, height: 80 }],
    },
  })
  assert.match(fallbackHtml, /data-state="failed"/)
  assert.match(fallbackHtml, /cxu-io-label">错误<\/span><span class="cxu-io-text" data-error="true">超时失败<\/span>/)
  assert.match(fallbackHtml, /cxu-detail-image-button/)
  assert.doesNotMatch(fallbackHtml, /cxu-inspect-button/)
})
