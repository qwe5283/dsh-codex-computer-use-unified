import { withChrome, waitFor } from './chrome.mjs'
import { serveHarness } from './serve-harness.mjs'

const api = 'window.__CXU_HARNESS__'

async function dispatch(page, { kind, selector }) {
  if (kind === 'hover') return page.hover(selector)
  if (kind === 'click') return page.click(selector)
  if (kind === 'blur') return page.evaluate('document.activeElement?.blur()')
  if (kind === 'space') return page.press(' ', 32, 0, 'Space')
  if (kind === 'tab-to') {
    await page.evaluate('document.activeElement?.blur()')
    for (let presses = 0; presses < 64; presses++) {
      await page.press('Tab', 9)
      if (await page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(selector)})`)) return
    }
    throw new Error(`Tab did not reach ${selector}`)
  }
  if (kind === 'motion-reduce' || kind === 'motion-reset') {
    const reduced = kind === 'motion-reduce'
    await page.send('Emulation.setEmulatedMedia', { features: [{
      name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference',
    }] })
    return waitFor(() => page.evaluate(`document.querySelector('[data-fixture="active-light-en"] [data-cxu="activity-row"]')?.dataset.motion === ${JSON.stringify(reduced ? 'reduced' : 'full')}`), kind)
  }
  throw new Error(`Unknown browser action ${kind}`)
}

const harness = await serveHarness()
let report
try {
  report = await withChrome(async page => {
    const load = async () => {
      await page.send('Page.navigate', { url: harness.url })
      await waitFor(() => page.evaluate(`Boolean(${api})`), 'harness mount')
    }
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
    await load()
    await page.evaluate(`void ${api}.runActivityAssertions().then(
      report => { ${api}.report = report }, error => { ${api}.failure = String(error) })`)
    const result = await waitFor(async () => {
      const { action, report, failure } = await page.evaluate(`({ action: ${api}.action, report: ${api}.report, failure: ${api}.failure })`)
      if (failure) throw new Error(failure)
      if (action) {
        let error
        try {
          await dispatch(page, action)
        } catch (failure) {
          error = String(failure)
        }
        await page.evaluate(`${api}.finishAction(${action.id}, ${JSON.stringify(error)})`)
      }
      return report
    }, 'A-01 through A-16', 20000)
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await load()
    await waitFor(() => page.evaluate(`Boolean(document.querySelector('[data-fixture="factory-unavailable-light"] img')?.naturalWidth)`), 'fallback screenshot')
    await page.evaluate('document.fonts.ready')
    await page.screenshot('p11-harness-activity.png', true)
    return result
  })
} finally {
  await harness.close()
}
const output = process.argv.includes('--summary')
  ? { ...report, results: report.results.map(({ id, ok, detail }) => ({ id, ok,
    detail: !ok || ['A-09', 'A-11', 'A-12'].includes(id) ? detail : undefined })) }
  : report
console.log(JSON.stringify(output))
if (report.total !== 16 || report.passed !== report.total) process.exitCode = 1
