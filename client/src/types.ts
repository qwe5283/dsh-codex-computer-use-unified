export type EffectCleanup = () => void
export type EffectResult = void | EffectCleanup

export type LocaleDictionary = Record<string, string>
export type LocaleResources = Record<string, LocaleDictionary>

export interface Slot {
  name: string
  key?: string
  priority?: number
  locale?: string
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
  }
  slots: ClientSlots
}

export interface ToolViewProps {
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
  t?: (key: string) => string
}

/** Frozen presentation contract carried by block.meta.cxu (protocol version 1). */
export interface CardMetaV1 {
  version: 1
  surface: 'computer' | 'browser'
  action: string
  app?: string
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
