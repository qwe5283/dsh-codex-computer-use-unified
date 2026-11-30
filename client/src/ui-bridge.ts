import { useSyncExternalStore } from 'react'
import { defaultSpriteUrl, loadLocalAssets } from './local-assets'
import type { ClientContext } from './types'

export type Appearance = 'codex' | 'host'

interface UiConfig {
  appearance: Appearance
  useLocalCodexAssets: boolean
  spriteUrl: string
  fontFamily?: string
  locale: string
}

const defaults: UiConfig = { appearance: 'codex', useLocalCodexAssets: false, spriteUrl: defaultSpriteUrl, locale: 'en' }
let snapshot = defaults
const listeners = new Set<() => void>()

function publish(changes: Partial<UiConfig>) {
  if (Object.entries(changes).every(([key, value]) => snapshot[key as keyof UiConfig] === value)) return
  snapshot = { ...snapshot, ...changes }
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const getSnapshot = () => snapshot
const getDefaults = () => defaults

export function useUiConfig() {
  return useSyncExternalStore(subscribe, getSnapshot, getDefaults)
}

function readAccent(body: HTMLElement, canvas: CanvasRenderingContext2D | null): string | null {
  const value = getComputedStyle(body).getPropertyValue('--dsw-alias-border-selected').trim()
  if (/^#[\da-f]{6}$/i.test(value)) return value.toLowerCase()
  if (!value || !canvas || !CSS.supports('color', value)) return null
  canvas.clearRect(0, 0, 1, 1)
  canvas.fillStyle = 'transparent'
  canvas.fillStyle = value
  canvas.fillRect(0, 0, 1, 1)
  const [red, green, blue, alpha] = canvas.getImageData(0, 0, 1, 1).data
  return alpha ? `#${[red, green, blue].map(channel => channel.toString(16).padStart(2, '0')).join('')}` : null
}

export function startUiBridge(localeService: ClientContext['locale']): () => void {
  const controller = new AbortController()
  const { signal } = controller
  const body = document.body
  const accentProbe = document.createElement('canvas')
  accentProbe.width = accentProbe.height = 1
  const accentCanvas = accentProbe.getContext('2d', { willReadFrequently: true })
  let releaseAssets: (() => void) | undefined
  let pending: string | undefined
  let previous: string | undefined
  let sending = false

  async function sendState() {
    if (sending) return
    sending = true
    try {
      while (pending && !signal.aborted) {
        const payload = pending
        pending = undefined
        try {
          await fetch(new URL('cxu/ui-state/v1', document.baseURI), {
            method: 'POST', credentials: 'same-origin', signal,
            headers: { 'Content-Type': 'application/json' }, body: payload,
          })
        } catch { /* Host bridge may be absent. */ }
      }
    } finally {
      sending = false
    }
  }

  function sync() {
    const active = localeService.getSnapshot().active
    const locale = active === 'zh' ? 'zh-CN' : active
    publish({ locale })
    const payload = JSON.stringify({
      locale,
      colorScheme: body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light',
      hostAccentColor: readAccent(body, accentCanvas),
    })
    if (payload === previous) return
    pending = previous = payload
    void sendState()
  }

  const stopLocale = localeService.subscribe(sync)
  const theme = new MutationObserver(sync)
  theme.observe(body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style', 'class'] })
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] })
  sync()

  async function loadConfig() {
    const response = await fetch(new URL('cxu/ui-config/v1', document.baseURI), { credentials: 'same-origin', signal })
    if (!response.ok) return
    const config = await response.json()
    if (signal.aborted || config?.version !== 1) return
    const appearance = config.appearance === 'host' ? 'host' : 'codex'
    const useLocalCodexAssets = config.useLocalCodexAssets === true
    publish({ appearance, useLocalCodexAssets })
    if (useLocalCodexAssets && config.localAssets && typeof config.localAssets === 'object') {
      releaseAssets = loadLocalAssets(config.localAssets, signal, publish)
    }
  }
  void loadConfig().catch(() => {})

  return () => {
    controller.abort()
    theme.disconnect()
    stopLocale()
    releaseAssets?.()
    publish({ ...defaults, fontFamily: undefined })
  }
}
