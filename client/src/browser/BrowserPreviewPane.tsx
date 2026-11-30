import { useLayoutEffect, useRef } from 'react'
import type { CSSProperties } from 'react'
import { browserCallKey, text, useLiveFeed } from '../feed'
import { translateComputer as translate } from '../locale'
import type { BrowserPanelSnapshot, BrowserPreviewTabProps, LiveFeedState } from '../types'
import { useUiConfig } from '../ui-bridge'
import { BrowserIcon, BrowserUsePreview } from './BrowserUsePreview'
import { handoffCtaKey } from './HandoffOverlay'
import { browserPanelStore, useBrowserPanel } from './panel-store'

export function liveCardSnapshot(feed: LiveFeedState): BrowserPanelSnapshot {
  const handoff = feed.handoff?.stage === 'waiting' ? feed.handoff : undefined
  const state = feed.status === 'cancelled' || feed.handoff?.stage === 'cancelled' ? 'idle' : handoff ? 'handoff' : 'active'
  return { state, running: true, frame: feed.latestFrame, cursor: feed.cursor, handoff }
}

export function BrowserPreviewPane({ useTabInfo }: BrowserPreviewTabProps) {
  const { tab } = useTabInfo()
  const callId = text(tab.navigation.params?.callId)
  const sessionId = text(tab.navigation.params?.sessionId)
  const key = sessionId && callId ? browserCallKey(sessionId, callId) : undefined
  const { snapshot } = useBrowserPanel(sessionId, callId)
  const attachment = useRef<ReturnType<typeof browserPanelStore.attach>>()
  const ui = useUiConfig()
  const feed = useLiveFeed(sessionId, callId, tab.visible && snapshot?.running === true)
  const live = snapshot?.running ? liveCardSnapshot(feed) : undefined
  const phase = live && feed.lastSeq > 0 ? live.state : snapshot?.state ?? 'idle'
  const state = phase === 'cancelled' ? 'idle' : phase
  const handoff = live && feed.lastSeq > 0 ? live.handoff : snapshot?.handoff
  const frame = live?.frame ?? snapshot?.frame
  const cursor = live?.cursor ?? snapshot?.cursor
  const title = snapshot?.pageTitle ?? feed.app ?? translate(ui.locale, 'browser.panel.title')
  const close = translate(ui.locale, 'browser.panel.close')

  useLayoutEffect(() => {
    if (!key) return
    const binding = attachment.current = browserPanelStore.attach(key)
    return () => {
      attachment.current = undefined
      binding.dispose()
    }
  }, [key])
  useLayoutEffect(() => attachment.current?.setVisible(tab.visible), [key, tab.visible])

  return <section className="cxu-root cxu-browser-pane" data-cxu="browser-preview-pane" data-appearance={ui.appearance} data-theme="system"
    aria-label={title} style={ui.fontFamily ? { '--cxu-font-family': `${JSON.stringify(ui.fontFamily)}, var(--cxu-system-font-family)` } as CSSProperties : undefined}>
    <div className="cxu-browser-pane-bar">
      <BrowserIcon />
      <span className="cxu-browser-pane-heading" title={title}>{title}</span>
      <span className="cxu-browser-pane-state" role="status">{translate(ui.locale, `browser.state.${state}`)}</span>
      <button className="cxu-browser-panel-close" type="button" title={close} aria-label={close} onClick={() => tab.actions.close()}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
          <path d="m4.5 4.5 7 7m0-7-7 7" />
        </svg>
      </button>
    </div>
    <div className="cxu-browser-pane-preview">
      <BrowserUsePreview key={key} state={tab.visible ? state : 'idle'} frame={frame} cursor={cursor}
        locale={ui.locale} showPanelPlaceholder={false} attachmentError={snapshot?.frameError} />
    </div>
    {state === 'handoff' && <div className="cxu-browser-pane-handoff" role="status">
      <strong>{translate(ui.locale, handoffCtaKey(handoff?.reason))}</strong>
      {handoff?.detail && <div>{handoff.detail}</div>}
      <div>{translate(ui.locale, 'browser.handoff.instruction')}</div>
    </div>}
    {snapshot?.resultDetail && <div className="cxu-browser-pane-handoff">{snapshot.resultDetail}</div>}
  </section>
}

export function BrowserPreviewPaneTitle({ useTabInfo }: BrowserPreviewTabProps) {
  const { tab } = useTabInfo()
  const { snapshot } = useBrowserPanel(text(tab.navigation.params?.sessionId), text(tab.navigation.params?.callId))
  const { locale } = useUiConfig()
  return <><BrowserIcon />{snapshot?.pageTitle || translate(locale, 'browser.panel.title')}</>
}
