import { useSyncExternalStore } from 'react'
import { ComputerToolView } from './computer/ComputerToolView'
import activityStyles from './computer/activity-row.css'
import { BrowserPreviewPane, BrowserPreviewPaneTitle } from './browser/BrowserPreviewPane'
import { BrowserActivityToolView, BrowserJsToolView } from './browser/BrowserToolView'
import browserStyles from './browser/browser-card.css'
import { BROWSER_PREVIEW_ID, BROWSER_PREVIEW_KIND, browserPanelStore } from './browser/panel-store'
import { messages, namespace, translateComputer as translate } from './locale'
import primitiveStyles from './primitives/primitives.css'
import tokens from './tokens.css'
import type { ClientContext, ToolViewProps } from './types'
import { startUiBridge } from './ui-bridge'

export const inject = ['slots', 'locale'] as const

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(namespace, messages), 'cxu: unified client locale')
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.cxuStyles = 'unified'
    style.textContent = [tokens, primitiveStyles, activityStyles, browserStyles].join('\n')
    document.head.append(style)
    return () => style.remove()
  }, 'cxu: unified client styles')
  ctx.effect(() => startUiBridge(ctx.locale), 'cxu: computer UI bridge')

  const slot = 'tool.call.toolview'
  for (const key of ['codex_computer_read', 'codex_computer_action']) {
    ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key, priority: -1, locale: namespace }, ComputerToolView))
  }
  for (const key of ['codex_browser_setup', 'codex_browser_status', 'codex_browser_stop']) {
    ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key, priority: -1, locale: namespace }, BrowserActivityToolView))
  }

  let openSidePanel: ((sessionId: string, callId: string) => void) | undefined
  const navigationListeners = new Set<() => void>()
  const subscribeNavigation = (notify: () => void) => {
    navigationListeners.add(notify)
    return () => { navigationListeners.delete(notify) }
  }
  const getNavigation = () => openSidePanel
  ctx.inject?.(['sidebarRight', 'sidebarRightTabs'], scope => {
    scope.effect(() => scope.sidebarRightTabs.register({
      id: BROWSER_PREVIEW_ID, kind: BROWSER_PREVIEW_KIND, priority: 'extension', multiple: false, keepMounted: true,
      title: () => translate(ctx.locale.getSnapshot().active, 'browser.panel.title'),
    }), 'cxu: browser preview tab type')
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key: BROWSER_PREVIEW_ID, locale: namespace,
    }, BrowserPreviewPane)), 'cxu: browser preview pane')
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
      name: 'sidebar.right.pane.tab.title', key: BROWSER_PREVIEW_ID, locale: namespace,
    }, BrowserPreviewPaneTitle)), 'cxu: browser preview tab title')
    scope.effect(() => {
      openSidePanel = (sessionId, callId) => scope.sidebarRight.openTab(BROWSER_PREVIEW_KIND, { params: { sessionId, callId }, revealIfOpened: true })
      navigationListeners.forEach(notify => notify())
      return () => {
        openSidePanel = undefined
        navigationListeners.forEach(notify => notify())
        browserPanelStore.clear()
      }
    }, 'cxu: browser preview navigation')
  })
  ctx.slots.inject(slot, () => ctx.slots.register({
    name: slot, key: 'codex_browser_js', priority: -1, locale: namespace, inject: sessionId => ({ sessionId }),
  }, function BrowserJsView(props: ToolViewProps) {
    const open = useSyncExternalStore(subscribeNavigation, getNavigation, getNavigation)
    return <BrowserJsToolView {...props} openSidePanel={open} />
  }))
}

export { BrowserUseCard, resolveBrowserCardState } from './browser/BrowserUseCard'
export { BrowserUsePreview } from './browser/BrowserUsePreview'
export { HandoffOverlay, handoffCtaKey } from './browser/HandoffOverlay'
export { AgentCursor } from './primitives/AgentCursor'
