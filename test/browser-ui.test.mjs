import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { crc32, inflateSync } from 'node:zlib'
import { build } from 'esbuild'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const root = fileURLToPath(new URL('../', import.meta.url))
const { outputFiles: [{ text: source }] } = await build({
  absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
  loader: { '.png': 'dataurl' }, external: ['react', 'react/jsx-runtime'],
  stdin: { resolveDir: root, contents: `
    export * from './client/src/feed';
    export * from './client/src/primitives/AgentCursor';
    export * from './client/src/browser/BrowserUseCard';
    export * from './client/src/browser/BrowserUsePreview';
    export * from './client/src/browser/HandoffOverlay';
    export * from './client/src/browser/panel-store';
    export * from './client/src/browser/BrowserToolView';
  ` },
})
const bundle = { exports: {} }
new Function('require', 'module', source)(createRequire(import.meta.url), bundle)
const {
  AgentCursor, AgentCursorMotion, applyLiveFeedBatch, browserCallKey, BrowserJsToolView, BrowserUseCard, browserResultSnapshot,
  createBrowserPanelStore, createLiveFeedStore, cursorMovement, CURSOR_SPRINGS, CURSOR_STEP,
  handoffCtaKey, initialLiveFeed, projectCursor, resolveBrowserCardState,
} = bundle.exports
const h = React.createElement
const tick = () => new Promise(resolve => setImmediate(resolve))
const session = 'session-sample'
const call = 'call-sample'
const baseURI = 'https://dsh.test/prefix/'
const event = (seq, type, data = {}) => ({ version: 1, sessionId: session, callId: call, seq, type, sentAt: 10, ...data })
const batch = (state, events = [], firstAvailableSeq) => ({ version: 1, state, events, firstAvailableSeq })
const response = value => new Response(JSON.stringify(value))
const frameEvent = event(6, 'frame', { frameId: 'f', mediaType: 'image/jpeg', width: 160, height: 90, data: 'AA==' })
const cursorEvent = event(7, 'cursor', { frameId: 'f', x: 15, y: 20, width: 160, height: 90 })

test('original PNG uses valid CRCs and 46×48 eight-bit antialiased RGBA', () => {
  const png = readFileSync(new URL('../assets/browser-cursor.png', import.meta.url))
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  const chunks = new Map()
  let offset = 8
  while (offset < png.length) {
    const length = png.readUInt32BE(offset)
    const end = offset + 8 + length
    const chunk = png.subarray(offset + 4, end)
    assert.equal(crc32(chunk), png.readUInt32BE(end))
    chunks.set(chunk.toString('ascii', 0, 4), chunk.subarray(4))
    offset = end + 4
  }
  const header = chunks.get('IHDR')
  assert.deepEqual([header.readUInt32BE(0), header.readUInt32BE(4), ...header.subarray(8)], [46, 48, 8, 6, 0, 0, 0])
  assert.equal(chunks.get('IEND').length, 0)
  const pixels = inflateSync(chunks.get('IDAT'))
  assert.equal(pixels.length, (46 * 4 + 1) * 48)
  const colors = { clear: 0, antialiased: 0, white: 0, dark: 0 }
  for (let y = 0; y < 48; y++) {
    const row = y * (46 * 4 + 1)
    assert.equal(pixels[row], 0)
    for (let x = row + 1; x < row + 185; x += 4) {
      const alpha = pixels[x + 3]
      if (alpha === 0) colors.clear++
      else if (alpha < 255) colors.antialiased++
      else if (pixels[x] === 255) colors.white++
      else if (pixels[x] < 40) colors.dark++
    }
  }
  assert.ok(Object.values(colors).every(count => count > 15))
})

test('feed reducer accepts sequence gaps and ignores duplicates, unknown event bodies and malformed fields', () => {
  const state = applyLiveFeedBatch(initialLiveFeed, batch('active', [
    event(5, 'action-start', { actionId: 'a', action: 'click', app: 'Edge' }), frameEvent, cursorEvent,
    event(8, 'handoff', { stage: 'waiting', reason: 'authentication', detail: 'Sign in' }),
    event(9, 'status', { status: 'waiting' }), event(10, 'future-type', { status: 'cancelled' }),
    event(10, 'status', { status: 'cancelled' }), event(11, 'cursor', { width: 1, height: 2, x: -1, y: 0 }),
    event(12, 'frame', { ...frameEvent, seq: 12, mediaType: 'image/svg+xml' }),
    event(13, 'action-end', { actionId: 'a', status: 'completed' }),
  ], 5))
  assert.equal(state.lastSeq, 13)
  assert.equal(state.firstAvailableSeq, 5)
  assert.equal(state.latestFrame.src, 'data:image/jpeg;base64,AA==')
  assert.deepEqual(state.cursor, { frameId: 'f', x: 15, y: 20, width: 160, height: 90 })
  assert.deepEqual(state.handoff, { stage: 'waiting', reason: 'authentication', detail: 'Sign in' })
  assert.equal(state.status, 'waiting')
  assert.equal(state.app, 'Edge')
  assert.equal(state.currentAction, undefined)
  assert.deepEqual(state.lastAction, { actionId: 'a', action: 'click', app: 'Edge', status: 'completed' })
  assert.equal(applyLiveFeedBatch(state, batch('active', [frameEvent])), state)
  const done = applyLiveFeedBatch(state, batch('done', [event(18, 'handoff', { stage: 'resumed' })]))
  assert.equal(done.connectionState, 'done')
  assert.equal(done.handoff.stage, 'resumed')
  assert.equal(done.firstAvailableSeq, 5)
  assert.equal(done.latestFrame, state.latestFrame)
})

test('one polling reader for inline + sidebar, absent → active → done, with opaque key and resume cursor', async () => {
  const statuses = []
  const pending = []
  const waits = []
  const feed = createLiveFeedStore({ baseURI, random: () => 0, wait: async delay => { waits.push(delay) },
    fetch(url, request) { return new Promise(resolve => pending.push({ url, request, resolve })) },
  })
  const snapshot = () => feed.getSnapshot(session, call)
  const notify = () => statuses.push(snapshot().connectionState)
  const closeInline = feed.subscribe(session, call, notify)
  const closePane = feed.subscribe(session, call, () => {})
  assert.equal(pending.length, 1)
  assert.equal(pending[0].url.href, `${baseURI}cxu/livefeed/v1?sessionId=${session}&callId=${call}&after=0`)
  assert.equal(pending[0].request.method, 'GET')
  assert.equal(pending[0].request.credentials, 'same-origin')
  pending[0].resolve(response(batch('absent')))
  await tick()
  assert.deepEqual(waits, [150])
  assert.equal(pending[1].url.searchParams.get('after'), '0')
  pending[1].resolve(response(batch('active', [frameEvent, cursorEvent, event(19, 'status', { sessionId: 'another-session', status: 'waiting' })], 6)))
  await tick()
  assert.equal(snapshot().latestFrame.frameId, 'f')
  assert.equal(snapshot().cursor.x, 15)
  assert.equal(snapshot().status, undefined)
  assert.equal(pending[2].url.searchParams.get('after'), '7')
  closePane()
  assert.equal(pending[2].request.signal.aborted, false)
  pending[2].resolve(response(batch('done')))
  await tick()
  assert.equal(pending.length, 3)
  assert.deepEqual(statuses, ['connecting', 'absent', 'active', 'done'])
  closeInline()
})

test('a retained done buffer drains successive advancing batches before stopping', async () => {
  const after = []
  const replies = [batch('done', [frameEvent]), batch('done', [cursorEvent]), batch('done', [cursorEvent])]
  const store = createLiveFeedStore({ baseURI, fetch: async url => {
    after.push(url.searchParams.get('after'))
    return response(replies.shift())
  } })
  const close = store.subscribe(session, call, () => {})
  await tick()
  assert.deepEqual(after, ['0', '6', '7'])
  assert.equal(store.getSnapshot(session, call).cursor.frameId, 'f')
  close()
})

for (const status of [401, 403]) test(`feed ${status} is terminal while the call is retained`, async () => {
  let requests = 0
  const store = createLiveFeedStore({ baseURI, fetch: async () => { requests++; return new Response(null, { status }) } })
  const close = store.subscribe(session, call, () => {})
  await tick()
  assert.equal(store.getSnapshot(session, call).connectionState, 'unauthorized')
  const closeToo = store.subscribe(session, call, () => {})
  assert.equal(requests, 1)
  closeToo()
  close()
})

test('network/429/5xx retry with jitter and cap, last reader aborts the pending request immediately', async () => {
  const waits = []
  const requests = []
  const outcomes = [null, 429, 503, 503, 503, 503, 'active', 503]
  const store = createLiveFeedStore({ baseURI, random: () => 0.5, wait: async delay => { waits.push(delay) },
    fetch: async (url, { signal }) => {
      requests.push({ url, signal })
      if (!outcomes.length) return new Promise(() => {})
      const result = outcomes.shift()
      if (result === 'active') return response(batch('active', [frameEvent]))
      if (result === null) throw new TypeError('Network failure')
      return new Response(null, { status: result })
    },
  })
  const closeInline = store.subscribe(session, call, () => {})
  const closePane = store.subscribe(session, call, () => {})
  await tick()
  assert.deepEqual(waits, [169, 338, 675, 1350, 2000, 2000, 169])
  assert.equal(requests.at(-1).url.searchParams.get('after'), '6')
  closeInline()
  assert.equal(requests.at(-1).signal.aborted, false)
  closePane()
  assert.equal(requests.at(-1).signal.aborted, true)
  assert.equal(store.getSnapshot(session, call), initialLiveFeed)
})

test('DSH result aborts every reader for the call, preserves its transient preview and cancels backoff', async () => {
  let signal
  let requests = 0
  const store = createLiveFeedStore({ baseURI,
    fetch: async (_url, options) => {
      requests++
      signal = options.signal
      return requests === 1 ? response(batch('active', [frameEvent])) : response(batch('absent'))
    },
  })
  const close = store.subscribe(session, call, () => {})
  const closePane = store.subscribe(session, call, () => {})
  await tick()
  assert.equal(store.getSnapshot(session, call).connectionState, 'absent')
  store.finish(session, call)
  assert.equal(signal.aborted, true)
  assert.equal(store.getSnapshot(session, call).connectionState, 'done')
  assert.equal(store.getSnapshot(session, call).latestFrame.frameId, 'f')
  await tick()
  assert.equal(requests, 2)
  close()
  closePane()
})

test('cursor projection is centered in the contain drawing rectangle and clamps the logical point', () => {
  assert.deepEqual(projectCursor(334, 204, 160, 80, { x: 80, y: 40 }), { x: 167, y: 102 })
  assert.deepEqual(projectCursor(300, 200, 100, 100, { x: -5, y: 150 }), { x: 50, y: 200 })
  assert.deepEqual(projectCursor(200, 100, 100, 100), { x: 108, y: 55.00000000000001 })
})

test('cursor uses fixed 1/240s springs, distance-specific paths and one arrival for each move', () => {
  assert.deepEqual([0.499, 0.5, 196, 196.001].map(cursorMovement), ['direct', 'scoot', 'scoot', 'bezier'])
  assert.equal(CURSOR_STEP, 1 / 240)
  assert.deepEqual(Object.values(CURSOR_SPRINGS), [[.20,.85],[.42,.86],[.19,.94],[.19,.90],[.12,.90],[.12,.90],[.055,.82],[.12,.86]])
  let calls = 0
  const engine = new AgentCursorMotion({ x: 0, y: 0 }, () => calls++)
  engine.moveTo({ x: 0.49, y: 0 })
  assert.equal(calls, 1)
  engine.moveTo({ x: 180, y: 0 })
  for (let step = 0; step < 16; step++) engine.advance(CURSOR_STEP)
  assert.ok(engine.point.x > 0.49 && engine.point.x < 180)
  assert.equal(engine.point.y, 0)
  engine.advance(1.8)
  assert.deepEqual(engine.point, { x: 180, y: 0 })
  assert.equal(calls, 2)
  assert.ok(Math.abs(engine.visibility.value - 1) < 0.001)
  engine.moveTo({ x: 480, y: 0 })
  engine.advance(0.03)
  assert.ok(engine.point.y > 0, 'Bezier bends outside the straight line')
  engine.advance(1.8)
  assert.deepEqual(engine.point, { x: 480, y: 0 })
  assert.equal(calls, 3)
  engine.moveTo({ x: 0, y: 10 }, true)
  engine.settle()
  assert.equal(engine.angle, 44)
  assert.deepEqual(engine.point, { x: 0, y: 10 })
  assert.equal(engine.appearance.value, 20 / 24)
  assert.equal(engine.unsettled, false)
  assert.equal(calls, 4)
})

test('card state derives handoff, fallback idle, failed/completed summary and keepPreviewFrame independently', () => {
  const open = () => {}
  const takeOver = () => {}
  const resolve = (state, props) => resolveBrowserCardState({ state, ...props })
  assert.equal(resolve('active').collapsed, false)
  assert.equal(resolve('active', { action: { onClick: open } }).headerClick, open)
  assert.equal(resolve('active', { action: { onClick: open }, panelOpen: true }).headerClick, undefined)
  assert.equal(resolve('handoff', { handoff: {} }).effectiveState, 'idle')
  assert.equal(resolve('handoff', { handoff: {}, collapsed: false }).collapsed, true)
  assert.equal(resolve('handoff', { handoff: {}, isCdp: true }).effectiveState, 'handoff')
  assert.equal(resolve('handoff', { handoff: {}, isCdp: true }).handoffClick, undefined)
  assert.equal(resolve('handoff', { handoff: { onClick: takeOver }, action: { onClick: open }, openTarget: open }).handoffClick, takeOver)
  assert.equal(resolve('handoff', { handoff: {}, action: { disabled: true }, openTarget: open }).handoffClick, undefined)
  assert.equal(resolve('completed', { openTarget: open }).cardClick, open)
  assert.equal(resolve('completed').summaryFrame, true)
  assert.equal(resolve('failed').collapsed, true)
  assert.equal(resolve('completed', { keepPreviewFrame: true }).summaryFrame, false)
  assert.equal(resolve('completed', { keepPreviewFrame: true }).collapsed, true)
  assert.equal(resolve('cancelled').effectiveState, 'idle')
  assert.equal(resolve('cancelled').collapsed, false)
  assert.equal(resolve('cancelled', { collapsed: true }).collapsed, true)
  assert.deepEqual(['authentication', 'captcha', 'other', undefined].map(handoffCtaKey),
    ['browser.handoff.authentication', 'browser.handoff.captcha', 'browser.handoff.other', 'browser.handoff.other'])
})

test('server markup keeps no-frame loading separate from summary and does not emit ripple markup', () => {
  // useLayoutEffect is intentional for pre-paint geometry; react-dom/server does not run it.
  const render = (component, props) => {
    const warn = console.error
    console.error = (message, ...args) => { if (!message.startsWith('Warning: useLayoutEffect does nothing on the server')) warn(message, ...args) }
    try { return renderToStaticMarkup(h(component, props)) } finally { console.error = warn }
  }
  const card = props => render(BrowserUseCard, { title: 'Running the browser', ...props })
  const active = card({ state: 'active', action: { onClick() {} } })
  assert.match(active, /<button class="cxu-browser-header-hit"/)
  assert.match(active, /cxu-shimmer-continuous/)
  assert.match(active, /cxu-browser-spinner[^>]*width="18" height="18"/)
  assert.match(active, /Waiting for a browser preview/)
  assert.doesNotMatch(active, /No browser preview available/)
  assert.doesNotMatch(active, /data-appearance|--cxu-font-family/)
  const browserCss = readFileSync(new URL('../client/src/browser/browser-card.css', import.meta.url), 'utf8')
  assert.match(browserCss, /border:\s*0\.5px solid var\(--cxu-border\)/)
  assert.match(browserCss, /--cxu-browser-card-radius:\s*var\(--dsw-radius-xl, 12px\)/)
  assert.doesNotMatch(browserCss, /data-appearance|font-weight:\s*510/)
  const done = card({ state: 'completed', keepPreviewFrame: true, turnEnded: true })
  assert.match(done, /data-collapsed="true" data-summary-frame="false" data-keep-preview-frame="true" data-turn-ended="true"/)
  assert.match(done, /data-thumbnail="false"/)
  assert.match(done, /No browser preview available/)
  assert.doesNotMatch(done, /cxu-browser-spinner/)
  assert.match(card({ state: 'handoff', locale: 'zh', handoff: { reason: 'captcha' }, openTarget() {} }), /需要你操作.*完成验证/s)
  assert.doesNotMatch(card({ state: 'handoff', handoff: { reason: 'captcha' } }), /Needs your input|Complete verification/)
  const cursor = render(AgentCursor, { imageWidth: 16, imageHeight: 9, reducedMotion: true })
  assert.match(cursor, /data-testid="browser-agent-cursor-overlay"/)
  assert.match(cursor, /<img[^>]*width="23" height="24"/)
  assert.doesNotMatch(cursor, /ripple|click-circle/)
})

test('browser JS semantic title wins during preparing, start and replayed result', () => {
  const render = props => {
    const warn = console.error
    console.error = (message, ...args) => { if (!message.startsWith('Warning: useLayoutEffect does nothing on the server')) warn(message, ...args) }
    try {
      return renderToStaticMarkup(h(BrowserJsToolView, {
        block: {}, callId: 'title-call', toolName: 'codex_browser_js', sessionId: undefined,
        useDisclosure: () => ({ expanded: false, toggle() {} }), loadImage: async () => '', ...props,
      }))
    } finally { console.error = warn }
  }
  for (const phase of ['preparing', 'start']) {
    const html = render({ phase, block: { args: { text: key => key === 'title' ? 'Review release notes' : undefined } } })
    assert.match(html, /Review release notes/)
    assert.doesNotMatch(html, /Using the browser/)
  }
  const replay = render({ phase: 'result', block: { meta: { cxu: {
    version: 1, surface: 'browser', action: 'js', status: 'completed', title: 'Review release notes',
  } } } })
  assert.match(replay, /Review release notes/)
  assert.doesNotMatch(replay, /Used the browser/)
  const fallback = render({ phase: 'result', block: { meta: { cxu: {
    version: 1, surface: 'browser', action: 'js', status: 'completed',
  } } } })
  assert.match(fallback, /Used the browser/)
})

test('replay validates durable metadata and falls back to recorded content and tool errors', () => {
  const frame = { attachmentId: 'image-1', mediaType: 'image/webp', bytes: 123, width: 16, height: 9 }
  const meta = cxu => ({ cxu: { version: 1, surface: 'browser', ...cxu } })
  const snapshot = browserResultSnapshot({ meta: meta({ status: 'handoff', handoff: { kind: 'user-action-required', reason: 'captcha' }, frameRef: frame }) })
  assert.equal(snapshot.state, 'handoff')
  assert.equal(snapshot.handoff.reason, 'captcha')
  assert.equal(snapshot.frameRef, frame)
  const malformed = browserResultSnapshot({ meta: meta({ version: 2, status: 'handoff' }), isError: true,
    content: [{ type: 'text', text: 'Failed to load' }, { type: 'image', attachment: frame }],
  })
  assert.equal(malformed.state, 'failed')
  assert.equal(malformed.resultDetail, 'Failed to load')
  assert.equal(malformed.frameRef, frame)
  assert.equal(browserResultSnapshot({ meta: { stopped: true }, isError: true }).state, 'idle')
})

test('replay falls back to the last valid screenshot when there is no metadata frame', () => {
  const first = { attachmentId: 'image-1', mediaType: 'image/webp', bytes: 123, width: 16, height: 9 }
  const latest = { ...first, attachmentId: 'image-2' }
  const invalid = { ...latest, attachmentId: 'image-3', bytes: 0 }
  const content = [first, latest, invalid].map(attachment => ({ type: 'image', attachment }))
  assert.equal(browserResultSnapshot({ content }).frameRef, latest)
  assert.equal(browserResultSnapshot({ content, meta: { cxu: { version: 1, surface: 'browser', frameRef: first } } }).frameRef, first)
})

test('panel visibility and snapshots are isolated by opaque session/call and clean up on last unmount', async () => {
  const store = createBrowserPanelStore()
  const key = browserCallKey('s::2', 'call')
  const other = browserCallKey('s', '2::call')
  const snapshot = { running: true, state: 'active' }
  const seen = []
  const unsubscribe = store.subscribe(key, () => seen.push(store.getSnapshot(key).visible))
  const rollback = store.open(key, snapshot)
  assert.deepEqual(store.getSnapshot(key), { visible: false, snapshot })
  assert.equal(store.getSnapshot(other).snapshot, undefined)
  rollback()
  assert.equal(store.getSnapshot(key).snapshot, undefined)
  store.open(key, snapshot)
  const pane = store.attach(key)
  const float = store.attach(key)
  pane.setVisible(true)
  float.setVisible(true)
  assert.equal(store.getSnapshot(key).visible, true)
  pane.setVisible(false)
  assert.equal(store.getSnapshot(key).visible, true)
  pane.dispose()
  store.update(key, { running: false, state: 'completed' })
  assert.equal(store.getSnapshot(key).snapshot.state, 'completed')
  float.dispose()
  assert.equal(store.getSnapshot(key).visible, false)
  await tick()
  assert.deepEqual(store.getSnapshot(key), { visible: false })
  assert.ok(seen.includes(true) && seen.includes(false))
  unsubscribe()
})
