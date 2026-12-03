import { Fragment, useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { translateComputer } from '../locale'
import type { ComputerLocale } from '../locale'
import { Disclosure } from '../primitives/Disclosure'
import { Reveal } from '../primitives/Reveal'
import { ContinuousShimmer } from '../primitives/Shimmer'
import { useReducedMotion } from '../primitives/motion'
import type { ToolViewProps } from '../types'
import type { ActivityState } from './activity-map'

export interface ActivityImage {
  id?: string
  src?: string
  attachment?: unknown
  width?: number
  height?: number
  alt?: string
}

export interface ActivityDetails {
  args?: Record<string, unknown> | string | null
  resultText?: string | null
  errorText?: string | null
  images?: ActivityImage[]
}

export interface ActivityRowProps {
  state: ActivityState
  title?: string
  summary: string
  icon?: ReactNode
  locale?: ComputerLocale
  theme?: 'light' | 'dark'
  reducedMotion?: boolean
  expanded?: boolean
  onToggle?: () => void
  details?: ActivityDetails
  loadImage?: (ref: unknown) => Promise<string>
  renderFactorySlot?: ToolViewProps['renderFactorySlot']
  inspect?: () => void
}

export function StaticComputerIcon({ size = 14 }: { size?: number }) {
  return <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" aria-hidden="true" focusable="false">
    <rect x="2.05" y="2.4" width="11.9" height="8.7" rx="1.7" />
    <path d="M8 11.2v2.65m-2.25 0h4.5" />
  </svg>
}

function InspectIcon() {
  return <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <circle cx="5.25" cy="5.25" r="3.25" />
    <path d="M7.75 7.75 10.25 10.25" />
  </svg>
}

function isValidImageAttachment(value: unknown): value is {
  attachmentId: string
  mediaType: string
  width: number
  height: number
  bytes: number
} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const ref = value as Record<string, unknown>
  return typeof ref.attachmentId === 'string' && ref.attachmentId.trim().length > 0
    && typeof ref.mediaType === 'string' && /^image\/(?:png|jpeg|webp|gif)$/.test(ref.mediaType)
    && typeof ref.width === 'number' && Number.isFinite(ref.width) && ref.width > 0
    && typeof ref.height === 'number' && Number.isFinite(ref.height) && ref.height > 0
    && typeof ref.bytes === 'number' && Number.isFinite(ref.bytes) && ref.bytes > 0
}

function DetailImage({ image, expanded, locale, loadImage }: {
  image: ActivityImage
  expanded: boolean
  locale: ComputerLocale
  loadImage: ActivityRowProps['loadImage']
}) {
  const { attachment } = image
  const [loaded, setLoaded] = useState<{ attachment: unknown; url: string }>()
  const [failedAttachment, setFailedAttachment] = useState<{ attachment: unknown }>()
  const [badUrl, setBadUrl] = useState<string>()
  const [zoomed, setZoomed] = useState(false)
  const src = image.src || (loaded?.attachment === attachment ? loaded?.url : undefined)
  const failed = failedAttachment?.attachment === attachment && failedAttachment !== undefined

  useEffect(() => {
    if (!expanded || src || attachment == null || !loadImage || failed) return
    let cancelled = false
    void Promise.resolve().then(() => loadImage(attachment)).then(url => {
      if (!url) throw new Error('Empty image URL')
      if (!cancelled) setLoaded({ attachment, url })
    }).catch(() => {
      if (!cancelled) setFailedAttachment({ attachment })
    })
    return () => { cancelled = true }
  }, [expanded, src, attachment, loadImage, failed])

  if (!expanded) return null
  if (failed || (src && src === badUrl)) return <span role="status">{translateComputer(locale, 'details.imageError')}</span>
  if (!src) return null
  return <button type="button" className="cxu-detail-image-button" aria-pressed={zoomed}
    aria-label={translateComputer(locale, zoomed ? 'details.zoomOut' : 'details.zoomIn')}
    onClick={() => setZoomed(value => !value)}>
    <img className="cxu-detail-image" src={src} width={image.width} height={image.height} draggable={false}
      onError={() => setBadUrl(src)} alt={image.alt ?? translateComputer(locale, 'details.screenshot')} />
  </button>
}

export function ActivityRow({
  state, title, summary, icon, locale = 'en', theme, reducedMotion,
  expanded, onToggle, details, loadImage, renderFactorySlot, inspect,
}: ActivityRowProps) {
  const root = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const summaryId = useId()
  const reduced = useReducedMotion(root, reducedMotion)
  const [internalExpanded, setInternalExpanded] = useState(false)
  const rawArgs = details?.args
  const inputText = typeof rawArgs === 'string'
    ? rawArgs
    : rawArgs && Object.keys(rawArgs).length
      ? JSON.stringify(rawArgs, null, 2)
      : ''
  const outputText = details?.resultText ?? ''
  const errorText = details?.errorText ?? ''
  const ioSections = [
    inputText.trim() ? { key: 'input', label: translateComputer(locale, 'details.input'), text: inputText, isError: false } : null,
    outputText.trim() ? { key: 'output', label: translateComputer(locale, 'details.output'), text: outputText, isError: false } : null,
    errorText.trim() ? { key: 'error', label: translateComputer(locale, 'details.error'), text: errorText, isError: true } : null,
  ].filter((section): section is { key: string; label: string; text: string; isError: boolean } => section !== null)

  const images = details?.images?.filter(image => image.src || (loadImage && image.attachment != null)) ?? []
  const canRenderImageFactory = typeof renderFactorySlot === 'function' && typeof loadImage === 'function'
  const factoryImages = canRenderImageFactory ? images.filter(image => isValidImageAttachment(image.attachment)) : []
  const fallbackImages = factoryImages.length > 0
    ? images.filter(image => !isValidImageAttachment(image.attachment))
    : images

  const hasDetails = Boolean(ioSections.length || images.length)
  const isExpanded = hasDetails && (expanded ?? internalExpanded)
  const active = state === 'active'
  const resolvedTitle = title ?? translateComputer(locale, 'activity.title.computer')
  const labelIds = summary ? `${titleId} ${summaryId}` : titleId

  function toggle() {
    if (expanded === undefined) setInternalExpanded(value => !value)
    onToggle?.()
  }

  function renderDetailImage(image: ActivityImage, index: number) {
    return <DetailImage key={image.id ?? index} image={image} expanded={isExpanded} locale={locale} loadImage={loadImage} />
  }

  return <div ref={root} className="cxu-root cxu-activity-offset" data-cxu="activity-row" data-state={state}
    data-expanded={isExpanded} data-theme={theme ?? 'system'} data-motion={reduced ? 'reduced' : 'full'}>
    <div className="cxu-activity-column">
      <Disclosure hasDetails={hasDetails} expanded={isExpanded} onToggle={toggle} labelIds={labelIds}
        leading={icon ?? <StaticComputerIcon />}>
        <span className="cxu-activity-title" id={titleId}>
          {active ? <ContinuousShimmer reducedMotion={reduced}>{resolvedTitle}</ContinuousShimmer> : resolvedTitle}
        </span>
        {summary && <>
          <span className="cxu-activity-sep" aria-hidden="true" />
          <span className="cxu-activity-summary" id={summaryId}>
            {active ? <ContinuousShimmer reducedMotion={reduced}>{summary}</ContinuousShimmer> : summary}
          </span>
        </>}
      </Disclosure>
      {hasDetails && <Reveal expanded={isExpanded} reducedMotion={reduced}>
        <div className="cxu-activity-body">
          {ioSections.length > 0 && (
            <div className="cxu-io-card">
              {ioSections.map((section, index) => (
                <Fragment key={section.key}>
                  {index > 0 && <span className="cxu-io-divider" aria-hidden="true" />}
                  <div className="cxu-io-section">
                    <span className="cxu-io-label">{section.label}</span>
                    <span className="cxu-io-text" data-error={section.isError ? 'true' : undefined}>{section.text}</span>
                  </div>
                </Fragment>
              ))}
            </div>
          )}
          {isExpanded && images.length > 0 && (
            <div className="cxu-image-body">
              {canRenderImageFactory && factoryImages.length > 0 && renderFactorySlot('conversation.images.content', {
                images: factoryImages.map(image => ({ attachment: image.attachment, ...(image.alt ? { label: image.alt } : {}) })),
                loadImage,
                align: 'start',
              }, { fallback: factoryImages.map(renderDetailImage) })}
              {fallbackImages.map(renderDetailImage)}
            </div>
          )}
          {isExpanded && inspect && (
            <button type="button" className="cxu-inspect-button" onClick={inspect}>
              <InspectIcon />
              {translateComputer(locale, 'activity.inspect')}
            </button>
          )}
        </div>
      </Reveal>}
    </div>
  </div>
}
