import { translateComputer as translate } from '../locale'
import type { BrowserHandoff, HandoffReason } from '../types'

export function handoffCtaKey(reason?: HandoffReason) {
  return reason === 'authentication' ? 'browser.handoff.authentication'
    : reason === 'captcha' ? 'browser.handoff.captcha' : 'browser.handoff.other'
}

export function HandoffOverlay({ handoff, onClick, locale = 'en' }: { handoff: BrowserHandoff; onClick: () => void; locale?: string }) {
  return <div className="cxu-browser-handoff-overlay">
    <div className="cxu-browser-handoff-inner">
      <button type="button" className="cxu-browser-handoff-cta" onClick={onClick} title={handoff.detail}>
        {translate(locale, handoffCtaKey(handoff.reason))}
      </button>
    </div>
  </div>
}
