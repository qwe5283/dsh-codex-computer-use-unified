import type { ReactNode, SyntheticEvent } from 'react'
import { buildApprovalCardInput, type ApprovalCardInput, type CxuApprovalMatch } from './select'

type CxuApprovalCardProps = Parameters<typeof buildApprovalCardInput>[1] & {
  matched: CxuApprovalMatch
  renderFactorySlot?: (name: 'conversation.approval.card', input: ApprovalCardInput) => ReactNode
}

function blockUntrusted(event: SyntheticEvent<HTMLDivElement>) {
  if (!event.nativeEvent.isTrusted) {
    event.preventDefault()
    event.stopPropagation()
  }
}

export function CxuApprovalCard({ matched, renderFactorySlot, ...copy }: CxuApprovalCardProps) {
  if (typeof renderFactorySlot !== 'function') {
    throw new Error('[cxu approval] renderFactorySlot is unavailable in conversation.composer')
  }
  const input = buildApprovalCardInput(matched, copy)
  return (
    <div className="cxu-approval-guard" data-cxu-approval-kind={matched.kind} style={{ display: 'contents' }}
      onClickCapture={blockUntrusted} onKeyDownCapture={blockUntrusted}>
      {renderFactorySlot('conversation.approval.card', input)}
    </div>
  )
}
