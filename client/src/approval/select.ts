import { computerLocale } from '../locale'
import { approvalMessages } from './messages'

export type CxuApprovalKind = 'app' | 'site' | 'browser-access' | 'confirm' | 'browser-confirm' | 'generic'

type LocalizedText = { en: string; [locale: string]: string }
type ResolveText = (text: LocalizedText) => string
type Translate = (key: string) => string | undefined

type ApprovalSubject = { name: string; icon?: string }

// Structural subset of DSH's conversation.approval.card factory input.
export interface ApprovalCardInput {
  requestKey: string
  title: string
  description?: string
  warning?: { label: string; title: string; detail: string }
  subject?: ApprovalSubject
  allowLabel?: string
  canAnswer: () => boolean
  onAllow: () => Promise<void>
  onReject: () => Promise<void>
  onAlways?: () => Promise<void>
}

interface ApprovalIntent {
  kind: 'approval'
  approve: string
  reject: string
  always?: string
  subject?: unknown
  display?: { question?: LocalizedText; detail?: LocalizedText; approve?: LocalizedText }
}

interface ApprovalQuestion {
  id: string
  question: string
  detail?: string
  intent?: ApprovalIntent
}

interface PendingQuestion {
  kind: 'question'
  key: string
  questions: readonly ApprovalQuestion[]
  snapshot(): { channel: 'waterfall' | 'rpc' | 'none'; closed: boolean }
  answer(input: { answers: { id: string; selected: string[] }[] }): Promise<void>
}

export interface CxuApprovalMatch {
  pending: PendingQuestion
  item: ApprovalQuestion
  intent: ApprovalIntent
  kind: CxuApprovalKind
}

export function classifyCxuApprovalKind(questionId: string): CxuApprovalKind {
  if (questionId.startsWith('cxu-app-')) return 'app'
  if (questionId.startsWith('cxu-site-')) return 'site'
  if (questionId.startsWith('cxu-browser-access-')) return 'browser-access'
  if (questionId.startsWith('cxu-confirm-')) return 'confirm'
  if (questionId.startsWith('cxu-browser-confirm-')) return 'browser-confirm'
  return 'generic'
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function selectCxuApproval(pendingInteraction: unknown): CxuApprovalMatch | null {
  const pending = pendingInteraction as PendingQuestion | null | undefined
  if (pending?.kind !== 'question' || !Array.isArray(pending.questions) || pending.questions.length !== 1) return null
  const item: ApprovalQuestion | undefined = pending.questions[0]
  if (typeof item?.id !== 'string' || !item.id.startsWith('cxu-')) return null
  const intent = item.intent
  if (intent?.kind !== 'approval' || !isNonBlankString(intent.approve) || !isNonBlankString(intent.reject)) return null
  return { pending, item, intent, kind: classifyCxuApprovalKind(item.id) }
}

const maxIconBytes = 64 * 1024
const unsafeIcon = /javascript:|<script/i

export function sanitizeSubject(subject: unknown): ApprovalSubject | undefined {
  if (typeof subject !== 'object' || subject === null) return undefined
  const { name, icon } = subject as { name?: unknown; icon?: unknown }
  if (!isNonBlankString(name)) return undefined
  if (typeof icon !== 'string' || icon.length > maxIconBytes || unsafeIcon.test(icon)) return { name }
  const isSvg = icon.startsWith('data:image/svg+xml,')
  if (!isSvg && !icon.startsWith('data:image/png;base64,')) return { name }
  if (new TextEncoder().encode(icon).byteLength > maxIconBytes) return { name }
  if (isSvg) {
    // Check escaped SVG markup as well, including when the payload has literal percent signs.
    const decoded = icon.replace(/%([\da-f]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    if (unsafeIcon.test(decoded)) return { name }
  }
  return { name, icon }
}

export function buildApprovalCardInput(
  { pending, item, intent, kind }: CxuApprovalMatch,
  { resolveText, locale = 'en', t }: { resolveText: ResolveText; locale?: string; t?: Translate },
): ApprovalCardInput {
  const dictionary = approvalMessages[computerLocale(locale)]
  const translateWarning = (field: 'label' | 'title' | 'detail') => {
    const key = `approval.${kind}.${field}` as const
    const text = t?.(key)
    return isNonBlankString(text) && text !== key ? text : dictionary[key]
  }
  const { display, approve, reject, always } = intent
  const description = display?.detail ? resolveText(display.detail) : item.detail
  const subject = sanitizeSubject(intent.subject)
  const answer = (label: string) => pending.answer({ answers: [{ id: item.id, selected: [label] }] })
  return {
    requestKey: pending.key,
    title: display?.question ? resolveText(display.question) : item.question,
    ...(description === undefined ? {} : { description }),
    ...(subject === undefined ? {} : { subject }),
    warning: { label: translateWarning('label'), title: translateWarning('title'), detail: translateWarning('detail') },
    allowLabel: display?.approve ? resolveText(display.approve) : approve,
    canAnswer: () => {
      const snap = pending.snapshot()
      return snap.channel !== 'none' && !snap.closed
    },
    onAllow: () => answer(approve),
    onReject: () => answer(reject),
    ...(isNonBlankString(always) && kind !== 'confirm' && kind !== 'browser-confirm' ? { onAlways: () => answer(always) } : {}),
  }
}
