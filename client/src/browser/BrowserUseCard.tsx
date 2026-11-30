import { useCallback, useId, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { translateComputer as translate } from '../locale'
import { useReducedMotion } from '../primitives/motion'
import { ContinuousShimmer } from '../primitives/Shimmer'
import type { BrowserCardState, BrowserCursorPosition, BrowserHandoff, LiveFeedFrame } from '../types'
import type { Appearance } from '../ui-bridge'
import { BrowserIcon, BrowserUsePreview, PopOutIcon } from './BrowserUsePreview'
import { HandoffOverlay } from './HandoffOverlay'

interface BrowserCardBehavior {
  state: BrowserCardState
  collapsed?: boolean
  isCdp?: boolean
  keepPreviewFrame?: boolean
  panelOpen?: boolean
  handoff?: BrowserHandoff & { onClick?: () => void }
  action?: { label?: string; disabled?: boolean; onClick?: () => void }
  openTarget?: () => void
}

export function resolveBrowserCardState({ state, collapsed: collapsedProp, isCdp, keepPreviewFrame,
  handoff, action, openTarget, panelOpen }: BrowserCardBehavior) {
  const hasOpenTarget = Boolean(handoff?.onClick || action?.onClick || openTarget)
  const handoffWithoutTarget = state === 'handoff' && !isCdp && !hasOpenTarget
  const effectiveState = handoffWithoutTarget || state === 'cancelled' ? 'idle' : state as Exclude<BrowserCardState, 'cancelled'>
  const collapsed = handoffWithoutTarget || (collapsedProp ?? (effectiveState === 'completed' || effectiveState === 'failed'))
  const summaryFrame = collapsed && !keepPreviewFrame
  const resolvedHandoffClick = handoff?.onClick ?? action?.onClick ?? openTarget
  const handoffClick = effectiveState === 'handoff' && handoff && !action?.disabled ? resolvedHandoffClick : undefined
  return { hasOpenTarget, effectiveState, collapsed, summaryFrame, handoffClick,
    headerClick: !collapsed && !action?.disabled && !panelOpen ? action?.onClick : undefined,
    cardClick: collapsed && !action?.disabled && !panelOpen ? openTarget : undefined,
  }
}

export interface BrowserUseCardProps extends BrowserCardBehavior {
  title: string
  subtitle?: string
  frame?: LiveFeedFrame
  src?: string
  cursor?: BrowserCursorPosition
  showPanelPlaceholder?: boolean
  turnEnded?: boolean
  attachmentError?: boolean
  reducedMotion?: boolean
  locale?: string
  appearance?: Appearance
  theme?: 'light' | 'dark'
  fontFamily?: string
  onCursorArrived?: () => void
}

export function BrowserUseCard({ title, subtitle, frame, src, cursor, showPanelPlaceholder, turnEnded = false, attachmentError,
  reducedMotion, appearance = 'codex', theme = 'system', locale = 'en', fontFamily, onCursorArrived, ...behavior
}: BrowserUseCardProps) {
  const root = useRef<HTMLDivElement>(null)
  const id = useId()
  const reduced = useReducedMotion(root, reducedMotion || undefined)
  const [size, setSize] = useState<{ width: number; height: number }>()
  const onDecoded = useCallback((decoded: typeof size) => setSize(decoded), [])
  const panelOpen = behavior.panelOpen ?? showPanelPlaceholder ?? false
  const { effectiveState, collapsed, summaryFrame, handoffClick, headerClick, cardClick } = resolveBrowserCardState({ ...behavior, panelOpen })
  const thumbnail = collapsed && Boolean(size)
  const displayTitle = handoffClick ? translate(locale, 'browser.handoff.title') : title
  const header = <span className="cxu-browser-header">
    <span className="cxu-browser-icon-slot" data-thumbnail={thumbnail}>{!thumbnail && <BrowserIcon size={28} />}</span>
    <span className="cxu-browser-heading">
      <span className="cxu-browser-title" id={`${id}-title`} title={displayTitle}>
        {effectiveState === 'active' ? <ContinuousShimmer reducedMotion={reduced}>{displayTitle}</ContinuousShimmer> : displayTitle}
      </span>
      <span className="cxu-browser-subtitle" id={`${id}-subtitle`} title={subtitle}>
        {subtitle ?? translate(locale, 'browser.provider')}
        {' '}<span className="cxu-sr-only">{translate(locale, `browser.state.${effectiveState}`)}</span>
      </span>
    </span>
    {headerClick && <svg className="cxu-browser-open-icon" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true" focusable="false">
      <path d="m5.6 3.5 3.05 3.5-3.05 3.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>}
    {cardClick && <span className="cxu-browser-open-icon cxu-browser-open-icon-summary"><PopOutIcon size={14} /></span>}
  </span>
  return <div ref={root} className="cxu-root cxu-browser-root" data-theme={theme} data-appearance={appearance}
    data-motion={reduced ? 'reduced' : 'full'} style={fontFamily ? { '--cxu-font-family': `${JSON.stringify(fontFamily)}, var(--cxu-system-font-family)` } as CSSProperties : undefined}>
    <div className="cxu-browser-card" data-cxu="browser-card" data-state={effectiveState} data-collapsed={collapsed}
      data-summary-frame={summaryFrame} data-keep-preview-frame={Boolean(behavior.keepPreviewFrame)} data-turn-ended={turnEnded}
      data-panel-open={panelOpen}>
      {headerClick ? <button className="cxu-browser-header-hit" type="button" onClick={headerClick}
        title={behavior.action?.label ?? translate(locale, 'browser.panel.open')}>{header}</button>
        : <div className="cxu-browser-header-hit">{header}</div>}
      <div className="cxu-browser-preview-space">
        <div className="cxu-browser-preview-spacer" aria-hidden="true">
          <div className="cxu-browser-preview-sizer" style={size ? { aspectRatio: `${size.width} / ${size.height}` } : undefined} />
        </div>
        <div className="cxu-browser-preview" data-has-image={Boolean(size)}>
          <BrowserUsePreview state={effectiveState} frame={frame} src={src} cursor={cursor} locale={locale} collapsed={collapsed}
            showPanelPlaceholder={showPanelPlaceholder ?? panelOpen} reducedMotion={reduced} attachmentError={attachmentError}
            onDecoded={onDecoded} onCursorArrived={onCursorArrived} />
          {!collapsed && !panelOpen && handoffClick && behavior.handoff && <HandoffOverlay handoff={behavior.handoff} onClick={handoffClick} locale={locale} />}
        </div>
      </div>
      {cardClick && <button type="button" className="cxu-browser-card-open" aria-labelledby={`${id}-title ${id}-subtitle`} onClick={cardClick} />}
    </div>
  </div>
}
