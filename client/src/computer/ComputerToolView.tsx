import { computerLocale, translateComputer } from '../locale'
import type { CardMetaV1, ToolViewProps } from '../types'
import { useUiConfig } from '../ui-bridge'
import { ActivityRow } from './ActivityRow'
import type { ActivityDetails, ActivityImage } from './ActivityRow'
import { activityAppKeys, formatComputerActivity } from './activity-map'
import type { ActivityState } from './activity-map'
import { readToolTitle } from './tool-title'

const argumentKeys = ['action', 'title', 'code', ...activityAppKeys, 'direction', 'scroll_x', 'scroll_y', 'value', 'targetValue', 'target_value', 'text']
const toolActions: Record<string, string> = { codex_computer_js: 'js', codex_computer_status: 'status', codex_computer_stop: 'stop' }
const stoppedCodes = new Set(['interrupted', 'call_aborted', 'worker_stopped', 'abort_err', 'codex_computer_use_stopped', 'sandbox_escalation_cancelled'])

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function firstLine(value: string | undefined): string | undefined {
  if (!value) return undefined
  const line = value.split(/\r?\n/).map(part => part.trim()).find(Boolean)
  return line || undefined
}

function readArguments(block: ToolViewProps['block']) {
  const candidates = [text(block.argsRaw), text(block.call?.argsRaw)]
  const raw = candidates.find(candidate => candidate !== undefined)
  let parsed: Record<string, unknown> | undefined
  for (const candidate of candidates) {
    if (!candidate) continue
    try { parsed = record(JSON.parse(candidate)) } catch { /* The raw text is still useful in details. */ }
    if (parsed) break
  }

  const source = record(block.args) ?? record(block.call?.args)
  if (typeof source?.text !== 'function' && typeof source?.value !== 'function') {
    const args = { ...parsed, ...source }
    return { args, details: Object.keys(args).length ? args : parsed ?? raw }
  }

  let keys = argumentKeys
  if (!parsed && typeof source.keys === 'function') {
    try {
      const fields = source.keys()
      if (Array.isArray(fields)) keys = [...new Set([...keys, ...fields.filter(key => typeof key === 'string')])]
    } catch { /* An incomplete argument reader may not expose a key list. */ }
  }
  const entries = keys.flatMap(key => {
    let value: unknown
    try { if (typeof source.text === 'function') value = source.text(key) } catch { /* No string available. */ }
    try { if (value === undefined && typeof source.value === 'function') value = source.value(key) } catch { /* No complete value available. */ }
    return value === undefined ? [] : [[key, value]]
  })
  const args = { ...parsed, ...Object.fromEntries(entries) }
  return { args, details: parsed ?? raw ?? args }
}

function dimensions(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function resultDetails(block: ToolViewProps['block'], frame?: CardMetaV1['frameRef']): ActivityDetails {
  const images: ActivityImage[] = []
  const ids = new Set<string>()
  function addImage(value: unknown) {
    const attachment = record(value)
    const id = text(attachment?.attachmentId)
    if (!attachment || !id || ids.has(id)) return
    ids.add(id)
    images.push({ id, attachment, width: dimensions(attachment.width), height: dimensions(attachment.height) })
  }

  const output: string[] = []
  if (Array.isArray(block.content)) {
    for (const item of block.content) {
      const entry = record(item)
      if (entry?.type === 'image') {
        addImage(entry.attachment)
      } else if (entry) {
        const line = entry.type === 'text' ? text(entry.text) : JSON.stringify(entry, null, 2)
        if (line) output.push(line)
      }
    }
  }
  addImage(frame)

  const error = record(block.error)
  const errorText = text(block.error) ?? text(error?.reason) ?? text(error?.message)
    ?? [text(error?.name), text(error?.code)].filter(Boolean).join(' · ')
  const resultText = output.join('\n')
  if (block.isError === true && !errorText) return { errorText: resultText, images }
  return { errorText, resultText: resultText === errorText ? undefined : resultText, images }
}

function computerMeta(value: unknown): Partial<CardMetaV1> | undefined {
  const meta = record(record(value)?.cxu)
  if (meta?.version !== 1 || meta.surface !== 'computer') return undefined
  const frame = record(meta.frameRef)
  return {
    action: text(meta.action), app: text(meta.app), detail: text(meta.detail), title: text(meta.title),
    status: meta.status === 'completed' || meta.status === 'failed' || meta.status === 'cancelled' || meta.status === 'handoff' ? meta.status : undefined,
    frameRef: frame && text(frame.attachmentId) && (frame.mediaType === 'image/png' || frame.mediaType === 'image/jpeg' || frame.mediaType === 'image/webp')
      && dimensions(frame.width) && dimensions(frame.height) && dimensions(frame.bytes) ? frame as unknown as CardMetaV1['frameRef'] : undefined,
  }
}

function resultState(block: ToolViewProps['block'], status: CardMetaV1['status'] | undefined): ActivityState {
  const error = record(block.error)
  const code = text(error?.code)?.toLowerCase() ?? ''
  if (status === 'cancelled' || record(block.meta)?.stopped === true || stoppedCodes.has(code) || error?.name === 'AbortError') return 'cancelled'
  return status === 'failed' || block.isError === true || Boolean(block.error) ? 'failed' : 'completed'
}

export function ComputerToolView({
  phase, block, callId, toolName, useDisclosure, loadImage, inspect, renderFactorySlot, t,
}: ToolViewProps) {
  const { expanded, toggle } = useDisclosure()
  const ui = useUiConfig()
  const locale = computerLocale(ui.locale)
  const { args, details: input } = readArguments(block)
  const meta = phase === 'result' ? computerMeta(block.meta) : undefined
  const state = phase === 'result' ? resultState(block, meta?.status) : 'active'
  const action = meta?.action ?? text(args.action) ?? toolActions[toolName] ?? ''
  const title = readToolTitle(block)
  const result = phase === 'result' ? resultDetails(block, meta?.frameRef) : undefined
  const codeInput = toolName === 'codex_computer_js' && typeof args.code === 'string' && args.code.trim() ? args.code : undefined
  const details: ActivityDetails = result ? { args: codeInput ?? input, ...result } : { args: codeInput ?? input }

  let summary: string
  if (state === 'cancelled') {
    summary = t?.('activity.stopped') ?? translateComputer(locale, 'activity.stopped')
  } else if (state === 'failed') {
    summary = firstLine(result?.errorText)
      ?? (title
        ? translateComputer(locale, 'activity.titleFailed', { title })
        : formatComputerActivity({ toolKey: action, state, args, locale, app: meta?.app, detail: meta?.detail })
          ?? translateComputer(locale, 'activity.failed'))
  } else {
    summary = title
      ?? formatComputerActivity({ toolKey: action, state, args, locale, app: meta?.app, detail: meta?.detail })
      ?? (action || toolName || callId)
  }

  return <ActivityRow
    state={state}
    title={translateComputer(locale, 'activity.title.computer')}
    summary={summary}
    locale={locale}
    expanded={expanded}
    onToggle={toggle}
    details={details}
    loadImage={loadImage}
    renderFactorySlot={renderFactorySlot}
    inspect={inspect}
  />
}
