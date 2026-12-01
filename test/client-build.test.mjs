import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { crc32, inflateSync } from 'node:zlib'

const root = fileURLToPath(new URL('../', import.meta.url))
const script = path.join(root, 'scripts/build-client.mjs')
const outfile = path.join(root, 'lib/client.js')
const imageFile = path.join(root, 'assets/computer-sprite.png')
const cursorFile = path.join(root, 'assets/browser-cursor.png')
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
    if (specifier === 'react') return { useSyncExternalStore: (subscribe, snapshot) => {
      const unsubscribe = subscribe(() => {})
      unsubscribe()
      return snapshot()
    } }
    if (specifier === 'react/jsx-runtime') return { Fragment: Symbol('Fragment'), jsx, jsxs: jsx }
    throw new Error(`Unexpected client runtime dependency: ${specifier}`)
  })
  assert.deepEqual([...new Set(requests)].sort(), ['react', 'react/jsx-runtime'])
  assert.deepEqual(Array.from(client.inject), ['slots', 'locale'])
  return { source, client }
}

function mountClient({ config = { version: 1, appearance: 'codex', useLocalCodexAssets: false }, dark = false, rejectFonts = [], sidebar = false } = {}) {
  let active = 'zh'
  let accent = '#EC9010'
  const requests = []
  const configFailures = []
  const observers = new Set()
  const stores = new Set()
  const styles = new Set()
  const fonts = new Set()
  const urls = new Set()
  const slots = new Map()
  const tabSlots = new Map()
  const definitions = new Map()
  const featureSlots = new Map()
  const localeRegistrations = new Map()
  const cleanup = []
  class BrowserURL extends URL {
    static createObjectURL(blob) { urls.add(blob.url); return blob.url }
    static revokeObjectURL(url) { assert.ok(urls.delete(url), `Unexpected object URL cleanup for ${url}`) }
  }
  const canvas = { clearRect() {}, fillRect() {}, getImageData: () => ({ data: [15, 110, 32, 255] }) }
  const document = {
    baseURI: 'https://dsh.test/workspace/',
    documentElement: {},
    body: { hasAttribute: name => name === 'data-ds-dark-theme' && dark },
    head: { append: style => styles.add(style) },
    fonts,
    createElement(tag) {
      if (tag === 'canvas') return { getContext: () => canvas }
      assert.equal(tag, 'style')
      const style = { dataset: {}, remove: () => assert.ok(styles.delete(style)) }
      return style
    },
  }
  const { client } = loadFactory({
    AbortController, URL: BrowserURL, document, setTimeout,
    CSS: { supports: () => true },
    getComputedStyle: () => ({ getPropertyValue: key => key === '--dsw-alias-border-selected' ? accent : '' }),
    MutationObserver: class {
      constructor(listener) { this.listener = listener }
      observe() { observers.add(this.listener) }
      disconnect() { assert.ok(observers.delete(this.listener)) }
    },
    Image: class { async decode() {} },
    FontFace: class {
      constructor(family, _data, descriptors) { this.family = family; this.weight = descriptors.weight }
      async load() { return this }
    },
    async fetch(url, options) {
      const kind = url.searchParams.get('kind')
      requests.push({ pathname: url.pathname, kind, options })
      if (url.pathname.endsWith('/ui-config/v1')) {
        const failure = configFailures.shift()
        if (failure instanceof Error) throw failure
        if (failure) return { ok: false, status: failure }
        return { ok: true, async json() { return config } }
      }
      if (url.pathname.endsWith('/local-asset/v1')) {
        if (rejectFonts.includes(kind)) return { ok: false, status: 404 }
        return { ok: true, async blob() { return { url: 'blob:https://dsh.test/local-sprite' } }, async arrayBuffer() { return new ArrayBuffer(1) } }
      }
      assert.ok(url.pathname.endsWith('/ui-state/v1'))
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
    requests, styles, localeRegistrations, slots, tabSlots, featureSlots, definitions, observers, stores, urls, fonts,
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
  const { view } = client.slots.get('codex_computer_action')
  return view({
    phase: 'result', block: {}, callId: 'call-1', toolName: 'codex_computer_action',
    useDisclosure: () => ({ expanded: true, toggle() {} }),
    loadImage: async ref => `blob:${ref.attachmentId}`,
    ...overrides,
  }).props
}

test('build emits a valid external-React DSH client module with only original sprite and cursor data', () => {
  run([script])
  run(['--check', outfile])
  const { source } = loadFactory()
  assert.match(source, /window\.__ModuleLoader__\.load\(/)
  for (const key of ['conversation.composer', 'conversation.approval.card', 'settings.section', 'settings.section.icon', 'cxu-computer', 'cxu-browser']) {
    assert.ok(source.includes(`"${key}"`), `Missing Client registration: ${key}`)
  }
  assert.match(source, /\.cxu-root/)
  const hostBlock = /\.cxu-root\[data-appearance="host"\]\s*\{([^}]*)\}/.exec(source)
  assert.ok(hostBlock, 'Missing host appearance token block')
  assert.doesNotMatch(hostBlock[1], /--cxu-accent/, 'D22: host appearance must keep the plugin blue')
  assert.match(source, /--cxu-accent:\s*#0285ff/)
  assert.match(source, /@keyframes cxu-computer-hold/)
  assert.doesNotMatch(source, /react\.production|react\.development|__SECRET_INTERNALS|--dsw-[\w-]+\s*:/)
  assert.doesNotMatch(source, /tool\.call\.images|ComputerUseCard|click-circle|ripple/)
  assert.match(source, /browser-agent-cursor-overlay/)
  assert.match(source, /aspect-ratio:\s*18\s*\/\s*11/)
  assert.doesNotMatch(source, /OpenAISans|WindowsApps|openai\.com|\.research\/|webview\/assets\/|computer\.[\da-f]{8,}\.webp|codex-gzip/i)
  const embedded = [...source.matchAll(/data:[\w/+.-]+;base64,([\w+/=]+)/g)]
  const images = embedded.map(match => Buffer.from(match[1], 'base64'))
  assert.equal(images.length, 2)
  for (const path of [imageFile, cursorFile]) assert.ok(images.some(buffer => buffer.equals(readFileSync(path))))
})

test('sprite PNG has valid chunks, 180 populated white-alpha frames, and distinct animation stages', () => {
  const png = readFileSync(imageFile)
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  const idat = []
  let offset = 8
  let ended = false
  while (offset < png.length) {
    const length = png.readUInt32BE(offset)
    const body = png.subarray(offset + 4, offset + 8 + length)
    assert.equal(crc32(body), png.readUInt32BE(offset + 8 + length))
    const type = body.toString('ascii', 0, 4)
    const data = body.subarray(4)
    if (type === 'IHDR') {
      assert.equal(offset, 8)
      assert.equal(data.readUInt32BE(0), 2880)
      assert.equal(data.readUInt32BE(4), 64)
      assert.deepEqual([...data.subarray(8)], [8, 6, 0, 0, 0])
    }
    if (type === 'IDAT') idat.push(data)
    offset += length + 12
    if (type === 'IEND') { ended = true; break }
  }
  assert.ok(ended)
  assert.equal(offset, png.length)
  const stride = 2880 * 4 + 1
  const pixels = inflateSync(Buffer.concat(idat))
  assert.equal(pixels.length, 64 * stride)
  for (let y = 0; y < 64; y++) {
    assert.equal(pixels[y * stride], 0, 'generator uses unfiltered RGBA scanlines')
    for (let x = 0; x < 2880; x++) {
      assert.equal(pixels.readUIntBE(y * stride + 1 + x * 4, 3), 0xffffff)
    }
  }
  function frame(row, column) {
    return Buffer.from(Array.from({ length: 1024 }, (_, i) => pixels[(row * 32 + Math.floor(i / 32)) * stride + (column * 32 + i % 32) * 4 + 4]))
  }
  for (let row = 0; row < 2; row++) {
    for (let index = 0; index < 90; index++) {
      const alpha = frame(row, index)
      assert.ok(alpha.includes(0) && alpha.includes(255) && alpha.some(value => value > 0 && value < 255))
    }
  }
  assert.notDeepEqual(frame(0, 0), frame(0, 42))
  assert.notDeepEqual(frame(0, 42), frame(0, 87))
  assert.notDeepEqual(frame(1, 5), frame(1, 49))
  assert.deepEqual(frame(1, 82), frame(0, 0))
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
  assert.match(style.textContent, /\.cxu-activity-details/)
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
  assert.ok(client.requests.every(request => request.kind === null))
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

test('local sprite and successful font loads are conditional and released on dispose', async () => {
  const client = mountClient({
    config: { version: 1, appearance: 'host', useLocalCodexAssets: true, localAssets: { sprite: true, fonts: ['regular', 'medium', 'semibold', 'other', 'regular'] } },
    rejectFonts: ['font-medium'],
  })
  await tick()
  assert.deepEqual(client.requests.map(request => request.kind).filter(Boolean), ['computer-sprite', 'font-regular', 'font-medium', 'font-semibold'])
  assert.deepEqual([...client.fonts].map(face => [face.family, face.weight]), [['CXU Local Sans', '400'], ['CXU Local Sans', '600']])
  const row = viewProps(client)
  assert.equal(row.appearance, 'host')
  assert.equal(row.spriteUrl, 'blob:https://dsh.test/local-sprite')
  assert.equal(row.fontFamily, 'CXU Local Sans')

  await client.refreshConfig({ version: 1, appearance: 'codex', useLocalCodexAssets: false }, 404, new TypeError('network'), 404)
  assert.equal(client.requests.filter(request => request.pathname.endsWith('/ui-config/v1')).length, 5)
  const restored = viewProps(client)
  assert.equal(restored.appearance, 'codex')
  assert.match(restored.spriteUrl, /^data:image\/png/)
  assert.equal(restored.fontFamily, undefined)
  assert.equal(client.urls.size, 0)
  assert.equal(client.fonts.size, 0)
  assert.ok(client.requests.filter(request => request.kind).every(request => request.options.signal.aborted))

  await client.refreshConfig({ version: 1, appearance: 'host', useLocalCodexAssets: true, localAssets: { sprite: true, fonts: ['regular'] } })
  await tick()
  assert.equal(viewProps(client).spriteUrl, 'blob:https://dsh.test/local-sprite')
  assert.equal(viewProps(client).fontFamily, 'CXU Local Sans')
  client.dispose()
  assert.equal(client.urls.size, 0)
  assert.equal(client.fonts.size, 0)
})

test('toolview maps streamed and replayed calls, preserves errors and deduplicates durable screenshot references', async () => {
  const client = mountClient()
  const read = { text: key => ({ action: 'scroll', app: 'Notepad' })[key], value: key => ({ scroll_y: -4 })[key] }
  const active = viewProps(client, { phase: 'preparing', block: { args: read } })
  assert.equal(active.state, 'active')
  assert.equal(active.summary, '正在 Notepad 中向上滚动')
  assert.equal(active.details.args.scroll_y, -4)
  assert.equal(active.expanded, true)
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
    error: { code: 'denied', reason: 'Site denied' },
  } })
  assert.equal(error.state, 'failed')
  assert.equal(error.summary, '查看失败')
  assert.equal(error.details.errorText, 'Site denied')
  assert.equal(error.details.images.length, 0)
  const cancelled = viewProps(client, { block: { error: { code: 'interrupted' } }, t: key => key === 'activity.stopped' ? '已停止' : key })
  assert.equal(cancelled.state, 'cancelled')
  assert.equal(cancelled.summary, '已停止')
  client.dispose()
})

test('computer toolviews read semantic titles in every phase and derive new wire actions', () => {
  const client = mountClient()
  for (const phase of ['preparing', 'start']) {
    const row = viewProps(client, { phase, toolName: 'codex_computer_js', block: { args: {
      text: key => key === 'title' ? '  整理发布说明  ' : undefined,
    } } })
    assert.equal(row.state, 'active')
    assert.equal(row.summary, '整理发布说明')
    assert.equal(row.details.args.title, '  整理发布说明  ')
  }
  const replay = viewProps(client, { toolName: 'codex_computer_js', block: { meta: { cxu: {
    version: 1, surface: 'computer', action: 'js', status: 'completed', title: '整理发布说明',
  } } } })
  assert.equal(replay.summary, '整理发布说明')
  assert.equal(replay.state, 'completed')
  const failed = viewProps(client, { toolName: 'codex_computer_js', block: { args: { title: '整理发布说明' }, isError: true } })
  assert.equal(failed.summary, '整理发布说明（失败）')
  assert.equal(failed.state, 'failed')
  const objectTitle = viewProps(client, { phase: 'start', toolName: 'codex_computer_js', block: { args: { title: 'Check files' } } })
  client.switchLocale('en')
  assert.equal(objectTitle.summary, 'Check files')
  const status = viewProps(client, { phase: 'preparing', toolName: 'codex_computer_status', block: {} })
  assert.equal(status.summary, 'Checking computer use status')
  const stop = viewProps(client, { phase: 'start', toolName: 'codex_computer_stop', block: {} })
  assert.equal(stop.summary, 'Stopping computer use')
  const js = viewProps(client, { phase: 'start', toolName: 'codex_computer_js', block: {} })
  assert.equal(js.summary, 'Using the computer')
  client.dispose()
})
