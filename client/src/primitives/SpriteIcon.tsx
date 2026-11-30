import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { defaultSpriteUrl } from '../local-assets'
import { useReducedMotion } from './motion'

export function StaticComputerIcon() {
  return <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" aria-hidden="true" focusable="false">
    <rect x="2.05" y="2.4" width="11.9" height="8.7" rx="1.7" />
    <path d="M8 11.2v2.65m-2.25 0h4.5" />
  </svg>
}

export function ComputerSpriteIcon({ spriteUrl = defaultSpriteUrl, reducedMotion }: { spriteUrl?: string; reducedMotion?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null)
  const reduced = useReducedMotion(ref, reducedMotion)
  const [decoded, setDecoded] = useState<string>()
  useEffect(() => {
    if (reduced || !spriteUrl || spriteUrl === defaultSpriteUrl) return
    let cancelled = false
    const image = new Image()
    image.src = spriteUrl
    void image.decode().then(() => {
      if (!cancelled) setDecoded(spriteUrl)
    }, () => {})
    return () => { cancelled = true }
  }, [spriteUrl, reduced])

  const available = spriteUrl && (spriteUrl === defaultSpriteUrl || decoded === spriteUrl)
  return <span ref={ref} className="cxu-sprite-viewport" aria-hidden="true" data-motion={reduced ? 'reduced' : undefined}>
    {!reduced && available
      ? <span className="cxu-sprite-strip" style={{ '--cxu-computer-sprite-url': `url(${JSON.stringify(spriteUrl)})` } as CSSProperties} />
      : <StaticComputerIcon />}
  </span>
}
