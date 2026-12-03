import { useLayoutEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { BrowserUseCard } from '../../client/src/browser/BrowserUseCard'
import type { BrowserUseCardProps } from '../../client/src/browser/BrowserUseCard'
import { BrowserJsToolView } from '../../client/src/browser/BrowserToolView'
import { BrowserPreviewPane } from '../../client/src/browser/BrowserPreviewPane'
import { browserPanelStore } from '../../client/src/browser/panel-store'
import { browserCallKey } from '../../client/src/feed'
import { ComputerToolView } from '../../client/src/computer/ComputerToolView'
import { ActivityRow } from '../../client/src/computer/ActivityRow'
import type { ToolViewProps } from '../../client/src/types'
import { activityProps } from './fixtures'

function sample(label: string, background: string, accent: string) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 180 })
  const g = canvas.getContext('2d')!
  g.fillStyle = background
  g.fillRect(0, 0, 320, 180)
  g.fillStyle = '#fff'
  g.fillRect(22, 18, 276, 144)
  g.fillStyle = accent
  g.fillRect(22, 18, 276, 25)
  g.fillStyle = '#fff'
  for (let i = 0; i < 3; i++) g.fillRect(33 + i * 8, 29, 4, 4)
  g.fillStyle = accent
  g.font = 'bold 20px system-ui'
  g.fillText(label, 38, 82)
  g.globalAlpha = .35
  g.fillRect(38, 104, 150, 5)
  g.fillRect(38, 119, 110, 5)
  return canvas.toDataURL('image/png')
}

export const firstFrame = sample('Synthetic frame A', '#c2dcf4', '#2a557a')
export const nextFrame = sample('Synthetic frame B', '#c9e9dc', '#1a6454')
const ordinaryToolProps: ToolViewProps = {
  phase: 'preparing', block: {}, callId: 'qa-harness', toolName: 'codex_browser_js',
  useDisclosure: () => ({ expanded: true, toggle() {} }), loadImage: async () => firstFrame,
}

export const browserMatrix = (['light', 'dark'] as const).flatMap(theme =>
  (['en', 'zh-CN'] as const).flatMap(locale => [false, true].map(reducedMotion => ({
    id: `${theme}-${locale}-${reducedMotion ? 'reduced' : 'full'}`, theme, locale, reducedMotion,
  }))))

function BrowserFixture({ dark, locale, reducedMotion, id }: { dark: boolean; locale: string; reducedMotion: boolean; id: string }) {
  const zh = locale === 'zh-CN'
  const common = { theme: dark ? 'dark' as const : 'light' as const, locale, reducedMotion }
  return <div className="fixture browser-fixture-group" lang={locale}>
    <div className="fixture-label">{locale} · {reducedMotion ? 'reduced motion' : 'full motion'}</div>
    <div data-browser-fixture={`${id}-active`}><BrowserUseCard {...common} state="active" title={zh ? '正在使用浏览器' : 'Using the browser'} /></div>
    <div data-browser-fixture={`${id}-completed`}><BrowserUseCard {...common} state="completed"
      title={zh ? '已使用浏览器' : 'Used the browser'} src={firstFrame} turnEnded /></div>
  </div>
}

export function BrowserFixtureMatrix() {
  return <div className="browser-fixtures">
    {(['light', 'dark'] as const).map(theme => <section key={theme} className="panel" data-panel={theme}>
      <h2>{theme === 'light' ? 'Light' : 'Dark'}</h2>
      {browserMatrix.filter(cell => cell.theme === theme).map(cell => <BrowserFixture key={cell.id} {...cell} dark={theme === 'dark'} />)}
      <div className="fixture browser-fixture-group" data-browser-fixture="decoded-preview">
        <div className="fixture-label">Decoded preview</div>
        <BrowserUseCard theme={theme} state="active" title="Review release notes" src={firstFrame}
          cursor={{ x: 166, y: 92, width: 320, height: 180 }} />
      </div>
      <div className="fixture browser-fixture-group" data-browser-fixture="handoff-preview">
        <div className="fixture-label">Handoff</div>
        <BrowserUseCard theme={theme} state="handoff" title="Review release notes" src={nextFrame}
          handoff={{ reason: 'authentication' }} openTarget={() => {}} />
      </div>
    </section>)}
  </div>
}

function PreviewPaneFixture() {
  const [visible, setVisible] = useState(true)
  const sessionId = 'qa-harness', callId = 'preview-pane'
  useLayoutEffect(() => browserPanelStore.open(browserCallKey(sessionId, callId), {
    state: 'completed', running: false, pageTitle: 'Review release notes',
    frame: { frameId: 'qa-artwork', mediaType: 'image/png', width: 320, height: 180, src: firstFrame },
  }), [])
  return visible ? <div style={{ height: 320 }}>
    <BrowserPreviewPane useTabInfo={() => ({ tab: { visible, navigation: { params: { sessionId, callId } },
      actions: { close: () => setVisible(false) } } })} />
  </div> : null
}

export function mountBrowserProbes(container: HTMLElement) {
  const root = createRoot(container)
  let key = 0
  function show(props: Partial<BrowserUseCardProps> | 'preparing' | 'computer' | 'computer-title' | 'activity' | 'browser-title' | 'browser-title-result' | 'preview-pane' | null,
    { fresh = true, width = 480, hostTheme }: { fresh?: boolean; width?: number; hostTheme?: 'light' | 'dark' } = {}) {
    if (fresh) key++
    const frameRef = { attachmentId: 'qa-artwork', mediaType: 'image/png', bytes: 1000, width: 320, height: 180 }
    const view = props === null ? null : props === 'preparing' ? <BrowserJsToolView {...ordinaryToolProps} />
      : props === 'computer' ? <ComputerToolView {...ordinaryToolProps} phase="result" toolName="codex_computer_read"
        block={{ argsRaw: '{"action":"get_window_state"}', content: [{ type: 'image', attachment: frameRef }],
          meta: { cxu: { surface: 'computer', version: 1, action: 'get_window_state', status: 'completed', frameRef } } }} />
      : props === 'computer-title' ? <ComputerToolView {...ordinaryToolProps} toolName="codex_computer_js"
        block={{ args: { text: (key: string) => key === 'title' ? 'Review release notes' : undefined } }} />
      : props === 'browser-title' ? <BrowserJsToolView {...ordinaryToolProps}
        block={{ args: { text: (key: string) => key === 'title' ? 'Review release notes' : undefined } }} />
      : props === 'browser-title-result' ? <BrowserJsToolView {...ordinaryToolProps} phase="result"
        block={{ meta: { cxu: { version: 1, surface: 'browser', action: 'js', status: 'completed', title: 'Review release notes' } } }} />
      : props === 'activity' ? <ActivityRow {...activityProps({ state: 'active' })} />
      : props === 'preview-pane' ? <PreviewPaneFixture />
      : <BrowserUseCard title="Fixture browser" state="active" {...props} />
    flushSync(() => root.render(<div className={hostTheme ? 'fixture host-theme' : 'fixture'} data-host-theme={hostTheme}
      key={key} style={{ width }}>{view}</div>))
    return container
  }
  return show
}
