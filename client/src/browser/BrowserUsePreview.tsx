import { useEffect, useLayoutEffect, useState } from 'react'
import { translateComputer as translate } from '../locale'
import { AgentCursor } from '../primitives/AgentCursor'
import type { BrowserCardState, BrowserCursorPosition, LiveFeedFrame } from '../types'

export function BrowserIcon({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false" stroke="currentColor" strokeWidth="1.2">
    <rect x="1.65" y="2.6" width="12.7" height="10.8" rx="2.4" />
    <path d="M1.9 6.05h12.2M4.2 4.4h.1M6.4 4.4h.1" strokeLinecap="round" />
  </svg>
}

export function PopOutIcon({ size = 24 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M10 5.25H6.2c-1.14 0-1.95.88-1.95 1.98V18c0 1.05.83 1.75 1.95 1.75h10.6c1.13 0 1.95-.88 1.95-1.95V14M13.75 4.25h6v6m-.35-5.64-8.6 8.6" />
  </svg>
}

type DecodedFrame = { src: string; width: number; height: number; fade?: 'first' | 'next' }
interface Frames {
  current?: DecodedFrame
  previous?: DecodedFrame
  failed?: string
}

function useDecodedFrames(src: string | undefined, fadeFirst: boolean) {
  const [frames, setFrames] = useState<Frames>({})
  const currentSrc = frames.current?.src
  useEffect(() => {
    if (!src || src === currentSrc) return
    const image = new Image()
    let cancelled = false
    const accept = () => {
      if (cancelled) return
      if (!image.naturalWidth || !image.naturalHeight) {
        fail()
        return
      }
      const { naturalWidth: width, naturalHeight: height } = image
      setFrames(({ current }) => ({
        previous: current,
        current: { src, width, height, fade: current ? 'next' : fadeFirst ? 'first' : undefined },
      }))
    }
    const fail = () => { if (!cancelled) setFrames(before => ({ ...before, failed: src })) }
    if (typeof image.decode === 'function') {
      image.src = src
      try { void Promise.resolve(image.decode()).then(accept, fail) } catch { fail() }
    } else {
      image.onload = accept
      image.onerror = fail
      image.src = src
    }
    return () => {
      cancelled = true
      image.onload = image.onerror = null
    }
  }, [src, currentSrc, fadeFirst])
  return frames
}

interface PreviewProps {
  state: BrowserCardState
  frame?: LiveFeedFrame
  src?: string
  cursor?: BrowserCursorPosition
  locale?: string
  collapsed?: boolean
  showPanelPlaceholder?: boolean
  reducedMotion?: boolean
  attachmentError?: boolean
  onDecoded?: (size: { width: number; height: number } | undefined) => void
  onCursorArrived?: () => void
}

export function BrowserUsePreview({ state, frame, src = frame?.src, cursor, locale = 'en', collapsed = false,
  showPanelPlaceholder, reducedMotion, attachmentError, onDecoded, onCursorArrived }: PreviewProps) {
  const { current, previous, failed } = useDecodedFrames(src, !collapsed && showPanelPlaceholder !== undefined)
  useLayoutEffect(() => { onDecoded?.(current) }, [current, onDecoded])
  const hasError = attachmentError || (src && failed === src)
  const pending = state === 'active' && !current && !hasError
  const projectedCursor = cursor?.frameId && (current?.src !== frame?.src || cursor.frameId !== frame?.frameId) ? undefined : cursor

  return <>
    <div className="cxu-browser-preview-content" aria-hidden={showPanelPlaceholder || (collapsed && !current) ? true : undefined}>
      {current ? <>
        {previous && <img key={previous.src} className="cxu-browser-frame" src={previous.src} alt="" aria-hidden="true" draggable={false} />}
        <img key={current.src} className="cxu-browser-frame" data-fade={reducedMotion ? undefined : current.fade} src={current.src}
          alt={translate(locale, 'browser.preview.alt')} draggable={false} />
        {state === 'active' && !collapsed && !showPanelPlaceholder && <AgentCursor cursor={projectedCursor}
          imageWidth={current.width} imageHeight={current.height} reducedMotion={reducedMotion} onArrived={onCursorArrived} />}
      </> : <div className="cxu-browser-preview-placeholder" role="status">
        {pending ? <>
          <svg className="cxu-browser-spinner" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false" fill="none">
            <circle cx="9" cy="9" r="6.5" stroke="currentColor" strokeOpacity=".25" strokeWidth="1.5" />
            <path d="M9 2.5a6.5 6.5 0 0 1 6.5 6.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <span className="cxu-sr-only">{translate(locale, 'browser.preview.loading')}</span>
        </> : translate(locale, hasError ? 'browser.preview.error' : 'browser.preview.empty')}
      </div>}
    </div>
    {!collapsed && showPanelPlaceholder !== undefined && <div className="cxu-browser-panel-placeholder" data-visible={showPanelPlaceholder}
      aria-hidden={!showPanelPlaceholder}>
      <span className="cxu-browser-panel-placeholder-icon"><PopOutIcon /></span>
      <span>{translate(locale, 'browser.panel.opened')}</span>
    </div>}
  </>
}
