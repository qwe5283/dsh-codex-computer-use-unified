import type { ReactNode } from 'react'

interface DisclosureProps {
  expanded: boolean
  hasDetails: boolean
  summaryId: string
  onToggle: () => void
  accessory?: ReactNode
  children: ReactNode
}

export function Disclosure({ expanded, hasDetails, summaryId, onToggle, accessory, children }: DisclosureProps) {
  return <div className="cxu-activity-header" data-expanded={expanded}>
    {hasDetails && <button className="cxu-activity-hit" type="button" aria-expanded={expanded} aria-labelledby={summaryId} onClick={onToggle} />}
    <span className="cxu-activity-content">
      {children}
      {accessory != null && <span className="cxu-activity-accessory">{accessory}</span>}
      {hasDetails && <span className="cxu-activity-chevron-wrap" aria-hidden="true">
        <svg className="cxu-activity-chevron" viewBox="0 0 14 14" width="14" height="14" fill="none" focusable="false">
          <polyline points="5.4 3.4 9 7 5.4 10.6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>}
    </span>
  </div>
}
