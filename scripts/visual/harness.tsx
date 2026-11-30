import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ActivityRow } from '../../client/src/computer/ActivityRow'
import { formatComputerActivity } from '../../client/src/computer/activity-map'
import '../../client/src/tokens.css'
import '../../client/src/primitives/primitives.css'
import '../../client/src/computer/activity-row.css'
import { activityProps, fixtures } from './fixtures'
import { runActivityAssertions } from './activity-assertions'
import { BrowserFixtureMatrix, mountBrowserProbes } from './browser-fixtures'
import { runBrowserAssertions } from './browser-assertions'
import '../../client/src/browser/browser-card.css'

const isBrowser = location.hash === '#browser'
const matrix = createRoot(document.querySelector('#fixtures')!)
if (isBrowser) document.querySelector('h1')!.textContent = document.title = 'BrowserUseCard visual fixtures'
flushSync(() => matrix.render(isBrowser ? <BrowserFixtureMatrix /> : <div className="matrix">
  {(['light', 'dark'] as const).map(theme => <section key={theme} className="panel" data-panel={theme}>
    <h2>{theme === 'light' ? 'Light' : 'Dark'}</h2>
    {Object.entries(fixtures).filter(([, props]) => (props.theme ?? 'light') === theme).map(([id, props]) =>
      <div key={id} className="fixture" data-fixture={id} hidden={id === 'active-hidden'} lang={props.locale === 'zh' ? 'zh-CN' : 'en'}>
        <div className="fixture-label">{id}</div>
        <ActivityRow {...activityProps(props)} />
      </div>)}
  </section>)}
</div>))

const probe = createRoot(document.querySelector('#motion-probe')!)
let probeKey = 0
function mountMotionProbe(show: boolean) {
  flushSync(() => probe.render(show ? <div key={++probeKey}>
    <ActivityRow {...activityProps({ state: 'active' })} />
    <div hidden><ActivityRow {...activityProps({ state: 'active' })} /></div>
    <ActivityRow {...activityProps({ state: 'active', reducedMotion: true })} />
  </div> : null))
}

let nextAction = 0
let finishAction: ((error?: string) => void) | undefined
const harness = {
  formatComputerActivity,
  action: null as ({ id: number; kind: string; selector: string } | null),
  finishAction(id: number, error?: string) {
    if (harness.action?.id === id) finishAction?.(error)
  },
  runActivityAssertions: () => runActivityAssertions(interact, mountMotionProbe),
  runBrowserAssertions: isBrowser ? (() => {
    const show = mountBrowserProbes(document.querySelector<HTMLElement>('#browser-probe')!)
    return () => runBrowserAssertions(show, interact)
  })() : undefined,
}

function interact(kind: string, selector = ''): Promise<void> {
  return new Promise((resolve, reject) => {
    if (harness.action) return reject(new Error('A browser action is already pending'))
    const timeout = setTimeout(() => finishAction?.(`Browser driver did not complete ${kind} ${selector}`), 5000)
    finishAction = error => {
      clearTimeout(timeout)
      harness.action = null
      finishAction = undefined
      if (error) reject(new Error(error))
      else resolve()
    }
    harness.action = { id: ++nextAction, kind, selector }
  })
}

Object.assign(window, { __CXU_HARNESS__: harness })
