import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withChrome, waitFor } from './chrome.mjs'
import { decodePng, encodePng, pixelmatch, rasterizeMaskRects } from './pixelmatch.mjs'

const baselinePath = 'test/visual/baselines'
const baselineDir = fileURLToPath(new URL(`../../${baselinePath}/`, import.meta.url))
const evidenceDir = new URL('../../docs/validation-assets/', import.meta.url)
const assetDir = new URL('../../.tmp/visual/', import.meta.url)
const maskPaddingCssPixels = 2
const names = ['activity-light', 'activity-dark', 'browser-light', 'browser-dark']
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

function parseArgs(args) {
  const options = { update: false, rebuild: false, verifySensitivity: false, external: null }
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--update': options.update = true; break
      case '--rebuild': options.rebuild = true; break
      case '--verify-sensitivity': options.verifySensitivity = true; break
      case '--baseline-dir':
        if (options.external || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error('Expected one --baseline-dir <dir>')
        options.external = args[++i]
        break
      default: throw new Error(`Unknown option ${args[i]}`)
    }
  }
  if (options.update && options.external) throw new Error('--update writes only the repository baselines and cannot be combined with --baseline-dir')
  return options
}

async function ifExists(operation) {
  try { return await operation() } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

async function serveSnapshots(rebuild) {
  const paths = ['harness.bundle.js', 'harness.bundle.css'].map(name => new URL(name, assetDir))
  let bundles = rebuild ? [] : await Promise.all(paths.map(path => ifExists(() => readFile(path))))
  if (rebuild || bundles.includes(null)) {
    const { buildHarness } = await import('./build-harness.mjs')
    await buildHarness()
    bundles = await Promise.all(paths.map(path => readFile(path)))
  }
  const html = await readFile(new URL('./harness.html', import.meta.url))
  const assets = new Map([
    ['/harness.html', ['text/html', html]],
    ['/harness.bundle.js', ['text/javascript', bundles[0]]],
    ['/harness.bundle.css', ['text/css', bundles[1]]],
  ])
  const server = createServer((request, response) => {
    const asset = assets.get(request.url)
    if (request.method !== 'GET') return response.writeHead(405).end()
    if (!asset) return response.writeHead(request.url === '/favicon.ico' ? 204 : 404).end()
    const [type, bytes] = asset
    response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' }).end(bytes)
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  return server
}

// This function is evaluated inside the harness document.
function measurePanel(theme, padding) {
  const panel = document.querySelector(`[data-panel="${theme}"]`)
  const bounds = panel.getBoundingClientRect()
  const dpr = window.devicePixelRatio
  const left = Math.floor((bounds.left + scrollX) * dpr)
  const top = Math.floor((bounds.top + scrollY) * dpr)
  const width = Math.ceil((bounds.right + scrollX) * dpr) - left
  const height = Math.ceil((bounds.bottom + scrollY) * dpr) - top
  const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  const maskRects = []
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!text.data.trim() || getComputedStyle(text.parentElement).visibility !== 'visible') continue
    const clips = []
    let visible = true
    for (let el = text.parentElement; el; el = el.parentElement) {
      const style = getComputedStyle(el)
      if (style.display === 'none' || Number(style.opacity) === 0 || style.contentVisibility === 'hidden') {
        visible = false
        break
      }
      if (el === panel) break
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
      const box = el.getBoundingClientRect()
      const x = box.left + el.clientLeft
      const y = box.top + el.clientTop
      clips.push([style.overflowX === 'visible' ? -Infinity : x, style.overflowY === 'visible' ? -Infinity : y,
        style.overflowX === 'visible' ? Infinity : x + el.clientWidth, style.overflowY === 'visible' ? Infinity : y + el.clientHeight])
    }
    if (!visible) continue
    range.selectNodeContents(text)
    for (const fragment of range.getClientRects()) {
      let x1 = Math.max(bounds.left, fragment.left)
      let x2 = Math.min(bounds.right, fragment.right)
      let y1 = Math.max(bounds.top, fragment.top)
      let y2 = Math.min(bounds.bottom, fragment.bottom)
      for (const [clipLeft, clipTop, clipRight, clipBottom] of clips) {
        x1 = Math.max(x1, clipLeft)
        x2 = Math.min(x2, clipRight)
        y1 = Math.max(y1, clipTop)
        y2 = Math.min(y2, clipBottom)
      }
      if (x2 <= x1 || y2 <= y1) continue
      const x = Math.max(0, Math.floor((x1 + scrollX - padding) * dpr) - left)
      const y = Math.max(0, Math.floor((y1 + scrollY - padding) * dpr) - top)
      const right = Math.min(width, Math.ceil((x2 + scrollX + padding) * dpr) - left)
      const bottom = Math.min(height, Math.ceil((y2 + scrollY + padding) * dpr) - top)
      maskRects.push({ x, y, width: right - x, height: bottom - y })
    }
  }
  return { clip: { x: left / dpr, y: top / dpr, width: width / dpr, height: height / dpr, scale: 1 }, width, height, dpr, maskRects }
}

async function settle(page) {
  await page.evaluate(`(async () => {
    await document.fonts.ready;
    await Promise.all(Array.from(document.images, image => image.decode()));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  })()`)
}

async function capturePanel(page, theme) {
  const { clip, ...metadata } = await page.evaluate(`(${measurePanel})(${JSON.stringify(theme)}, ${maskPaddingCssPixels})`)
  const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true })
  const png = Buffer.from(data, 'base64')
  const screenshot = decodePng(png)
  assert.equal(screenshot.width, metadata.width, 'Screenshot width differs from the measured panel width')
  assert.equal(screenshot.height, metadata.height, 'Screenshot height differs from the measured panel height')
  assert.ok(metadata.maskRects.length, `No visible text masks found in the ${theme} panel`)
  return { ...metadata, sha256: hash(png), png, pixels: screenshot.data }
}

function compare(baseline, live, options) {
  assert.equal(live.width, baseline.width, 'Snapshot widths differ')
  assert.equal(live.height, baseline.height, 'Snapshot heights differ')
  return pixelmatch(baseline.pixels, live.pixels, {
    width: live.width, height: live.height,
    maskRects: [...baseline.maskRects, ...live.maskRects], ...options,
  })
}

async function alignedTextMutation(page) {
  await page.evaluate(`(() => {
    const label = document.querySelector('[data-panel="light"] .fixture-label');
    const node = label.firstChild;
    if (node.nodeType !== Node.TEXT_NODE || node.data !== 'en') throw Error('Missing English browser fixture label');
    const range = document.createRange();
    range.selectNodeContents(node);
    const before = range.getBoundingClientRect();
    node.data = 'xx';
    range.selectNodeContents(node);
    const after = range.getBoundingClientRect();
    if (before.x !== after.x || before.y !== after.y || before.width !== after.width || before.height !== after.height) {
      throw Error('Text mutation shifted the fixture label box');
    }
  })()`)
}

async function verifySensitivity(page, baseline) {
  await alignedTextMutation(page)
  await settle(page)
  const changedText = await capturePanel(page, 'light')
  const strict = { threshold: 0, includeAA: true }
  const unmasked = compare(baseline, changedText, { ...strict, maskRects: [] })
  assert.ok(unmasked.mismatchPixels > 0, 'Text mutation did not change any pixels')
  const text = compare(baseline, changedText, strict)
  assert.equal(text.mismatchPixels, 0, 'Masked text mutation changed pixels outside the text masks')

  await page.evaluate(`(() => {
    const panel = document.querySelector('[data-panel="light"]');
    const label = panel.querySelector('.fixture-label').firstChild;
    label.data = 'en';
    panel.querySelector('[data-browser-fixture="light-en-full-active"] .cxu-browser-preview').style.backgroundColor = '#d9531e';
  })()`)
  await settle(page)
  const changedSurface = await capturePanel(page, 'light')
  const diffData = new Uint8Array(baseline.pixels.length)
  const surface = compare(baseline, changedSurface, { diffData })
  assert.ok(surface.mismatchPixels > 0, 'Unmasked browser preview color mutation did not trigger a mismatch')
  const { width, height } = baseline
  await writeFile(new URL('p11-pixelmatch-mutation-diff.png', evidenceDir), encodePng({ width, height, data: diffData }))
  return { text: { unmaskedMismatchPixels: unmasked.mismatchPixels, ...text }, surface }
}

async function writeMaskPreview({ width, height, pixels, maskRects }) {
  const mask = rasterizeMaskRects(width, height, maskRects)
  const data = pixels.slice()
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue
    data[p * 4] = Math.round(data[p * 4] * 0.48 + 20 * 0.52)
    data[p * 4 + 1] = Math.round(data[p * 4 + 1] * 0.48 + 210 * 0.52)
    data[p * 4 + 2] = Math.round(data[p * 4 + 2] * 0.48 + 245 * 0.52)
  }
  await writeFile(new URL('p11-pixelmatch-mask-preview.png', evidenceDir), encodePng({ width, height, data }))
}

async function readBaselines(directory, external) {
  const pngs = await Promise.all(names.map(name => ifExists(() => readFile(join(directory, `${name}.png`)))))
  if (external && pngs.every(png => png === null)) return {}
  const manifestText = await ifExists(() => readFile(join(directory, 'manifest.json'), 'utf8'))
  const manifest = manifestText === null ? null : JSON.parse(manifestText)
  if (!external) assert.ok(manifest?.panels, 'Baseline manifest missing or invalid. Run with --update to recreate it.')
  return Object.fromEntries(names.map((name, index) => {
    const png = pngs[index]
    if (!png) return [name, null]
    try {
      const { width, height, data: pixels } = decodePng(png)
      const entry = manifest?.panels?.[name]
      if (entry || !external) {
        assert.ok(entry, 'Missing panel metadata in baseline manifest')
        assert.equal(entry.width, width, 'Manifest width does not match the PNG')
        assert.equal(entry.height, height, 'Manifest height does not match the PNG')
        assert.equal(entry.sha256, hash(png), 'Manifest SHA-256 does not match the PNG')
        assert.ok(Array.isArray(entry.maskRects), 'Baseline mask rectangles are missing')
      }
      return [name, { width, height, pixels, maskRects: entry?.maskRects ?? [] }]
    } catch (error) {
      return [name, { error: error.message }]
    }
  }))
}

async function writeBaselines(live) {
  await mkdir(baselineDir, { recursive: true })
  const panels = Object.fromEntries(await Promise.all(names.map(async name => {
    const { png, pixels, ...metadata } = live[name]
    await writeFile(join(baselineDir, `${name}.png`), png)
    return [name, metadata]
  })))
  await writeFile(join(baselineDir, 'manifest.json'), `${JSON.stringify({
    source: 'D27 self-regression snapshots from the standalone Chrome harness with synthetic fixtures.',
    maskPaddingCssPixels, panels,
  }, null, 2)}\n`)
}

function comparePanels(baseline, live, external) {
  return names.map(name => {
    const snapshot = live[name]
    const { width, height, maskRects } = snapshot
    const dimensions = { name, width, height, liveMaskRects: maskRects.length }
    const expected = baseline?.[name]
    if (!expected && baseline) return { ...dimensions, status: external ? 'skipped' : 'error', reason: 'Missing baseline PNG' }
    try {
      if (expected?.error) throw new Error(expected.error)
      const metrics = compare(expected ?? snapshot, snapshot)
      return { ...dimensions, baselineMaskRects: (expected ?? snapshot).maskRects.length, ...metrics,
        status: baseline ? metrics.mismatchPixels === 0 ? 'match' : 'mismatch' : 'updated' }
    } catch (error) {
      return { ...dimensions, status: 'error', reason: error.message }
    }
  })
}

async function main(options) {
  const directory = options.external ? resolve(options.external) : baselineDir
  const report = { mode: options.update ? 'update' : 'compare', baselineDir: options.external ?? baselinePath }
  const verify = options.verifySensitivity || !options.update && !options.external
  let baseline
  if (!options.update) {
    const stats = await ifExists(() => stat(directory))
    if (!stats?.isDirectory()) return { ...report, ok: Boolean(options.external), status: 'skipped', reason: 'Baseline directory does not exist or is not a directory' }
    baseline = await readBaselines(directory, options.external)
    if (options.external && !Object.values(baseline).some(Boolean)) {
      return { ...report, ok: true, status: 'skipped', reason: 'No matching baseline PNGs', expectedFiles: names.map(name => `${name}.png`) }
    }
  }

  const server = await serveSnapshots(options.rebuild)
  try {
    return await withChrome(async page => {
      await page.send('Emulation.setDeviceMetricsOverride', { width: 2080, height: 1600, deviceScaleFactor: 1, mobile: false })
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
      const url = `http://127.0.0.1:${server.address().port}/harness.html`
      const live = {}
      for (const mode of ['activity', 'browser']) {
        if (mode === 'browser') await page.send('Page.navigate', { url: 'about:blank' })
        const navigation = await page.send('Page.navigate', { url: url + (mode === 'browser' ? '#browser' : '') })
        assert.ok(!navigation.errorText, navigation.errorText)
        await waitFor(() => page.evaluate(`Boolean(window.__CXU_HARNESS__ && ${mode === 'browser' ? '' : '!'}document.querySelector('.browser-fixtures'))`), `${mode} harness mount`)
        const imagesReady = mode === 'browser'
          ? `document.querySelectorAll('#fixtures .cxu-browser-frame').length === 12`
          : `Boolean(document.querySelector('[data-fixture="factory-unavailable-light"] img')?.naturalWidth)`
        await waitFor(() => page.evaluate(imagesReady), `${mode} fixture screenshots`)
        await settle(page)
        for (const theme of ['light', 'dark']) live[`${mode}-${theme}`] = await capturePanel(page, theme)
      }
      const comparisons = comparePanels(baseline, live, options.external)
      let sensitivity
      if (verify) {
        await mkdir(evidenceDir, { recursive: true })
        await writeMaskPreview(live['browser-light'])
        sensitivity = await verifySensitivity(page, live['browser-light'])
      }
      if (options.update) await writeBaselines(live)
      const ok = comparisons.every(({ status }) => ['match', 'updated', 'skipped'].includes(status))
      return { ...report, ok, comparisons, ...(sensitivity && { sensitivity }) }
    }, { tag: 'p6-pixelmatch' })
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
}

try {
  const report = await main(parseArgs(process.argv.slice(2)))
  console.log(JSON.stringify(report, null, 2))
  if (!report.ok) process.exitCode = 1
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: error.message }, null, 2))
  process.exitCode = 1
}
