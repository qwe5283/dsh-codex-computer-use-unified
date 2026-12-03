import { withChrome, waitFor } from './chrome.mjs'
import { serveHarness } from './serve-harness.mjs'

const api = 'window.__CXU_HARNESS__'
const harness = await serveHarness()
let report
try {
  report = await withChrome(async page => {
    const motion = value => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] })
    await motion('no-preference')
    await page.send('Page.navigate', { url: `${harness.url}#browser` })
    await waitFor(() => page.evaluate(`Boolean(${api}?.runBrowserAssertions)`), 'browser harness mount')
    await page.evaluate(`void ${api}.runBrowserAssertions().then(report => { ${api}.report = report }, error => { ${api}.failure = String(error) })`)
    const result = await waitFor(async () => {
      const { action, report, failure } = await page.evaluate(`({ action: ${api}.action, report: ${api}.report, failure: ${api}.failure })`)
      if (failure) throw new Error(failure)
      if (action) {
        let error
        try {
          if (action.kind === 'click') await page.click(action.selector)
          else if (action.kind === 'motion-reduce') await motion('reduce')
          else if (action.kind === 'motion-reset') await motion('no-preference')
          else throw new Error(`Unknown browser action ${action.kind}`)
        } catch (cause) { error = String(cause) }
        await page.evaluate(`${api}.finishAction(${action.id}, ${JSON.stringify(error)})`)
      }
      return report
    }, 'B-01 through B-22 and §4.4', 24000)
    await motion('reduce')
    await page.evaluate('document.getElementById("browser-probe").remove(); window.scrollTo(0, 0)')
    await waitFor(() => page.evaluate(`document.querySelectorAll('#fixtures .cxu-browser-frame').length === 12`), 'fixture screenshots')
    await page.evaluate('Promise.all([document.fonts.ready, ...Array.from(document.images, image => image.decode())])')
    await page.screenshot('p11-harness-browser.png', true)
    return result
  })
} finally {
  await harness.close()
}
const compact = entries => entries.map(({ id, ok, detail }) => ({ id, ok, detail: !ok || ['B-05', 'B-07', 'B-17', 'B-22', '4.4-6'].includes(id) ? detail : undefined }))
console.log(JSON.stringify(process.argv.includes('--summary') ? { ...report, results: compact(report.results), regressions: compact(report.regressions) } : report))
if (report.total !== 22 || report.passed !== 22 || report.regressionTotal !== 7 || report.regressionPassed !== 7) process.exitCode = 1
