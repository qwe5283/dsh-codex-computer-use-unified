import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { ActivityRow } from '../computer/ActivityRow'
import type { ActivityState } from '../computer/activity-map'
import { readToolTitle } from '../computer/tool-title'
import { browserCallKey, cursorPosition, handoffReason, isImageType, isPositive, record, text, useLiveFeed } from '../feed'
import { computerLocale, translateComputer as translate } from '../locale'
import type { BrowserPanelSnapshot, CardMetaV1, ToolViewProps } from '../types'
import { useUiConfig } from '../ui-bridge'
import { liveCardSnapshot } from './BrowserPreviewPane'
import { BrowserUseCard } from './BrowserUseCard'
import { BrowserIcon } from './BrowserUsePreview'
import { browserPanelStore, useBrowserPanel } from './panel-store'

const stoppedCodes = new Set(['interrupted', 'call_aborted', 'worker_stopped', 'abort_err', 'codex_browser_use_stopped', 'sandbox_escalation_cancelled'])

function readMeta(block: ToolViewProps['block']) {
  const meta = record(record(block.meta)?.cxu)
  return meta?.version === 1 && meta.surface === 'browser' ? meta : undefined
}

function errorText(block: ToolViewProps['block']) {
  const error = record(block.error)
  return text(block.error) ?? text(error?.reason) ?? text(error?.message) ?? text(error?.code)
}

function firstLine(value: string | undefined): string | undefined {
  if (!value) return undefined
  const line = value.split(/\r?\n/).map(part => part.trim()).find(Boolean)
  return line || undefined
}

function resultState(block: ToolViewProps['block'], status: unknown): ActivityState {
  const error = record(block.error)
  if (status === 'cancelled' || record(block.meta)?.stopped === true || error?.name === 'AbortError'
    || stoppedCodes.has(text(error?.code)?.toLowerCase() ?? '')) return 'cancelled'
  return status === 'failed' || block.isError === true || Boolean(block.error) ? 'failed' : 'completed'
}

function resultText(block: ToolViewProps['block']) {
  if (!Array.isArray(block.content)) return undefined
  return block.content.flatMap(item => item?.type === 'text' && text(item.text) ? [item.text as string] : []).join('\n') || undefined
}

function attachment(value: unknown): CardMetaV1['frameRef'] {
  const ref = record(value)
  if (ref && text(ref.attachmentId) && isImageType(ref.mediaType) && isPositive(ref.width) && isPositive(ref.height) && isPositive(ref.bytes)) {
    return ref as unknown as CardMetaV1['frameRef']
  }
}

export function browserResultSnapshot(block: ToolViewProps['block']) {
  const meta = readMeta(block)
  const status = resultState(block, meta?.status)
  const handoffMeta = record(meta?.handoff)
  const isHandoff = status === 'completed' && meta?.status === 'handoff' && handoffMeta?.kind === 'user-action-required'
  const handoff = isHandoff ? { reason: handoffReason(handoffMeta.reason), detail: text(handoffMeta.detail) } : undefined
  const images = Array.isArray(block.content) ? block.content.filter(item => item?.type === 'image') : []
  const frameRef = attachment(meta?.frameRef) ?? images.reverse().map(image => attachment(image.attachment)).find(Boolean)
  const state = handoff ? 'handoff' : status === 'cancelled' ? 'idle' : status
  return {
    state, frameRef, cursor: cursorPosition(meta?.cursor), handoff, app: text(meta?.app),
    pageTitle: handoff ? undefined : text(meta?.detail),
    resultDetail: state === 'failed' ? (errorText(block) ?? resultText(block))?.slice(0, 320) : undefined,
  } as const
}

function useAttachmentFrame(ref: CardMetaV1['frameRef'], loadImage: ToolViewProps['loadImage']) {
  const [load, setLoad] = useState<{ ref: CardMetaV1['frameRef']; src?: string }>()
  useEffect(() => {
    if (!ref) return
    let cancelled = false
    void Promise.resolve().then(() => loadImage(ref)).then(src => {
      if (!cancelled) setLoad({ ref, src: text(src) })
    }).catch(() => { if (!cancelled) setLoad({ ref }) })
    return () => { cancelled = true }
  }, [ref, loadImage])
  return ref && load?.ref === ref ? load : undefined
}

export function BrowserJsToolView({ phase, block, sessionId, callId, loadImage, openSidePanel }: ToolViewProps & {
  openSidePanel?: (sessionId: string, callId: string) => void
}) {
  const running = phase !== 'result'
  const feed = useLiveFeed(sessionId, callId, running, !running)
  const settled = useMemo(() => running ? undefined : browserResultSnapshot(block), [running, block])
  const image = useAttachmentFrame(settled?.frameRef, loadImage)
  const ui = useUiConfig()
  const { visible: panelOpen } = useBrowserPanel(sessionId, callId)
  const snapshot: BrowserPanelSnapshot = useMemo(() => {
    if (!settled) return { ...liveCardSnapshot(feed), pageTitle: feed.app }
    const ref = settled.frameRef
    const frame = image?.src && ref ? { frameId: ref.attachmentId, src: image.src, mediaType: ref.mediaType, width: ref.width, height: ref.height } : undefined
    // The record decides final state; an already-rendered live frame is only a transient preview fallback.
    return { ...settled, running: false, frame: frame ?? feed.latestFrame, frameError: Boolean(image && !image.src), cursor: settled.cursor }
  }, [feed, settled, image])

  const key = sessionId && callId ? browserCallKey(sessionId, callId) : undefined
  useLayoutEffect(() => {
    if (key) browserPanelStore.update(key, snapshot)
  }, [key, snapshot])

  const open = key && sessionId && openSidePanel && (running || snapshot.handoff || snapshot.frame || settled?.frameRef || snapshot.resultDetail)
    ? () => {
      if (browserPanelStore.getSnapshot(key).visible) return
      const rollback = browserPanelStore.open(key, snapshot)
      try { openSidePanel(sessionId, callId) } catch (error) {
        rollback()
        console.warn('[cxu] Browser preview could not be opened', error)
      }
    } : undefined
  const state = snapshot.state
  const semanticTitle = readToolTitle(block)
  const title = semanticTitle && (state === 'active' || state === 'completed') ? semanticTitle
    : snapshot.resultDetail ?? translate(ui.locale, `browser.title.${state === 'handoff' ? (running ? 'active' : 'completed') : state}`)
  return <BrowserUseCard key={key ?? callId} state={state} title={title} subtitle={settled?.app ?? feed.app}
    turnEnded={!running} frame={snapshot.frame} cursor={snapshot.cursor} handoff={snapshot.handoff}
    attachmentError={snapshot.frameError} action={open ? { onClick: open } : undefined} openTarget={open}
    panelOpen={panelOpen} locale={ui.locale} />
}

function parseRawArgs(raw: string | undefined): Record<string, unknown> | string | undefined {
  if (!raw) return undefined
  try {
    const parsed = record(JSON.parse(raw))
    if (parsed) return parsed
  } catch { /* Keep raw string for display. */ }
  return raw
}

export function BrowserActivityToolView({
  phase, block, callId, toolName, useDisclosure, loadImage, inspect, renderFactorySlot,
}: ToolViewProps) {
  const { expanded, toggle } = useDisclosure()
  const ui = useUiConfig()
  const locale = computerLocale(ui.locale)
  const settled = phase === 'result'
  const state = settled ? resultState(block, readMeta(block)?.status) : 'active'
  const kind = toolName === 'codex_browser_setup' ? 'setup' : toolName === 'codex_browser_stop' ? 'stop' : 'status'
  const error = settled ? errorText(block) : undefined
  const output = settled ? resultText(block) : undefined
  const effectiveError = state === 'failed' ? (error ?? output) : error
  const summary = state === 'failed'
    ? firstLine(effectiveError) ?? translate(locale, 'browser.title.failed')
    : state === 'cancelled'
      ? translate(locale, 'activity.stopped')
      : translate(locale, `browser.activity.${kind}.${state}`)
  const args = parseRawArgs(text(block.argsRaw) ?? text(block.call?.argsRaw))
  return <ActivityRow
    key={callId}
    state={state}
    title={translate(locale, 'activity.title.browser')}
    summary={summary}
    icon={<BrowserIcon size={14} />}
    locale={locale}
    details={{ args, resultText: output === effectiveError ? undefined : output, errorText: effectiveError }}
    expanded={expanded}
    onToggle={toggle}
    loadImage={loadImage}
    renderFactorySlot={renderFactorySlot}
    inspect={inspect}
  />
}
