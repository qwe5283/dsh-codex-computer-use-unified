import type { ReactNode } from 'react'

export type EffectCleanup = () => void
export type EffectResult = void | EffectCleanup

export type LocaleDictionary = Record<string, string>
export type LocaleResources = Record<string, LocaleDictionary>

export interface Slot {
  name: string
  key?: string
  id?: string
  order?: number
  label?: string | (() => string)
  priority?: number
  locale?: string
  select?: (props: any) => any
  inject?: (...args: any[]) => any
}

export type SlotComponent<Props = Record<string, unknown>> = (props: Props) => unknown

export interface ClientSlots {
  inject(name: string, register: () => EffectResult): EffectResult
  register<Props>(slot: Slot, component: SlotComponent<Props>): EffectResult
}

export interface ClientContext {
  effect(setup: () => EffectResult, description?: string): void
  locale: {
    register(namespace: string, resources: LocaleResources): EffectResult
    getSnapshot(): { active: string }
    subscribe(listener: () => void): EffectCleanup
    resolveText(text: { en: string; [locale: string]: string }): string
  }
  slots: ClientSlots
  inject?(services: readonly ['sidebarRight', 'sidebarRightTabs'], apply: (scope: ClientContext & SidebarRightServices) => void): void
}

export interface ToolViewProps {
  sessionId?: string
  phase: 'preparing' | 'start' | 'result'
  block: {
    args?: unknown
    argsRaw?: unknown
    call?: { args?: unknown; argsRaw?: unknown } | null
    meta?: unknown
    content?: unknown
    isError?: boolean
    error?: unknown
  }
  callId: string
  toolName: string
  useDisclosure: () => { expanded: boolean; toggle: () => void }
  loadImage: (attachment: unknown) => Promise<string>
  inspect?: () => void
  renderFactorySlot?: (name: string, input: Record<string, unknown>, options?: { fallback?: ReactNode }) => ReactNode
  t?: (key: string) => string
}

/** Frozen presentation contract carried by block.meta.cxu (protocol version 1). */
export interface CardMetaV1 {
  version: 1
  surface: 'computer' | 'browser'
  action: string
  app?: string
  title?: string
  detail?: string
  status: 'completed' | 'failed' | 'cancelled' | 'handoff'
  handoff?: {
    kind: 'user-action-required'
    reason?: 'authentication' | 'captcha' | 'other'
    detail?: string
  }
  frameRef?: {
    attachmentId: string
    mediaType: 'image/png' | 'image/jpeg' | 'image/webp'
    bytes: number
    width: number
    height: number
    name?: string
  }
  cursor?: {
    x: number
    y: number
    width: number
    height: number
  }
}

export type HandoffReason = NonNullable<NonNullable<CardMetaV1['handoff']>['reason']>
export interface BrowserCall {
  sessionId: string
  callId: string
}

export interface BrowserCursorPosition {
  frameId?: string
  x: number
  y: number
  width: number
  height: number
}

export interface LiveFeedFrame {
  frameId: string
  src: string
  mediaType: string
  width: number
  height: number
}

export interface BrowserHandoff {
  reason?: HandoffReason
  detail?: string
}

interface LiveFeedAction {
  actionId: string
  action: string
  app?: string
}

export interface LiveFeedState {
  connectionState: 'idle' | 'connecting' | 'active' | 'absent' | 'done' | 'unauthorized'
  lastSeq: number
  firstAvailableSeq?: number
  latestFrame?: LiveFeedFrame
  cursor?: BrowserCursorPosition
  handoff?: BrowserHandoff & { stage: 'waiting' | 'resumed' | 'cancelled' }
  status?: 'running' | 'waiting' | 'cancelled' | 'unavailable'
  currentAction?: LiveFeedAction
  lastAction?: LiveFeedAction & { status: string }
  app?: string
}

export interface LiveFeedResponse {
  version: 1
  state: 'absent' | 'active' | 'done'
  events: unknown[]
  firstAvailableSeq?: number
}

export type BrowserCardState = 'active' | 'handoff' | 'completed' | 'failed' | 'idle' | 'cancelled'

export interface BrowserPanelSnapshot {
  running: boolean
  state: BrowserCardState
  pageTitle?: string
  resultDetail?: string
  frame?: LiveFeedFrame
  frameError?: boolean
  cursor?: BrowserCursorPosition
  handoff?: BrowserHandoff
}

export interface BrowserPreviewTabProps {
  useTabInfo: () => { tab: {
    visible: boolean
    navigation: { params?: Partial<BrowserCall> }
    actions: { close(): void }
  } }
}

interface SidebarRightServices {
  sidebarRight: {
    openTab(kind: string, options: { params: BrowserCall; revealIfOpened: true }): void
  }
  sidebarRightTabs: {
    register(definition: {
      id: string
      kind: string
      priority: 'extension'
      multiple: false
      keepMounted: true
      title: () => string
    }): EffectCleanup
  }
}
