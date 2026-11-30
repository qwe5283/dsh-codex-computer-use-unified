import { useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { translateComputer } from '../locale'
import type { ComputerLocale } from '../locale'
import { defaultSpriteUrl } from '../local-assets'
import { Disclosure } from '../primitives/Disclosure'
import { IconCrossfade } from '../primitives/IconCrossfade'
import { Reveal } from '../primitives/Reveal'
import { CadencedShimmer } from '../primitives/Shimmer'
import { ComputerSpriteIcon, StaticComputerIcon } from '../primitives/SpriteIcon'
import { useReducedMotion } from '../primitives/motion'
import type { Appearance } from '../ui-bridge'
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
  summary: string
  locale?: ComputerLocale
  appearance?: Appearance
  theme?: 'light' | 'dark'
  reducedMotion?: boolean
  expanded?: boolean
  onToggle?: () => void
  accessory?: ReactNode
  details?: ActivityDetails
  loadImage?: (ref: unknown) => Promise<string>
  spriteUrl?: string
  fontFamily?: string
}

function DetailText({ label, text }: { label: string; text: string }) {
  return <div>
    <div className="cxu-detail-label">{label}</div>
    <pre className="cxu-detail-text">{text}</pre>
  </div>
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

export function ActivityRow({ state, summary, locale = 'en', appearance = 'codex', theme, reducedMotion,
  expanded, onToggle, accessory, details, loadImage, spriteUrl = defaultSpriteUrl, fontFamily }: ActivityRowProps) {
  const root = useRef<HTMLDivElement>(null)
  const summaryId = useId()
  const reduced = useReducedMotion(root, reducedMotion)
  const [internalExpanded, setInternalExpanded] = useState(false)
  const rawArgs = details?.args
  const args = typeof rawArgs === 'string' ? rawArgs : rawArgs && Object.keys(rawArgs).length ? JSON.stringify(rawArgs, null, 2) : ''
  const result = details?.resultText ?? ''
  const error = details?.errorText ?? ''
  const images = details?.images?.filter(image => image.src || (loadImage && image.attachment != null)) ?? []
  const hasDetails = Boolean(args.trim() || result.trim() || error.trim() || images.length)
  const isExpanded = hasDetails && (expanded ?? internalExpanded)
  const active = state === 'active'
  const hasSprite = Boolean(spriteUrl)

  function toggle() {
    if (expanded === undefined) setInternalExpanded(value => !value)
    onToggle?.()
  }

  return <div ref={root} className="cxu-root cxu-activity-offset" data-cxu="activity-row" data-state={state}
    data-expanded={isExpanded} data-theme={theme ?? 'system'} data-appearance={appearance} data-motion={reduced ? 'reduced' : 'full'}
    style={{
      '--cxu-computer-sprite-url': hasSprite ? `url(${JSON.stringify(spriteUrl)})` : undefined,
      '--cxu-font-family': fontFamily ? `${JSON.stringify(fontFamily)}, var(--cxu-system-font-family)` : undefined,
    } as CSSProperties}>
    <div className="cxu-activity-column">
      <Disclosure hasDetails={hasDetails} expanded={isExpanded} onToggle={toggle} summaryId={summaryId} accessory={accessory}>
        <IconCrossfade active={active && hasSprite} reducedMotion={reduced} staticIcon={<StaticComputerIcon />}
          alternateIcon={<ComputerSpriteIcon spriteUrl={spriteUrl} reducedMotion={reduced} />} />
        <span className="cxu-activity-summary" id={summaryId}>
          {active ? <CadencedShimmer reducedMotion={reduced}>{summary}</CadencedShimmer> : summary}
        </span>
      </Disclosure>
      {hasDetails && <Reveal expanded={isExpanded} reducedMotion={reduced}>
        <div className="cxu-activity-details">
          {args.trim() && <DetailText label={translateComputer(locale, 'details.args')} text={args} />}
          {result.trim() && <DetailText label={translateComputer(locale, 'details.result')} text={result} />}
          {error.trim() && <DetailText label={translateComputer(locale, 'details.error')} text={error} />}
          {images.map((image, index) => <DetailImage key={image.id ?? index} image={image} expanded={isExpanded} locale={locale} loadImage={loadImage} />)}
        </div>
      </Reveal>}
    </div>
  </div>
}
