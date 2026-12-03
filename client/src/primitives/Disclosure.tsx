import type { ReactNode } from 'react'

interface DisclosureProps {
  expanded: boolean
  hasDetails: boolean
  labelIds: string
  onToggle: () => void
  leading?: ReactNode
  children: ReactNode
}

export function Disclosure({ expanded, hasDetails, labelIds, onToggle, leading, children }: DisclosureProps) {
  return <div className="cxu-activity-header" data-expanded={expanded} data-expandable={hasDetails || undefined}>
    {hasDetails && (
      <button
        className="cxu-activity-hit"
        type="button"
        aria-expanded={expanded}
        aria-labelledby={labelIds}
        onClick={onToggle}
      />
    )}
    <span className="cxu-activity-content">
      <span className="cxu-activity-leading" aria-hidden="true">
        <span className="cxu-activity-icon-idle">{leading}</span>
        {hasDetails && (
          <svg className="cxu-activity-chevron" viewBox="0 0 14 14" width="14" height="14" fill="none" focusable="false">
            <polyline points="5.25 3.25 8.75 7 5.25 10.75" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </span>
      {children}
    </span>
  </div>
}
