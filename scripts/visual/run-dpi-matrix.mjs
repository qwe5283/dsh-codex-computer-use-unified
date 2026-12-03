import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createConnection } from 'node:net'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { childLine, stopProcessTree, waitFor, withChrome } from './chrome.mjs'

export const scales = [1, 1.25, 1.5]
export const themes = ['light', 'dark']
export const locales = ['zh-CN', 'en']
export const visualDir = new URL('../../.tmp/visual/', import.meta.url)
const evidenceDir = new URL('../../docs/validation-assets/', import.meta.url)
const run = promisify(execFile)
const api = 'window.__CXU_HARNESS__'
export const clean = value => String(value ?? '')
  .replace(/([?&]|%3[fF]|%26)(token=|token%3[dD])[^\s&"'<>]+/gi, '$1$2[redacted]')
  .replace(/data:image\/[^;,\s]+;base64,[\w+/=]+/g, '[synthetic PNG]')

export function inspect(page, callback, ...args) {
  return page.evaluate(`(${callback})(...${JSON.stringify(args)})`)
}

export async function startServer(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  assert.notEqual(port, 3080)
  return port
}

export function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
    server.closeAllConnections()
  })
}

async function portListening(port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.setTimeout(1000)
    const finish = value => { socket.destroy(); resolve(value) }
    socket.once('connect', () => finish(true))
    socket.once('error', error => error.code === 'ECONNREFUSED' ? finish(false) : reject(error))
    socket.once('timeout', () => { socket.destroy(); reject(new Error(`Port ${port} did not answer`)) })
  })
}

export async function checkPortClosed(port) {
  return waitFor(async () => !await portListening(port), `port ${port} closed`, 6000)
}

export async function directoryRemoved(path) {
  return access(path).then(() => false, error => {
    if (error.code !== 'ENOENT') throw error
    return true
  })
}

export async function processTree(markers, pids = []) {
  assert.ok(markers.length && markers.every(marker => /^p6-dpi-[\w-]+$/.test(marker)))
  assert.ok(pids.every(Number.isSafeInteger))
  const script = `$all = @(Get-CimInstance Win32_Process -ErrorAction Stop);
    $ids = @(${pids.join(',')}); $markers = @(${markers.map(marker => `'${marker}'`).join(',')});
    foreach ($p in $all) {
      if ($p.ProcessId -ne $PID -and $p.CommandLine) {
        foreach ($marker in $markers) {
          if ($p.CommandLine.Contains($marker)) { $ids += [int]$p.ProcessId; break }
        }
      }
    }
    do { $n = $ids.Count; foreach ($p in $all) {
      if ($ids -contains [int]$p.ParentProcessId -and $ids -notcontains [int]$p.ProcessId) { $ids += [int]$p.ProcessId }
    } } while ($n -ne $ids.Count);
    foreach ($p in $all) {
      if ($ids -contains [int]$p.ProcessId -and $p.ProcessId -ne $PID) { "$($p.ProcessId):$($p.Name)" }
    }`
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 12000 })
  return stdout.trim().split(/\r?\n/).filter(Boolean)
}

export function processIds(entries) {
  return entries.map(entry => Number(entry.split(':')[0]))
}

export async function chromeProfiles(tag) {
  return (await readdir(visualDir)).filter(entry => entry.startsWith(`${tag}-`))
}

export function resize(page, dpr, width, height) {
  return page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false })
}

export async function captureDpi(page, targetDpr, file, { width, height }) {
  const measured = await inspect(page, () => ({ dpr: devicePixelRatio, css: [innerWidth, innerHeight] }))
  assert.ok(Math.abs(measured.dpr - targetDpr) <= 0.001, `DPR mismatch: ${JSON.stringify(measured)}`)
  assert.deepEqual(measured.css, [width, height])
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' })
  const png = Buffer.from(data, 'base64')
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(png.toString('ascii', 12, 16), 'IHDR')
  const physical = [png.readUInt32BE(16), png.readUInt32BE(20)]
  assert.deepEqual(physical, measured.css.map(value => Math.round(value * targetDpr)), 'PNG physical dimensions')
  if (file) {
    assert.match(file, /^p6-dpi-[\w-]+\.png$/)
    await writeFile(new URL(file, evidenceDir), png)
  }
  return { ...measured, physical, ...(file && { file }) }
}

// CDP controls the screenshot scale, but Chromium snaps CSS borders using the launch scale.
async function withNativeDpr(dpr, tag, work) {
  const profile = await mkdtemp(fileURLToPath(new URL(`${tag}-`, visualDir)))
  const executable = process.env.CXU_CHROME ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  const chrome = spawn(executable, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--force-color-profile=srgb',
    `--force-device-scale-factor=${dpr}`, '--window-size=1280,900', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
  const pending = new Map()
  let socket, debugPort, id = 0, pids = []
  try {
    const address = await childLine(chrome, chrome.stderr, line => /DevTools listening on ws:\/\/(127\.0\.0\.1:\d+)\//.exec(line)?.[1], 'native DPR Chrome')
    chrome.stderr.resume()
    debugPort = Number(address.split(':')[1])
    const targets = await (await fetch(`http://${address}/json/list`, { signal: AbortSignal.timeout(5000) })).json()
    const target = targets.find(target => target.type === 'page' && target.url === 'about:blank')
    assert.ok(target)
    socket = new WebSocket(target.webSocketDebuggerUrl)
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
    socket.addEventListener('message', ({ data }) => {
      const reply = JSON.parse(data)
      const request = pending.get(reply.id)
      if (!request) return
      if (reply.error) request.reject(new Error(reply.error.message))
      else request.resolve(reply.result)
    })
    socket.addEventListener('close', () => {
      for (const request of pending.values()) request.reject(new Error('Native DPR Chrome disconnected'))
    })
    const send = (method, params = {}) => {
      const requestId = ++id
      let timeout
      return new Promise((resolve, reject) => {
        timeout = setTimeout(() => reject(new Error(`CDP timeout: ${method}`)), 15000)
        pending.set(requestId, { resolve, reject })
        socket.send(JSON.stringify({ id: requestId, method, params }))
      }).finally(() => {
        clearTimeout(timeout)
        pending.delete(requestId)
      })
    }
    const evaluate = async expression => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (exceptionDetails) throw new Error(result.description ?? exceptionDetails.text)
      return result.value
    }
    const pointer = async (selector, click) => {
      const location = await inspect({ evaluate }, selector => {
        const target = document.querySelector(selector)
        if (!target) throw new Error(`Missing target ${selector}`)
        target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        const { x, y, width, height } = target.getBoundingClientRect()
        return { x: x + width / 2, y: y + height / 2 }
      }, selector)
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...location })
      if (!click) return
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, button: 'left', buttons: Number(type === 'mousePressed'), clickCount: 1, ...location })
      }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    const page = { send, evaluate, hover: selector => pointer(selector, false), click: selector => pointer(selector, true),
      async press(key, windowsVirtualKeyCode, modifiers = 0, code = key) {
        for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, modifiers, windowsVirtualKeyCode })
      } }
    return await work(page)
  } finally {
    try { pids = processIds(await processTree([tag], chrome.pid ? [chrome.pid] : [])) }
    finally {
      socket?.close()
      try { await stopProcessTree(chrome) }
      finally { await rm(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }) }
    }
    if (debugPort) await checkPortClosed(debugPort)
    assert.deepEqual(await processTree([tag], pids), [])
    assert.equal(await directoryRemoved(profile), true)
  }
}

async function harnessServer() {
  // The prebuilt harness exposes its S7 runners. Reuse its probe for the additional four localized CTA checks.
  const { outputFiles: [handoff] } = await build({
    stdin: {
      contents: `import { mountBrowserProbes } from './browser-fixtures.tsx';
        window.__p6Handoff = mountBrowserProbes(document.createElement('div'));
        document.body.append(window.__p6Handoff({ state: 'active' }));`,
      resolveDir: import.meta.dirname,
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022', jsx: 'automatic',
    loader: { '.png': 'dataurl' }, define: { 'process.env.NODE_ENV': '"production"' },
  })
  const sources = [
    ['harness.html', new URL('./harness.html', import.meta.url), 'text/html'],
    ['harness.bundle.js', new URL('harness.bundle.js', visualDir), 'text/javascript'],
    ['harness.bundle.css', new URL('harness.bundle.css', visualDir), 'text/css'],
  ]
  const files = new Map(await Promise.all(sources.map(async ([name, path, type]) => [`/${name}`, [type, await readFile(path)]])))
  files.set('/p6-handoff.js', ['text/javascript', handoff.contents])
  return createServer((request, response) => {
    if (request.url === '/favicon.ico') return response.writeHead(204).end()
    const file = request.method === 'GET' && files.get(request.url.split('?')[0])
    if (!file) return response.writeHead(404).end()
    const [type, content] = file
    response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' }).end(content)
  })
}

function motion(page, value) {
  return page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] })
}

async function dispatch(page, { kind, selector }, section) {
  if (kind === 'hover') return page.hover(selector)
  if (kind === 'click') return page.click(selector)
  if (kind === 'blur') return page.evaluate('document.activeElement?.blur()')
  if (kind === 'space') return page.press(' ', 32, 0, 'Space')
  if (kind === 'tab-to') {
    await page.evaluate('document.activeElement?.blur()')
    for (let presses = 0; presses < 64; presses++) {
      await page.press('Tab', 9)
      if (await inspect(page, selector => document.activeElement === document.querySelector(selector), selector)) return
    }
    throw new Error(`Tab did not reach ${selector}`)
  }
  if (kind === 'motion-reduce' || kind === 'motion-reset') {
    const reduced = kind === 'motion-reduce'
    await motion(page, reduced ? 'reduce' : 'no-preference')
    if (section === 'Activity') await waitFor(() => inspect(page, reduced => document.querySelector(
      '[data-fixture="active-light-en"] [data-cxu="activity-row"]')?.dataset.motion === (reduced ? 'reduced' : 'full'), reduced), kind)
    return
  }
  throw new Error(`Unknown harness action ${kind}`)
}

async function runAssertions(page, section) {
  await page.evaluate(`void ${api}.run${section}Assertions().then(
    report => { ${api}.report = report }, error => { ${api}.failure = String(error) })`)
  return waitFor(async () => {
    const { action, report, failure } = await page.evaluate(`({ action: ${api}.action, report: ${api}.report, failure: ${api}.failure })`)
    if (failure) throw new Error(failure)
    if (action) {
      let error
      try { await dispatch(page, action, section) }
      catch (cause) { error = clean(cause.message) }
      await page.evaluate(`${api}.finishAction(${action.id}, ${JSON.stringify(error)})`)
    }
    return report
  }, `${section} S7 checks`, 30000)
}

async function panelGeometry(page, section) {
  return inspect(page, (section, locales, themes) => {
    const near = (actual, expected) => Math.abs(actual - expected) <= 1
    const selector = section === 'Activity' ? 'activity-row' : 'browser-card'
    const size = element => {
      const { width, height } = element.getBoundingClientRect()
      return [width, height]
    }
    const contained = (outer, inner) => {
      const a = outer.getBoundingClientRect(), b = inner.getBoundingClientRect()
      return b.left >= a.left - 1 && b.right <= a.right + 1 && b.top >= a.top - 1 && b.bottom <= a.bottom + 1
    }
    return themes.flatMap(theme => locales.map(locale => {
      const cards = [...document.querySelectorAll(`[data-panel="${theme}"] [lang="${locale}"] [data-cxu="${selector}"]`)]
        .filter(el => Boolean(el.getClientRects().length))
      const overflow = cards.filter(el => el.scrollWidth > el.clientWidth + 1)
        .map(el => ({ fixture: el.closest('[data-fixture], [data-browser-fixture]')?.dataset, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth }))
      const measurements = cards.map(card => {
        const fixture = card.closest('[data-fixture], [data-browser-fixture]')?.dataset
        if (section === 'Activity') {
          const header = card.querySelector('.cxu-activity-header')
          const slot = card.querySelector('.cxu-activity-leading')
          const icon = slot.querySelector('.cxu-activity-icon-idle svg')
          const chevron = slot.querySelector('.cxu-activity-chevron')
          const headerHeight = size(header)[1], fontSize = getComputedStyle(header).fontSize
          const slotSize = size(slot), iconSize = size(icon), chevronSize = chevron && size(chevron)
          return { fixture, headerHeight, fontSize, slotSize, iconSize, chevronSize,
            ok: near(headerHeight, 24) && fontSize === '13px' && slotSize.every(value => near(value, 16)) && contained(header, slot)
              && iconSize.every(value => near(value, 14)) && contained(slot, icon)
              && (!chevronSize || chevronSize.every(value => near(value, 14)) && contained(slot, chevron)) }
        }
        const width = size(card)[0], active = card.dataset.state === 'active'
        const preview = card.querySelector('.cxu-browser-preview')
        const [previewWidth, previewHeight] = size(preview)
        const ratio = previewWidth / previewHeight
        const ok = contained(card, preview) && (active ? near(width, 360) && Math.abs(ratio - 18 / 11) <= .01
          : near(previewWidth, 54) && near(previewHeight, 36))
        return { fixture, width, preview: [previewWidth, previewHeight], ratio, ok }
      })
      const failures = measurements.filter(entry => !entry.ok)
      const geometry = [...new Set(measurements.map(({ fixture, ...entry }) => JSON.stringify(entry)))].map(value => JSON.parse(value))
      return { locale, theme, count: cards.length, overflow, failures, geometry, ok: cards.length > 0 && !overflow.length && !failures.length }
    }))
  }, section, locales, themes)
}

async function handoffGeometry(page) {
  await inspect(page, () => new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = '/p6-handoff.js'
    script.onload = resolve
    script.onerror = () => reject(new Error('Handoff fixture failed to load'))
    document.head.append(script)
  }))
  return inspect(page, (themes, locales) => {
    const fits = (outer, inner) => inner.left >= outer.left - 1 && inner.right <= outer.right + 1
      && inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1
    return themes.flatMap(theme => locales.map(locale => {
      const container = window.__p6Handoff({ state: 'handoff', locale, theme, reducedMotion: true,
        handoff: { reason: 'authentication' }, openTarget() {} })
      try {
        const card = container.querySelector('[data-cxu="browser-card"]')
        const cta = card.querySelector('.cxu-browser-handoff-cta')
        const preview = card.querySelector('.cxu-browser-preview').getBoundingClientRect()
        const box = cta.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(cta)
        const label = cta.textContent.trim()
        const cssBorder = Number.parseFloat(getComputedStyle(cta).borderTopWidth)
        const physicalBorder = cssBorder * devicePixelRatio
        const overflow = [card, cta].map(el => el.scrollWidth - el.clientWidth)
        return { theme, locale, label, box: [box.width, box.height], cssBorder, physicalBorder, overflow,
          ok: fits(preview, box) && fits(box, range.getBoundingClientRect()) && overflow.every(value => value <= 1)
            && Math.abs(physicalBorder - 1) <= .01 && label === (locale === 'en' ? 'Complete sign-in' : '完成登录') }
      } finally { window.__p6Handoff(null) }
    }))
  }, themes, locales)
}

function compact(report) {
  return report.map(({ id, ok, detail }) => ({ id, ok, ...(!ok || ['B-09', 'B-05'].includes(id) ? { detail } : {}) }))
}

async function borderProbe(page) {
  return inspect(page, () => {
    const node = document.createElement('div')
    document.body.append(node)
    try {
      return [.5, 1].map(authored => {
        node.style.border = `${authored}px solid black`
        return { authored, computed: Number.parseFloat(getComputedStyle(node).borderTopWidth) }
      })
    } finally { node.remove() }
  })
}

async function runScale(page, dpr, viewport, port) {
  const row = { targetDpr: dpr }
  await resize(page, dpr, viewport.width, viewport.height)
  row.borderProbe = await borderProbe(page)
  for (const section of ['Activity', 'Browser']) {
    const url = `http://127.0.0.1:${port}/harness.html?dpr=${dpr}&section=${section}${section === 'Browser' ? '#browser' : ''}`
    try {
      await motion(page, 'no-preference')
      await page.send('Page.navigate', { url })
      await waitFor(() => page.evaluate(`location.href === ${JSON.stringify(url)} && typeof ${api}?.run${section}Assertions === 'function'`).catch(() => false), `${section} document`)
      const result = await runAssertions(page, section)
      const geometry = await panelGeometry(page, section)
      const screenshot = await captureDpi(page, dpr, undefined, viewport)
      row[section.toLowerCase()] = { ...result, results: compact(result.results),
        ...(result.regressions && { regressions: compact(result.regressions) }), geometry, screenshot }
      if (section === 'Browser') row.handoff = await handoffGeometry(page)
    } catch (error) { row[section.toLowerCase()] = { failure: clean(error.stack ?? error) } }
  }
  return row
}

async function main() {
  const server = await harnessServer()
  const tag = `p6-dpi-harness-${randomUUID()}`
  const viewport = { width: 2120, height: 960 }
  const runs = [], emulationOnly = []
  let port, browserPids = [], cleanup, failure
  try {
    port = await startServer(server)
    await withChrome(async page => {
      try {
        for (const dpr of scales) {
          await resize(page, dpr, viewport.width, viewport.height)
          emulationOnly.push({ targetDpr: dpr, ...await captureDpi(page, dpr, undefined, viewport), borders: await borderProbe(page) })
        }
      } finally { browserPids = processIds(await processTree([tag])) }
    }, { tag })
    for (const dpr of scales) runs.push(await withNativeDpr(dpr, tag, page => runScale(page, dpr, viewport, port)))
  } catch (error) { failure = clean(error.stack ?? error) }
  finally {
    if (server.listening) await closeServer(server)
    cleanup = { port, portClosed: port ? await checkPortClosed(port) : null,
      processTree: await processTree([tag], browserPids), chromeProfiles: await chromeProfiles(tag) }
  }
  console.log(JSON.stringify({ emulationOnly, runs, cleanup, failure }))
  const passes = (section, total) => section?.total === total && section.passed === total && section.geometry.every(panel => panel.ok)
  if (failure || runs.length !== scales.length || runs.some(row => !passes(row.activity, 16) || !passes(row.browser, 22)
    || row.browser.regressionTotal !== 7 || row.browser.regressionPassed !== 7 || !row.handoff?.every(panel => panel.ok))
    || cleanup.processTree.length || cleanup.chromeProfiles.length) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
