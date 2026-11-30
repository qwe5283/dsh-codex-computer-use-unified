import type { ReactNode } from 'react'

interface IconCrossfadeProps {
  active: boolean
  reducedMotion?: boolean
  staticIcon: ReactNode
  alternateIcon: ReactNode
}

export function IconCrossfade({ active, reducedMotion, staticIcon, alternateIcon }: IconCrossfadeProps) {
  const showAlternate = active && !reducedMotion
  return <span className="cxu-activity-icon" aria-hidden="true" data-icon-mode={showAlternate ? 'alternate' : 'static'}>
    <span className="cxu-icon-static">{staticIcon}</span>
    <span className="cxu-icon-alternate">{showAlternate ? alternateIcon : null}</span>
  </span>
}
