import { useCallback, useSyncExternalStore } from 'react'
import { browserCallKey } from '../feed'
import type { BrowserPanelSnapshot } from '../types'

export const BROWSER_PREVIEW_ID = 'dsh-codex-computer-use-unified.browser-preview'
export const BROWSER_PREVIEW_KIND = 'cxu-browser-preview'

type PanelView = { visible: boolean; snapshot?: BrowserPanelSnapshot }
type PanelEntry = { view: PanelView; panes: Set<symbol>; visiblePanes: Set<symbol>; listeners: Set<() => void> }
const closed: PanelView = { visible: false }
const getClosed = () => closed

export function createBrowserPanelStore() {
  const entries = new Map<string, PanelEntry>()

  function lookup(key: string) {
    let entry = entries.get(key)
    if (!entry) entries.set(key, entry = { view: closed, panes: new Set(), visiblePanes: new Set(), listeners: new Set() })
    return entry
  }

  function publish(entry: PanelEntry, snapshot: BrowserPanelSnapshot | undefined, visible = entry.visiblePanes.size > 0) {
    if (entry.view.snapshot === snapshot && entry.view.visible === visible) return
    entry.view = snapshot || visible ? { snapshot, visible } : closed
    entry.listeners.forEach(listener => listener())
  }

  function collect(key: string, entry: PanelEntry) {
    if (!entry.panes.size && !entry.view.snapshot && !entry.listeners.size) entries.delete(key)
  }

  return {
    getSnapshot: (key: string) => entries.get(key)?.view ?? closed,
    subscribe(key: string, listener: () => void) {
      const entry = lookup(key)
      entry.listeners.add(listener)
      return () => { entry.listeners.delete(listener); collect(key, entry) }
    },
    open(key: string, snapshot: BrowserPanelSnapshot) {
      const entry = lookup(key)
      const before = entry.view.snapshot
      publish(entry, snapshot)
      return () => {
        if (entry.view.snapshot === snapshot) publish(entry, before)
        collect(key, entry)
      }
    },
    update(key: string, snapshot: BrowserPanelSnapshot) {
      const entry = entries.get(key)
      if (entry?.view.snapshot) publish(entry, snapshot)
    },
    attach(key: string) {
      const entry = lookup(key)
      const pane = Symbol()
      entry.panes.add(pane)
      return {
        setVisible(visible: boolean) {
          if (!entry.panes.has(pane)) return
          if (visible) entry.visiblePanes.add(pane)
          else entry.visiblePanes.delete(pane)
          publish(entry, entry.view.snapshot)
        },
        dispose() {
          if (!entry.panes.delete(pane)) return
          entry.visiblePanes.delete(pane)
          publish(entry, entry.view.snapshot)
          // A tab moved by the host may remount in the same commit.
          queueMicrotask(() => {
            if (entries.get(key) !== entry || entry.panes.size) return
            publish(entry, undefined)
            collect(key, entry)
          })
        },
      }
    },
    clear() {
      for (const [key, entry] of entries) {
        entry.visiblePanes.clear()
        publish(entry, undefined)
        collect(key, entry)
      }
    },
  }
}

export const browserPanelStore = createBrowserPanelStore()

export function useBrowserPanel(sessionId?: string, callId?: string) {
  const key = sessionId && callId ? browserCallKey(sessionId, callId) : undefined
  return useSyncExternalStore(
    useCallback((listener: () => void) => key ? browserPanelStore.subscribe(key, listener) : () => {}, [key]),
    useCallback(() => key ? browserPanelStore.getSnapshot(key) : closed, [key]),
    getClosed,
  )
}
